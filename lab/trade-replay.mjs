import { buildDuelSave, checksum } from './duel-fixture.mjs';
import assert from 'node:assert/strict';
import { advance, duelState, playSteps } from './duel-replay.mjs';
import { buildCampaignDuelFixture, readCampaignPartySnapshot } from './duel-campaign-party.mjs';

export const tradeCenterBoot = 'W180,W500,*S,W60,*A,W100,*A,W160,*A20,W310,*A15,W160';

export function buildCampaignTradeScratchSaves(campaignSaves) {
  if (!Array.isArray(campaignSaves) || campaignSaves.length !== 2) throw new TypeError('Expected two campaign saves');
  return Array.from(campaignSaves, (save, seat) => {
    const scratch = buildCampaignDuelFixture(seat, save);
    if (readCampaignPartySnapshot(scratch).party.length < 2) {
      throw new Error('The native Trade Center requires two Pokémon on each team');
    }
    return scratch;
  });
}

export function buildTradeSave(seat) {
  const save = buildDuelSave(seat);
  const partyCount = 0x1034;
  const partyStart = 0x1038;
  const mon = Buffer.from(save.subarray(partyStart, partyStart + 100));
  // The fixture builder uses G/A/E/M order and encrypts the boxed fields.
  // Keep the native 100-byte record valid when changing the species of the non-traded teammate.
  const oldSpecies = seat ? 39 : 25;
  const helperSpecies = seat ? 16 : 19;
  mon.writeUInt16LE(mon.readUInt16LE(32) ^ oldSpecies ^ helperSpecies, 32);
  mon.writeUInt16LE((mon.readUInt16LE(0x1c) + helperSpecies - oldSpecies) & 0xffff, 0x1c);
  // Keep the same GAEM order but make helper identity unique and rekey the encrypted payload.
  const oldPID = mon.readUInt32LE(0), newPID = oldPID + 48;
  for (let offset=32; offset<80; offset+=4) {
    mon.writeUInt32LE((mon.readUInt32LE(offset) ^ oldPID ^ newPID) >>> 0,offset);
  }
  mon.writeUInt32LE(newPID,0);
  mon.copy(save, partyStart + 100);
  save[partyCount] = 2;
  save.writeUInt16LE(checksum(save.subarray(0x1000,0x1f80)),0x1ff6);
  return save;
}

export function parties(engine) {
  return duelState(engine).map(seat => seat.party?.party?.map(mon => mon.species));
}

export function openNativeTradeMenu(engine, onLoaded) {
  playSteps(engine,tradeCenterBoot);
  onLoaded?.();
  playSteps(engine,[
    '*U12,*A15,W100,*A,W80,*A,W105,*A,W120,*A,W160', // attendant, Trade Center, original Save prompts
    'W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380,*A,W240,W900,*A25,W600', // native 2-seat link and warp
    '*U36,0L,1R,W100,*U,W150,*A,W180,W420', // take the two chairs
  ].join(','));
}

export function playNativeTrade(engine,{expectedInitial,expectedFinal}) {
  openNativeTradeMenu(engine, () => {
    assert.deepEqual(parties(engine),expectedInitial,'both parties are loaded before the link interaction');
  });
  playSteps(engine,[
    '0A,W80,0D,0A,W90,1A,W80,1D,1A,W90', // both first mons, Summary -> Trade
    '0A,W100,1A,W400', // open native YES/NO, then confirm only BLAIR
  ].join(','));
  assert.deepEqual(parties(engine),expectedInitial,'accepting on only one seat cannot exchange either party');
  const flash = () => [0,1].map(seat=>Buffer.from(engine.exportSave(seat)));
  const prior = flash().map(data=>readCampaignPartySnapshot(data).generation);
  playSteps(engine,'0A,W300,W650,W950,*A,W520,W900,*A,W400'); // ALEX joins consent, animation then native full-save
  assert.deepEqual(parties(engine),expectedFinal,'both native parties exchange the agreed Pokémon');

  // Don't return a menu-entry save. Poll for newer valid FLASH slots on both cartridges.
  for(let poll=0;poll<12;poll++){
    const output=flash();
    try {
      const latest=output.map(data=>readCampaignPartySnapshot(data).generation);
      if(latest.every((generation,seat)=>((generation-prior[seat])|0)>0)) return output;
    } catch { /* A native erase/program cycle can momentarily have no complete candidate. */ }
    advance(engine,120);
  }
  throw new Error('Trade occurred in memory but both native auto-saves did not advance');
}
