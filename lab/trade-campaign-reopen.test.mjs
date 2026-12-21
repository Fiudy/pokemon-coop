import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildCampaignTradeScratchSaves, buildTradeSave, openNativeTradeMenu, parties, tradeCenterBoot} from './trade-replay.mjs';
import {duelState, playSteps} from './duel-replay.mjs';
import {loadDuelEngine} from './emulator.mjs';
import {checksum} from './duel-fixture.mjs';
import {nativeRom} from '../native-profile.js';
import {readCampaignPartySnapshot} from './duel-campaign-party.mjs';
import {fingerprintPartyRecord} from './trade-native-settlement.mjs';
import {settleObservedCampaignTrade} from './trade-campaign-settlement.mjs';
import {createNativeTradeObserver} from './trade-native-observer.mjs';
import {TradeStore} from './trade-transaction.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {advance} from './duel-replay.mjs';

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;
const position = state => [state.mapGroup,state.mapNum,state.x,state.y,state.elevation];

function savedOnCampaignTile(seat){
  const bytes=buildTradeSave(seat);
  bytes.writeUInt32LE(0x6a00 + seat, 0x0a);
  bytes.writeUInt16LE(checksum(bytes.subarray(0,0xf24)),0xff6);
  const progress=0x1000;
  const x=seat===0?10:9;
  const y=seat===0?5:4;
  bytes.writeInt16LE(x,progress);
  bytes.writeInt16LE(y,progress+2);
  for(const offset of [0x04,0x0c]){
    bytes.writeInt16LE(x,progress+offset+4);
    bytes.writeInt16LE(y,progress+offset+6);
  }
  bytes.writeUInt16LE(checksum(bytes.subarray(progress,progress+0xf80)),progress+0xff6);
  return bytes;
}

async function freshContinue(saves){
  const engine=await loadDuelEngine(assets,rom,{scratchSaves:saves});
  try{
    playSteps(engine,tradeCenterBoot);
    const states=duelState(engine);
    assert.ok(states.every(state=>state.active && !state.fading && !state.inBattle));
    return {tiles:states.map(position),rosters:parties(engine)};
  }finally{engine.close();}
}

test('a real nonzero-slot Cable Club exchange reopens on both original campaign tiles', {
  skip:!assets||!rom,timeout:160000,
},async(t)=>{
  const slots=[1,1];
  const source=[0,1].map(savedOnCampaignTile);
  const backup=source.map(s=>Buffer.from(s));
  const original=await freshContinue(source);
  assert.deepEqual(original.rosters,[[25,19],[39,16]]);
  assert.deepEqual(original.tiles,[[6,6,17,12,3],[6,6,16,11,3]]);
  const before=source.map((bytes,index)=>({key:'disposable-'+index,revision:1,bytes}));
  const grant={id:'reopen-native-trade-qa',room:'e'.repeat(16),rom:nativeRom,proposal:'d'.repeat(64),changes:before.map((row,seat)=>({
    playerId:'disposable-'+seat,
    saveKey:row.key,saveRevision:row.revision,slot:slots[seat],
    fingerprint:fingerprintPartyRecord(readCampaignPartySnapshot(row.bytes).party[slots[seat]]),
  }))};
  const scratchSaves=buildCampaignTradeScratchSaves(source);
  assert.ok(scratchSaves.every((save, seat) => !save.equals(source[seat])));
  const engine=await loadDuelEngine(assets,rom,{scratchSaves});
  let outputs,observation,scratchBefore;
  try{
    // Controller inputs through the stock menus. The right button selects
    // party slot 1; Down then chooses Trade from the row's action menu.
    openNativeTradeMenu(engine);
    const flash=()=>[0,1].map(seat=>Buffer.from(engine.exportSave(seat)));
    scratchBefore = flash();
    const observer=createNativeTradeObserver({engine,rom:nativeRom});
    const playerInputs={setKeys:engine.setKeys,advance(){engine.advance();observation=observer.sample();}};
    playSteps(playerInputs,'0R,W18,0A,W80,0D,0A,W90,1R,W18,1A,W80,1D,1A,W90,0A,W100,1A,W400');
    assert.deepEqual(observation,{phase:'confirming',slots,approvals:[false,true]});
    assert.deepEqual(parties(engine),original.rosters,'one native consent cannot exchange either slot');
    const prior=scratchBefore.map(data=>readCampaignPartySnapshot(data).generation);
    playSteps(playerInputs,'0A,W300,W650,W950,*A,W520,W900,*A,W400');
    assert.deepEqual(observation,{phase:'approved',slots,approvals:[true,true]});
    assert.deepEqual(parties(engine),[[25,16],[39,19]]);
    for(let attempt=0;attempt<12;attempt++){
      const pair=flash();
      try {
        if(pair.every((bytes,seat)=>((readCampaignPartySnapshot(bytes).generation-prior[seat])|0)>0)){
          outputs=pair;
          break;
        }
      } catch { /* Wait for both complete FLASH generations. */ }
      advance(engine,120);
    }
    assert.ok(outputs,'both native saves advanced');
  }finally{engine.close();}
  const directory=mkdtempSync(join(tmpdir(),'pokecoop-native-reopen-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const path=join(directory,'campaign.sqlite');
  const store=new TradeStore(path);
  try{
    for(const row of before)assert.equal(store.put(row.key,null,row.bytes),row.revision);
    assert.deepEqual(settleObservedCampaignTrade(store,{grant,before,outputs,observation,scratchBefore}),{revisions:[2,2],replayed:false});
  }finally{store.close();}
  const reopened=new TradeStore(path);
  let merged;
  try{
    assert.deepEqual(reopened.getReceipt(grant.id,grant.proposal),{revisions:[2,2],replayed:true});
    merged=reopened.read(before.map(row=>row.key)).map(row=>row.bytes);
  }finally{reopened.close();}
  assert.deepEqual(source,backup,'neither accepted campaign input is written');
  assert.deepEqual(merged.map(bytes => readCampaignPartySnapshot(bytes).trainer),[0x6a00,0x6a01]);
  const restored=await freshContinue(merged);
  assert.deepEqual(restored.tiles,original.tiles,'loading the merged menu saves never warps either campaign into the Cable Club');
  console.info('Campanhas sintéticas restauradas (mapa, casa, elevação):',restored.tiles);
  assert.deepEqual(restored.rosters,[[25,16],[39,19]],'only both selected nonzero slots change');
});
