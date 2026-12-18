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

test('invite status and responses stay reachable with experimental form collapsed', () => {
  const panel = page.match(/<section\s+id="interaction-panel"[^>]*>([\s\S]+?)<\/section>/)?.[1];
  assert.ok(panel);
  assert.match(panel, /<details>\s*<summary[^>]*>Convites de teste/);
  const collapsedEnd = panel.indexOf('</details>');
  assert.ok(collapsedEnd >= 0);
  assert.ok(panel.indexOf('role="status"') > collapsedEnd);
  assert.ok(panel.indexOf('data-reply="accept"') > collapsedEnd);
});

test('compact and narrow layouts retain the real screen and disclosure controls', () => {
  assert.match(css, /\.screen\s*\{[^}]*aspect-ratio:\s*3\s*\/\s*2/);
  assert.match(css, /\.is-compact\s+\.game-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*576px\)/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)/);
  assert.doesNotMatch(css, /\.is-compact\s+[^\{]*\{[^}]*display:\s*none/);
});
