import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { TradeJobQueue } from './trade-jobs.mjs';

function authorized() {
  return {
    id:'job-1', room:'a'.repeat(16), rom:'b'.repeat(64), proposal:'c'.repeat(64),
    changes:[
      { playerId:'A', saveKey:'a-save', saveRevision:2, slot:0, fingerprint:'d'.repeat(64) },
      { playerId:'B', saveKey:'b-save', saveRevision:4, slot:1, fingerprint:'e'.repeat(64) },
    ],
  };
}
const options = { now:100, leaseMs:30 };

function inDb(run) {
  const temp = resolve(tmpdir());
  const dir = mkdtempSync(join(temp, 'pokecoop-trade-jobs-'));
  const queues = [];
  const dbPath = join(dir,'queue.sqlite');
  const open = () => {
    const queue = new TradeJobQueue(dbPath);
    queues.push(queue);
    return queue;
  };
  try { run({ open, dbPath }); }
  finally {
    queues.forEach(queue => queue.close());
    assert.equal(dirname(dir),temp);
    assert.match(basename(dir),/^pokecoop-trade-jobs-[A-Za-z0-9]+$/);
    rmSync(dir,{recursive:true,force:true});
  }
}

test('enqueue replays an identical grant across reopen, but rejects a changed payload for the same operation', () => inDb(({ open }) => {
  const first = open();
  const grant = authorized();
  assert.equal(first.enqueue(grant).status,'enqueued');
  first.close();
  const second = open();
  assert.equal(second.enqueue(grant).status,'replayed');
  assert.equal(second.enqueue({ ...grant, proposal:'f'.repeat(64) }).status,'conflict');
  const claimed = second.claim(grant.id, options);
  assert.equal(claimed.status,'claimed');
  assert.deepEqual(claimed.grant,grant);
  assert.equal(Object.isFrozen(claimed.grant.changes[0]),true);
}));

test('only one active worker claim exists; an expired claim cannot write a job receipt', () => inDb(({ open }) => {
  const grant = authorized();
  const first = open(), second = open();
  first.enqueue(grant);
  const a = first.claim(grant.id, options);
  assert.match(a.claimToken,/^[a-f0-9]{48}$/);
  assert.equal(a.leaseUntil,130);
  assert.deepEqual(second.claim(grant.id,{now:129,leaseMs:30}), {status:'busy',leaseUntil:130});
  assert.equal(first.complete(grant.id,a.claimToken,{revisions:[3,5]},{now:130}).status,'lease_lost');
  const b = second.claim(grant.id,{now:130,leaseMs:30});
  assert.equal(b.status,'claimed');
  assert.notEqual(b.claimToken,a.claimToken);
  assert.equal(first.complete(grant.id,a.claimToken,{revisions:[3,5]},{now:131}).status,'lease_lost');
  assert.equal(second.complete(grant.id,b.claimToken,{revisions:[3,5]},{now:131}).status,'completed');
}));

test('a completed job returns its canonical result, and an identical completion retries safely', () => inDb(({ open }) => {
  const grant = authorized();
  const first = open();
  first.enqueue(grant);
  const a = first.claim(grant.id,options);
  const receipt = {revisions:[3,5]};
  assert.equal(first.complete(grant.id,a.claimToken,receipt,{now:101}).status,'completed');
  first.close();
  const second = open();
  assert.deepEqual(second.claim(grant.id,{now:200,leaseMs:30}),{status:'completed',receipt});
  assert.deepEqual(second.complete(grant.id,a.claimToken,{...receipt,replayed:true},{now:201}),{status:'replayed',receipt});
  assert.equal(second.complete(grant.id,'b'.repeat(48),receipt,{now:201}).status,'lease_lost');
  assert.equal(second.complete(grant.id,a.claimToken,{revisions:[3,6]},{now:201}).status,'conflict');
}));

test('job fields are validated before storing and may not contain a save payload', () => inDb(({ open }) => {
  const queue = open();
  const grant = authorized();
  assert.throws(() => queue.enqueue({...grant, bytes:Buffer.from('secret') }), /Invalid trade grant/);
  assert.throws(() => queue.enqueue({...grant, changes:[grant.changes[0], {...grant.changes[1],saveKey:grant.changes[0].saveKey}]}), /distinct/);
  assert.throws(() => queue.enqueue({...grant, changes:[grant.changes[0], {...grant.changes[1],slot:6}]}), /Invalid trade grant/);
  assert.throws(() => queue.enqueue({...grant, changes:[grant.changes[0], {...grant.changes[1],saveKey:'\ud800'}]}), /Invalid trade grant/);
  assert.throws(() => queue.enqueue({...grant, changes:[grant.changes[0], {...grant.changes[1],fingerprint:'not-a-hash'}]}), /Invalid trade grant/);
  assert.equal(queue.claim(grant.id,options).status,'missing');
  assert.throws(() => queue.claim(grant.id,{now:100,leaseMs:0}), /Invalid trade lease/);
  assert.equal(queue.complete(grant.id,'c'.repeat(48),{revisions:[3,5]},{now:101}).status,'missing');
}));

test('a real subprocess may die after claim or completion without losing the authorized job', () => inDb(({ open,dbPath }) => {
  const url = new URL('./trade-jobs.mjs',import.meta.url).href;
  const script = `
    import { TradeJobQueue } from ${JSON.stringify(url)};
    const db = new TradeJobQueue(process.argv[1]);
    const grant = JSON.parse(process.argv[2]);
    const mode = process.argv[3];
    const stamp = mode === 'claim' ? 100 : 131;
    if (mode === 'claim' && db.enqueue(grant).status !== 'enqueued') process.exit(1);
    const got = db.claim(grant.id,{now:stamp,leaseMs:30});
    if (got.status !== 'claimed') process.exit(2);
    if (mode === 'complete' && db.complete(grant.id,got.claimToken,{revisions:[3,5]},{now:stamp+1}).status !== 'completed') process.exit(3);
    process.exit(77);
  `;
  const grant = authorized();
  const run = mode => spawnSync(process.execPath,['--input-type=module','-e',script,dbPath,JSON.stringify(grant),mode],{encoding:'utf8',timeout:8000});
  const claimed = run('claim');
  assert.equal(claimed.status,77,claimed.stderr);
  const queue = open();
  assert.equal(queue.claim(grant.id,{now:129,leaseMs:30}).status,'busy');
  const completed = run('complete');
  assert.equal(completed.status,77,completed.stderr);
  assert.deepEqual(queue.claim(grant.id,{now:200,leaseMs:30}),{status:'completed',receipt:{revisions:[3,5]}});
}));

test('a restarted worker can find pending or expired jobs without keeping process-local IDs', () => inDb(({ open }) => {
  const first = open();
  const older = authorized();
  const newer = {...authorized(),id:'job-2'};
  first.enqueue(older);
  first.enqueue(newer);
  first.claim(older.id,options);
  first.close();
  const worker = open();
  assert.equal(worker.claimNext({now:129,leaseMs:30}).grant.id,newer.id);
  assert.deepEqual(worker.claimNext({now:129,leaseMs:30}),{status:'empty'});
  assert.equal(worker.claimNext({now:130,leaseMs:30}).grant.id,older.id);
}));

test('only the current worker can renew a live lease, and renewal never shortens it', () => inDb(({ open }) => {
  const owner = open(), other = open();
  const grant = authorized();
  owner.enqueue(grant);
  const {claimToken} = owner.claim(grant.id,options);
  const unknown = claimToken === 'a'.repeat(48) ? 'b'.repeat(48) : 'a'.repeat(48);
  assert.deepEqual(other.renew(grant.id,unknown,{now:110,leaseMs:50}),{status:'lease_lost'});
  assert.deepEqual(owner.renew(grant.id,claimToken,{now:110,leaseMs:1}),{status:'renewed',leaseUntil:130});
  assert.deepEqual(owner.renew(grant.id,claimToken,{now:115,leaseMs:50}),{status:'renewed',leaseUntil:165});
  assert.deepEqual(other.claim(grant.id,{now:150,leaseMs:30}),{status:'busy',leaseUntil:165});
  assert.deepEqual(owner.renew(grant.id,claimToken,{now:165,leaseMs:50}),{status:'lease_lost'});
  assert.deepEqual(owner.renew('missing',claimToken,{now:165,leaseMs:50}),{status:'missing'});
}));

test('terminal failure is durable, skips future workers, and cannot overwrite success', () => inDb(({ open }) => {
  const owner = open();
  const grant = authorized();
  owner.enqueue(grant);
  const {claimToken} = owner.claim(grant.id,options);
  const unknown = claimToken === 'a'.repeat(48) ? 'b'.repeat(48) : 'a'.repeat(48);
  assert.throws(()=>owner.fail(grant.id,claimToken,'unexpected',{now:101}), /Invalid job failure/);
  assert.deepEqual(owner.fail(grant.id,unknown,'save_changed',{now:101}),{status:'lease_lost'});
  assert.deepEqual(owner.fail('missing',claimToken,'save_changed',{now:101}),{status:'missing'});
  assert.deepEqual(owner.fail(grant.id,claimToken,'save_changed',{now:101}),{status:'failed',reason:'save_changed'});
  assert.deepEqual(owner.complete(grant.id,claimToken,{revisions:[3,5]},{now:102}),{status:'lease_lost'});
  owner.close();
  const fresh = open();
  assert.deepEqual(fresh.claim(grant.id,{now:150,leaseMs:30}),{status:'failed',reason:'save_changed'});
  assert.deepEqual(fresh.claimNext({now:150,leaseMs:30}),{status:'empty'});
  const later = {...authorized(), id:'job-2'};
  fresh.enqueue(later);
  const next = fresh.claimNext({now:150,leaseMs:30});
  assert.equal(next.grant.id,later.id);
  assert.deepEqual(fresh.fail(later.id,next.claimToken,'invalid_output',{now:180}),{status:'lease_lost'});
  const reclaimed = fresh.claim(later.id,{now:180,leaseMs:30});
  assert.equal(fresh.complete(later.id,reclaimed.claimToken,{revisions:[3,5]},{now:181}).status,'completed');
  assert.deepEqual(fresh.fail(later.id,reclaimed.claimToken,'invalid_output',{now:182}),{status:'lease_lost'});
}));

test('trusted lookup reports state and grant but never returns the worker token', () => inDb(({ open }) => {
  const queue = open();
  const grant = authorized();
  assert.deepEqual(queue.get(grant.id,{now:100}),{status:'missing'});
  queue.enqueue(grant);
  assert.deepEqual(queue.get(grant.id,{now:100}),{status:'queued',grant});
  const a = queue.claim(grant.id,options);
  const live = queue.get(grant.id,{now:129});
  assert.deepEqual(live,{status:'claimed',grant,leaseUntil:130});
  assert.equal(Object.isFrozen(live.grant.changes[0]),true);
  assert.deepEqual(queue.get(grant.id,{now:130}),{status:'queued',grant});
  assert.deepEqual(queue.fail(grant.id,a.claimToken,'invalid_input',{now:129}),{status:'failed',reason:'invalid_input'});
  assert.deepEqual(queue.get(grant.id,{now:130}),{status:'failed',grant,reason:'invalid_input'});
  const later = {...authorized(), id:'job-2'};
  queue.enqueue(later);
  const b = queue.claim(later.id,options);
  const receipt = {revisions:[3,5]};
  queue.complete(later.id,b.claimToken,receipt,{now:101});
  assert.deepEqual(queue.get(later.id,{now:102}),{status:'completed',grant:later,receipt});
}));

test('opening a pre-failure schema preserves completed and pending jobs during migration', () => inDb(({ open,dbPath }) => {
  const previous = new DatabaseSync(dbPath);
  const grant = authorized();
  const pending = {...authorized(),id:'job-2'};
  const receipt = {revisions:[3,5]};
  try {
    previous.exec(`
      CREATE TABLE pokecoop_trade_jobs (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        grant_json TEXT NOT NULL,
        claim_token TEXT,
        lease_until INTEGER,
        receipt_json TEXT,
        CHECK ((claim_token IS NULL) = (lease_until IS NULL))
      ) STRICT;
    `);
    const insert = previous.prepare('INSERT INTO pokecoop_trade_jobs(id,grant_json,receipt_json) VALUES (?,?,?)');
    insert.run(grant.id,JSON.stringify(grant),JSON.stringify(receipt));
    insert.run(pending.id,JSON.stringify(pending),null);
  } finally { previous.close(); }
  const queue = open();
  assert.deepEqual(queue.get(grant.id,options),{status:'completed',grant,receipt});
  const claimed = queue.claimNext(options);
  assert.equal(claimed.grant.id,pending.id);
  assert.deepEqual(queue.fail(pending.id,claimed.claimToken,'operation_conflict',{now:101}),
    {status:'failed',reason:'operation_conflict'});
  queue.close();
  assert.deepEqual(open().claim(pending.id,options),{status:'failed',reason:'operation_conflict'});
}));
