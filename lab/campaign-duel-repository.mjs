import { isRoomCode } from '../room-code.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { speedchoice } from '../map.js';

const fault=(code,message)=>Object.assign(new Error(message),{code});
const contextError=()=>fault('DUEL_REPOSITORY_CONTEXT','Expected two distinct canonical saves from one room');
const MAX_ROOM_SAVE=512*1024;

async function fileReadOptional(path) {
  try { return await readFile(path); }
  catch(error) {
    if(error?.code==='ENOENT')return null;
    throw error;
  }
}

function decodeKey(value) {
  const fields=typeof value==='string'?value.split(':'):[];
  if(fields.length!==3 || !isRoomCode(fields[0]) ||
      !/^[0-9a-f]{64}$/.test(fields[1]) || fields[2]!==speedchoice)throw contextError();
  return {room:fields[0],playerId:fields[1]};
}

// Read-only bridge for the current single-process file repository. Use the
// exact room root and the same Set used by every canonical SRAM writer. The
// locks are per original file path (not a checkpoint path) and out-of-process
// writes are not covered. Caller authenticates room membership and revisions.
export function createRoomSaveSnapshotRepository({ root, writes, readOptional=fileReadOptional }={}) {
  if(typeof root!=='string'||!root||!(writes instanceof Set)||typeof readOptional!=='function'){
    throw fault('DUEL_REPOSITORY_CONTEXT','Missing campaign save repository context');
  }
  return Object.freeze({
    async capture(requestedKeys){
      if(!Array.isArray(requestedKeys)||requestedKeys.length!==2)throw contextError();
      const keys=Array.from(requestedKeys);
      const [a,b]=keys.map(decodeKey);
      if(a.room!==b.room||a.playerId===b.playerId)throw contextError();
      const paths=[a,b].map(({room,playerId})=>join(root,room,playerId+'-'+speedchoice+'.sav'));

      // Cut across both files at one point, with no await between checking the
      // writer map and reserving both paths. A competing write retries normally.
      if(paths.some(path=>writes.has(path))){
        throw fault('DUEL_SAVE_BUSY','A campaign save is being written');
      }
      for(const path of paths)writes.add(path);
      let rows;
      try {
        const wholePair=await Promise.allSettled(paths.map(async (path,seat)=>{
          const value=await readOptional(path);
          if(value===null || value===undefined)return null;
          if(!(value instanceof Uint8Array)||value.byteLength>MAX_ROOM_SAVE)throw new Error('Invalid save payload');
          const bytes=Buffer.from(value);
          const revision='"'+createHash('sha256').update(bytes).digest('hex')+'"';
          return {key:keys[seat],revision,bytes};
        }));
        if(wholePair.some(result=>result.status!=='fulfilled')){
          throw fault('DUEL_STORE_UNAVAILABLE','Campaign save source unavailable');
        }
        rows=wholePair.map(result=>result.value);
      }finally{
        for(const path of paths)writes.delete(path);
      }

      // A disposable snapshot with the synchronous batch interface expected
      // by the fixture constructor. A consumer never gets raw file handles
      // and cannot read a different player or affect other consumers.
      return Object.freeze({
        read(pair){
          if(!Array.isArray(pair)||pair.length!==2||pair[0]!==keys[0]||pair[1]!==keys[1])throw contextError();
          return rows.map(row=>row ? {...row,bytes:Buffer.from(row.bytes)} : null);
        }
      });
    },
  });
}
