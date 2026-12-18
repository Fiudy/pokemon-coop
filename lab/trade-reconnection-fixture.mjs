import {buildTradeSave} from './trade-replay.mjs';
import {checksum} from './duel-fixture.mjs';
import {readCampaignPartySnapshot} from './duel-campaign-party.mjs';

// Boot-only fixture; never use an arena SRAM file as authoritative campaign
// storage. Transfer the exact party, owner identity and monotonic generation
// from each input; locations in the scratch cartridge are still synthetic.
export function makeTradeReconnectionFixture(seat, campaign){
  const {party,trainer,generation}=readCampaignPartySnapshot(campaign);
  if(party.length<2 || generation>0xfffffffc)throw Error('Unsupported reconnect fixture');
  const base=buildTradeSave(seat);
  base.writeUInt32LE(trainer,0x0a);
  base.writeUInt16LE(checksum(base.subarray(0,0xf24)),0xff6);
  base[0x1034]=party.length;
  base.fill(0,0x1038,0x1038+600);
  party.forEach((mon,slot)=>mon.copy(base,0x1038+slot*100));
  base.writeUInt16LE(checksum(base.subarray(0x1000,0x1f80)),0x1ff6);
  const fixture=Buffer.from(base);
  fixture.fill(255,0,28*4096);
  for(let section=0;section<14;section++){
    const offset=((generation%2)*14+section)*4096;
    base.copy(fixture,offset,section*4096,(section+1)*4096);
    fixture.writeUInt32LE(generation,offset+0xffc);
  }
  return fixture;
}
