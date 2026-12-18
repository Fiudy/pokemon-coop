import { createHash } from 'node:crypto';
import { isNativeRom } from '../native-profile.js';
import { speedchoice } from '../map.js';
import { buildCampaignDuelFixture } from './duel-campaign-party.mjs';

const roomCode = value => typeof value==='string' && /^[0-9a-f]{16}$/.test(value);
const playerId = value => typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const acknowledged = value => (Number.isSafeInteger(value) && value>=1) ||
  (typeof value==='string' && /^"[0-9a-f]{64}"$/.test(value));
const expectedFields=['playerId','room','rom','saveRevision'];
const validMember = member => member && typeof member==='object' &&
  Object.keys(member).length===expectedFields.length &&
  expectedFields.every(field=>Object.hasOwn(member,field));
const fault = (code,message) => Object.assign(new Error(message),{code});

// Namespaces the canonical cartridge save, not the separate emulator checkpoint.
// The allowlisted native profiles share the base Speedchoice SRAM family.
export function campaignDuelSaveKey(room,player) {
  if (!roomCode(room) || !playerId(player)) throw fault('DUEL_CONTEXT_INVALID','Invalid campaign save context');
  return [room,player,speedchoice].join(':');
}

// A server-only constructor for a disposable pair. Authenticate the invitation
// and save acknowledgements in the caller, never from raw browser input. Supply
// an authoritative batch reader: separate sequential file reads are not a valid
// reader for this boundary. There is deliberately no worker, HTTP or write API.
export function prepareCampaignDuelSnapshot({ room, rom, players, store } = {}) {
  if (!roomCode(room) || !isNativeRom(rom) || !Array.isArray(players) || players.length!==2 ||
      typeof store?.read!=='function' || !Array.from(players).every(member=>
        validMember(member) && playerId(member.playerId) && member.room===room && member.rom===rom &&
        acknowledged(member.saveRevision)) || players[0].playerId===players[1].playerId) {
    throw fault('DUEL_CONTEXT_INVALID','Invalid authenticated duel context');
  }

  // Copy revisions and keys before handing the request to the trusted reader.
  const keys=players.map(member=>campaignDuelSaveKey(room,member.playerId));
  const revisions=players.map(member=>member.saveRevision);
  let rows;
  try { rows=store.read([...keys]); }
  catch { throw fault('DUEL_STORE_UNAVAILABLE','Campaign save source unavailable'); }
  if (!Array.isArray(rows) || rows.length!==2 || !Array.from(rows).every((row,seat)=>
    row?.key===keys[seat] && row.revision===revisions[seat])) {
    throw fault('DUEL_SAVE_CHANGED','A confirmed campaign save changed or is unavailable');
  }

  if (rows.some((row,seat)=>typeof revisions[seat]==='string' &&
      (!(row.bytes instanceof Uint8Array) || row.bytes.byteLength!==0x20000 ||
       revisions[seat]!=='"'+createHash('sha256').update(row.bytes).digest('hex')+'"'))) {
    throw fault('DUEL_SAVE_CHANGED','Campaign save does not match its acknowledged ETag');
  }

  try {
    return Object.freeze({scratchSaves:Object.freeze(rows.map((row,seat)=>buildCampaignDuelFixture(seat,row.bytes)))});
  } catch {
    throw fault('DUEL_SAVE_INVALID','A campaign team cannot enter the duel');
  }
}
