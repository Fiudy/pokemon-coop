
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checksum } from './duel-fixture.mjs';
import { nativeRom } from '../native-profile.js';
import { buildTradeSave } from './trade-replay.mjs';
import { TradeStore } from './trade-transaction.mjs';
import { fingerprintPartyRecord } from './trade-native-settlement.mjs';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { settleObservedCampaignTrade } from './trade-campaign-settlement.mjs';

const shaSlot=(bytes,slot)=>fingerprintPartyRecord(readCampaignPartySnapshot(bytes).party[slot]);
const at=(section,bank=0)=>(14*bank+section)*4096;
const writeChecksum=(bytes,offset)=>bytes.writeUInt16LE(checksum(bytes.subarray(offset,offset+0xf80)),offset+0xff6);
function setX(bytes,x) {bytes.writeInt16LE(x,at(1));writeChecksum(bytes,at(1));}
function fixture({alterFirst=false}={}){
  const originals=[buildTradeSave(0),buildTradeSave(1)];
  setX(originals[0],10);setX(originals[1],20);
  const before=originals.map((bytes,i)=>({key:'campaign-'+i,revision:1,bytes:Buffer.from(bytes)}));
  if(alterFirst)setX(before[0].bytes,11);
  const slots=[0,1];
  const outputs=before.map(({bytes},seat)=>{
    const exported=Buffer.from(bytes);
    for(let section=0;section<14;section++){
      bytes.copy(exported,at(section,1),at(section),at(section+1));
      exported.writeUInt32LE(3,at(section,1)+0xffc);
    }
    const partner=readCampaignPartySnapshot(before[seat^1].bytes).party[slots[seat^1]];
    partner.copy(exported,at(1,1)+0x38+slots[seat]*100);
    exported.writeInt16LE(95+seat,at(1,1)); // Worker-specific position must never become authoritative.
    writeChecksum(exported,at(1,1));
    return exported;
  });
  const grant={id:'trade-01',room:'a'.repeat(16),rom:nativeRom,proposal:'b'.repeat(64),changes:before.map(({key,revision,bytes},seat)=>({
    playerId:'seat-'+seat,saveKey:key,saveRevision:revision,slot:slots[seat],fingerprint:shaSlot(bytes,slots[seat]),
  }))};
  return {originals,args:{grant,before,outputs,observation:{phase:'approved',slots,approvals:[true,true]}}};
}
function setup(t,{afterFirstWrite,alterFirst}={}){
  const {originals,args}=fixture({alterFirst});
  const directory=mkdtempSync(join(tmpdir(),'observed-campaign-'));
  const path=join(directory,'saves.db');
  let store=new TradeStore(path,{afterFirstWrite});
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const keys=args.grant.changes.map(change=>change.saveKey);
  keys.forEach((key,seat)=>store.put(key,null,originals[seat]));
  return {args,originals,keys,get store(){return store;},reopen(){store.close();return store=new TradeStore(path);}};
}
const getX=bytes=>bytes.readInt16LE(at(2,1)); // Physical rotation moves logical section 1 one sector forward.

test('selective SQLite settlement exchanges exact asymmetric slots, keeps two positions, and recovers receipt after restart',t=>{
  const context=setup(t);
  const {args,originals,keys}=context;
  assert.deepEqual(settleObservedCampaignTrade(context.store,args),{revisions:[2,2],replayed:false});
  const reopen=context.reopen();
  const rows=reopen.read(keys);
  assert.deepEqual(rows.map(row=>getX(row.bytes)),[10,20]);
  assert.deepEqual(rows.map(({bytes},seat)=>shaSlot(bytes,seat)),[shaSlot(originals[1],1),shaSlot(originals[0],0)]);
  assert.deepEqual(rows.map(({bytes},seat)=>shaSlot(bytes,seat^1)),[shaSlot(originals[0],1),shaSlot(originals[1],0)]);
  assert.deepEqual(reopen.getReceipt(args.grant.id,args.grant.proposal),{revisions:[2,2],replayed:true});
  assert.deepEqual(settleObservedCampaignTrade(reopen,args),{revisions:[2,2],replayed:true});
  assert.equal(reopen.getReceipt(args.grant.id,'c'.repeat(64)),null);
  const poisonedReplay=fixture({alterFirst:true}).args;
  assert.throws(()=>settleObservedCampaignTrade(reopen,poisonedReplay),{code:'TRADE_ID_CONFLICT'});
  assert.deepEqual(reopen.read(keys),rows);
});

test('declined, one affirmative, reordered slots and incomplete native exports do not issue any receipt or write',t=>{
  const context=setup(t);
  const {args,keys,store}=context;
  const original=store.read(keys);
  for(const observation of [
    {...args.observation,phase:'declined'},
    {...args.observation,approvals:[true,false]},
    {...args.observation,slots:[1,0]},
  ]) assert.throws(()=>settleObservedCampaignTrade(store,{...args,observation}),/native approval/);
  assert.throws(()=>settleObservedCampaignTrade(store,{...args,outputs:[args.outputs[0],original[1].bytes]}),/did not advance/);
  assert.equal(store.getReceipt(args.grant.id,args.grant.proposal),null);
  assert.deepEqual(store.read(keys),original);
});

test('same revision and fingerprint but different frozen campaign bytes cannot overwrite a position',t=>{
  const {args,keys,store}=setup(t,{alterFirst:true});
  const original=store.read(keys);
  assert.throws(()=>settleObservedCampaignTrade(store,args),{code:'SAVE_CONFLICT'});
  assert.deepEqual(store.read(keys),original);
  assert.equal(store.getReceipt(args.grant.id,args.grant.proposal),null);
});

test('second player revision changed: no first-player write and no receipt',t=>{
  const {args,keys,store,originals}=setup(t);
  store.put(keys[1],1,originals[1]);
  const newer=store.read(keys);
  assert.throws(()=>settleObservedCampaignTrade(store,args),{code:'SAVE_CONFLICT'});
  assert.deepEqual(store.read(keys),newer);
  assert.equal(store.getReceipt(args.grant.id,args.grant.proposal),null);
});

test('failure between save writes leaves both original snapshots and no receipt across restart',t=>{
  const context=setup(t,{afterFirstWrite(){throw Error('simulated I/O failure');}});
  const {args,keys}=context;
  const original=context.store.read(keys);
  assert.throws(()=>settleObservedCampaignTrade(context.store,args),/simulated I\/O failure/);
  const reopened=context.reopen();
  assert.deepEqual(reopened.read(keys),original);
  assert.equal(reopened.getReceipt(args.grant.id,args.grant.proposal),null);
});
