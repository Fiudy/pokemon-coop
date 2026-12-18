import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speedchoice, startMap } from '../map.js';

function fieldSnapshot(elevation) {
  const bytes = new Uint8Array(0x61000);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x01000000, true);
  view.setUint32(0x19000 + 0x30f0 + 4, 0x080565b4, true);
  view.setUint32(0x19000 + 0x5008, 0x02001000, true);
  const object = 0x21000 + 0x36e38;
  view.setUint8(object, 1);
  view.setUint8(object + 2, 1);
  view.setUint8(object + 0x0b, elevation);
  view.setUint8(0x21000 + 0x2063c + 0x3e, 1);
  return bytes;
}

test('checkpoint tracks native elevation immediately while room presence smooths a transition', t => {
  let tick, readCheckpoint, socket, now = 1000;
  const messages = [];
  const node = {
    querySelector(selector) { return selector === '#game canvas' ? null : node; },
    querySelectorAll() { return []; },
    append() {}, after() {}, close() {}, replaceChildren() {}, removeAttribute() {}, setAttribute() {},
  };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { socket = this; }
    send(raw) { messages.push(JSON.parse(raw)); }
    close() {}
  }
  const globals = {
    document: { querySelector: () => node, createElement: () => ({ replaceChildren() {}, removeAttribute() {}, setAttribute() {} }) },
    window: { addEventListener() {} },
    location: { href: 'http://localhost/', protocol: 'http:' },
    performance: { now: () => now },
    Option: class {},
    WebSocket: Socket,
    setInterval: fn => { tick = fn; return 1; },
  };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => before
      ? Object.defineProperty(globalThis, key, before)
      : delete globalThis[key]);
  }

  let bytes = fieldSnapshot(2);
  startMap({ getState: () => bytes }, { code: 'TEST' }, speedchoice, {
    start(read) { readCheckpoint = read; },
  });
  socket.onmessage({ data: JSON.stringify({ type: 'snapshot', playerId: 'p1', players: [] }) });

  tick();
  assert.equal(readCheckpoint().state.elevation, 2);

  now += 1000;
  bytes = fieldSnapshot(3);
  tick();
  assert.equal(messages.at(-1).elevation, 2, 'first changed sample is smoothed for presence');
  assert.equal(readCheckpoint().bytes, bytes, 'checkpoint uses the unmodified emulator snapshot');
  assert.equal(readCheckpoint().state.elevation, 3, 'metadata describes the same unsmoothed snapshot');

  now += 1000;
  tick();
  assert.equal(messages.at(-1).elevation, 3, 'second sample confirms the current floor');
});
