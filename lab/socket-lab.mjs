import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createLinkSession } from './link-session.mjs';
import { WebSocketServer as WSS } from 'ws';

export async function openLab(engine, { duel = false } = {}) {
  const template = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const html = template
    .replace('{{TITLE}}', duel ? 'FireRed · Duelo nativo de teste' : 'Laboratório de cabo virtual')
    .replace('{{DESCRIPTION}}', duel
      ? 'ALEX e BLAIR são fictícios. Os saves existem só em memória. Abra duas abas para jogar.'
      : 'Use duas abas. Não é uma sessão de FireRed e não lê nem grava saves da campanha.');
  const http = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(html);
  });
  const sockets = new WSS({ noServer: true, maxPayload: 64 });
  const session = createLinkSession(engine);
  http.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if (req.url !== '/link' || (origin && origin !== 'http://' + req.headers.host)) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
  });
  const admitted = new Set();
  function broadcastState() {
    const state = JSON.stringify({ type: 'state', running: admitted.size === 2 });
    for (const client of admitted) if (client.readyState === 1) client.send(state);
  }
  sockets.on('connection', ws => {
    const peer = { sendFrame(frame) {
      if (ws.readyState === 1 && ws.bufferedAmount === 0) ws.send(frame, {binary: true});
    } };
    const seat = session.join(peer);
    if (seat === null) { ws.close(1008, 'Laboratorio lotado'); return; }
    ws.send(JSON.stringify({type: 'seat', seat}));
    admitted.add(ws);
    broadcastState();
    ws.on('message', (message, binary) => {
      if (!binary && /^\d{1,4}$/.test(message.toString())) session.input(peer, Number(message));
    });
    const leave = () => { if (admitted.delete(ws)) { session.leave(peer); broadcastState(); } };
    ws.on('error', leave);
    ws.on('close', leave);
  });
  let frame = 0;
  return {
    http,
    tick() { return session.tick(++frame % 4 === 0); },
    close() {
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      return new Promise(resolve => http.close(resolve));
    },
  };
}
