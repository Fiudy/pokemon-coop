import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadDuelEngine } from './emulator.mjs';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
import { buildCampaignDuelFixture } from './duel-campaign-party.mjs';
import { advance, duelState, playSteps, prepareDuel } from './duel-replay.mjs';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;
test('FireRed native 1v1 links, takes separate input, damages the opposing team and returns after battle', { skip: !assets || !rom, timeout: 120000 }, async () => {
  const sha = async () => createHash('sha256').update(await readFile(rom)).digest('hex');
  const original = await sha();
  const campaign = [buildDuelSave(0), buildDuelSave(1)];
  // Use a distinctive species, not the current HP: the Cable Club heals the party on entry.
  const mon = campaign[1].subarray(0x1038, 0x109c);
  mon.writeUInt16LE(mon.readUInt16LE(32) ^ 39 ^ 133, 32); // Growth slot, synthetic G/A/E/M record.
  mon.writeUInt16LE((mon.readUInt16LE(0x1c) + 133 - 39) & 0xffff, 0x1c);
  campaign[1].writeUInt16LE(checksum(campaign[1].subarray(0x1000, 0x1f80)), 0x1ff6);
  const unmoved = campaign.map(copy=>Buffer.from(copy));
  const scratchSaves = campaign.map((save,seat)=>buildCampaignDuelFixture(seat, save));
  const engine = await loadDuelEngine(assets, rom, {scratchSaves});
  try {
    const start = prepareDuel(engine);
    assert.deepEqual(start.map(p => p.party.party.map(m => [m.species, m.hp])), [[[25,18]],[[133,18]]]);
    const menu = seat => createHash('sha256').update(engine.video(seat).subarray(120 * 240 * 4)).digest('hex');
    const waiting = [0,1].map(menu);
    playSteps(engine, '0A12,W90');
    assert.notEqual(menu(0), waiting[0], 'P1 opened FIGHT');
    assert.equal(menu(1), waiting[1], 'P2 menu was not controlled by P1');
    playSteps(engine, '1A12,W850,*A15');
    let opposingDamage = false;
    let returned = false;
    let firstHit;
    for (let tick=0;tick<110;tick++) {
      advance(engine, 30);
      const state = duelState(engine);
      if (state[1].inBattle && (state[1].party?.party?.[0]?.hp ?? 18) < 18) {
        opposingDamage = true;
        firstHit ??= state.map(player => player.party?.party?.[0]?.hp);
      }
      if (opposingDamage && state.every(p => p.fieldCallback && !p.inBattle)) { returned=true; break; }
      if (tick % 2 === 1) playSteps(engine, '*A');
    }
    console.log('First HP change:', firstHit, '| both returned:', returned);
    assert.ok(opposingDamage, 'P2 lost HP in the native game');
    assert.ok(returned, 'Both emulators returned to the overworld after the battle');
    assert.equal(await sha(), original, 'The ROM file was not modified');
    assert.deepEqual(campaign, unmoved, 'Input campaign saves stayed byte-for-byte identical');
  } finally { engine.close(); }
});
