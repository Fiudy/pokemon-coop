import test from 'node:test';
import assert from 'node:assert/strict';
import { createTradeConsent } from './trade-consent.mjs';

const room = 'a'.repeat(16);
const rom = 'b'.repeat(64);
const a = 'player-a';
const b = 'player-b';
const fingerprint = value => value.repeat(64);

function scenario(options = {}) {
  const known = new Map([
    [a, new Map([[0, { saveKey: 'a-save', saveRevision: 3, fingerprint: fingerprint('a') }], [1, { saveKey: 'a-save', saveRevision: 3, fingerprint: fingerprint('d') }]])],
    [b, new Map([[0, { saveKey: 'b-save', saveRevision: 7, fingerprint: fingerprint('c') }]])],
  ]);
  const trade = createTradeConsent({
    id: 'trade-01', room, rom, players: [a,b],
    resolveSelection: (playerId,slot) => known.get(playerId)?.get(slot),
    ...options,
  });
  const offer = (playerId, slot) => trade.offer({ playerId, slot, version: trade.snapshot().version });
  return { trade, known, offer };
}
function proposed(options) {
  const run = scenario(options);
  run.offer(a,0);
  const { proposal } = run.offer(b,0).state;
  return { ...run, proposal };
}

test('two distinct participants unlock exactly one immutable grant bound to both authoritative SRAM slots', () => {
  const { trade, proposal } = proposed();
  assert.match(proposal, /^[0-9a-f]{64}$/);
  assert.equal(trade.confirm({ playerId:a, proposal }).status, 'confirmed');
  assert.equal(trade.confirm({ playerId:a, proposal }).status, 'already_confirmed');
  const result = trade.confirm({ playerId:b, proposal });
  assert.equal(result.status, 'granted');
  assert.deepEqual(result.grant, { id:'trade-01', room, rom, proposal, changes:[
    { playerId:a, saveKey:'a-save', saveRevision:3, slot:0, fingerprint:fingerprint('a') },
    { playerId:b, saveKey:'b-save', saveRevision:7, slot:0, fingerprint:fingerprint('c') },
  ]});
  assert.throws(() => { result.grant.changes[0].slot = 2; }, TypeError);
  const replay = trade.confirm({ playerId:b, proposal });
  assert.equal(replay.status, 'already_granted');
  assert.equal(replay.grant, undefined);
});

test('editing one offer revokes both confirmations and stale replays cannot approve the new proposal', () => {
  const { trade, offer, proposal } = proposed();
  trade.confirm({ playerId:a, proposal });
  const version = trade.snapshot().version;
  const { state } = offer(a,1);
  assert.notEqual(state.proposal, proposal);
  assert.deepEqual(state.confirmed, [false,false]);
  assert.equal(trade.offer({ playerId:b, slot:0, version }).status, 'stale');
  assert.equal(trade.confirm({ playerId:b, proposal }).status, 'stale');
  assert.equal(trade.confirm({ playerId:b, proposal:state.proposal }).status, 'confirmed');
  assert.equal(trade.confirm({ playerId:a, proposal:state.proposal }).grant.changes[0].slot, 1);
});

test('a changed save revision or fingerprint invalidates consent and removes the changed offer', () => {
  for (const change of [{ saveRevision:8 }, { fingerprint:fingerprint('d') }, null]) {
    const { trade, known, offer, proposal } = proposed();
    trade.confirm({ playerId:a, proposal });
    const slots = known.get(b);
    if (change) Object.assign(slots.get(0), change);
    else slots.delete(0);
    const invalid = trade.confirm({ playerId:b, proposal });
    assert.equal(invalid.status, 'stale');
    assert.deepEqual(invalid.state.slots, [0,null]);
    assert.deepEqual(invalid.state.confirmed, [false,false]);
    if (!change) assert.equal(offer(b,0).status, 'unavailable');
  }
});

test('an outsider cannot inspect or mutate another pair through action results', () => {
  const { trade, proposal } = proposed();
  assert.deepEqual(trade.confirm({ playerId:'outsider', proposal }), { status:'forbidden' });
  assert.deepEqual(trade.offer({ playerId:'outsider', version:trade.snapshot().version, slot:0 }), { status:'forbidden' });
  assert.deepEqual(trade.cancel({ playerId:'outsider' }), { status:'forbidden' });
  assert.deepEqual(trade.snapshot().confirmed, [false,false]);
});

test('the same authoritative save cannot be granted to both participants', () => {
  const { trade, known, offer } = scenario();
  known.get(b).get(0).saveKey = known.get(a).get(0).saveKey;
  offer(a,0);
  assert.equal(offer(b,0).status, 'unavailable');
  assert.equal(trade.snapshot().proposal, null);
});

test('only an allowed participant can cancel before grant; stop on exact expiration', () => {
  let now = 10;
  const opts = { expiresAt:20, now:() => now };
  const first = proposed(opts);
  first.trade.confirm({ playerId:a, proposal:first.proposal });
  assert.equal(first.trade.cancel({ playerId:b }).status, 'cancelled');
  assert.equal(first.trade.confirm({ playerId:b, proposal:first.proposal }).status, 'cancelled');
  const second = proposed(opts);
  second.trade.confirm({ playerId:a, proposal:second.proposal });
  now = 20;
  assert.equal(second.trade.confirm({ playerId:b, proposal:second.proposal }).status, 'expired');
});

test('the proposal is scoped to operation, room, and ROM even with identical participants and offers', () => {
  const base = proposed().proposal;
  assert.notEqual(proposed({ id:'trade-02' }).proposal, base);
  assert.notEqual(proposed({ room:'d'.repeat(16) }).proposal, base);
  assert.notEqual(proposed({ rom:'e'.repeat(64) }).proposal, base);
});

test('the internal coordinator can recover the same grant after a lost handoff without issuing another grant', () => {
  const { trade, proposal } = proposed();
  assert.equal(trade.granted(), null);
  trade.confirm({ playerId:a, proposal });
  assert.equal(trade.granted(), null);
  const initial = trade.confirm({ playerId:b, proposal });
  assert.equal(initial.status, 'granted');
  assert.equal(trade.confirm({ playerId:b, proposal }).grant, undefined);
  assert.strictEqual(trade.granted(), initial.grant);
  assert.strictEqual(trade.granted(), initial.grant);
  assert.throws(() => { trade.granted().changes[1].saveRevision = 10; }, TypeError);

  const cancelled = proposed();
  cancelled.trade.cancel({ playerId:a });
  assert.equal(cancelled.trade.granted(), null);
});
