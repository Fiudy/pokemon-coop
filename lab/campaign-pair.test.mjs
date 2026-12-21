import assert from 'node:assert/strict';
import test from 'node:test';
import { createInvitations } from '../invitations.mjs';
import { nativeRom } from '../native-profile.js';

function setup(verifyCampaignPair, options = {}) {
  let time = 10000;
  const room = new Map();
  const events = [];
  const invitations = createInvitations((ws, message) => events.push({ player: ws.player, ...message }), {
    now: () => time, verifyCampaignPair, ...options,
  });
  for (const [x, id] of ['alice', 'bia', 'caio'].entries()) {
    room.set(id, { id, name: id, code: 'room', rom: nativeRom, last: time,
      ws: { player: id, readyState: 1 },
      state: { mapGroup: 3, mapNum: 21, x, y: 5, elevation: 1, inBattle: false, busy: false } });
  }
  const act = (id, data) => invitations.handle(room, room.get(id), { source: 'native-field', ...data });
  const start = (from = 'alice', target = 'bia') => {
    act(from, { type: 'interaction_start', mode: 'npc-duo', trainer: 'route3-janice', target });
    return events.at(-1).id;
  };
  const accept = (id, player = 'bia') => act(player, { type: 'interaction_reply', action: 'accept', id });
  return { room, events, invitations, act, start, accept, advance: ms => { time += ms; } };
}

test('the accepted Route 3 pair is private, exclusive and releases both players when one leaves', () => {
  const { events, act, start, accept } = setup();
  const id = start();
  accept(id, 'caio');
  assert.equal(events.length, 2);
  accept(id);
  assert.deepEqual(events.filter(event => event.type === 'campaign_pair'), [
    { player: 'alice', type: 'campaign_pair', id, status: 'paired', nickname: 'bia' },
    { player: 'bia', type: 'campaign_pair', id, status: 'paired', nickname: 'alice' },
  ]);
  act('caio', { type: 'campaign_pair_leave', id, source: undefined });
  assert.equal(start('caio', 'alice'), undefined);
  assert.equal(events.at(-1).type, 'interaction_error');
  act('bia', { type: 'campaign_pair_leave', id, source: undefined });
  assert.deepEqual(events.slice(-2).map(event => [event.player, event.status]), [
    ['alice', 'cancelled'], ['bia', 'cancelled'],
  ]);
  assert.ok(start('caio', 'alice'));
});

test('partners can open a native activity without losing the room pair', () => {
  const { room, events, act, accept } = setup(undefined, { prepareCampaignDuel() {} });
  room.get('alice').state.facing = 4;
  act('alice', { type: 'interaction_start', mode: 'room-pair', target: 'bia' });
  const pairId = events.at(-1).id;
  accept(pairId);
  act('alice', { type: 'interaction_start', mode: 'duel', target: 'bia' });
  const duel = events.at(-1);
  assert.equal(duel.mode, 'duel');
  assert.equal(duel.status, 'pending');
  assert.notEqual(duel.id, pairId);
  act('bia', { type: 'interaction_reply', id: duel.id, action: 'decline' });
  act('alice', { type: 'campaign_pair_leave', id: pairId, source: undefined });
  assert.deepEqual(events.slice(-2).map(event => [event.id, event.status]), [
    [pairId, 'cancelled'], [pairId, 'cancelled'],
  ]);
});

test('a native pair requires facing presence and accepts only an answer from the invited player in game', () => {
  const { room, events, act, accept } = setup();
  const alice = room.get('alice');
  const bia = room.get('bia');
  const invite = () => {
    act('alice', { type: 'interaction_start', mode: 'room-pair', target: 'bia' });
    return events.at(-1);
  };
  assert.equal(invite().type, 'interaction_error');
  alice.state.facing = 4;
  const first = invite();
  assert.equal(first.nativePair, true);
  assert.equal(first.incoming, true);
  act('bia', { type: 'interaction_reply', id: first.id, action: 'accept', source: undefined });
  accept(first.id, 'caio');
  assert.equal(events.at(-1), first);
  bia.state.x = 2;
  accept(first.id);
  assert.equal(events.at(-1).status, 'unavailable');
  bia.state.x = 1;
  const second = invite();
  bia.state.busy = true; // The native confirmation dialogue locks the field.
  accept(second.id);
  assert.deepEqual(events.filter(event => event.id === second.id && event.status === 'accepted')
    .map(event => [event.player, event.nativePair]), [['alice', true], ['bia', true]]);
});

test('leaving in game rejects stale pairs and the wrong target, then notifies both partners once', () => {
  const { events, act, accept } = setup();
  act('alice', { type: 'interaction_start', mode: 'room-pair', target: 'bia', source: undefined });
  const id = events.at(-1).id;
  accept(id);
  const leave = (player, target, pairId = id) => act(player, { type: 'campaign_pair_leave', id: pairId, target });
  leave('caio', 'alice');
  leave('alice', 'caio');
  leave('alice', 'bia', 'old-pair');
  assert.deepEqual(events.slice(-3).map(event => event.type), Array(3).fill('interaction_error'));
  leave('alice', 'bia');
  assert.deepEqual(events.slice(-2).map(event => [event.player, event.id, event.status, event.nativePair]), [
    ['alice', id, 'left_in_game', true], ['bia', id, 'left_in_game', true],
  ]);
  leave('alice', 'bia');
  assert.equal(events.filter(event => event.status === 'left_in_game').length, 2);
});

test('both players must submit their own revision and a cancelled check publishes no late result', async () => {
  const first = `"${'a'.repeat(64)}"`;
  const second = `"${'b'.repeat(64)}"`;
  const calls = [];
  let complete;
  const { events, act, start, accept } = setup((room, players) => {
    calls.push({ room, players });
    return new Promise(resolve => { complete = resolve; });
  });
  const id = start();
  accept(id);
  const check = (player, revision) => act(player, { type: 'campaign_pair_check', id, revision, source: undefined });
  check('alice', first);
  check('caio', second);
  check('bia', 'none');
  assert.equal(events.at(-1).status, 'waiting');
  assert.equal(calls.length, 0);
  check('bia', second);
  assert.deepEqual(calls, [{ room: 'room', players: [
    { id: 'alice', revision: first }, { id: 'bia', revision: second },
  ] }]);
  complete(['verified', 'save_changed']);
  await Promise.resolve();
  assert.deepEqual(events.slice(-2).map(event => [event.player, event.status]), [
    ['alice', 'partner_unavailable'], ['bia', 'save_changed'],
  ]);
  check('alice', first);
  check('bia', second);
  act('bia', { type: 'campaign_pair_leave', id, source: undefined });
  const count = events.length;
  complete(['verified', 'verified']);
  await Promise.resolve();
  assert.equal(events.length, count);
});

test('native team checks bind the partner and return feedback for each player’s interface', async () => {
  const revision = `"${'a'.repeat(64)}"`;
  const { events, act, accept } = setup(async () => ['verified', 'verified']);
  act('alice', { type: 'interaction_start', mode: 'room-pair', target: 'bia', source: undefined });
  const id = events.at(-1).id;
  accept(id);
  const check = (player, target, source) => act(player, { type: 'campaign_pair_check', id, target, source, revision });
  check('alice', 'caio', 'native-field');
  assert.equal(events.at(-1).type, 'interaction_error');
  check('alice', 'bia', 'native-field');
  assert.equal(events.at(-1).status, 'waiting');
  assert.equal(events.at(-1).native, true);
  check('bia', undefined, undefined);
  assert.equal(events.at(-1).player, 'bia');
  assert.equal(events.at(-1).status, 'checking');
  await Promise.resolve();
  assert.deepEqual(events.slice(-2).map(event => [event.player, event.status, event.native]), [
    ['alice', 'verified', true], ['bia', 'verified', undefined],
  ]);
});

test('acceptance rechecks recent presence and a pair ends on route change or disconnect', () => {
  const { room, events, invitations, start, accept, advance } = setup();
  const bia = room.get('bia');
  const stale = start();
  advance(4000);
  accept(stale);
  assert.equal(events.at(-1).status, 'unavailable');
  for (const member of room.values()) member.last += 4000;
  const active = start();
  bia.state.busy = true;
  accept(active);
  assert.equal(events.at(-1).status, 'paired');
  bia.state.mapNum = 22;
  invitations.mapChanged(bia);
  assert.equal(events.at(-1).status, 'left_route');
  bia.state.mapNum = 21;
  bia.state.busy = false;
  accept(start());
  invitations.disconnect(bia);
  assert.equal(events.at(-1).status, 'disconnected');
});
