import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { nativeRom, isNativeRom } from '../native-profile.js';
import { checkpointFormat } from '../checkpoint-format.js';
import { speedchoice } from '../map.js';
import { canStartNativeInteraction } from '../native-interaction.mjs';
import { isCurrentNativeDuelPair } from './native-invitation-gate.mjs';

const previewFile=process.env.POKECOOP_PREVIEW_TEST_ROM;
const arenaFile=process.env.POKECOOP_LEGACY_TEST_ROM;
const romHash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function harness(t,romFile,duelRomFile) {
  const root=await mkdtemp(join(tmpdir(),'pokecoop-rom-profile-'));
  const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('..',import.meta.url),stdio:['ignore','pipe','pipe'],
    env:{...process.env,HOST:'127.0.0.1',PORT:'0',ROOM_DATA:root,ROOM_ROM_FILE:romFile,
      POKECOOP_DEFAULT_ROOM:'',POKECOOP_CAMPAIGN_DUEL:'1',POKECOOP_DUEL_ASSETS:'profiles-harness',
      POKECOOP_DUEL_ROM_FILE:duelRomFile||''}});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}
    await rm(root,{recursive:true,force:true});
  });
  let output='';
  const port=await new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{output+=chunk;const match=/HTTP port: (\d+)/.exec(output);if(match)resolve(match[1]);});
    child.on('error',reject);
    child.on('exit',code=>reject(Error('Server exited: '+code)));
  });
  const fetchAt=(path,options)=>fetch('http://127.0.0.1:'+port+path,options);
  const room=await fetchAt('/api/rooms',{method:'POST'}).then(r=>r.json());
  const membership=await fetchAt('/api/rooms/'+room.code+'/join',{method:'POST',body:JSON.stringify({name:'QA'})}).then(r=>r.json());
  return {fetchAt,room:room.code,headers:{Authorization:'Bearer '+membership.secret}};
}

test('authenticated default delivers the actual allowlisted preview digest while unrelated ROMs cannot use checkpoint', {skip:!previewFile,timeout:25000},async t=>{
  const rom=romHash(await readFile(previewFile));
  assert.notEqual(rom,nativeRom);
  assert.equal(isNativeRom(rom),true);
  const h=await harness(t,previewFile);
  const request='/api/rom/default?room='+h.room;
  assert.equal((await h.fetchAt(request)).status,401);
  const response=await h.fetchAt(request,{headers:h.headers});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('etag'),'"'+rom+'"');
  assert.equal(romHash(Buffer.from(await response.arrayBuffer())),rom);
  assert.equal((await h.fetchAt(request,{headers:{...h.headers,'If-None-Match':'"'+rom+'"'}})).status,304);
  assert.equal((await h.fetchAt(request,{headers:{...h.headers,'If-None-Match':'"'+nativeRom+'"'}})).status,200);
  const roomPath='/api/rooms/'+h.room;
  const save=await h.fetchAt(roomPath+'/save/'+speedchoice,{method:'PUT',
    headers:{...h.headers,'If-Match':'none'},body:Buffer.from('disposable fixture')});
  assert.equal(save.status,200);
  const {revision:saveRevision}=await save.json();
  const meta={format:checkpointFormat,mapGroup:4,mapNum:0,x:15,y:12,elevation:3,source:'exit',saveRevision};
  const bytes=Buffer.alloc(16+0x61000);
  bytes.write('RASTATE',0,'ascii');bytes[7]=1;bytes.write('MEM ',8,'ascii');bytes.writeUInt32LE(0x61000,12);
  bytes.writeUInt32LE(0x01000000,16);bytes.writeUInt32LE(42,24);bytes.write('BPRE',44,'ascii');
  for(const sha of [nativeRom,rom]){
    const path=roomPath+'/checkpoint/'+sha;
    assert.equal((await h.fetchAt(path,{headers:h.headers})).status,404);
    const mismatch=await h.fetchAt(path,{method:'PUT',headers:{...h.headers,'If-Match':'none',
      'X-Checkpoint-Meta':JSON.stringify({...meta,saveRevision:'none'})},body:bytes});
    assert.equal(mismatch.status,412);
    const saved=await h.fetchAt(path,{method:'PUT',headers:{...h.headers,'If-Match':'none',
      'X-Checkpoint-Meta':JSON.stringify(meta)},body:bytes});
    assert.equal(saved.status,200);
    const restored=await h.fetchAt(path,{headers:h.headers});
    assert.equal(restored.status,200);
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()),bytes);
  }
  assert.equal((await h.fetchAt('/api/rooms/'+h.room+'/checkpoint/'+'f'.repeat(64),{headers:h.headers})).status,405);
  assert.equal((await h.fetchAt('/duel')).status,404);
  if(arenaFile){
    const verified=await harness(t,previewFile,arenaFile);
    assert.equal((await verified.fetchAt('/duel')).status,200);
    const wrong=await harness(t,previewFile,previewFile);
    assert.equal((await wrong.fetchAt('/duel')).status,404);
  }
});

test('same-preview profiles allow native interaction without mixing native builds', {skip:!previewFile},async()=>{
  const preview=romHash(await readFile(previewFile));
  const now=10000;
  const state={mapGroup:1,mapNum:1,x:4,y:4,elevation:3,facing:4,inBattle:false,busy:false};
  const from={id:'a',ws:{readyState:1},code:'0123456789abcdef',rom:preview,last:now,state};
  const to={...from,id:'b',state:{...state,x:5}};
  const legacy={...to,rom:nativeRom};
  assert.equal(canStartNativeInteraction(from,to,now),true);
  assert.equal(canStartNativeInteraction(from,legacy,now),false);
  assert.equal(isCurrentNativeDuelPair(new Map([['a',from],['b',to]]),from,to),true);
  assert.equal(isCurrentNativeDuelPair(new Map([['a',from],['b',legacy]]),from,legacy),false);
});
