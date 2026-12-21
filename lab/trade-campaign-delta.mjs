import { checksum } from './duel-fixture.mjs';
import { nativeRom } from '../native-profile.js';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { verifyNativeTradeOutputs } from './trade-native-settlement.mjs';

const sectorBytes=0x1000;
const sectorsPerBank=14;
const flashBytes=0x20000;
const partySector=1;
const partyStart=0x38;
const recordLength=100;
const sectionSize=0xf80;

function flashImage(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.byteLength!==flashBytes)throw Error('Expected 128 KiB campaign FLASH images');
  return Buffer.from(bytes);
}

function rebuildNextBank(source,previous,selectedSlot,receivedRecord) {
  // The stock save writes all sections into the alternate bank and advances
  // the physical rotation. The caller already verified the complete old bank.
  const result=Buffer.from(source);
  const previousStart=(previous.generation%2)*sectorsPerBank;
  const nextGeneration=(previous.generation+1)>>>0;
  const nextStart=(nextGeneration%2)*sectorsPerBank;
  for(let index=0;index<sectorsPerBank;index++){
    const src=(previousStart+index)*sectorBytes;
    const target=(nextStart+(index+1)%sectorsPerBank)*sectorBytes;
    source.copy(result,target,src,src+sectorBytes);
    if(source.readUInt16LE(src+0xff4)===partySector){
      receivedRecord.copy(result,target+partyStart+selectedSlot*recordLength);
      result.writeUInt16LE(checksum(result.subarray(target,target+sectionSize)),target+0xff6);
    }
    result.writeUInt32LE(nextGeneration,target+0xffc);
  }
  return result;
}

// Private pure candidate generator. Never substitute the native whole export for
// canonical SRAM: no new Pokédex flags, warp, money, bag, checkpoints, box or
// another teammate ever come from that output. Persist only via dual CAS bound
// to the grant; no files, databases or browser inputs are accessed here.
export function buildCampaignTradeDelta({grant,before,outputs,scratchBefore}={}) {
  if (grant?.rom !== nativeRom) throw Error('Expected pinned native ROM');
  if (!Array.isArray(before)||before.length!==2||!Array.isArray(outputs)||outputs.length!==2||
      !Array.isArray(grant.changes)||grant.changes.length!==2||
      typeof grant.changes[0]?.saveKey!=='string'||typeof grant.changes[1]?.saveKey!=='string'||
      grant.changes[0].saveKey===grant.changes[1].saveKey) throw Error('Expected two distinct campaign saves');

  const snapshots=Array.from(before,entry=>({...entry,bytes:flashImage(entry?.bytes)}));
  const exports=Array.from(outputs,flashImage);
  const previous=snapshots.map(entry=>readCampaignPartySnapshot(entry.bytes));
  let nativeSnapshots = snapshots;
  if (scratchBefore !== undefined) {
    if (!Array.isArray(scratchBefore) || scratchBefore.length !== 2) throw Error('Expected two native scratch saves');
    nativeSnapshots = snapshots.map((entry, seat) => {
      const bytes = flashImage(scratchBefore[seat]);
      const { party } = readCampaignPartySnapshot(bytes);
      if (party.length !== previous[seat].party.length ||
          party.some((record, slot) => !record.equals(previous[seat].party[slot]))) {
        throw Error('Native scratch party does not match the approved campaign save');
      }
      return { ...entry, bytes };
    });
  }
  verifyNativeTradeOutputs({grant,before:nativeSnapshots,outputs:exports});
  const next=exports.map(readCampaignPartySnapshot);
  const received=[0,1].map(seat=>{
    const offered=previous[seat^1].party[grant.changes[seat^1].slot];
    const picked=next[seat].party[grant.changes[seat].slot];
    // Do not accept any unsupported native recalculation, arbitrary post-trade
    // HP/stat injection or party-only side effects in this narrow pilot.
    if (!picked.subarray(80).equals(offered.subarray(80))) {
      throw Error('Native exchange changed unsupported party-only data');
    }
    return picked;
  });
  return snapshots.map((entry,seat)=>
    rebuildNextBank(entry.bytes,previous[seat],grant.changes[seat].slot,received[seat]));
}
