import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nativeRom} from '../native-profile.js';
import {readCampaignPartySnapshot} from './duel-campaign-party.mjs';
import {createNativeTradeObserver} from './trade-native-observer.mjs';
import {fingerprintPartyRecord,previewTradeRecord} from './trade-native-settlement.mjs';
import {settleObservedCampaignTrade} from './trade-campaign-settlement.mjs';
import {TradeStore} from './trade-transaction.mjs';
import {buildTradeSave,parties,tradeCenterBoot} from './trade-replay.mjs';
import {advance,duelState,playSteps} from './duel-replay.mjs';
import {loadDuelEngine} from './emulator.mjs';
import {makeTradeReconnectionFixture} from './trade-reconnection-fixture.mjs';

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;
// Opt in using a fresh local QA-only SRAM exported after a real Zubat capture.
// Do not commit, log raw bytes, or provide actual players' exports.
const capturedFile=process.env.POKECOOP_WILD_CAPTURE_FIXTURE;
const slot=1;
const position=state=>[state.mapGroup,state.mapNum,state.x,state.y,state.elevation];
const selected=(bytes)=>fingerprintPartyRecord(readCampaignPartySnapshot(bytes).party[slot]);
const rosters=saves=>saves.map(bytes=>readCampaignPartySnapshot(bytes).party.map(mon=>previewTradeRecord(mon).species));

async function continueFresh(saves){
  const engine=await loadDuelEngine(assets,rom,{scratchSaves:saves});
  try{
    playSteps(engine,tradeCenterBoot);
    const states=duelState(engine);
    assert.ok(states.every(state=>state.active&&!state.fading&&!state.inBattle));
    return {positions:states.map(position),teams:parties(engine)};
  }finally{engine.close();}
}

async function beginCableClub(linkSaves){
  const engine=await loadDuelEngine(assets,rom,{scratchSaves:linkSaves});
  const inputs=rosters(linkSaves);
  try{
    playSteps(engine,tradeCenterBoot);
    assert.deepEqual(parties(engine),inputs);
    playSteps(engine,[
      '*U12,*A15,W100,*A,W80,*A,W105,*A,W120,*A,W160',
      'W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380,*A,W240,W900,*A25,W600',
      '*U36,0L,1R,W100,*U,W150,*A,W180,W420',
    ].join(','));
    const observer=createNativeTradeObserver({engine,rom:nativeRom});
    let observation;
    const controller={setKeys:engine.setKeys,advance(){engine.advance();observation=observer.sample();}};
    playSteps(controller,'0R,W18,0A,W80,0D,0A,W90,1R,W18,1A,W80,1D,1A,W90,0A,W100');
    assert.deepEqual(observation,{phase:'confirming',slots:[slot,slot],approvals:[false,false]});
    return {engine,controller,report:()=>observation,exportFlash:()=>[0,1].map(seat=>Buffer.from(engine.exportSave(seat)))};
  }catch(error){engine.close();throw error;}
}

test('real capture survives native refusal and reconnect before exact two-save trade', {
  skip:!assets||!rom||!capturedFile,timeout:220000,
},async(t)=>{
  const captured=readFileSync(capturedFile);
  const expected=rosters([captured])[0];
  assert.deepEqual(expected,[8,41,46],'expected disposable capture fixture');
  const original=[buildTradeSave(0),captured];
  const originals=original.map(bytes=>Buffer.from(bytes));
  const beforeNative=await continueFresh(original);
  assert.deepEqual(beforeNative.teams,rosters(original));
  assert.notDeepEqual(beforeNative.positions[0],beforeNative.positions[1]);

  // The lab arena starts near the Cable Club. Only its scratch copies get
  // alternate positions; authoritative position, bag, progression and team
  // originate from the complete campaign images, including the real capture.
  const linkSaves=original.map((bytes,seat)=>makeTradeReconnectionFixture(seat,bytes));
  const dir=mkdtempSync(join(tmpdir(),'pokecoop-capture-reconnect-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'campaign.db');
  const keys=['qa-native-trainer-a','qa-native-trainer-b'];
  const boot=new TradeStore(path);
  try{original.forEach((bytes,seat)=>boot.put(keys[seat],null,bytes));}finally{boot.close();}
  const store=new TradeStore(path);
  const before=store.read(keys);
  const grant={id:'wild-capture-reconnect',room:'f'.repeat(16),rom:nativeRom,proposal:'c'.repeat(64),
    changes:before.map(({key,revision,bytes},seat)=>({
      playerId:keys[seat],saveKey:key,saveRevision:revision,slot,fingerprint:selected(bytes),
    }))};
  const cancelledGrant={...grant,id:'wild-capture-cancel',proposal:'d'.repeat(64)};
  try{
    const first=await beginCableClub(linkSaves);
    try{
      const pre=first.exportFlash();
      playSteps(first.controller,'0A,W400');
      assert.deepEqual(first.report().approvals,[true,false]);
      playSteps(first.controller,'1B,W400,*A,W500');
      const report=first.report();
      assert.equal(report.phase,'declined');
      assert.deepEqual(parties(first.engine),beforeNative.teams);
      assert.deepEqual(first.exportFlash(),pre,'NO must not change the current cartridge save bytes');
      assert.throws(()=>settleObservedCampaignTrade(store,{grant:cancelledGrant,before,outputs:first.exportFlash(),observation:report}),/native approval/);
      assert.equal(store.getReceipt(cancelledGrant.id,cancelledGrant.proposal),null);
      assert.deepEqual(store.read(keys),before);
    }finally{first.engine.close();}

    const reconnect=await beginCableClub(linkSaves);
    try{
      const initial=rosters(linkSaves);
      const traded=[[initial[0][0],initial[1][slot]],[initial[1][0],initial[0][slot],initial[1][2]]];
      const generations=reconnect.exportFlash().map(bytes=>readCampaignPartySnapshot(bytes).generation);
      playSteps(reconnect.controller,'1A,W220,1A,W180');
      assert.deepEqual(reconnect.report().approvals,[false,true],'repeat YES from one player is not dual consent');
      assert.deepEqual(parties(reconnect.engine),initial);
      playSteps(reconnect.controller,'0A,W300,W650,W950,*A,W520,W900,*A,W400');
      const observation=reconnect.report();
      assert.deepEqual(observation,{phase:'approved',slots:[slot,slot],approvals:[true,true]});
      assert.deepEqual(parties(reconnect.engine),traded);
      let outputs;
      for(let step=0;step<12&&!outputs;step++){
        const pair=reconnect.exportFlash();
        try{
          if(pair.every((bytes,seat)=>((readCampaignPartySnapshot(bytes).generation-generations[seat])|0)>0))outputs=pair;
        }catch{/* Native FLASH programming may still be in progress. */}
        if(!outputs)advance(reconnect.engine,120);
      }
      assert.ok(outputs,'both native post-trade saves must advance');
      const args={grant,before,outputs,observation};
      assert.deepEqual(settleObservedCampaignTrade(store,args),{revisions:[2,2],replayed:false});
      assert.deepEqual(settleObservedCampaignTrade(store,args),{revisions:[2,2],replayed:true});
    }finally{reconnect.engine.close();}
  }finally{store.close();}
  const reopened=new TradeStore(path);
  let durable;
  try{
    assert.deepEqual(reopened.getReceipt(grant.id,grant.proposal),{revisions:[2,2],replayed:true});
    assert.equal(reopened.getReceipt(cancelledGrant.id,cancelledGrant.proposal),null);
    durable=reopened.read(keys).map(row=>row.bytes);
  }finally{reopened.close();}
  assert.deepEqual(original,originals);
  const restored=await continueFresh(durable);
  assert.deepEqual(restored.positions,beforeNative.positions);
  assert.deepEqual(restored.teams,[[25,41],[8,19,46]]);
  const ids=rosters(durable).flat().sort((a,b)=>a-b);
  assert.deepEqual(ids,beforeNative.teams.flat().sort((a,b)=>a-b),'all five Pokémon are conserved');
  console.info('Native Continue restored both original tiles after captured Zubat trade:',restored.positions);
});
