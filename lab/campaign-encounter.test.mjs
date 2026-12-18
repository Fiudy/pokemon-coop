import test from 'node:test';
import assert from 'node:assert/strict';
import { createCampaignEncounter, JANICE_ROUTE_3 } from './campaign-encounter.mjs';

const owner = { id: 'owner', access: 'eligible' };
const partner = { id: 'partner', access: 'eligible' };
const helper = { id: 'partner', access: 'cleared' };
const create = (players = [owner, partner]) =>
  createCampaignEncounter({ id: 'battle-1', encounter: JANICE_ROUTE_3, players });
const result = outcome => ({ battleId: 'battle-1', encounterId: JANICE_ROUTE_3.id, outcome });
const claim = (playerId, outcome = 'win') => ({ ...result(outcome), playerId });

test('two independently eligible players earn their own credit only after native win and both confirmations', () => {
  const battle = create();
  assert.equal(battle.confirm(claim(owner.id)), null);
  assert.equal(battle.confirm(claim(partner.id)), null);
  assert.deepEqual(battle.recordNativeResult(result('win')), {
    battleId: 'battle-1', encounterId: 'route3-janice', state: 'won', creditPlayerIds: ['owner', 'partner'],
  });
});

test('a previously cleared partner can help without receiving credit', () => {
  const battle = create([owner, helper]);
  assert.equal(battle.recordNativeResult(result('win')), null);
  assert.equal(battle.confirm(claim(owner.id)), null);
  assert.deepEqual(battle.confirm(claim(helper.id)).creditPlayerIds, ['owner']);
});

test('unavailable players cannot join, a cleared player cannot initiate, and seats must be distinct', () => {
  assert.throws(() => create([owner, { ...partner, access: 'locked' }]), /eligible or cleared/);
  assert.throws(() => create([helper, owner]), /initiator/);
  assert.throws(() => create([owner, owner]), /distinct/);
});

test('duplicates and unrelated confirmations cannot substitute for the second participant', () => {
  const battle = create();
  assert.equal(battle.recordNativeResult(result('win')), null);
  assert.equal(battle.confirm(claim(owner.id)), null);
  assert.equal(battle.confirm(claim(owner.id)), null);
  assert.equal(battle.confirm(claim('outsider')), null);
  assert.equal(battle.confirm({ ...claim(partner.id), battleId: 'old-battle' }), null);
  assert.equal(battle.confirm({ ...claim(partner.id), encounterId: 'wrong' }), null);
  assert.equal(battle.confirm(claim(partner.id)).state, 'won');
  assert.equal(battle.confirm(claim(partner.id)), null);
  assert.equal(battle.recordNativeResult(result('win')), null);
});

test('conflicting outcomes terminate without credit and cannot be retried inside that battle', () => {
  const battle = create();
  assert.equal(battle.confirm(claim(owner.id)), null);
  const terminal = battle.confirm(claim(owner.id, 'loss'));
  assert.equal(terminal.state, 'conflict');
  assert.deepEqual(terminal.creditPlayerIds, []);
  assert.equal(battle.recordNativeResult(result('win')), null);
  assert.equal(battle.confirm(claim(partner.id)), null);
});

test('native win must agree with participant confirmations', () => {
  const battle = create();
  battle.recordNativeResult(result('win'));
  assert.equal(battle.confirm(claim(partner.id, 'loss')).state, 'conflict');
});

for (const outcome of ['loss', 'abort']) {
  test('native ' + outcome + ' ends the encounter without awarding credit', () => {
    const battle = create();
    const terminal = battle.recordNativeResult(result(outcome));
    assert.equal(terminal.state, outcome);
    assert.deepEqual(terminal.creditPlayerIds, []);
    assert.equal(battle.recordNativeResult(result('win')), null);
  });
}
