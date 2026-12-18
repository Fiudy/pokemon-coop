import {createHash} from 'node:crypto';
import {speedchoice} from '../map.js';
import {nativeRom} from '../native-profile.js';

const physicalRoms = [speedchoice,nativeRom];
const fields = ['room','playerId','rom','bytes'];
const roomId = /^[0-9a-f]{16}$/;
const playerIdPattern = /^[0-9a-f]{64}$/;
const maxLegacyBytes = 512*1024;
const error = (code,message)=>Object.assign(new Error(message),{code});
const invalidSource = ()=>error('MIGRATION_INVALID_SOURCE','Expected an identified legacy/native save source');

// Offline preflight only. No network, storage, migration marker, session or
// checkpoint changes. Preserve accepted historical bytes even when a separate
// gameplay validator would disqualify that save from native trade. Callers must
// enumerate verified physical files and apply this plan behind a writer fence.
export function preflightCampaignSaveMigration(entries) {
  if(!Array.isArray(entries))throw invalidSource();
  const canonical = new Map();
  for(const entry of entries){
    if(!entry || typeof entry!=='object' || Object.keys(entry).length!==fields.length ||
        !fields.every(field=>Object.hasOwn(entry,field)))throw invalidSource();
    const {room,playerId,rom,bytes} = entry;
    if(typeof room!=='string' || room.length!==16 || !roomId.test(room) ||
        typeof playerId!=='string' || playerId.length!==64 || !playerIdPattern.test(playerId) ||
        !physicalRoms.includes(rom) || !(bytes instanceof Uint8Array) ||
        !bytes.byteLength || bytes.byteLength>maxLegacyBytes)throw invalidSource();
    const key = [room,playerId,speedchoice].join(':');
    const data = Buffer.from(bytes);
    const digest = createHash('sha256').update(data).digest('hex');
    const source = Object.freeze({rom,digest});
    const prior = canonical.get(key);
    if(prior){
      if(prior.sources.has(rom)){
        throw error('MIGRATION_DUPLICATE_SOURCE','Repeated physical save source');
      }
      if(!prior.bytes.equals(data)){
        throw error('MIGRATION_ALIAS_CONFLICT','Canonical save aliases have different bytes');
      }
      prior.sources.set(rom,source);
    }else{
      canonical.set(key,{key,digest,bytes:data,sources:new Map([[rom,source]])});
    }
  }
  return Object.freeze([...canonical.keys()].sort().map(key=>{
    const {bytes,digest,sources} = canonical.get(key);
    return Object.freeze({key,digest,bytes,
      sources:Object.freeze(physicalRoms.flatMap(rom=>sources.has(rom)?[sources.get(rom)]:[]))});
  }));
}
