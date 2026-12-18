import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
import { copyCampaignParty, buildCampaignDuelFixture } from './duel-campaign-party.mjs';

function rotatedSlot(save, fixture, counter, rotation) {
  for (let section=0; section<14; section++) {
    const at = ((counter % 2) * 14 + (section + rotation) % 14) * 4096;
    fixture.copy(save, at, section * 4096, (section + 1) * 4096);
    save.writeUInt32LE(counter, at + 4092);
  }
}
const rawMon=(save)=>save.subarray(0x1038, 0x109c);

test('copies the party from the newest valid rotated save without aliasing its bytes',()=>{
  const old=buildDuelSave(0), latest=buildDuelSave(1);
  const flash=Buffer.from(old);
  rotatedSlot(flash,latest,3,7);
  const before=Buffer.from(flash);
  const party=copyCampaignParty(flash);
  assert.equal(party.length,1);
  assert.deepEqual(party[0],rawMon(latest));
  party[0].fill(0);
  assert.deepEqual(flash,before);
});
test('ignores a newer corrupt or mixed-generation slot, including counter rollover',()=>{
  const slot0=buildDuelSave(0), slot1=buildDuelSave(1);
  const flash=Buffer.from(slot0);
  rotatedSlot(flash,slot0,0,0);
  rotatedSlot(flash,slot1,0xffffffff,5);
  assert.deepEqual(copyCampaignParty(flash)[0],rawMon(slot0),'0 is newer than FFFFFFFF');
  flash[0x38]^=1;
  assert.deepEqual(copyCampaignParty(flash)[0],rawMon(slot1),'corrupt slot falls back');
  flash.writeUInt32LE(11,19*4096+4092);
  assert.throws(()=>copyCampaignParty(flash),/valid FireRed save/);
});
test('rejects malformed party data even with a valid flash checksum',()=>{
  const flash=buildDuelSave(0);
  flash[0x1034]=7;
  flash.writeUInt16LE(checksum(flash.subarray(0x1000,0x1f80)),0x1ff6);
  assert.throws(()=>copyCampaignParty(flash),/party count/);
  flash[0x1034]=1;
  flash[0x1058]^=0x80;
  flash.writeUInt16LE(checksum(flash.subarray(0x1000,0x1f80)),0x1ff6);
  assert.throws(()=>copyCampaignParty(flash),/Pokémon checksum/);
});
test('writes only the copied party and its checksum to a disposable arena fixture',()=>{
  const campaign=buildDuelSave(1), baseline=buildDuelSave(0), before=Buffer.from(campaign);
  const duel=buildCampaignDuelFixture(0,campaign);
  assert.deepEqual(campaign,before);
  assert.deepEqual(copyCampaignParty(duel)[0],rawMon(campaign));
  const stripped=Buffer.from(duel);
  baseline.copy(stripped,0x1034,0x1034,0x1038+600);
  baseline.copy(stripped,0x1ff6,0x1ff6,0x1ff8);
  assert.deepEqual(stripped,baseline,'does not copy progress, bag, money, or campaign identity');
});
