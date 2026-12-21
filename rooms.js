import { isNativeRom } from './native-profile.js';
import { speedchoice } from './map.js';
import { isRoomCode } from './room-code.js';

const form = document.querySelector('#room-form');
const session = document.querySelector('#room-session');
const message = document.querySelector('#room-status');
const saveButton = document.querySelector('#room-save');
const entry = new URLSearchParams(location.search);
const roomCode = entry.get('sala')?.toLowerCase();
const code = isRoomCode(roomCode) ? roomCode : '';
const storageKey = room => 'pokecoop-room-' + room;
const secret = code && localStorage.getItem(storageKey(code));

async function api(path, options = {}) {
  const headers = new Headers(options.headers);
  if (secret) headers.set('Authorization', 'Bearer ' + secret);
  const response = await fetch(path, { ...options, headers });
  if (!response.ok && !(options.allowMissing && response.status === 404)) {
    const error = await response.json();
    throw new Error(error.error);
  }
  return response;
}

form.elements.code.value = code;
const firstRoomVisit = Boolean(code && !secret);
document.querySelector('#room-first-nudge').hidden = !firstRoomVisit;
if (firstRoomVisit || entry.get('lobby') === '1') {
  document.querySelector('#room-panel').open = true;
}
if (firstRoomVisit) {
  document.querySelector('#room-code-field').hidden = true;
  document.querySelector('#room-create').hidden = true;
  document.querySelector('#room-switch').hidden = false;
  document.querySelector('#room-join').textContent = 'Entrar nesta sala';
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = form.elements.name.value.trim();
  if (!name) return;
  const buttons = form.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true; });
  try {
    const room = firstRoomVisit ? code : event.submitter?.value === 'create'
      ? (await (await api('/api/rooms', { method: 'POST' })).json()).code
      : form.elements.code.value.trim().toLowerCase();
    if (!isRoomCode(room)) throw new Error('Informe o código do convite.');
    if (!localStorage.getItem(storageKey(room))) {
      const response = await api('/api/rooms/' + room + '/join', {
        method: 'POST', body: JSON.stringify({ name })
      });
      localStorage.setItem(storageKey(room), (await response.json()).secret);
    }
    const next = new URLSearchParams({sala:room});
    if (entry.get('janela') === 'compacta') next.set('janela','compacta');
    if (entry.get('rom') === 'manual') next.set('rom','manual');
    if (entry.get('inicio') === 'manual') next.set('inicio','manual');
    location.search = '?' + next.toString();
  } catch (error) {
    message.textContent = error.message;
    buttons.forEach(button => { button.disabled = false; });
  }
});

if (secret) {
  form.hidden = true;
  session.hidden = false;
  document.querySelector('#room-code').textContent = 'Sala ' + code;
  document.querySelector('#room-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(new URL('/?sala=' + code, location.href).href);
      message.textContent = 'Convite copiado.';
    } catch {
      message.textContent = 'Copie o endereço desta página para convidar.';
    }
  };
  const players = document.querySelector('#room-players');
  const heartbeat = async () => {
    try {
      const response = await api('/api/rooms/' + code + '/presence', { method: 'POST' });
      players.textContent = 'No lobby: ' + (await response.json()).players.join(', ');
    } catch {
      players.textContent = 'Conexão com a sala indisponível.';
    }
  };
  heartbeat();
  setInterval(heartbeat, 5000);
}

export const joinedRoom = Boolean(secret);
export const mapRoom = secret ? { code, secret } : null;

function hasCompleteGeneration(save) {
  // FireRed writes 14 sectors per generation across two alternating slots.
  if (save.byteLength < 28 * 4096) return false;
  const data = new DataView(save.buffer, save.byteOffset, save.byteLength);
  let newest;
  let sections = 0;
  for (let offset = 0; offset < 28 * 4096; offset += 4096) {
    if (data.getUint32(offset + 0xff8, true) !== 0x08012025) continue;
    const generation = data.getUint32(offset + 0xffc, true);
    const section = data.getUint16(offset + 0xff4, true);
    if (section >= 14) continue;
    if (newest === undefined || ((generation - newest) | 0) > 0) {
      newest = generation;
      sections = 0;
    }
    if (generation === newest) sections |= 1 << section;
  }
  return sections === 0x3fff;
}

export async function prepareRoomSave(rom) {
  if (!secret) return null;
  const saveRom = isNativeRom(rom) ? speedchoice : rom;
  const path = '/api/rooms/' + code + '/save/' + saveRom;
  const response = await api(path, { allowMissing: true });
  const remote = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  let revision = response.headers.get('ETag') || 'none';

  let preloaded = !remote;
  let beginDuelHold;
  let confirmedRevision;
  return {
    holdForDuel() { return beginDuelHold?.(); },
    confirmedRevision() { return confirmedRevision?.(); },
    revision: () => revision,
    preload(fs, emulatorName) {
      if (!remote) return;
      const folder = '/data/saves/mGBA';
      if (!fs.analyzePath(folder).exists) fs.mkdir(folder);
      fs.writeFile(folder + '/' + emulatorName + '.srm', remote);
      preloaded = true;
    },
    start(manager) {
      if (!preloaded) throw new Error('Save não preparado antes da inicialização do núcleo.');
      let baseline = remote || manager.getSaveFile()?.slice();
      let pending = false;
      let duelHold = false;

      async function upload(manual = false) {
        if (pending || duelHold) return;
        pending = true;
        saveButton.disabled = true;
        try {
          const save = manager.getSaveFile()?.slice();
          if (!save) {
            if (manual) message.textContent = 'Salve pelo menu do jogo antes de enviar.';
            return;
          }
          if (saveRom === speedchoice && !hasCompleteGeneration(save)) {
            if (manual) message.textContent = 'Aguarde o jogo concluir a gravação do save.';
            return;
          }
          const changed = !baseline || baseline.length !== save.length ||
            save.some((byte, index) => byte !== baseline[index]);
          if (!manual && !changed) return;
          const result = await api(path, {
            method: 'PUT', headers: { 'If-Match': revision }, body: save
          });
          revision = (await result.json()).revision;
          baseline = save;
          message.textContent = 'Save individual enviado para a sala.';
        } catch (error) {
          message.textContent = error.message;
        } finally {
          pending = false;
          saveButton.disabled = duelHold;
        }
      }

      confirmedRevision = () => {
        if (duelHold || pending || !/^"[a-f0-9]{64}"$/.test(revision)) return null;
        const liveSave = manager.getSaveFile()?.slice();
        if (!liveSave || !baseline || liveSave.length !== baseline.length ||
            liveSave.some((byte,index) => byte !== baseline[index])) return null;
        return revision;
      };
      beginDuelHold = () => {
        const confirmed = confirmedRevision();
        if (!confirmed) return null;
        duelHold = true;
        saveButton.disabled = true;
        return { revision: confirmed, release() {
          duelHold = false;
          saveButton.disabled = pending;
        }};
      };
      saveButton.disabled = false;
      saveButton.onclick = () => upload(true);
      setInterval(() => upload(), 12000);
      if (remote) message.textContent = 'Save individual restaurado da sala.';
    }
  };
}
