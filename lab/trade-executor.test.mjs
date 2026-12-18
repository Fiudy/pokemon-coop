import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { executeNextTrade } from './trade-executor.mjs';
import { TradeJobQueue } from './trade-jobs.mjs';
import { TradeStore } from './trade-transaction.mjs';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
import { fingerprintPartyRecord } from './trade-native-settlement.mjs';

function fixtures() {
  const slot = 0x1038;
  const before = [buildDuelSave(0),buildDuelSave(1)];
  const exports = before.map((bytes,seat) => {
    const next = Buffer.from(bytes);
    before[seat ^ 1].copy(next,slot,slot,slot+100);
    next.writeUInt16LE(checksum(next.subarray(0x1000,0x1f80)),0x1ff6);
    for(let section=0; section<14; section++){
      const at=4096*section, target=4096*(section+14);
      next.copy(next,target,at,at+4096);
      next.writeUInt32LE(3,target+4092);
    }
    return next;
  });
  const keys=['save-a','save-b'];
  const grant = {
    id:'queued-trade',room:'a'.repeat(16),rom:'b'.repeat(64),proposal:'c'.repeat(64),
    changes:keys.map((saveKey,seat) => ({
      playerId:'seat-'+seat,saveKey,saveRevision:1,slot:0,
      fingerprint:fingerprintPartyRecord(before[seat].subarray(slot,slot+100)),
    })),
  };
  return { keys,grant,before,exports };
}
async function isolated(run) {
  const temp=resolve(tmpdir());
  const dir=await mkdtemp(join(temp,'pokecoop-trade-executor-'));
  const dbs = [];
  const queue = () => {
    const db = new TradeJobQueue(join(dir,'queue.db'));
    dbs.push(db);
    return db;
  };
  let store;
  try {
    store=new TradeStore(join(dir,'saves.db'));
    const jobs=queue();
    const data=fixtures();
    for(const [i,key] of data.keys.entries()) store.put(key,null,data.before[i]);
    return await run({ jobs,store,data,queue });
  } finally {
    store?.close();
    for(const db of dbs) db.close();
    assert.equal(dirname(dir),temp);
    assert.match(basename(dir),/^pokecoop-trade-executor-[A-Za-z0-9]+$/);
    // Windows can briefly hold a SQLite WAL directory entry after close.
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

test('uses authorized snapshots to verify and commit exactly two native exports',()=>isolated(async ({ jobs,store,data })=>{
  jobs.enqueue(data.grant);
  let count = 0;
  const runNative = async ({grant,before,signal}) => {
    count++;
    assert.deepEqual(grant,data.grant);
    assert.deepEqual(before.map(x=>x.bytes),data.before);
    assert.equal(signal.aborted,false);
    before[0].bytes.fill(0); // The emulation adapter cannot rewrite retained verification inputs.
    return data.exports;
  };
  const args={jobs,store,runNative,now:()=>100,leaseMs:10000};
  const done=await executeNextTrade(args);
  assert.equal(done.status,'completed');
  assert.deepEqual(done.receipt.revisions,[2,2]);
  assert.deepEqual(store.read(data.keys).map(x=>x.bytes),data.exports);
  assert.equal((await executeNextTrade(args)).status,'empty');
  assert.equal(count,1);
}));

test('reopens a committed operation with its exact receipt after lost queue acknowledgement',()=>isolated(async ({jobs,store,data,queue})=>{
  jobs.enqueue(data.grant);
  let calls = 0;
  const runNative = async () => { calls++; return data.exports; };
  const dropped = {
    claimNext:jobs.claimNext.bind(jobs),
    renew:jobs.renew.bind(jobs),
    fail:jobs.fail.bind(jobs),
    complete(){ throw new Error('simulated lost queue acknowledgement'); },
  };
  assert.equal((await executeNextTrade({jobs:dropped,store,runNative,now:()=>100,leaseMs:10000})).status,'retry');
  assert.deepEqual(store.read(data.keys).map(x=>x.revision),[2,2]);
  jobs.close();
  const recovered=await executeNextTrade({jobs:queue(),store,runNative,now:()=>10200,leaseMs:10000});
  assert.equal(recovered.status,'completed');
  assert.equal(recovered.recovered,true);
  assert.deepEqual(recovered.receipt.revisions,[2,2]);
  assert.equal(calls,1);
}));

test('marks a changed campaign save as terminal without clobbering either participant',()=>isolated(async ({jobs,store,data})=>{
  jobs.enqueue(data.grant);
  const runNative=async()=>{
    store.put(data.keys[0],1,data.before[0]);
    return data.exports;
  };
  const done=await executeNextTrade({jobs,store,runNative,now:()=>100,leaseMs:10000});
  assert.deepEqual({status:done.status,reason:done.reason},{status:'failed',reason:'save_changed'});
  assert.deepEqual(store.read(data.keys).map(x=>[x.bytes,x.revision]),[[data.before[0],2],[data.before[1],1]]);
  assert.equal(jobs.claimNext({now:20200,leaseMs:10000}).status,'empty');
}));

test('invalid native output is terminal, with neither save touched',()=>isolated(async ({jobs,store,data})=>{
  jobs.enqueue(data.grant);
  const wrong = [data.before[0],data.exports[1]];
  const done=await executeNextTrade({jobs,store,runNative:async()=>wrong,now:()=>100,leaseMs:10000});
  assert.deepEqual({status:done.status,reason:done.reason},{status:'failed',reason:'invalid_output'});
  assert.deepEqual(store.read(data.keys).map(x=>x.revision),[1,1]);
}));

test('refuses settlement when the native run outlives the claim and allows a new worker to retry',()=>isolated(async ({jobs,store,data})=>{
  let shown=100;
  jobs.enqueue(data.grant);
  const earlier=await executeNextTrade({jobs,store,runNative:async()=>{shown=10100;return data.exports},now:()=>shown,leaseMs:10000});
  assert.equal(earlier.status,'lease_lost');
  assert.deepEqual(store.read(data.keys).map(x=>x.revision),[1,1]);
  const next=await executeNextTrade({jobs,store,runNative:async()=>data.exports,now:()=>shown,leaseMs:10000});
  assert.equal(next.status,'completed');
  assert.deepEqual(store.read(data.keys).map(x=>x.revision),[2,2]);
}));

test('a recoverable emulator error leaves a retryable lease without writing save or receipt',()=>isolated(async ({jobs,store,data})=>{
  jobs.enqueue(data.grant);
  const runNative=async()=>{throw new Error('emulator temporarily unavailable')};
  assert.equal((await executeNextTrade({jobs,store,runNative,now:()=>100,leaseMs:10000})).status,'retry');
  assert.equal(jobs.claimNext({now:100,leaseMs:10000}).status,'empty');
  assert.deepEqual(store.read(data.keys).map(x=>x.revision),[1,1]);
  assert.equal(store.getReceipt(data.grant.id,data.grant.proposal),null);
}));
