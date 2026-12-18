import { isNativeRom } from './native-profile.js';
import { attachCompactGame } from './compact-game.js';
import { prepareCheckpoint } from './checkpoint.js';
import { readMapState, startMap } from './map.js';
import { joinedRoom, mapRoom, prepareRoomSave } from './rooms.js';
const emulatorPath = 'https://cdn.emulatorjs.org/4.2.3/data/';
const form = document.querySelector('#rom-form');
const romInput = document.querySelector('#rom');
const loadButton = form.querySelector('button');
const changeButton = document.querySelector('#change-rom');
const game = document.querySelector('#game');
const roomStart=document.querySelector('#room-start-rom');
const status = document.querySelector('#status');
const compact = attachCompactGame({
  button: document.querySelector('#compact-mode'),
  windowButton: document.querySelector('#compact-window'),
  status: document.querySelector('#compact-status'),
  focusGame() {
    if (!window.EJS_emulator?.started) return;
    const arena = game.closest('.screen')?.querySelector('.campaign-duel-surface');
    const canvas = arena
      ? (arena.dataset.phase === 'running' ? arena.querySelector('canvas') : null)
      : game.querySelector('canvas');
    if (!canvas || game.hidden || (!arena && game.inert)) return;
    if (!canvas.hasAttribute('tabindex')) canvas.tabIndex = -1;
    canvas.focus({preventScroll:true});
  },
});

// The small window starts its own game only from the idle launcher. The
// launcher does not start another runtime or switch rooms while it owns it.
document.querySelector('#room-form').addEventListener('submit', event => {
  if (!compact.canStart()) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);

changeButton.addEventListener('click', () => {
  const url = new URL(location.href);
  if (joinedRoom) url.searchParams.set('rom', 'manual');
  location.assign(url.href);
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await loadRom(romInput.files[0], false);
});

async function loadRom(rom, automatic, reserved = false) {
  if (!rom || !/\.gba$/i.test(rom.name) || rom.size < 192 || rom.size > 32 * 1024 * 1024) {
    status.textContent = 'Selecione um arquivo .gba válido de até 32 MiB.';
    return;
  }

  if (!reserved && !compact.markStarting()) return;

  if(roomStart)roomStart.hidden=true;
  loadButton.disabled = true;
  romInput.disabled = true;
  status.textContent = 'Preparando o emulador…';

  try {
    // A ROM continua sendo um objeto File local. O hash dá ao save um nome
    // estável, inclusive se o jogador renomear o arquivo.
    const bytes = await rom.arrayBuffer();
    const digest = crypto.subtle
      ? new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      : (await import('/vendor/sha2.js')).sha256(new Uint8Array(bytes));
    const gameName = Array.from(digest, byte =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    if (automatic && !isNativeRom(gameName)) throw new Error('SHA-256 da ROM coop incompatível.');

    const restoreRoomSave = await prepareRoomSave(gameName);
    const checkpoint = mapRoom && isNativeRom(gameName)
      ? await prepareCheckpoint(mapRoom, gameName, restoreRoomSave).catch(() => null) : null;
    const emulatorName = mapRoom ? gameName + '-' + mapRoom.code + '-' + mapRoom.secret.slice(0, 12) : gameName;
    const emulatorRom = mapRoom ? new File([rom], emulatorName + '.gba') : rom;

    const timeout = window.setTimeout(() => {
      status.textContent = 'O emulador está demorando para carregar. Você pode tentar novamente.';
    }, 30000);

    Object.assign(window, {
      EJS_player: '#game',
      EJS_core: 'mgba',
      EJS_pathtodata: emulatorPath,
      EJS_gameUrl: emulatorRom,
      EJS_gameName: emulatorName,
      EJS_startOnLoaded: automatic,
      EJS_ready() {
        if (restoreRoomSave) {
          window.EJS_emulator.on('saveDatabaseLoaded', fs => restoreRoomSave.preload(fs, emulatorName));
        }
        window.clearTimeout(timeout);
        status.textContent = automatic ? 'ROM Coop carregada. Iniciando…' : 'Use o botão do emulador para iniciar o jogo.';
      },
      async EJS_onGameStart() {
        status.textContent = joinedRoom ? 'Em jogo na sala.' : 'Em jogo. Os saves ficam neste navegador.';
        try {
          const manager = window.EJS_emulator.gameManager;
          restoreRoomSave?.start(manager);
          await checkpoint?.restore(manager, () => readMapState(manager.getState(), gameName));
          if (mapRoom) startMap(manager, mapRoom, gameName, checkpoint, restoreRoomSave);
        } catch {
          status.textContent = 'Falha ao restaurar o save da sala. Recarregue antes de jogar.';
        }
      }
    });

    const loader = document.createElement('script');
    loader.src = emulatorPath + 'loader.js';
    loader.addEventListener('error', () => {
      compact.markIdle();
      window.clearTimeout(timeout);
      status.textContent = 'Não foi possível baixar o emulador. Use “Trocar ROM” para tentar novamente.';
    });
    form.hidden = true;
    game.hidden = false;
    changeButton.hidden = false;
    document.head.append(loader);
  } catch (error) {
    compact.markIdle();
    status.textContent = error.message;
    romInput.disabled = false;
    loadButton.disabled = false;
  }
}


async function loadDefaultRom() {
  if (!mapRoom || roomStart?.disabled || !compact.markStarting()) return;
  if (roomStart) roomStart.disabled = true;
  status.textContent = 'Baixando ROM Coop da sala…';
  form.hidden = true;
  try {
    const response = await fetch('/api/rom/default?room=' + mapRoom.code, {
      headers: { Authorization: 'Bearer ' + mapRoom.secret }
    });
    if (!response.ok) throw new Error('ROM Coop indisponível. Selecione um arquivo .gba.');
    await loadRom(new File([await response.blob()], 'pokefirered-speedchoice-coop.gba'), true, true);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    if (game.hidden) {
      compact.markIdle();
      form.hidden=false;
      if(roomStart){roomStart.disabled=false;roomStart.hidden=false;}
    }
  }
}

const entryOptions = new URLSearchParams(location.search);
const manualRom = entryOptions.get('rom') === 'manual';
const compactWindow = entryOptions.get('janela') === 'compacta';
const fixedRoom = document.documentElement.dataset.autoRom === 'yes';
const manualStart = entryOptions.get('inicio') === 'manual';
if (fixedRoom && !manualRom) form.hidden = true;
if (joinedRoom && !manualRom) {
  if (roomStart) {
    roomStart.hidden = false;
    roomStart.addEventListener('click', loadDefaultRom);
  }
  if (compactWindow || (fixedRoom && !manualStart)) void loadDefaultRom();
}
