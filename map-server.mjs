import { WebSocket, WebSocketServer } from 'ws';
import { isRoomCode } from './room-code.js';
import { starters, storyForPlayer } from './story-server.mjs';
import { isKantoMapSection } from './native-ux.js';
import { nativeRom, isNativeRom } from './native-profile.js';
import { createInvitations } from './invitations.mjs';

const modes = new Set(['idle', 'walk', 'run', 'bike', 'surf']);
const byte = value => Number.isInteger(value) && value >= 0 && value <= 255;
const coordinate = value => Number.isInteger(value) && value >= -32768 && value <= 32767;
const activities = new Set(['explore', 'battle', 'dialogue', 'menu']);

function parseParty(data) {
  const { party, badges, activity, mapGroup, mapNum } = data;
  if (!Array.isArray(party) || party.length > 6 || !byte(badges) || !activities.has(activity) ||
      !((mapGroup === null && mapNum === null) || (byte(mapGroup) && byte(mapNum)))) return null;
  const team = [];
  for (const mon of party) {
    if (!mon) return null;
    const { species, level, hp, maxHP, status } = mon;
    if (![species, level, hp, maxHP].every(Number.isInteger) || !byte(status) ||
        species < 0 || species > 1024 || level < 1 || level > 100 ||
        maxHP < 1 || maxHP > 999 || hp < 0 || hp > maxHP) return null;
    team.push({ species, level, hp, maxHP, status });
  }
  return { party: team, badges, activity, mapGroup, mapNum };
}

function partyEvents(previous, current) {
  if (!previous) return [];
  const events = [];
  if (current.mapGroup !== null && (current.mapGroup !== previous.mapGroup || current.mapNum !== previous.mapNum)) {
    events.push({ kind: 'map', mapGroup: current.mapGroup, mapNum: current.mapNum });
  }
  if (current.activity === 'battle' && previous.activity !== 'battle') events.push({ kind: 'battle' });
  const acquired = current.badges & ~previous.badges;
  for (let bit = 0; bit < 8; bit++) if (acquired & (1 << bit)) events.push({ kind: 'badge', badge: bit + 1 });
  const oldSpecies = previous.party.map(mon => mon.species);
  for (const { species } of current.party) {
    const index = oldSpecies.indexOf(species);
    if (index < 0) events.push({ kind: 'pokemon', species });
    else oldSpecies.splice(index, 1);
  }
  return events;
}

function parseState(data) {
  const { mapGroup, mapNum, x, y, elevation, facing, movementState, gender, inBattle, busy } = data;
  if (![mapGroup, mapNum, elevation, facing, gender].every(byte) ||
      ![x, y].every(coordinate) || !modes.has(movementState) ||
      typeof inBattle !== 'boolean' || typeof busy !== 'boolean') return null;
  const regionSection = data.regionSection;
  return { mapGroup, mapNum, x, y, elevation, facing, movementState, gender, inBattle, busy,
    ...(isKantoMapSection(regionSection) ? {regionSection} : {}) };
}

export function attachMapSocket(server, authenticate, story, {reserveDuel,openTradeSession,getTradeStatus,validateNativeInteraction,prepareCampaignDuel,verifyCampaignPair} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  const rooms = new Map();
  const feeds = new Map();
  function send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount >= 65536) return false;
    ws.send(JSON.stringify(data));
    return true;
  }
  const invitations = createInvitations(send,{reserveDuel,openTradeSession,validateNativeInteraction,prepareCampaignDuel,verifyCampaignPair});
  function broadcast(room, except, data) {
    for (const member of room.values()) {
      if (member !== except && member.rom === except.rom) send(member.ws, data);
    }
  }

  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/api/duel' && reserveDuel) return;
    if (req.url !== '/api/map' || !req.headers.origin) return socket.destroy();
    let host;
    try { host = new URL(req.headers.origin).host; } catch { return socket.destroy(); }
    if (host !== req.headers.host) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    let member;
    let room;
    let joining = false;
    const timer = setTimeout(() => ws.close(1008), 5000);
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', async raw => {
      try {
        const data = JSON.parse(raw.toString());
        if (!member) {
          if (joining || data?.type !== 'join' ||
              !isRoomCode(data.code) ||
              !/^[a-f0-9]{48}$/.test(data.secret) ||
              !/^[a-f0-9]{64}$/.test(data.rom)) return ws.close(1008);
          joining = true;
          const profile = await authenticate(data.code, data.secret);
          if (!profile || ws.readyState !== WebSocket.OPEN) return ws.close(1008);
          clearTimeout(timer);
          room = rooms.get(data.code) || new Map();
          rooms.set(data.code, room);
          member = { ...profile, code: data.code, rom: data.rom, ws, last: 0, seq: 0 };
          const previous = room.get(member.id);
          if (previous) {
            invitations.disconnect(previous);
            broadcast(room, previous, { type: 'player_left', playerId: previous.id });
            broadcast(room, previous, { type: 'party_left', playerId: previous.id });
            previous.ws.close(4001, 'Sessão substituída');
          }
          room.set(member.id, member);
          const compatiblePeers = [...room.values()].filter(peer => peer !== member && peer.rom === member.rom);
          const roomPeers = isNativeRom(member.rom) ? compatiblePeers.map(peer => ({ playerId: peer.id, nickname: peer.name })) : [];
          send(ws, { type: 'snapshot', playerId: member.id, roomPeers, party: [...room.values()].filter(peer => peer.rom === member.rom && peer.party).map(peer => peer.party),
            feed: feeds.get(member.code + member.rom) || [], players: [...room.values()]
            .filter(peer => peer !== member && peer.state && peer.rom === member.rom && Date.now() - peer.last < 3500)
            .map(peer => peer.state) });
          if (isNativeRom(member.rom)) {
            broadcast(room, member, { type: 'room_peer_joined', playerId: member.id, nickname: member.name });
            try { sendStory(member, await story.read(member.code)); }
            catch { ws.close(1011, 'História indisponível'); }
          }
          console.info('Mapa: entrou', member.code, member.name);
          return;
        }
        if (room.get(member.id) !== member) return;
        // Only the explicitly injected lab adapter provides durable trade status.
        if (data?.type === 'trade_status_get' && getTradeStatus && member.rom === nativeRom) {
          const job=getTradeStatus({operationId:data.id,room:member.code,playerId:member.id});
          send(ws,{type:'trade_job_status',job});
          return;
        }
        if (data?.type === 'interaction_start' && data.mode === 'trade' && !openTradeSession) {
          send(ws,{type:'interaction_error',mode:'trade',message:'A troca ainda está indisponível nesta sala.'});
          return;
        }
        if (invitations.handle(room, member, data)) return;
        if (isNativeRom(member.rom) && data?.type === 'starter_claim') {
          const { starter } = data;
          if (!starters.includes(starter)) return;
          if (member.state?.mapGroup !== 4 || member.state?.mapNum !== 3 ||
              member.state.inBattle || Date.now() - member.last > 3500) {
            send(ws, { type: 'story_error', message: 'Entre no laboratório para reservar seu inicial.' });
            return;
          }
          let result;
          try { result = await story.claimStarter(member.code, member.id, starter); }
          catch {
            ws.close(1011, 'História indisponível');
            return;
          }
          const { status, state } = result;
          if (status === 'claimed') broadcastStory(state);
          else sendStory(member, state);
          if (status === 'unavailable') send(ws, { type: 'story_error', message: 'Este inicial já foi reservado ou você já tem uma reserva.' });
          return;
        }
        if (data?.type === 'party_update') {
          if (member.partyAt && Date.now() - member.partyAt < 150) return;
          const party = parseParty(data);
          if (!party) return;
          const update = { type: 'party_update', ...party, playerId: member.id, nickname: member.name };
          const events = partyEvents(member.party, update);
          member.party = update;
          invitations.partyChanged(member);
          member.partyAt = Date.now();
          send(ws, update);
          broadcast(room, member, update);
          if (isNativeRom(member.rom) &&
              ((data.pokedex === true && !member.pokedex) || (data.route1IntroDone === true && !member.route1))) {
            let state;
            try {
              state = await story.recordMilestones(member.code, member.id, {
                pokedex: data.pokedex, route1_intro_done: data.route1IntroDone,
              });
            } catch {
              ws.close(1011, 'História indisponível');
              return;
            }
            member.pokedex ||= data.pokedex === true;
            member.route1 ||= data.route1IntroDone === true;
            if (state) broadcastStory(state);
          }
          const key = member.code + member.rom;
          for (const event of events) {
            const entry = { type: 'journey_event', ...event, nickname: member.name, timestamp: Date.now() };
            const feed = feeds.get(key) || [];
            feed.push(entry);
            feeds.set(key, feed.slice(-12));
            send(ws, entry);
            broadcast(room, member, entry);
          }
          return;
        }
        if (!Number.isSafeInteger(data?.seq) || data.seq <= member.seq) return;
        if (data?.type === 'player_hidden') {
          member.seq = data.seq;
          if (!member.state) return;
          member.state = null;
          broadcast(room, member, { type: 'player_left', playerId: member.id, seq: member.seq });
          return;
        }
        const now = Date.now();
        if (data?.type !== 'player_state') return;
        const state = parseState(data);
        if (!state) return;
        const transition = !member.state || member.state.mapNum !== state.mapNum || member.state.mapGroup !== state.mapGroup;
        member.seq = data.seq;
        member.last = now;
        if (transition) {
          console.info('Mapa: transição', member.code, member.name, state.mapGroup, state.mapNum);
        }
        member.state = { type: 'player_state', ...state, seq: member.seq, playerId: member.id, nickname: member.name, timestamp: now };
        invitations.mapChanged(member);
        // Keep observation current for a following native A press, even if
        // the visual relay is throttled. This state is never authentication.
        if (transition || now - (member.broadcastAt ?? 0) >= 50) {
          member.broadcastAt = now;
          broadcast(room, member, member.state);
        }
      } catch {
        ws.close(1008);
      }
    });
    function sendStory(player, state) {
      const view = storyForPlayer(state, player.id);
      if (view.revision < (player.storyRevision ?? 0)) return;
      if (send(player.ws, { type: 'story_state_update', state: view })) player.storyRevision = view.revision;
      else if (player.ws.readyState === WebSocket.OPEN) player.ws.close(1013, 'Sincronize a história novamente');
    }
    function broadcastStory(state) {
      for (const player of room.values()) {
        if (isNativeRom(player.rom)) sendStory(player, state);
      }
    }
    ws.on('close', () => {
      clearTimeout(timer);
      if (!member || room.get(member.id) !== member) return;
      room.delete(member.id);
      invitations.disconnect(member);
      if (isNativeRom(member.rom)) broadcast(room, member, { type: 'room_peer_left', playerId: member.id });
      broadcast(room, member, { type: 'player_left', playerId: member.id });
      broadcast(room, member, { type: 'party_left', playerId: member.id });
      if (![...room.values()].some(peer => peer.rom === member.rom)) feeds.delete(member.code + member.rom);
      if (!room.size) rooms.delete(member.code);
      console.info('Mapa: saiu', member.code, member.name);
    });
  });

  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) {
        ws.alive = false;
        ws.ping();
      }
    }
  }, 10000).unref();
}
