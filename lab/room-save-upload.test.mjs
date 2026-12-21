import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { isRoomCode } from '../room-code.js';

test('SRAM changed while awaiting server acknowledgement is uploaded on the next interval', async () => {
  const source = (await readFile(new URL('../rooms.js', import.meta.url), 'utf8'))
    .replace(/^import .+;\r?$/gm, '')
    .replace(/^export /gm, '');
  const elements = new Map();
  const intervals = [];
  let acknowledge;
  const puts = [];
  const save = new Uint8Array([0]);
  const context = {
    location: { search: '?sala=1234abcd' },
    isRoomCode,
    localStorage: { getItem: () => 'qa-secret' },
    URLSearchParams,
    Headers,
    document: {
      querySelector(key) {
        if (!elements.has(key)) elements.set(key, { elements: { code: {} }, addEventListener() {} });
        return elements.get(key);
      },
    },
    setInterval(callback, delay) { intervals.push({ callback, delay }); },
    isNativeRom: id => id === 'native',
    speedchoice: 'speedchoice',
    fetch(path, { method, headers, body }) {
      if (path.endsWith('/presence')) return Promise.resolve({ ok: true, json: async () => ({ players: [] }) });
      if (method !== 'PUT') return Promise.resolve({ ok: false, status: 404, headers: new Headers() });
      puts.push({ transmitted: Array.from(body), ifMatch: headers.get('If-Match') });
      if (puts.length === 1) return new Promise(resolve => { acknowledge = resolve; });
      return Promise.resolve({ ok: true, json: async () => ({ revision: '"second"' }) });
    },
  };
  const prepareRoomSave = runInNewContext(source + '\nprepareRoomSave;', context);
  const room = await prepareRoomSave('standard');
  room.start({ getSaveFile: () => save });
  save[0] = 1;
  const first = elements.get('#room-save').onclick();
  assert.deepEqual(puts, [{ transmitted: [1], ifMatch: 'none' }]);
  save[0] = 2;
  acknowledge({ ok: true, json: async () => ({ revision: '"first"' }) });
  await first;
  const timer = intervals.find(({ delay }) => delay === 12000);
  await timer.callback();
  assert.deepEqual(puts, [
    { transmitted: [1], ifMatch: 'none' },
    { transmitted: [2], ifMatch: '"first"' },
  ]);
  await timer.callback();
  assert.equal(puts.length, 2, 'an acknowledgement updates the persisted baseline only to its own bytes');
});
