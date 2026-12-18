import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { diagnosticColors, loadEngine } from './emulator.mjs';
import { openLab } from './socket-lab.mjs';

const assets = process.env.POKECOOP_LINK_ASSETS;
function connect(url) {
  const socket = new WebSocket(url);
  const events = [], frames = [];
  socket.on('message', (data, binary) => {
    if (binary) frames.push(diagnosticColors(data));
    else events.push(JSON.parse(data.toString()));
  });
  return { socket, events, frames };
}
const eventually = async (condition) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(condition(), 'did not observe expected message');
};
test('diagnostic distinguishes standalone emulation from a real link', {skip: !assets}, async () => {
  const solo = await loadEngine(assets, 1);
  try {
    for (let f = 0; f < 480; f++) solo.advance();
    const { red, green } = diagnosticColors(solo.video(0));
    assert.ok(red > 30 && green === 0);
  } finally { solo.close(); }
});
test('two WebSocket clients get separate framebuffers showing active GBA link; leave freezes emulation', {skip: !assets}, async () => {
  const engine = await loadEngine(assets);
  const lab = await openLab(engine);
  try {
    lab.http.listen(0, '127.0.0.1');
    await once(lab.http, 'listening');
    const url = 'ws://127.0.0.1:' + lab.http.address().port + '/link';
    const a = connect(url);
    await once(a.socket, 'open');
    await eventually(() => a.events.some(x => x.type === 'state' && !x.running));
    assert.equal(lab.tick(), false);
    const b = connect(url);
    await once(b.socket, 'open');
    await eventually(() => b.events.some(x => x.type === 'state' && x.running));
    assert.equal(a.events.find(x => x.type === 'seat').seat, 0);
    assert.equal(b.events.find(x => x.type === 'seat').seat, 1);
    a.socket.send('1'); b.socket.send('0');
    for (let i = 0; i < 480; i++) {
      assert.equal(lab.tick(), true);
      if (i % 30 === 29) await new Promise(resolve => setImmediate(resolve));
    }
    await eventually(() => [a,b].every(peer => peer.frames.some(f => f.green > 30 && f.red === 0)));
    b.socket.close();
    await eventually(() => a.events.filter(x => x.type === 'state').at(-1)?.running === false);
    assert.equal(lab.tick(), false);
  } finally { await lab.close(); engine.close(); }
});
