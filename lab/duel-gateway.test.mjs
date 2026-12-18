import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { attachDuelPilot } from './duel-gateway.mjs';

test('a reconnect gets a retryable close while its old socket still holds the seat', {timeout: 5000}, async () => {
  const server = createServer();
  const duel = attachDuelPilot(server);
  const clients = [];
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = '127.0.0.1:' + server.address().port;
  const [link] = duel.reserve();
  const ticket = link.split('#')[1];
  async function connect(value) {
    const ws = new WebSocket('ws://' + base + '/api/duel', {origin: 'http://' + base});
    clients.push(ws);
    await once(ws, 'open');
    ws.send(value);
    return ws;
  }
  try {
    const original = await connect(ticket);
    assert.equal(JSON.parse((await once(original, 'message'))[0]).seat, 0);
    const replacement = await connect(ticket);
    assert.equal((await once(replacement, 'close'))[0], 4009, 'a valid occupied seat should be retried');
    const invalid = await connect('0'.repeat(48));
    assert.equal((await once(invalid, 'close'))[0], 1008, 'an unknown seat is terminal');
    original.close();
    await once(original, 'close');
    const resumed = await connect(ticket);
    assert.equal(JSON.parse((await once(resumed, 'message'))[0]).seat, 0);
  } finally {
    clients.forEach(ws => ws.terminate());
    duel.close();
    await new Promise(resolve => server.close(resolve));
  }
});
