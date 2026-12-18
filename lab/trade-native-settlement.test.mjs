import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
import { TradeStore } from './trade-transaction.mjs';
import { TradeJobQueue } from './trade-jobs.mjs';
import { createTradeConsent } from './trade-consent.mjs';
import { fingerprintPartyRecord, settleNativeTrade } from './trade-native-settlement.mjs';

const at=0x1038;
function nextBank(target) {
  for(let section=0;section<14;section++){
    const start=section*4096, next=(section+14)*4096;
    target.copy(target,next,start,start+4096);
    target.writeUInt32LE(3,next+4092);
  }
}
function fixture() {
  const inputs=[buildDuelSave(0),buildDuelSave(1)];
  const outputs=inputs.map(source=>Buffer.from(source));
  outputs.forEach((target,index)=>{
    inputs[1-index].copy(target,at,at,at+100);
    target.writeUInt16LE(checksum(target.subarray(0x1000,0x1f80)),0x1ff6);
    nextBank(target);
  });
  const before=inputs.map((bytes,i)=>({key:'seat-'+i,revision:1,bytes}));
  const grant={id:'lab-exact-offer',room:'r1',rom:'pinned',proposal:'e'.repeat(64),
    changes:before.map(({key,revision,bytes},i)=>({playerId:'p'+i,saveKey:key,saveRevision:revision,slot:0,
        fingerprint:fingerprintPartyRecord(bytes.subarray(at,at+100))}))};
  return {before,grant,outputs};
}
function isolated(run) {
  const temp=resolve(tmpdir());
  const dir=mkdtempSync(join(temp,'pokecoop-native-settle-'));
  let store;
  try {
    store=new TradeStore(join(dir,'saves.db'));
    const data=fixture();
    for(const x of data.before)store.put(x.key,null,x.bytes);
    return run(store,data,dir);
  } finally {
    store?.close();
    if(dirname(dir)===temp && basename(dir).startsWith('pokecoop-native-settle-'))rmSync(dir,{recursive:true,force:true});
  }
}
test('persists both verified swapped exports and replays the same receipt only once',()=>isolated((store,data)=>{
  assert.deepEqual(settleNativeTrade(store,data),{revisions:[2,2],replayed:false});
  assert.deepEqual(store.read(data.before.map(x=>x.key)).map(x=>x.bytes),data.outputs);
  assert.deepEqual(settleNativeTrade(store,data),{revisions:[2,2],replayed:true});
}));
test('does not write either save when only one party received a Pokémon',()=>isolated((store,data)=>{
  data.outputs[1]=Buffer.from(data.before[1].bytes);
  nextBank(data.outputs[1]);
  assert.throws(()=>settleNativeTrade(store,data),/did not exchange/);
  assert.deepEqual(store.read(data.before.map(x=>x.key)).map(x=>x.revision),[1,1]);
}));
test('rejects a mismatched accepted fingerprint or seat with no save modifications',()=>isolated((store,data)=>{
  data.grant.changes[0].fingerprint='0'.repeat(64);
  assert.throws(()=>settleNativeTrade(store,data),/accepted offer/);
  assert.deepEqual(store.read(data.before.map(x=>x.key)).map(x=>x.revision),[1,1]);
}));
test('an intervening campaign save refuses the native output for both seats',()=>isolated((store,data)=>{
  const newer=Buffer.from(data.before[0].bytes);
  newer[0x1ffff]^=1;
  store.put(data.before[0].key,1,newer);
  assert.throws(()=>settleNativeTrade(store,data),error=>error.code==='SAVE_CONFLICT');
  const [a,b]=store.read(data.before.map(x=>x.key));
  assert.deepEqual([a.revision,b.revision],[2,1]);
  assert.deepEqual(a.bytes,newer);
}));

test('two independent consent actions authorize one commit against exact stored party records',()=>isolated((store,data)=>{
  const trade = createTradeConsent({ id:'linked-consent',room:'a'.repeat(16),rom:'b'.repeat(64),players:['p0','p1'],
    resolveSelection(playerId,slot) {
      if(slot!==0)return null;
      const key='seat-'+playerId.slice(1);
      const [record]=store.read([key]);
      return record && { saveKey:key, saveRevision:record.revision,
        fingerprint:fingerprintPartyRecord(record.bytes.subarray(at,at+100)) };
    },
  });
  trade.offer({playerId:'p0',version:0,slot:0});
  const {state:{proposal}}=trade.offer({playerId:'p1',version:1,slot:0});
  assert.equal(trade.confirm({playerId:'p0',proposal}).grant,undefined);
  assert.deepEqual(store.read(['seat-0','seat-1']).map(x=>x.revision),[1,1]);
  const {grant}=trade.confirm({playerId:'p1',proposal});
  assert.deepEqual(settleNativeTrade(store,{...data,grant}),{revisions:[2,2],replayed:false});
  assert.deepEqual(store.read(['seat-0','seat-1']).map(x=>x.bytes),data.outputs);
}));

test('rejects an altered move even if the Pokémon and outer save checksums are valid',()=>isolated((store,data)=>{
  const bytes=data.outputs[0];
  const mon=14*4096+at;
  const move=mon+32+12;
  bytes.writeUInt16LE(bytes.readUInt16LE(move)^1,move); // Plain 33 becomes 32; GAEM layout.
  bytes.writeUInt16LE((bytes.readUInt16LE(mon+0x1c)-1)&0xffff,mon+0x1c);
  const section=14*4096+0x1000;
  bytes.writeUInt16LE(checksum(bytes.subarray(section,section+0xf80)),section+0xff6);
  assert.throws(()=>settleNativeTrade(store,data),/unexpected boxed data/);
  assert.deepEqual(store.read(['seat-0','seat-1']).map(x=>x.revision),[1,1]);
}));

test('replacement worker can complete an already committed grant without rerunning the game',()=>isolated((store,data,dir)=>{
  const queue=new TradeJobQueue(join(dir,'jobs.db'));
  const grant={...data.grant,room:'a'.repeat(16),rom:'b'.repeat(64),proposal:'c'.repeat(64)};
  try{
    assert.equal(queue.enqueue(grant).status,'enqueued');
    const first=queue.claim(grant.id,{now:1000,leaseMs:1000});
    assert.equal(first.status,'claimed');
    assert.deepEqual(settleNativeTrade(store,{...data,grant}),{revisions:[2,2],replayed:false});
    // Simulate losing the worker between database commit and job completion.
    const second=queue.claimNext({now:2000,leaseMs:1000});
    assert.equal(second.status,'claimed');
    assert.equal(store.getReceipt(grant.id,'d'.repeat(64)),null);
    const receipt=store.getReceipt(grant.id,second.grant.proposal);
    assert.deepEqual(receipt,{revisions:[2,2],replayed:true});
    assert.equal(queue.complete(grant.id,second.claimToken,receipt,{now:2001}).status,'completed');
    assert.equal(queue.claimNext({now:3001,leaseMs:1000}).status,'empty');
    assert.deepEqual(store.read(['seat-0','seat-1']).map(x=>x.revision),[2,2]);
  }finally{queue.close();}
}));
