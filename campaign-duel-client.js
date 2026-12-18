import { decodeDuelFrame, pixelProtocol } from './duel-pixels.js';

const invitationId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const ticketId = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const revisionId = value => typeof value === 'string' && /^"[a-f0-9]{64}"$/.test(value);

export function connectCampaignArena({room, admission, onState, onFrame, onEnd, location, WebSocket}) {
  if (!ticketId(admission?.ticket)) throw new Error('Convite inválido.');
  const url = new URL('/api/duel', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let ended = false;
  function end(reason) {
    if (ended) return;
    ended = true;
    onEnd({reason});
  }
  let socket;
  try { socket = new WebSocket(url, pixelProtocol); }
  catch {
    // Some browsers reject the constructor synchronously rather than emit a
    // close event. Notify after the surface has installed its transport.
    queueMicrotask(() => end('connection_lost'));
    return {sendMask(){},close(){ended = true;}};
  }
  socket.binaryType = 'arraybuffer';
  socket.addEventListener('open', () => socket.send(JSON.stringify({
    ticket: admission.ticket, room: room.code, secret: room.secret,
  })));
  socket.addEventListener('message', ({data}) => {
    if (ended) return;
    if (data instanceof ArrayBuffer) {
      const frame=decodeDuelFrame(data);
      if (frame) onFrame(frame);
      return;
    }
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event?.type === 'state' && (event.seat === 0 || event.seat === 1) && typeof event.running === 'boolean') {
      onState(event);
    }
    if (event?.type === 'ended') end(event.reason);
  });
  socket.addEventListener('close', () => end('connection_lost'));
  return {
    sendMask(mask) {
      if (!ended && Number.isInteger(mask) && mask >= 0 && mask <= 1023 && socket.readyState === 1) {
        socket.send(String(mask));
      }
    },
    close() {
      ended = true;
      socket.close();
    },
  };
}

export function createCampaignDuelClient({hold, send, surface, notify}) {
  let current;
  const messages = {
    save_missing: 'Salve pelo menu do FireRed antes de pedir um amistoso.',
    save_changed: 'O save da sala mudou. Sincronize e tente novamente.',
    invalid_team: 'Uma das equipes não pode entrar. Confira os Pokémon e salve pelo menu do jogo.',
    unavailable: 'O amistoso não está disponível nesta sala.',
    cancelled: 'Convite encerrado. Você voltou à campanha.',
    disconnected: 'A conexão da sala caiu. A campanha foi retomada.',
    timeout: 'O outro jogador não ficou pronto a tempo.',
    expired: 'O convite expirou antes de abrir a batalha.',
    declined: 'O outro jogador recusou o convite.',
    local_unavailable: 'Não foi possível pausar a campanha com segurança.',
    campaign_disconnect: 'O outro jogador saiu. Sua campanha foi retomada.',
    connection_lost: 'A conexão do amistoso caiu. Sua campanha foi retomada.',
  };
  function finish(attempt, reason) {
    if (current !== attempt) return;
    current = undefined;
    try { if (attempt.open) surface.close(); }
    finally { attempt.lease?.release(); }
    if (reason) notify(messages[reason] || 'Não foi possível iniciar o amistoso. A campanha foi preservada.');
  }
  function prepare(id) {
    if (current) return;
    const attempt = current = {id};
    notify('Preparando sua equipe a partir do último save do menu...');
    Promise.resolve().then(() => {
      if (current !== attempt) return null;
      return hold();
    }).then(lease => {
      if (current !== attempt) { lease?.release(); return; }
      attempt.lease = lease;
      if (!revisionId(lease?.revision)) throw Object.assign(new Error('Save não disponível.'), {code:'save_missing'});
      if (!send({type:'campaign_duel_ready', id, revision:lease.revision})) finish(attempt, 'disconnected');
    }).catch(error => {
      if (current !== attempt) return;
      send({type:'campaign_duel_cancel', id});
      finish(attempt, error?.code || 'local_unavailable');
    });
  }
  return {
    get active() { return !!current; },
    receive(event) {
      if (!invitationId(event?.id)) return;
      if (event.type === 'campaign_duel_prepare') prepare(event.id);
      else if (current?.id === event.id && event.type === 'campaign_duel_cancel') finish(current, event.reason || 'cancelled');
      else if (current?.id === event.id && current.lease && !current.open &&
          event.type === 'campaign_duel_open' && ticketId(event.ticket)) {
        const attempt = current;
        attempt.open = true;
        Promise.resolve().then(() => {
          if (current !== attempt) return;
          return surface.open({ticket:event.ticket});
        }).then(opened => {
          if (opened !== false || current !== attempt) return;
          send({type:'campaign_duel_cancel', id:attempt.id});
          finish(attempt, 'local_unavailable');
        }).catch(() => {
          if (current !== attempt) return;
          send({type:'campaign_duel_cancel', id:attempt.id});
          finish(attempt, 'local_unavailable');
        });
      }
    },
    disconnected() {
      if (current) finish(current, 'disconnected');
    },
    arenaEnded(reason) {
      if (!current?.open || reason === 'finished') return false;
      const attempt = current;
      send({type:'campaign_duel_cancel', id:attempt.id});
      finish(attempt, reason || 'connection_lost');
      return true;
    },
    surfaceReturned() {
      if (!current?.open) return;
      const attempt = current;
      current = undefined;
      attempt.lease?.release();
      notify('De volta à campanha.');
    },
  };
}
