import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { TradeStore } from './trade-transaction.mjs';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'poke-trade-'));
  const path = join(folder, 'synthetic.sqlite');
  const stores = [];
  t.after(() => {
    for (const store of stores.reverse()) store.close();
    rmSync(folder, { recursive: true });
  });
  const open = (...args) => { const store = new TradeStore(path, ...args); stores.push(store); return store; };
  const db = open();
  const a = db.put('a', null, Buffer.from('A'));
  const b = db.put('b', null, Buffer.from('B'));
  const trade = { id: 'trade-1', changes: [
    { key: 'a', expected: a, bytes: Buffer.from('B') },
    { key: 'b', expected: b, bytes: Buffer.from('A') },
  ] };
  const view = store => store.read(['a', 'b']).map(row => row.bytes.toString());
  return { db, open, path, a, b, trade, view };
}

test('success is atomic across connections and durable replay never reapplies effects', t => {
  const { db, open, trade, view } = fixture(t);
  const observer = open();
  const worker = open({ afterFirstWrite() { assert.deepEqual(view(observer), ['A', 'B']); } });
  const result = worker.commit(trade);
  assert.equal(result.replayed, false);
  assert.deepEqual(view(observer), ['B', 'A']);
  worker.close();
  assert.deepEqual(open().commit(trade), { ...result, replayed: true });
  db.put('a', result.revisions[0], Buffer.from('newer'));
  assert.deepEqual(open().commit(trade), { ...result, replayed: true });
  assert.deepEqual(view(db), ['newer', 'A']);
  assert.throws(() => db.commit({ ...trade, changes: [
    trade.changes[0], { ...trade.changes[1], bytes: Buffer.from('different') },
  ] }), { code: 'TRADE_ID_CONFLICT' });
});

test('revision conflict or mid-write error leaves both unchanged and records no receipt', t => {
  const { db, open, trade, view } = fixture(t);
  assert.throws(() => db.commit({ ...trade, changes: [
    trade.changes[0], { ...trade.changes[1], expected: 99 },
  ] }), { code: 'SAVE_CONFLICT' });
  const worker = open({ afterFirstWrite() { throw Error('synthetic interruption'); } });
  assert.throws(() => worker.commit(trade), /synthetic interruption/);
  assert.deepEqual(view(open()), ['A', 'B']);
  assert.equal(db.commit(trade).replayed, false);
});

test('process exit mid-write is recovered at reopen, then a committed retry is replayed', t => {
  const { open, path, trade, view } = fixture(t);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { TradeStore } from ${JSON.stringify(new URL('./trade-transaction.mjs', import.meta.url).href)};
    const store = new TradeStore(process.argv[1], { afterFirstWrite() { process.exit(77); } });
    const trade = JSON.parse(process.argv[2]);
    for (const change of trade.changes) change.bytes = Buffer.from(change.bytes.data);
    store.commit(trade);
  `, path, JSON.stringify(trade)], { encoding: 'utf8' });
  assert.equal(result.status, 77, result.stderr);
  const reopened = open();
  assert.deepEqual(view(reopened), ['A', 'B']);
  assert.equal(reopened.commit(trade).replayed, false);
  assert.equal(open().commit(trade).replayed, true);
});

test('rejects duplicate participants and CAS prevents stale single-save uploads', t => {
  const { db, a, trade, view } = fixture(t);
  assert.throws(() => db.commit({ ...trade, changes: [trade.changes[0], trade.changes[0]] }), TypeError);
  db.commit(trade);
  assert.throws(() => db.put('a', a, Buffer.from('stale')), { code: 'SAVE_CONFLICT' });
  assert.deepEqual(view(db), ['B', 'A']);
});


test('rejects ill-formed UTF-16 identifiers before SQLite can alias distinct keys', t => {
  const { db, trade, view } = fixture(t);
  const first = String.fromCharCode(0xD800);
  const second = String.fromCharCode(0xD801);
  assert.throws(() => db.put(first, null, Buffer.from('first')), TypeError);
  assert.throws(() => db.read([second]), TypeError);
  assert.throws(() => db.commit({ ...trade, id: first }), TypeError);
  assert.throws(() => db.commit({ ...trade, changes: [
    { ...trade.changes[0], key: second }, trade.changes[1],
  ] }), TypeError);
  assert.deepEqual(view(db), ['A', 'B']);
});

test('process exits after commit without responding; reopen replays the durable receipt', t => {
  const { open, path, trade, view } = fixture(t);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { TradeStore } from ${JSON.stringify(new URL('./trade-transaction.mjs', import.meta.url).href)};
    const store = new TradeStore(process.argv[1]);
    const trade = JSON.parse(process.argv[2]);
    for (const change of trade.changes) change.bytes = Buffer.from(change.bytes.data);
    store.commit(trade);
    process.exit(78);
  `, path, JSON.stringify(trade)], { encoding: 'utf8' });
  assert.equal(child.status, 78, child.stderr);
  assert.equal(child.stdout, '');
  const reopened = open();
  assert.deepEqual(view(reopened), ['B', 'A']);
  assert.deepEqual(reopened.commit(trade), { revisions: [2, 2], replayed: true });
  assert.deepEqual(reopened.read(['a', 'b']).map(row => row.revision), [2, 2]);
});
