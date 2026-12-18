import { createHash } from 'node:crypto';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';

// The growth block's position for each personality % 24, from pret/pokefirered GetSubstruct.
const growthOffsets = [0,0,0,0,0,0,1,1,2,3,2,3,1,1,2,3,2,3,1,1,2,3,2,3];
const fail = message => { throw new Error(message); };

export function fingerprintPartyRecord(mon) {
  if (!(mon instanceof Uint8Array) || mon.byteLength !== 100) throw new TypeError('Expected a FireRed party record');
  return createHash('sha256').update(mon.subarray(0,80)).digest('hex');
}

function recordIdentity(mon) {
  const pid = mon.readUInt32LE(0), ot = mon.readUInt32LE(4);
  const key = (pid ^ ot) & 0xffff;
  const offset = 32 + growthOffsets[pid % 24] * 12;
  const species = mon.readUInt16LE(offset) ^ key;
  const held = mon.readUInt16LE(offset + 2) ^ key;
  if (!species) fail('Native party has an empty species');
  return { primary: pid + ':' + ot, species, held };
}
export function previewTradeRecord(mon) {
  return {species:recordIdentity(mon).species,level:mon[84]};
}

const sameMon = (a,b) => a.primary === b.primary && a.species === b.species && a.held === b.held;
const newer = (a,b) => ((a-b)|0) > 0;
function validReceivedRecord(prior, received) {
  if ((prior[0x13] & 4) || prior[85] !== 0xff) return false; // eggs and mail are outside the lab pilot.
  const expected = Buffer.from(prior.subarray(0,80));
  const actual = Buffer.from(received.subarray(0,80));
  const pid = prior.readUInt32LE(0), ot = prior.readUInt32LE(4);
  const friendship = 32 + growthOffsets[pid % 24] * 12 + 9;
  // The in-game trade resets friendship to 70. The save reader independently
  // verifies both checksums, so compare the remaining boxed content exactly.
  expected[friendship] = 70 ^ (((pid ^ ot) >>> 8) & 0xff);
  expected.fill(0,0x1c,0x1e);
  actual.fill(0,0x1c,0x1e);
  return expected.equals(actual);
}

export function verifyNativeTradeOutputs({grant,before,outputs}) {
  if (!grant?.id || !grant?.proposal || !Array.isArray(grant.changes) || grant.changes.length !== 2 ||
      !Array.isArray(before) || before.length !== 2 || !Array.isArray(outputs) || outputs.length !== 2) {
    fail('Expected an accepted two-seat trade with both before/after saves');
  }
  const seats = [0,1].map(index=>{
    const selection = grant.changes[index], input = before[index];
    if (selection?.saveKey !== input?.key || selection?.saveRevision !== input?.revision ||
        !Number.isInteger(selection?.slot) || selection.slot < 0 || selection.slot >= 6) {
      fail('Prepared save does not match accepted offer');
    }
    const prior = readCampaignPartySnapshot(input.bytes);
    const next = readCampaignPartySnapshot(outputs[index]);
    const picked = prior.party[selection.slot];
    if (!picked || fingerprintPartyRecord(picked) !== selection.fingerprint) fail('Party record does not match accepted offer');
    if (prior.party.length !== next.party.length ||
        prior.trainer !== next.trainer || !newer(next.generation,prior.generation)) {
      fail('Native output did not advance both original saves');
    }
    for (let slot=0; slot<prior.party.length; slot++) {
      if (slot !== selection.slot && fingerprintPartyRecord(prior.party[slot]) !== fingerprintPartyRecord(next.party[slot])) {
        fail('Native output changed a Pokémon outside the agreed slots');
      }
    }
    const received = next.party[selection.slot];
    return { picked:recordIdentity(picked), received:recordIdentity(received), pickedRecord:picked, receivedRecord:received, prior, next };
  });
  const initialIDs = seats.flatMap(s=>s.prior.party.map(recordIdentity));
  const finalIDs = seats.flatMap(s=>s.next.party.map(recordIdentity));
  if (seats.some((s,index)=>!sameMon(s.received,seats[1-index].picked) ||
      initialIDs.filter(mon=>mon.primary===s.picked.primary).length!==1 ||
      finalIDs.filter(mon=>mon.primary===s.picked.primary).length!==1)) {
    fail('Native output did not exchange both selected Pokémon exactly once');
  }
  if (seats.some((s,index)=>!validReceivedRecord(seats[1-index].pickedRecord,s.receivedRecord))) {
    fail('Native output contains unexpected boxed data');
  }
}

// Lab only. The caller must own the frozen server-authorized grant and the original
// save snapshots. Before exposing this for campaign saves, validate the allowed
// non-party side effects (e.g. Dex/flags) and handle trade evolution explicitly.
export function settleNativeTrade(store,args) {
  verifyNativeTradeOutputs(args);
  return store.commit({id:args.grant.id, proposal:args.grant.proposal, changes:args.grant.changes.map(({saveKey,saveRevision},index)=>({
    key:saveKey, expected:saveRevision, bytes:args.outputs[index],
  }))});
}
