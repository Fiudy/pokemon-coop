import { nativeProfileFor } from "./native-profile.js";
import { createCampaignDuelPause } from './campaign-duel-pause.js';
import { attachCampaignDuelSurface } from './campaign-duel-surface.js';
import { createCampaignDuelClient, connectCampaignArena } from './campaign-duel-client.js';
import { inviteFeedbackCode, writeNativeUx, UX_V1_BYTES, hasNativeTownMap, writeNativeTownMap, TOWN_MAP_BYTES } from './native-ux.js';
import { readParty, showParty } from "./party.js";
// Addresses from arm-none-eabi-nm on the ELF for this exact Speedchoice ROM.
export const speedchoice =
  "3d0c79f1627022e18765766f6cb5ea067f6b5bf7dca115552189ad65a5c3a8ac";
const symbols = {
  saveBlock1: 0x03005008,
  main: 0x030030f0,
  avatar: 0x02037078,
  objects: 0x02036e38,
  sprites: 0x0202063c,
  camera: 0x02021bc8,
  scriptBusy: 0x03000f9c,
  overworld: 0x080565b4,
  battle: 0x08011100,
  menus: [0x0800c2d4, 0x0800c300, 0x0800c30c, 0x08078914, 0x08078b9c],
};

export function readMapState(bytes, rom = speedchoice, includeParty = false) {
  const variant = nativeProfileFor(rom);
  const profile = variant?.symbols ?? symbols;
  const container = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );
  // RetroArch wraps the core snapshot in RASTATE v1 and a MEM block.
  const wrapped =
    container.byteLength >= 16 &&
    container.getUint32(0, true) === 0x54534152 &&
    container.getUint32(4, true) === 0x01455441 &&
    container.getUint32(8, true) === 0x204d454d;
  const start = wrapped ? 16 : 0;
  const length = wrapped
    ? Math.min(container.getUint32(12, true), bytes.byteLength - start)
    : bytes.byteLength;
  const data = new DataView(bytes.buffer, bytes.byteOffset + start, length);
  // mGBA GBASerializedState stores IWRAM at 0x19000 and EWRAM at 0x21000.
  if (data.byteLength < 0x61000 || data.getUint32(0, true) >>> 8 !== 0x010000) {
    throw new Error("Formato de memória mGBA incompatível.");
  }
  const iwram = (address) => 0x19000 + address - 0x03000000;
  const ewram = (address) => 0x21000 + address - 0x02000000;
  const u8 = (offset) => data.getUint8(offset);
  const s16 = (offset) => data.getInt16(offset, true);
  const u32 = (offset) => data.getUint32(offset, true);
  // Continue can temporarily load historical maps and flags for the Quest Log.
  // Only the exact profiles whose ELF locates this byte can distinguish playback.
  const questLog = profile.questLogState ? u8(ewram(profile.questLogState)) : 0;
  if (questLog === 2 || questLog === 3)
    return { active: false, inBattle: false, recap: true };
  const callback = u32(iwram(profile.main) + 4) & ~1;
  const inBattle = callback === profile.battle ||
    Boolean(profile.tasks && (u8(iwram(profile.main) + 0x439) & 2));
  const save = u32(iwram(profile.saveBlock1));
  const party = includeParty && variant && save >= 0x02000000 && save <= 0x0203ef00
    ? readParty(data, ewram, save, profile, inBattle) : undefined;
  if (profile.townMap && callback === profile.townMap)
    return { active: false, inBattle: false, townMap: true, party };
  if (callback !== profile.overworld)
    return { active: false, inBattle, atMenu: profile.menus.includes(callback), party };

  const avatar = ewram(profile.avatar);
  const objectId = u8(avatar + 5);
  if (save < 0x02000000 || save >= 0x0203fff8 || objectId >= 16)
    return { active: false };
  const object = ewram(profile.objects) + 0x24 * objectId;
  const spriteId = u8(object + 4);
  if (!(u8(object) & 1) || !(u8(object + 2) & 1) || spriteId >= 64)
    return { active: false };
  const sprite = ewram(profile.sprites) + 0x44 * spriteId;
  const spriteFlags = u8(sprite + 0x3e);
  if (!(spriteFlags & 1)) return { active: false };
  const flags = u8(avatar);
  const action = u8(object + 0x1c);
  const camera = ewram(profile.camera);
  const moving = u8(avatar + 3) !== 0;
  let fieldMenu = false;
  if (profile.tasks) {
    for (let i = 0; i < 16; i++) {
      const task = iwram(profile.tasks) + i * 40;
      if (u8(task + 4) && (u32(task) & ~1) === profile.startMenuTask) {
        fieldMenu = true;
        break;
      }
    }
  }
  const movementState =
    flags & 8
      ? "surf"
      : flags & 6
        ? "bike"
        : !moving
          ? "idle"
          : action >= 0x3d && action <= 0x44
            ? "run"
            : "walk";

  return {
    active: true,
    inBattle: false,
    busy: fieldMenu || Boolean(u8(iwram(profile.scriptBusy))),
    fieldMenu,
    route1IntroDone: Boolean(profile.mailbox && u8(ewram(profile.mailbox) + 153)),
    fading: Boolean(profile.paletteFade && (u8(ewram(profile.paletteFade) + 7) & 0x80)),
    party,
    mapGroup: u8(ewram(save) + 4),
    mapNum: u8(ewram(save) + 5),
    x: s16(object + 0x10),
    y: s16(object + 0x12),
    elevation: u8(object + 0x0b) & 15,
    ...(profile.townMap && profile.mapHeader ? {regionSection:u8(ewram(profile.mapHeader) + 0x14)} : {}),
    facing: u8(object + 0x18) & 15,
    gender: u8(avatar + 7),
    movementState,
    screenX:
      s16(sprite + 0x20) +
      s16(sprite + 0x24) +
      (spriteFlags & 2 ? s16(camera) : 0),
    screenY:
      s16(sprite + 0x22) +
      s16(sprite + 0x26) +
      (spriteFlags & 2 ? s16(camera + 2) : 0),
  };
}

function render(layer, screen, local, players, native) {
  const canvas = screen.querySelector("#game canvas");
  if (!canvas || !local?.active || (native && (local.fading || local.fieldMenu))) {
    layer.replaceChildren();
    return;
  }
  const bounds = canvas.getBoundingClientRect();
  const parent = screen.getBoundingClientRect();
  const scale = Math.min(bounds.width / 240, bounds.height / 160);
  const left = bounds.left - parent.left + (bounds.width - 240 * scale) / 2;
  const top = bounds.top - parent.top + (bounds.height - 160 * scale) / 2;
  const markers = [];
  const tiles = new Map();

  for (const peer of players.values()) {
    if (peer.mapGroup !== local.mapGroup || peer.mapNum !== local.mapNum)
      continue;
    // Match native interaction: elevation zero connects levels.
    if (peer.elevation && local.elevation && peer.elevation !== local.elevation)
      continue;
    const x = local.screenX + (peer.x - local.x) * 16;
    const y = local.screenY + (peer.y - local.y) * 16;
    if (x < 0 || x >= 240 || y < 0 || y >= 160) continue;
    const marker = document.createElement("span");
    marker.className = "remote-player";
    marker.style.left = left + x * scale + "px";
    const tile = peer.x + ':' + peer.y;
    const overlap = tiles.get(tile) || 0;
    tiles.set(tile, overlap + 1);
    marker.style.top = top + (y - (native ? 10 : 0)) * scale - overlap * 15 + "px";
    if (native) {
      marker.className = "native-player-label";
      marker.style.setProperty("--label-hue", parseInt(peer.playerId.slice(0, 4), 16) % 360);
      const icon = peer.inBattle ? "⚔ " : peer.busy ? "💬 " : "";
      marker.textContent = icon + peer.nickname;
      markers.push(marker);
      if (markers.length === 8) break;
      continue;
    }
    const direction = ["", "↓", "↑", "←", "→"][peer.facing] || "•";
    marker.textContent =
      direction +
      " " +
      peer.nickname +
      (peer.inBattle ? " · batalha" : peer.busy ? " · ocupado" : "");
    markers.push(marker);
  }
  layer.replaceChildren(...markers);
}

function createMailbox(manager,{symbols:nativeSymbols,mailboxBytes}) {
  const magic = 0x434f4f50;
  const signature = 0x4557524d;
  const movement = ["idle", "walk", "run", "bike", "surf"];
  let candidates = [];
  let address;
  let version = 0;
  let interactionSequence;
  let incomingId;
  let incomingSequence;
  const serializedOffset = (0x21000 + nativeSymbols.mailbox - 0x02000000) / 4;
  const matches = (words, index) => words[index] === magic && words[index + 4] === signature &&
    (words[index - serializedOffset] >>> 8) !== 0x010000;

  return {
    selectLiveAddress() {
      if (address !== undefined || candidates.length === 0) return;
      // Capture before getState(): serialization may mirror the live heartbeat
      // into heap buffers that masquerade as a second mailbox.
      const words = new Uint32Array(manager.Module.HEAPU8.buffer);
      const live = candidates.filter(([index, heartbeat]) =>
        matches(words, index) && words[index + 3] !== heartbeat);
      if (live.length === 1) address = live[0][0];
    },
    observe(local) {
      if (!local?.active || address !== undefined) return;
      const words = new Uint32Array(manager.Module.HEAPU8.buffer);
      candidates = [];
      for (let index = 0; index < words.length - 37; index++) {
        if (matches(words, index)) candidates.push([index, words[index + 3]]);
      }
    },
    updateTownMap(peers,local) {
      if (mailboxBytes !== TOWN_MAP_BYTES || address === undefined) return;
      const heap = manager.Module.HEAPU8;
      if (address * 4 + mailboxBytes > heap.byteLength ||
          !matches(new Uint32Array(heap.buffer),address)) return;
      // The region-map screen pauses the field handshake. Refresh only its coarse marker tail.
      const data = new DataView(heap.buffer,address * 4,mailboxBytes);
      if (!hasNativeTownMap(data)) return;
      version = (version + 2) >>> 0 || 2;
      data.setUint32(4, version - 1, true);
      writeNativeTownMap(data,peers.values(),local);
      data.setUint32(4, version, true);
    },
    update(local, peers, story, incoming, feedback) {
      if (!local?.active) return;
      const heap = manager.Module.HEAPU8;
      const words = new Uint32Array(heap.buffer);
      if (address !== undefined && !matches(words, address)) address = undefined;
      if (address === undefined) return;

      const offset = address * 4;
      if (offset + mailboxBytes > heap.byteLength) return;
      const data = new DataView(heap.buffer, offset, mailboxBytes);
      version = (version + 2) >>> 0 || 2;
      data.setUint32(4, version - 1, true);
      if (mailboxBytes === TOWN_MAP_BYTES) writeNativeTownMap(data,peers.values(),local);
      heap.fill(0, offset + 20, offset + 148);
      let index = 0;
      const names = [];
      for (const peer of peers.values()) {
        if (peer.mapGroup !== local.mapGroup || peer.mapNum !== local.mapNum) continue;
        const entry = 20 + index * 16;
        data.setUint8(entry, 1);
        data.setUint8(entry + 1, peer.mapGroup);
        data.setUint8(entry + 2, peer.mapNum);
        data.setUint8(entry + 3, peer.elevation);
        data.setInt16(entry + 4, peer.x, true);
        data.setInt16(entry + 6, peer.y, true);
        data.setUint8(entry + 8, peer.facing);
        data.setUint8(entry + 9, peer.busy ? 5 : Math.max(0, movement.indexOf(peer.movementState)));
        data.setUint8(entry + 10, peer.gender);
        data.setUint8(entry + 11, Number(peer.inBattle));
        data.setUint32(entry + 12, parseInt(peer.playerId.slice(0, 8), 16), true);
        if (mailboxBytes>=UX_V1_BYTES) names.push(peer.nickname);
        if (++index === 8) break;
      }
      if (story) {
        data.setUint8(148, story.taken);
        data.setUint8(149, story.flags);
        data.setUint8(151, story.mine);
        data.setUint8(150, story.version);
      }
      if (!story) {
        data.setUint8(160, 0);
        if (mailboxBytes>=UX_V1_BYTES) writeNativeUx(data,names,null,feedback);
        data.setUint32(4, version, true);
        return;
      }
      const seq = data.getUint8(155);
      const interaction = interactionSequence !== undefined && seq !== interactionSequence
        ? { mode: data.getUint8(154), target: data.getUint32(156, true) } : null;
      interactionSequence = seq;
      let answer;
      if (incoming && incoming.id !== incomingId) {
        incomingId = incoming.id;
        incomingSequence = (data.getUint8(161) % 255) + 1;
        data.setUint8(163, 0);
        data.setUint8(161, incomingSequence);
      }
      data.setUint8(160, incoming?.mode || 0);
      if (incoming && data.getUint8(162) === incomingSequence && data.getUint8(163)) {
        answer = data.getUint8(163);
        data.setUint8(163, 0);
      }
      if (mailboxBytes>=UX_V1_BYTES) writeNativeUx(data,names,incoming,feedback);
      data.setUint32(4, version, true);
      return { request: data.getUint8(152), interaction, answer };
    },
  };
}

export function startMap(manager, room, rom, checkpoint, roomSave) {
  const status = document.querySelector("#map-status");
  const profile = nativeProfileFor(rom);
  if (rom !== speedchoice && !profile) {
    status.textContent =
      "Esta ROM não sincroniza os avatares. Para jogar junto, salve no jogo e abra a ROM Coop pela sala em vez de selecionar um arquivo.";
    return;
  }
  const screen = document.querySelector(".screen");
  const layer = document.createElement("div");
  layer.className = "remote-layer";
  const native = profile ? createMailbox(manager,profile) : null;
  const nativeUx = profile?.mailboxBytes === UX_V1_BYTES;
  const notice = document.createElement('p');
  notice.className = 'game-interaction-notice';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  screen.append(layer, notice);
  let noticeTimer;
  function interactionNotice(message) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    notice.hidden = !message;
    if (message) noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
  }
  const peers = new Map();
  let socket;
  let campaignDuel;
  if (native && roomSave) {
    const campaignRoot = screen.querySelector('#game');
    const pause = createCampaignDuelPause({
      getEmulator:() => window.EJS_emulator,
      getCampaignRoot:() => campaignRoot,
    });
    const surface = attachCampaignDuelSurface({
      host:screen, document, window,
      connect: callbacks => connectCampaignArena({...callbacks,room,location,WebSocket,
        onEnd(event) {
          if (!campaignDuel?.arenaEnded(event.reason)) callbacks.onEnd(event);
        },
      }),
      suspendCampaign: () => campaignDuel.active,
      resumeCampaign: () => campaignDuel.surfaceReturned(),
    });
    campaignDuel = createCampaignDuelClient({
      surface,
      notify:interactionNotice,
      send(message) {
        if (socket?.readyState !== WebSocket.OPEN) return false;
        socket.send(JSON.stringify(message));
        return true;
      },
      hold() {
        if (!pause.enter()) throw Object.assign(new Error('Não foi possível pausar a campanha.'),{code:'local_unavailable'});
        let saveHold;
        let releaseCheckpoint;
        try {
          saveHold = roomSave.holdForDuel();
          if (!saveHold) { pause.leave(); return null; }
          releaseCheckpoint = checkpoint?.holdForDuel();
          layer.hidden = true;
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({type:'player_hidden',seq:++seq}));
          }
          return {revision:saveHold.revision,release() {
            releaseCheckpoint?.();
            saveHold.release();
            layer.hidden = false;
            previous = '';
            lastSent = 0;
            lastSentMap = undefined;
            pause.leave();
            campaignRoot?.querySelector('canvas')?.focus();
          }};
        } catch (error) {
          releaseCheckpoint?.();
          saveHold?.release();
          pause.leave();
          throw error;
        }
      },
    });
  }
  const interactionModes = ['trade', 'duel', 'npc-duo'];
  let incomingInvite;
  let feedback;
  let feedbackSequence = 0;
  const reportNative = code => {
    if (!nativeUx || !code) return false;
    feedbackSequence = feedbackSequence % 255 + 1;
    feedback = {sequence:feedbackSequence,code};
    return true;
  };
  let local;
  let lastMap;
  let previous = "";
  let lastSent = 0;
  let lastSentMap;
  let seq = 0;
  let elevationCandidate;
  let lastParty = "";
  let lastPartyAt = 0;
  const partyPanel = profile ? showParty() : null;
  const storyPanel = document.querySelector('#story-panel');
  const storyStatus = document.querySelector('#story-status');
  const starterButtons = [...storyPanel.querySelectorAll('[data-starter]')];
  let playerId;
  let storyState;
  let storyVersion = 0;
  let lastRequest = 0;
  const starterKeys = ['bulbasaur', 'charmander', 'squirtle'];
  function mailboxStory() {
    const taken = storyState?.startersTaken;
    return {
      taken: starterKeys.reduce((mask, key, index) => mask | (taken?.[key] ? 1 << index : 0), 0),
      flags: (storyState?.sharedFlags.pokedex ? 1 : 0) | (storyState?.sharedFlags.route1_intro_done ? 2 : 0),
      mine: starterKeys.findIndex(key => taken?.[key] && taken[key] === playerId) + 1,
      version: storyVersion || 1,
    };
  }
  let canReserve = false;
  function showStory() {
    storyPanel.hidden = !storyState;
    if (!storyState) return;
    const reserved = Object.values(storyState.startersTaken).includes(playerId);
    for (const button of starterButtons) {
      const owner = storyState.startersTaken[button.dataset.starter];
      button.disabled = Boolean(owner) || reserved || !canReserve;
      button.textContent = button.dataset.label + (owner === playerId ? ' (seu)' : owner ? ' (reservado)' : '');
    }
    const milestones = [];
    if (storyState.sharedFlags.pokedex) milestones.push('Pokédex entregue');
    if (storyState.sharedFlags.route1_intro_done) milestones.push('Encontro da Rota 1 concluído');
    document.querySelector('#story-milestone').textContent = milestones.join(' · ') || 'Aguardando os primeiros marcos da sala.';
  }
  for (const button of starterButtons) {
    button.onclick = () => {
      if (socket?.readyState === WebSocket.OPEN) {
        storyStatus.textContent = '';
        socket.send(JSON.stringify({ type: 'starter_claim', starter: button.dataset.starter }));
      }
    };
  }
  let checkpointSample;
  let townMapOrigin;
  let ready = false;
  let stopped = false;

  function connect() {
    if (stopped) return;
    const url = new URL("/api/map", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(url);
    status.textContent = "Conectando presença no mapa…";
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: "join", ...room, rom }));
    socket.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      if (event.type?.startsWith('campaign_duel_')) { campaignDuel?.receive(event); return; }
      if (event.type === "snapshot") {
        playerId = event.playerId;
        ready = true;
        previous = "";
        peers.clear();
        lastSent = 0;
        lastSentMap = undefined;
        lastParty = "";
        partyPanel?.snapshot(event.party || [], event.feed || []);
        for (const peer of event.players) peers.set(peer.playerId, { ...peer, seen: performance.now() });
        status.textContent = "Presença no mapa conectada.";
      }
      if (event.type === "player_state" && event.seq > (peers.get(event.playerId)?.seq ?? 0)) {
        peers.set(event.playerId, { ...event, seen: performance.now() });
      }
      if (event.type === "player_left") {
        peers.delete(event.playerId);
        native?.update(local, peers, mailboxStory(), incomingInvite, feedback);
      }
      if (event.type === "party_update") partyPanel?.update(event);
      if (event.type === "party_left") partyPanel?.remove(event.playerId);
      if (event.type === "interaction_invite") {
        if (event.status === 'pending' && event.incoming)
          incomingInvite = { id: event.id, mode: interactionModes.indexOf(event.mode) + 1, nickname:event.nickname };
        else if (incomingInvite?.id === event.id) incomingInvite = undefined;
        if (reportNative(inviteFeedbackCode(event))) return;
        if (event.status === 'pending' && !event.incoming) interactionNotice('Convite enviado.');
        if (!event.nativeCampaign && event.status === 'expired') interactionNotice('O convite expirou.');
        if (!event.nativeCampaign && event.status === 'declined') interactionNotice('O convite foi recusado.');
        if (!event.nativeCampaign && event.status === 'accepted' && event.mode === 'npc-duo') interactionNotice('Convite de dupla aceito.');
      }
      if (event.type === "interaction_error" && !reportNative(inviteFeedbackCode(event))) interactionNotice(event.message);
      if (event.type === "journey_event") partyPanel?.event(event);
      if (event.type === "story_state_update") {
        const sharedDex = storyState && !storyState.sharedFlags.pokedex && event.state.sharedFlags.pokedex;
        const sharedRoute = storyState && !storyState.sharedFlags.route1_intro_done && event.state.sharedFlags.route1_intro_done;
        storyState = event.state;
        storyVersion = (storyVersion % 255) + 1;
        if (sharedDex) storyStatus.textContent = 'Cena da sala: Pokédex entregue.';
        else if (sharedRoute) storyStatus.textContent = 'Cena da sala: encontro da Rota 1 concluído.';
        showStory();
      }
      if (event.type === "story_error") storyStatus.textContent = event.message;
      render(layer, screen, local, peers, native);
    };
    socket.onclose = (event) => {
      campaignDuel?.disconnected();
      ready = false;
      peers.clear();
      native?.updateTownMap(peers);
      incomingInvite = undefined;
      storyState = null;
      canReserve = false;
      showStory();
      partyPanel?.snapshot([], []);
      native?.update(local, peers);
      layer.replaceChildren();
      if ([1008, 4001].includes(event.code)) {
        stopped = true;
        checkpoint?.stop();
        status.textContent =
          "Sessão de mapa encerrada. Recarregue para reconectar.";
      } else if (!stopped) {
        status.textContent = "Reconectando presença no mapa…";
        setTimeout(connect, 1500);
      }
    };
  }

  connect();
  checkpoint?.start(() => checkpointSample);
  const timer = setInterval(() => {
    if (stopped || campaignDuel?.active || (!ready && !checkpoint)) return;
    try {
      const now = performance.now();
      for (const [id, peer] of peers) if (now - peer.seen > 3500) peers.delete(id);
      const partyDue = Boolean(partyPanel && now - lastPartyAt >= 200);
      native?.selectLiveAddress();
      const bytes = manager.getState();
      const previousLocal = local;
      local = readMapState(bytes, rom, partyDue);
      // Keep the last verified field origin through Bag/menu transitions. The
      // overworld fallback clears separately so the player is not a ghost.
      if (local.active && local.regionSection!==undefined) townMapOrigin = {...local};
      if (ready && local.townMap) native?.updateTownMap(peers,townMapOrigin);
      // Clear cached positions on recap without changing the story mailbox.
      if (local.recap && !previousLocal?.recap) {
        townMapOrigin = undefined;
        native?.updateTownMap(new Map());
        native?.update(lastMap ?? previousLocal, new Map());
      }
      const signal = local.recap ? undefined : native?.update(
        previousLocal, peers, mailboxStory(), incomingInvite, feedback,
      );
      const request = signal?.request;
      let nativeIntent;
      if (ready && signal?.interaction) {
        const { target, mode } = signal.interaction;
        const matches = [...peers.values()].filter(peer => parseInt(peer.playerId.slice(0, 8), 16) === target);
        // Never start the old browser-only proposal (it could leave players unable
        // to complete consent). Native trade requires its own end-to-end handoff.
        if (mode === 1) interactionNotice('A troca ainda não está disponível dentro do jogo.');
        if (mode !== 1 && matches.length === 1 && (mode === 4 || interactionModes[mode - 1])) {
          nativeIntent = { type: 'interaction_start', source: 'native-field', target: matches[0].playerId,
            mode: mode === 4 ? 'npc-duo' : interactionModes[mode - 1],
            ...(mode === 4 ? { trainer: 'route3-janice' } : {}) };
        }
      }
      if (ready && signal?.answer && incomingInvite) {
        socket.send(JSON.stringify({ type: 'interaction_reply', source:'native-field', id: incomingInvite.id, action: signal.answer === 1 ? 'accept' : 'decline' }));
        incomingInvite = undefined;
      }
      if (ready && request && request !== lastRequest && storyState &&
          previousLocal?.mapGroup === 4 && previousLocal?.mapNum === 3) {
        const starter = starterKeys[request - 1];
        if (starter) socket.send(JSON.stringify({ type: 'starter_claim', starter }));
        lastRequest = request;
      } else if (request === 0) lastRequest = 0;
      const inLab = Boolean(local.active && !local.fading && local.mapGroup === 4 && local.mapNum === 3);
      if (inLab !== canReserve) {
        canReserve = inLab;
        showStory();
      }
      // Keep the checkpoint metadata aligned with the native snapshot, not its smoothed presence.
      if (checkpoint) checkpointSample = local.recap ? null : { bytes, state: { ...local } };
      if (!ready) return;
      if (partyDue) {
        lastPartyAt = now;
        if (local.party) {
          const position = local.active ? local : lastMap;
          const activity = local.inBattle ? "battle" : !local.active || local.fieldMenu ? "menu" : local.busy ? "dialogue" : "explore";
          const update = { ...local.party, activity, mapGroup: position?.mapGroup ?? null, mapNum: position?.mapNum ?? null,
            route1IntroDone: Boolean(position?.route1IntroDone) };
          const key = JSON.stringify(update);
          if (key !== lastParty && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "party_update", ...update }));
            lastParty = key;
          }
        }
      }
      native?.observe(local);
      if (local.active) {
        const sameMap = lastMap?.mapGroup === local.mapGroup && lastMap?.mapNum === local.mapNum;
        if (sameMap && lastMap.elevation !== local.elevation && elevationCandidate !== local.elevation) {
          elevationCandidate = local.elevation;
          local.elevation = lastMap.elevation;
        } else {
          elevationCandidate = undefined;
        }
        lastMap = local;
      }
      if ((local.atMenu || local.recap) && lastMap) {
        lastMap = null;
        previous = '';
        elevationCandidate = undefined;
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ type: 'player_hidden', seq: ++seq }));
        lastSentMap = undefined;
      }
      const state = local.active
        ? local
        : lastMap && {
            ...lastMap,
            busy: true,
            inBattle: Boolean(local.inBattle),
            movementState: "idle",
          };
      if (state) {
        const { screenX, screenY, active, party, fading, fieldMenu, route1IntroDone, ...fields } = state;
        const map = (fields.mapGroup << 8) | fields.mapNum;
        const encoded = JSON.stringify(fields);
        const transition = map !== lastSentMap;
        if (socket.readyState === WebSocket.OPEN &&
            (nativeIntent || transition || now - lastSent >= 1000 || (encoded !== previous && now - lastSent >= 100))) {
          socket.send(JSON.stringify({ type: "player_state", ...fields, seq: ++seq }));
          previous = encoded;
          lastSent = now;
          lastSentMap = map;
        }
      }
      if (local.active) {
        const nearby = [...peers.values()].filter(peer => peer.mapGroup === local.mapGroup && peer.mapNum === local.mapNum).length;
        status.textContent = 'Coop ativo · ' + nearby + (nearby === 1 ? ' jogador remoto no mapa' : ' jogadores remotos no mapa');
      }
      // Send the most recent facing and tile before the mailbox request.
      if(nativeIntent && local.active && socket.readyState === WebSocket.OPEN){
        socket.send(JSON.stringify(nativeIntent));
      }
      render(layer, screen, local, peers, native);
    } catch (error) {
      clearInterval(timer);
      stopped = true;
      socket.close();
      status.textContent = "Não foi possível ler a memória do mapa.";
      console.error(error);
    }
  }, 33);
  window.addEventListener(
    "pagehide",
    () => {
      stopped = true;
      campaignDuel?.disconnected();
      clearInterval(timer);
      clearTimeout(noticeTimer);
      socket.close();
    },
    { once: true },
  );
}
