import assert from 'node:assert/strict';
import { test } from 'node:test';

import { prepareCheckpoint } from '../checkpoint.js';
import { checkpointFormat } from '../checkpoint-format.js';

const position = { active: true, mapGroup: 3, mapNum: 21, x: 12, y: 18, elevation: 1 };

function snapshot() {
  const bytes = Buffer.alloc(16 + 0x61000);
  bytes.write('RASTATE', 0, 'ascii');
  bytes[7] = 1;
  bytes.write('MEM ', 8, 'ascii');
  bytes.writeUInt32LE(0x61000, 12);
  bytes.writeUInt32LE(0x01000000, 16);
  bytes.writeUInt32LE(42, 24);
  bytes.write('BPRE', 44, 'ascii');
  return bytes;
}

function setup(t) {
  const bytes = snapshot();
  const status = { textContent: '' };
  const events = [];
  t.mock.method(globalThis, 'setTimeout', (callback) => { queueMicrotask(callback); return 0; });
  t.mock.method(globalThis, 'fetch', async () => new Response(bytes, {
    headers: {
      ETag: '"checkpoint-revision"',
      'X-Checkpoint-Meta': JSON.stringify({
        ...position, format: checkpointFormat, updatedAt: 1, saveRevision: '"save-revision"',
      }),
    },
  }));
  t.mock.method(console, 'warn', () => {});
  const globals = {
    document: { querySelector: (selector) => selector === '#checkpoint-status' ? status : { dataset: {} } },
    indexedDB: { open: () => { throw new Error('Unavailable on this device'); } },
    location: { search: '' },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous
      ? Object.defineProperty(globalThis, key, previous)
      : Reflect.deleteProperty(globalThis, key));
  }
  const manager = {
    getState: () => bytes,
    loadState: (state) => { assert.deepEqual(Buffer.from(state), bytes); events.push('load'); },
    restart: () => { events.push('restart'); },
  };
  return { manager, status, events };
}

test('restore waits until the exact recorded tile and elevation are reached', async (t) => {
  const { manager, status, events } = setup(t);
  const checkpoint = await prepareCheckpoint({ code: 'LAB', secret: 'synthetic' }, 'rom', { revision: () => '"save-revision"' });
  let polls = 0;
  await checkpoint.restore(manager, () => {
    polls++;
    assert.equal(status.textContent, '');
    return polls === 1 ? { ...position, x: position.x - 1 } : position;
  });
  assert.equal(polls, 2);
  assert.deepEqual(events, ['load']);
  assert.match(status.textContent, /retomada do checkpoint/i);
});

for (const [name, changes] of [
  ['an adjacent tile', { y: position.y + 1 }],
  ['the other elevation on the same tile', { elevation: position.elevation + 1 }],
  ['a different map', { mapNum: position.mapNum + 1 }],
]) {
  test('restore falls back to the native save when the game stays at ' + name, async (t) => {
    const { manager, status, events } = setup(t);
    const checkpoint = await prepareCheckpoint({ code: 'LAB', secret: 'synthetic' }, 'rom', { revision: () => '"save-revision"' });
    await checkpoint.restore(manager, () => ({ ...position, ...changes }));
    assert.deepEqual(events, ['load', 'restart']);
    assert.match(status.textContent, /iniciando pelo save do menu/i);
  });
}
