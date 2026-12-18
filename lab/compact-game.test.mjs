import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachCompactGame } from '../compact-game.js';

const control = () => Object.assign(new EventTarget(), {
  attributes: new Map(), disabled: false, hidden: false,
  setAttribute(key, value) { this.attributes.set(key, value); }
});

function harness({url = 'http://192.168.0.8:8080/?sala=0123456789abcdef', blocked = false, focusGame} = {}) {
  const children = [];
  const calls = [];
  const classes = new Set();
  const button = control();
  const windowButton = control();
  const status = { textContent: '' };
  const document = {
    documentElement: {
      classList: {
        contains: name => classes.has(name),
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }
      }
    }
  };
  const window = Object.assign(new EventTarget(), {
    location: new URL(url),
    open(url, name, features) {
      calls.push({url, name, features});
      if (blocked === 'throw') throw new Error('Blocked by browser');
      if (blocked) return null;
      const child = {closed: false, focusCount: 0, focus() { this.focusCount++; }};
      children.push(child);
      return child;
    }
  });
  const api = attachCompactGame({button, windowButton, status, document, window, focusGame});
  return {button, windowButton, status, api, children, calls, window, classes,
    toggle: () => button.dispatchEvent(new Event('click')),
    pop: () => windowButton.dispatchEvent(new Event('click'))};
}

test('compact on/off changes layout only, including during play', () => {
  const h = harness();
  assert.equal(h.api.markStarting(), true);
  h.toggle();
  assert.equal(h.classes.has('is-compact'), true);
  assert.equal(h.button.attributes.get('aria-pressed'), 'true');
  h.toggle();
  assert.equal(h.classes.has('is-compact'), false);
  assert.deepEqual(h.calls, []);
  assert.equal(h.window.location.search, '?sala=0123456789abcdef');
});

test('genuine pop-up is same origin, resizable, sanitizes query, and owns the only launch', () => {
  const h = harness({url: 'http://192.168.0.8:8080/?sala=0123456789abcdef&rom=manual&token=danger&url=https%3A%2F%2Fevil.example#secret'});
  h.pop();
  assert.equal(h.calls.length, 1);
  const first = h.calls[0];
  const dest = new URL(first.url, h.window.location.origin);
  assert.equal(dest.origin, h.window.location.origin);
  assert.equal(dest.pathname, '/');
  assert.equal(dest.hash, '');
  assert.deepEqual(Object.fromEntries(dest.searchParams), {
    sala: '0123456789abcdef', rom: 'manual', janela: 'compacta'
  });
  assert.match(first.features, /\bpopup(?:=yes)?\b/);
  assert.match(first.features, /\bresizable=yes\b/);
  assert.equal(h.api.canStart(), false);
  assert.equal(h.api.markStarting(), false);
  const before = h.children[0].focusCount;
  h.pop();
  assert.equal(h.calls.length, 1);
  assert.equal(h.children[0].focusCount, before + 1);
  h.children[0].closed = true;
  assert.equal(h.api.canStart(), true);
  assert.equal(h.api.markStarting(), true);
});

test('invalid room, automatic mode and unrelated query parameters are never sent to child', () => {
  const h = harness({url: 'http://localhost:8080/?sala=bad&rom=automatic&resume=sav&redirect=evil#source'});
  h.pop();
  const dest = new URL(h.calls[0].url, h.window.location.origin);
  assert.deepEqual([...dest.searchParams], [['janela', 'compacta']]);
  assert.equal(dest.hash, '');
});

test('popup-blocked or rejected falls back to compact same-document and allows play', () => {
  for (const blocked of [true, 'throw']) {
    const h = harness({blocked});
    h.pop();
    assert.equal(h.calls.length, 1);
    assert.equal(h.classes.has('is-compact'), true);
    assert.match(h.status.textContent, /aba|navegador/i);
    assert.equal(h.api.canStart(), true);
    assert.equal(h.api.markStarting(), true);
  }
});

test('layout-only popup starts compact and cannot spawn another child', () => {
  const h = harness({url: 'http://localhost:8080/?janela=compacta&sala=0123456789abcdef'});
  assert.equal(h.classes.has('is-compact'), true);
  assert.equal(h.windowButton.disabled, true);
  h.toggle();
  assert.equal(h.classes.has('is-compact'), false);
  h.pop();
  assert.deepEqual(h.calls, []);
  assert.equal(h.api.markStarting(), true);
});

test('cannot spawn popup once emulator starts; idle releases only startup ownership', () => {
  const h = harness();
  assert.equal(h.api.markStarting(), true);
  assert.equal(h.api.markStarting(), false);
  assert.equal(h.windowButton.disabled, true);
  h.pop();
  assert.deepEqual(h.calls, []);
  h.api.markIdle();
  assert.equal(h.windowButton.disabled, false);
  h.pop();
  h.api.markIdle();
  assert.equal(h.api.canStart(), false, 'markIdle cannot bypass live popup guard');
});

test('switching compact layout during a live game returns keyboard focus to the game', () => {
  const calls = [];
  const h = harness({focusGame: () => calls.push('focus')});
  h.toggle();
  assert.deepEqual(calls, [], 'idle toggle leaves focus on the control');
  assert.equal(h.api.markStarting(), true);
  h.toggle();
  h.toggle();
  assert.deepEqual(calls, ['focus', 'focus']);
});
