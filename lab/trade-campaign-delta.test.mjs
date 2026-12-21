import test from 'node:test';
import assert from 'node:assert/strict';
import { checksum } from './duel-fixture.mjs';
import { nativeRom } from '../native-profile.js';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { fingerprintPartyRecord } from './trade-native-settlement.mjs';
import { buildCampaignTradeScratchSaves, buildTradeSave } from './trade-replay.mjs';
import { buildCampaignTradeDelta } from './trade-campaign-delta.mjs';

const sectors=14;
const sector=4096;
const chunkLengths=[0xf24,0xf80,0xf80,0xf80,0xee8,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0x7d0];
const partyStart=0x38;
const recordSize=100;

function sectionOffset(bytes,generation,section){
  const bank=(generation%2)*sectors;
  for(let i=0;i<sectors;i++){
    const pos=(bank+i)*sector;
    if(bytes.readUInt16LE(pos+0xff4)===section)return pos;
  }
  throw Error('fixture section missing');
}
function writeCRC(bytes,generation,section){
  const start=sectionOffset(bytes,generation,section);
  bytes.writeUInt16LE(checksum(bytes.subarray(start,start+chunkLengths[section])),start+0xff6);
}
function makeSave(seat,generation,shift=0){
  const base=buildTradeSave(seat);
  const bytes=Buffer.from(base);
  bytes.fill(255,0,28*sector);
  for(let id=0;id<sectors;id++){
    const pos=((generation%2)*sectors+(id+shift)%sectors)*sector;
    base.copy(bytes,pos,id*sector,(id+1)*sector);
    bytes.writeUInt32LE(generation,pos+0xffc);
  }
  return bytes;
}
function accepted(images,slots=[0,0]){
  const before=images.map((bytes,seat)=>({key:'seat-'+seat,revision:seat+10,bytes}));
  const grant={id:'selective-delta',room:'a'.repeat(16),rom:nativeRom,proposal:'b'.repeat(64),
    changes:before.map(({key,revision,bytes},seat)=>({playerId:'p'+seat,saveKey:key,saveRevision:revision,slot:slots[seat],
      fingerprint:fingerprintPartyRecord(readCampaignPartySnapshot(bytes).party[slots[seat]])}))};
  return {grant,before};
}
function edited(trueInputs,slots=[0,0]){
  return trueInputs.map((source,seat)=>{
    const prior=readCampaignPartySnapshot(source);
    const nativeNext=(prior.generation+1)>>>0;
    const gameOutput=Buffer.from(source);
    // Deliberately simulate an output with additional unrelated native effects; it is never persisted verbatim.
    for(let id=0;id<sectors;id++){
      const pos=sectionOffset(source,prior.generation,id);
      const target=((nativeNext%2)*sectors+id)*sector;
      source.copy(gameOutput,target,pos,pos+sector);
      gameOutput.writeUInt32LE(nativeNext,target+0xffc);
    }
    const partner=readCampaignPartySnapshot(trueInputs[seat^1]).party[slots[seat^1]];
    partner.copy(gameOutput,sectionOffset(gameOutput,nativeNext,1)+partyStart+slots[seat]*recordSize);
    gameOutput[sectionOffset(gameOutput,nativeNext,1)+0x200]^=0xff;
    gameOutput[sectionOffset(gameOutput,nativeNext,13)+40]^=0xff;
    gameOutput[0x1ffff]^=0xff;
    writeCRC(gameOutput,nativeNext,1);
    writeCRC(gameOutput,nativeNext,13);
    return gameOutput;
  });
}

test('candidate takes only exchanged record and rebuilds a rotated next bank from each original logical save',()=>{
  const originals=[makeSave(0,2,5),makeSave(1,7,7)];
  originals[0][0x1ffff]=33;
  originals[1][0x1ffff]=88;
  const args={...accepted(originals),outputs:edited(originals)};
  const preservation=originals.map(bytes=>Buffer.from(bytes));
  const changes=buildCampaignTradeDelta(args);
  assert.deepEqual(originals,preservation);
  assert.equal(changes.length,2);

  for(const [seat,candidate] of changes.entries()){
    const original=originals[seat];
    const prior=readCampaignPartySnapshot(original);
    const newGeneration=(prior.generation+1)>>>0;
    const fresh=readCampaignPartySnapshot(candidate);
    assert.equal(fresh.generation,newGeneration);
    assert.deepEqual(fresh.party,[readCampaignPartySnapshot(originals[seat^1]).party[0],prior.party[1]]);
    const activeBank=prior.generation%2;
    const tail=(2*sectors)*sector;
    assert.deepEqual(candidate.subarray(activeBank*sectors*sector,(activeBank+1)*sectors*sector),
      original.subarray(activeBank*sectors*sector,(activeBank+1)*sectors*sector));
    assert.deepEqual(candidate.subarray(tail),original.subarray(tail));
    const shift=(sectionOffset(original,prior.generation,0)/sector)%sectors;
    assert.equal((sectionOffset(candidate,newGeneration,0)/sector)%sectors,(shift+1)%sectors);
    for(let id=0;id<sectors;id++){
      const before=sectionOffset(original,prior.generation,id);
      const after=sectionOffset(candidate,newGeneration,id);
      const actual=Buffer.from(candidate.subarray(after,after+sector));
      const expected=original.subarray(before,before+sector);
      expected.copy(actual,0xffc,0xffc,0x1000);
      if(id===1){
        expected.copy(actual,partyStart,partyStart,partyStart+recordSize);
        expected.copy(actual,0xff6,0xff6,0xff8);
      }
      assert.deepEqual(actual,expected,'all other bytes of logical sector '+id+' are identical');
    }
  }
});

test('opposite selected slot indexes preserve the correct teammate on both seats',()=>{
  const originals=[makeSave(0,2,1),makeSave(1,3,2)];
  const slots=[0,1];
  const output=buildCampaignTradeDelta({...accepted(originals,slots),outputs:edited(originals,slots)});
  const [a,b]=originals.map(bytes=>readCampaignPartySnapshot(bytes).party);
  assert.deepEqual(output.map(bytes=>readCampaignPartySnapshot(bytes).party),[[b[1],a[1]],[b[0],a[0]]]);
});

test('native scratch exports must be based on the exact campaign rosters', () => {
  const originals = [makeSave(0, 2), makeSave(1, 7)];
  const scratch = buildCampaignTradeScratchSaves(originals);
  const setup = { ...accepted(originals), outputs: edited(scratch) };
  assert.deepEqual(buildCampaignTradeDelta({ ...setup, scratchBefore: scratch })
    .map(save => readCampaignPartySnapshot(save).generation), [3, 8]);
  assert.throws(() => buildCampaignTradeDelta({ ...setup, scratchBefore: [scratch[1], scratch[0]] }),
    /scratch party does not match/);
});

test('candidate wraps an active generation 0xffffffff to a valid even bank',()=>{
  const originals=[makeSave(0,0xffffffff,9),makeSave(1,2,3)];
  const result=buildCampaignTradeDelta({...accepted(originals),outputs:edited(originals)});
  assert.equal(readCampaignPartySnapshot(result[0]).generation,0);
  assert.deepEqual(readCampaignPartySnapshot(result[0]).party[0],readCampaignPartySnapshot(originals[1]).party[0]);
});

test('a forged native party-only stat is rejected instead of being imported',()=>{
  const originals=[makeSave(0,2),makeSave(1,2)];
  const outputs=edited(originals);
  const latest=readCampaignPartySnapshot(outputs[0]).generation;
  const incoming=sectionOffset(outputs[0],latest,1)+partyStart;
  outputs[0][incoming+90]^=1;
  writeCRC(outputs[0],latest,1);
  assert.throws(()=>buildCampaignTradeDelta({...accepted(originals),outputs}),/party-only/);
});

test('rejects a changed grant or native output lacking the exact intentional exchange',()=>{
  const originals=[makeSave(0,2),makeSave(1,2)];
  const outputs=edited(originals);
  const args=accepted(originals);
  assert.throws(()=>buildCampaignTradeDelta({...args,grant:{...args.grant,rom:'c'.repeat(64)},outputs}),/native ROM/);
  assert.throws(()=>buildCampaignTradeDelta({...args,before:args.before.map((save,index)=>({
    ...save,revision:save.revision+index
  })),outputs}),/accepted offer/);
  assert.throws(()=>buildCampaignTradeDelta({...args,outputs:[outputs[0],originals[1]]}),/did not advance/);
});
