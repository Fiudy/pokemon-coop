import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

test('live game and compact controls are first in DOM, before optional room details', () => {
  const stage = page.indexOf('class="game-stage"');
  const game = page.indexOf('id="game"');
  const rail = page.indexOf('class="room-rail"');
  for (const id of ['compact-mode', 'compact-window', 'compact-status']) {
    const control = page.indexOf('id="' + id + '"');
    assert.ok(stage < control && control < game && game < rail, id);
  }
  assert.doesNotMatch(page, /<video\b|emulator-pip-.*?"/);
  assert.match(page, /<details\s+id="room-panel"[^>]*>\s*<summary>Sala e progresso/);
});

test('live game no longer exposes browser invite or trade controls', () => {
  assert.doesNotMatch(page, /interaction-panel|trade-dialog|data-invite|data-reply/);
  const map = readFileSync(new URL('../map.js', import.meta.url), 'utf8');
  assert.doesNotMatch(map, /showInvitations|invitations\.receive/);
  assert.match(map, /screen\.append\(layer, notice\)/);
  assert.match(map, /source: 'native-field'/);
});

test('compact and narrow layouts retain the real screen and disclosure controls', () => {
  assert.match(css, /\.screen\s*\{[^}]*aspect-ratio:\s*3\s*\/\s*2/);
  assert.match(css, /\.is-compact\s+\.game-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*576px\)/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)/);
  assert.doesNotMatch(css, /\.is-compact\s+[^\{]*\{[^}]*display:\s*none/);
});
