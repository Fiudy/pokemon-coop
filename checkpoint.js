import { checkpointFormat, inspectCheckpoint } from './checkpoint-format.js';
import { nativeProfileFor } from './native-profile.js';

const status = () => document.querySelector('#checkpoint-status');

function isWhiteoutRecovery(sample, rom) {
  const { state, bytes } = sample;
  const nativeSymbols = nativeProfileFor(rom)?.symbols;
  if (!nativeSymbols || !state.active || !state.busy || state.fading ||
      state.fieldMenu || state.movementState !== 'idle' || !inspectCheckpoint(bytes)) return false;
  // IWRAM sScriptContext1 and the return-address range of the two recovery
  // scripts for the pinned ROM, not an inference from map or battle status.
  // Include nested healing and message calls, but never the field-poison script.
  const ram = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const iwram = address => 16 + 0x19000 + address - 0x03000000;
  // Before the script begins, a native task prints the recovery notice. Its
  // two text phases already have the final map/position and a valid window.
  const taskBase = iwram(nativeSymbols.tasks);
  for (let i = 0; i < 16; i++) {
    const task = taskBase + i * 40;
    if (ram.getUint8(task + 4) && (ram.getUint32(task, true) & ~1) === nativeSymbols.whiteoutHealTask) {
      const phase = ram.getUint16(task + 8, true);
      if (phase === 1 || phase === 4) return true;
    }
  }
  const context = iwram(nativeSymbols.scriptContext);
  const depth = ram.getUint8(context);
  const mode = ram.getUint8(context + 1);
  if (depth > 20 || (mode !== 1 && mode !== 2)) return false;
  const inRecovery = ptr => ptr >= nativeSymbols.whiteoutHealScript && ptr < nativeSymbols.fieldPoisonScript;
  if (inRecovery(ram.getUint32(context + 8, true))) return true;
  for (let i = 0; i < depth; i++) {
    if (inRecovery(ram.getUint32(context + 12 + i * 4, true))) return true;
  }
  return false;
}

function checkpointDatabase() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pokecoop-resume', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('sessions');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function storage(db, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('sessions', mode);
    const request = action(transaction.objectStore('sessions'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function prepareCheckpoint(room, rom, save) {
  const path = '/api/rooms/' + room.code + '/checkpoint/' + rom;
  const key = [room.code, room.secret, rom].join(':');
  const options = new URLSearchParams(location.search);
  const bypass = options.get('resume') === 'sav';
  const period = Math.max(5000, Math.min(60000, Number(document.querySelector('#room-session').dataset.checkpointMs) || 15000));
  const db = await checkpointDatabase().catch(() => null);
  const local = db && await storage(db, 'readonly', store => store.get(key)).catch(() => null);
  const request = (method, data, revision, signal) => fetch(path, {
    method, signal, headers: {
      Authorization: 'Bearer ' + room.secret,
      ...(revision && { 'If-Match': revision }),
      ...(data && { 'X-Checkpoint-Meta': JSON.stringify(data.meta), 'Content-Type': 'application/octet-stream' }),
    }, body: data?.bytes
  });

  let remote;
  let remoteRevision = null;
  try {
    const response = await request('GET', null, null, AbortSignal.timeout(2500));
    if ([200, 204, 404].includes(response.status)) remoteRevision = response.headers.get('ETag') || 'none';
    if (response.status === 200) {
      remote = { meta: JSON.parse(response.headers.get('X-Checkpoint-Meta')), bytes: new Uint8Array(await response.arrayBuffer()) };
    }
  } catch {
    // Local checkpoint remains available if the checkpoint route is offline.
  }
  const rev = save.revision();
  const candidates = [remote, local].filter(entry => entry && entry.meta.format === checkpointFormat &&
    entry.meta.saveRevision === rev && inspectCheckpoint(entry.bytes));
  candidates.sort((a, b) => {
    const left = a.meta, right = b.meta;
    if (left.captureSession && left.captureSession === right.captureSession &&
        Number.isSafeInteger(left.captureSequence) && Number.isSafeInteger(right.captureSequence)) {
      return right.captureSequence - left.captureSequence;
    }
    return right.updatedAt - left.updatedAt;
  });
  const selected = candidates[0];

  let paused = bypass;
  let duelHold = false;
  let pending;
  let lastUpload = performance.now();
  let lastLocal = -1000;
  let lastKey;
  let stableMap;
  let stableSince = 0;
  let returningFromBattle = false;
  let latest;
  let dirty = false;
  let urgent = false;
  let recoveryKey;
  const captureSession = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0')).join('');
  let captureSequence = 0;

  async function upload() {
    if (!dirty || pending || paused || duelHold || !latest || !remoteRevision) return;
    const current = latest;
    urgent = false;
    pending = (async () => {
      try {
        const response = await request('PUT', current, remoteRevision, AbortSignal.timeout(5000));
        if (response.ok) {
          remoteRevision = (await response.json()).revision;
          if (latest === current) dirty = false;
        } else if (response.status === 409) {
          remoteRevision = null;
        }
      } catch {
        // The already queued local transaction is the reload fallback.
      } finally {
        lastUpload = performance.now();
        pending = null;
        if (urgent) void upload();
      }
    })();
    await pending;
  }

  function record(sample, source, now) {
    const { mapGroup, mapNum, x, y, elevation } = sample.state;
    if (!inspectCheckpoint(sample.bytes)) return;
    latest = {
      bytes: sample.bytes,
      meta: { format: checkpointFormat, source, mapGroup, mapNum, x, y, elevation,
        updatedAt: Date.now(), saveRevision: save.revision(), captureSession, captureSequence: ++captureSequence },
    };
    dirty = true;
    lastKey = [mapGroup, mapNum, x, y, elevation, latest.meta.saveRevision].join(':');
    lastLocal = now;
    if (db) storage(db, 'readwrite', store => store.put(latest, key)).catch(() => {});
  }

  return {
    holdForDuel() {
      duelHold = true;
      const button = document.querySelector('#checkpoint-reset');
      const previous = button.disabled;
      button.disabled = true;
      return () => { duelHold = false; button.disabled = previous; };
    },
    stop() {
      paused = true;
    },
    async restore(manager, readPosition) {
      if (bypass || !selected) return;
      try {
        const expected = inspectCheckpoint(manager.getState());
        const actual = inspectCheckpoint(selected.bytes);
        if (!expected || expected.core !== actual.core || expected.crc !== actual.crc) throw new Error('Formato incompatível');
        manager.loadState(selected.bytes);
        for (let attempt = 0; attempt < 30; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const current = readPosition();
          if (current.active && current.mapGroup === selected.meta.mapGroup &&
              current.mapNum === selected.meta.mapNum &&
              current.x === selected.meta.x && current.y === selected.meta.y &&
              current.elevation === selected.meta.elevation) {
            status().textContent = 'Sessão retomada do checkpoint.';
            return;
          }
        }
        throw new Error('O núcleo não retomou a posição registrada.');
      } catch (error) {
        console.warn('Checkpoint:', error.message);
        manager.restart();
        status().textContent = 'Checkpoint indisponível. Iniciando pelo Save do Menu.';
      }
    },
    start(readSample) {
      const button = document.querySelector('#checkpoint-reset');
      button.hidden = false;
      if (bypass) {
        const url = new URL(location.href);
        url.searchParams.delete('resume');
        history.replaceState(null, '', url);
        paused = false;
        status().textContent = 'Iniciado pelo Save do Menu.';
      }

      button.onclick = async () => {
        if (duelHold) return;
        paused = true;
        button.disabled = true;
        await pending;
        try {
          if (remoteRevision) {
            const deleted = await request('DELETE', null, remoteRevision, AbortSignal.timeout(3000));
            if (!deleted.ok) throw new Error('Não foi possível descartar o checkpoint da sala.');
          }
          if (db) await storage(db, 'readwrite', store => store.delete(key));
          const url = new URL(location.href);
          url.searchParams.set('resume', 'sav');
          location.assign(url);
        } catch (error) {
          status().textContent = error.message;
          paused = false;
          button.disabled = false;
        }
      };

      const tick = exit => {
        if (paused || duelHold) return;
        try {
          const sample = readSample();
          if (!sample) return;
          const state = sample.state;
          const now = performance.now();
          if (isWhiteoutRecovery(sample, rom)) {
            const keyNow = [state.mapGroup, state.mapNum, state.x, state.y, state.elevation, save.revision()].join(':');
            if (keyNow !== recoveryKey) {
              record(sample, 'battle', now);
              recoveryKey = keyNow;
              urgent = true;
              void upload();
            } else if (dirty && now - lastUpload >= period) {
              void upload();
            }
            returningFromBattle = false;
            stableSince = 0;
            return;
          }
          recoveryKey = undefined;
          if (!state.active || state.busy || state.fading) {
            if (state.inBattle) returningFromBattle = true;
            stableSince = 0;
            return;
          }
          const map = state.mapGroup + ':' + state.mapNum;
          if (!stableSince || stableMap !== map) {
            stableSince = now;
            stableMap = map;
          }
          if (now - stableSince < 180) return;
          const changedMap = latest && map !== latest.meta.mapGroup + ':' + latest.meta.mapNum;
          const keyNow = [state.mapGroup, state.mapNum, state.x, state.y, state.elevation, save.revision()].join(':');
          const due = now - lastUpload >= period;
          if (exit || changedMap || returningFromBattle || due || (keyNow !== lastKey && now - lastLocal >= 750)) {
            record(sample, exit ? 'exit' : changedMap ? 'map' : returningFromBattle ? 'battle' : 'interval', now);
          }
          if (exit || changedMap || returningFromBattle || due) upload();
          returningFromBattle = false;
        } catch {
          // Skip an unavailable core snapshot during startup or shutdown.
        }
      };

      setInterval(() => tick(false), 250);
      window.addEventListener('pagehide', () => tick(true));
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') tick(true);
      });
    },
  };
}
