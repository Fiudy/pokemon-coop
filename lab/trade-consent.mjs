import { isRoomCode } from '../room-code.js';
import { createHash } from 'node:crypto';

const opaqueId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const saveKey = value => typeof value === 'string' && value.length >= 1 && value.length <= 512 &&
  value.isWellFormed() && !value.includes('\0');
const validRevision = value => Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER;
const sameSelection = (a,b) => b && a.saveKey === b.saveKey && a.saveRevision === b.saveRevision &&
  a.fingerprint === b.fingerprint && a.slot === b.slot;

// Detached, synchronous consent gate. The caller supplies server-authenticated playerId;
// resolveSelection reads the canonical save and returns its monotonic revision and the
// SHA-256 fingerprint of the first 80 bytes of the selected native party record.
// Still requires independent proof of a native exchange and CAS in the atomic store.
export function createTradeConsent({ id, room, rom, players, resolveSelection, expiresAt = Infinity, now = Date.now }) {
  if (!opaqueId(id) || !isRoomCode(room) ||
      !digest(rom) || !Array.isArray(players) || players.length !== 2 ||
      !opaqueId(players[0]) || !opaqueId(players[1]) || players[0] === players[1] ||
      typeof resolveSelection !== 'function' || typeof now !== 'function' ||
      !(expiresAt === Infinity || (Number.isSafeInteger(expiresAt) && expiresAt >= 0))) {
    throw new TypeError('Invalid trade consent context');
  }

  const participants = [...players];
  const selections = [null,null];
  const confirmed = new Set();
  let version = 0;
  let terminal;
  let grant = null;

  function currentProposal() {
    if (!selections.every(Boolean)) return null;
    const fields = selections.map(({ playerId, saveKey, saveRevision, slot, fingerprint }) =>
      [playerId, saveKey, saveRevision, slot, fingerprint]);
    return createHash('sha256').update(JSON.stringify([id,room,rom,version,fields])).digest('hex');
  }

  function phase() {
    if (!terminal && now() >= expiresAt) terminal = 'expired';
    return terminal || 'open';
  }

  // Internal snapshot: only slots and booleans are exposed; no save keys or fingerprints.
  function snapshot() {
    return Object.freeze({
      version,
      phase: phase(),
      proposal: currentProposal(),
      slots: Object.freeze(selections.map(selection => selection?.slot ?? null)),
      confirmed: Object.freeze(participants.map(playerId => confirmed.has(playerId))),
    });
  }

  function result(status, grant) {
    return Object.freeze({ status, state: snapshot(), ...(grant && { grant }) });
  }

  function lookup(seat, slot) {
    const playerId = participants[seat];
    const found = resolveSelection(playerId, slot);
    if (!found || !saveKey(found.saveKey) || !validRevision(found.saveRevision) || !digest(found.fingerprint)) return null;
    return Object.freeze({ playerId, saveKey:found.saveKey, saveRevision:found.saveRevision, slot, fingerprint:found.fingerprint });
  }

  function bump() {
    version++;
    confirmed.clear();
  }

  function refresh() {
    const invalid = selections.flatMap((item, seat) =>
      item && !sameSelection(item,lookup(seat,item.slot)) ? [seat] : []);
    if (!invalid.length) return false;
    for (const seat of invalid) selections[seat] = null;
    bump();
    return true;
  }

  return Object.freeze({
    snapshot,
    // Internal handoff recovery while this instance lives. Do not dispatch
    // again from a duplicate confirmation or expose the grant to a browser.
    granted: () => grant,
    offer({ playerId, version: expectedVersion, slot } = {}) {
      const seat = participants.indexOf(playerId);
      if (seat < 0) return { status:'forbidden' };
      const state = phase();
      if (state !== 'open') return result(state);
      if (refresh() || expectedVersion !== version) return result('stale');
      if (!Number.isInteger(slot) || slot < 0 || slot > 5) return result('unavailable');
      const item = lookup(seat, slot);
      if (!item || item.saveKey === selections[seat ^ 1]?.saveKey) return result('unavailable');
      if (selections[seat] && sameSelection(selections[seat],item)) return result('unchanged');
      selections[seat] = item;
      bump();
      return result('offered');
    },
    confirm({ playerId, proposal } = {}) {
      if (!participants.includes(playerId)) return { status:'forbidden' };
      const state = phase();
      if (state === 'granted') return result(proposal === grant.proposal ? 'already_granted' : 'stale');
      if (state !== 'open') return result(state);
      if (refresh() || !digest(proposal) || proposal !== currentProposal()) return result('stale');
      if (confirmed.has(playerId)) return result('already_confirmed');
      confirmed.add(playerId);
      if (confirmed.size !== 2) return result('confirmed');
      terminal = 'granted';
      grant = Object.freeze({
        id, room, rom, proposal, changes:Object.freeze([...selections]),
      });
      return result('granted', grant);
    },
    cancel({ playerId } = {}) {
      if (!participants.includes(playerId)) return { status:'forbidden' };
      if (phase() === 'open') {
        terminal = 'cancelled';
        confirmed.clear();
      }
      return result(terminal);
    },
  });
}
