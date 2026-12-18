import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('room save explains the game save, sync acknowledgment and limits of leaving', () => {
  assert.match(page, /<button\s+id="room-save"[^>]*aria-describedby="room-save-help"[^>]*>Sincronizar save do jogo<\/button>/);
  const help = page.match(/<p\s+id="room-save-help"[^>]*>([^<]+)<\/p>/)?.[1] ?? '';
  assert.match(help, /Start → Salvar/);
  assert.match(help, /confirmação da sala/);
  assert.match(help, /Sair não garante o envio automático/);
});

test('automatic resume reset is labeled separately and keeps its live status', () => {
  assert.match(page, /id="checkpoint-reset"[^>]*>Descartar retomada automática e abrir o save do jogo<\/button>/);
  assert.match(page, /id="checkpoint-status"\s+role="status"/);
});
