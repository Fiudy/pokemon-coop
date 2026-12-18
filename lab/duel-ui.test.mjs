import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('./duel.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]+)<\/script>/)[1];

function openDuel() {
  const elements = Object.fromEntries(['#status', '#availability', '#return-room', '#screen'].map(id => [id, {
    textContent: '',
    getContext: () => ({}),
    addEventListener(name, callback) { this[name] = callback; },
  }]));
  const ticket = 'a'.repeat(48);
  const sockets = [];
  let now = 50000;
  let interval, retry, tabCloses = 0;
  class Socket {
    events = {};
    constructor(url) {
      assert.equal(url, 'ws://localhost/api/duel');
      sockets.push(this);
    }
    addEventListener(name, callback) { this.events[name] = callback; }
    send(value) { this.sent = value; }
    close() { this.closed = true; this.events.close({ code: 1000 }); }
    state(state) { this.events.message({ data: JSON.stringify({ type: 'state', seat: 0, ...state }) }); }
    end(reason) { this.events.message({ data: JSON.stringify({ type: 'ended', reason }) }); }
  }
  runInNewContext(script, {
    location: { hash: '#' + ticket, protocol: 'http:', host: 'localhost' },
    WebSocket: Socket,
    Date: { now: () => now },
    setInterval(callback) { interval = callback; return 1; },
    clearInterval() { interval = undefined; },
    clearTimeout() { retry = undefined; },
    document: { querySelector: id => elements[id], addEventListener() {} },
    window: {
      addEventListener() {},
      setTimeout(callback) { retry = callback; return 1; },
      close() { tabCloses++; },
    },
  });
  return {
    ticket, sockets,
    get status() { return elements['#status'].textContent; },
    get detail() { return elements['#availability'].textContent; },
    get tabCloses() { return tabCloses; },
    get pending() { return Boolean(interval || retry); },
    advance(ms) { now += ms; interval?.(); },
    retry() { const callback = retry; retry = undefined; callback(); },
    returnToRoom(event) { elements['#return-room'].click(event); },
  };
}

test('paused duel explains recovery; server expiry clears retries and points back to a new invitation', () => {
  const duel = openDuel();
  const [initial] = duel.sockets;
  initial.events.open();
  assert.equal(initial.sent, duel.ticket);
  initial.state({ running: true });
  assert.match(duel.status, /iniciado/i);
  initial.state({ running: false, waiting: 'partner' });
  assert.match(duel.status, /pausado/i);
  assert.match(duel.detail, /outro jogador voltar/i);

  initial.events.close({ code: 1006 });
  assert.match(duel.status, /reconectando/i);
  duel.advance(31000);
  assert.match(duel.detail, /14 s\b/);
  duel.retry();
  duel.sockets[1].state({ running: true });
  assert.match(duel.status, /iniciado/i);
  assert.equal(duel.detail, '');
  assert.equal(duel.pending, false);

  duel.sockets[1].end('reconnect_timeout');
  duel.sockets[1].events.close({ code: 1000 });
  assert.match(duel.status, /expirou/i);
  assert.match(duel.detail, /novo convite/i);
  assert.equal(duel.pending, false);
});

test('local reconnect budget ends after 45 seconds and closes an outstanding socket', () => {
  const duel = openDuel();
  duel.sockets[0].events.close({ code: 1006 });
  duel.retry();
  duel.advance(44999);
  assert.match(duel.status, /reconectando/i);
  duel.advance(1);
  assert.match(duel.status, /reconectar/i);
  assert.match(duel.detail, /novo convite/i);
  assert.equal(duel.sockets[1].closed, true);
  assert.equal(duel.pending, false);
});

test('return control offers a fixed ticket-free room link and closes the normal duel tab', () => {
  const duel = openDuel();
  const link = html.match(/<a\b[^>]*\bid="return-room"[^>]*>/)?.[0];
  assert.equal(link?.match(/\bhref="([^"]+)"/)?.[1], '/#room-panel');
  duel.returnToRoom({ button: 0, ctrlKey: true });
  assert.equal(duel.tabCloses, 0);
  duel.returnToRoom({ button: 0 });
  assert.equal(duel.tabCloses, 1);
});
