
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareCheckpoint} from '../checkpoint.js';
import {checkpointFormat} from '../checkpoint-format.js';
import {nativeRom} from '../native-profile.js';

const route={active:true,busy:false,fading:false,movementState:'idle',mapGroup:3,mapNum:19,x:24,y:21,elevation:3};
const home={...route,mapGroup:4,mapNum:0,x:15,y:12,busy:true};
function snapshot(ip=0, stack=[]) {
 const b=Buffer.alloc(16+0x61000);
 b.write('RASTATE',0,'ascii');b[7]=1;b.write('MEM ',8,'ascii');b.writeUInt32LE(0x61000,12);
 b.writeUInt32LE(0x01000000,16);b.writeUInt32LE(42,24);b.write('BPRE',44,'ascii');
 const ctx=16+0x19000+0x0eb0;
 b[ctx]=stack.length;b[ctx+1]=2;b.writeUInt32LE(ip,ctx+8);
 for(let i=0;i<stack.length;i++)b.writeUInt32LE(stack[i],ctx+12+i*4);
 return b;
}
function env(t,{local,remote,holdFirstPut=false}={}){
 let now=1000, timer, sample, resolves;
 let first=true;
 const writes=[],listeners={},status={},box={};
 const mocks={
   window:{addEventListener:(n,f)=>listeners[n]=f},
   document:{querySelector:s=>s==='#checkpoint-status'?status:s==='#checkpoint-reset'?box:{dataset:{}},addEventListener:(n,f)=>listeners[n]=f},
   location:{search:''},
   performance:{now:()=>now},
   setInterval:f=>{timer=f;return 1},
   setTimeout:f=>{queueMicrotask(f);return 1},
   indexedDB:{open(){
    let request={};request.result={transaction(){
     const tx={objectStore(){return {get(){const req={result:local};queueMicrotask(()=>tx.oncomplete());return req},put(v){local=v;const req={};queueMicrotask(()=>tx.oncomplete());return req}}}};
     return tx;
    }};
    queueMicrotask(()=>request.onsuccess());return request;
   }},
   fetch:async(path,opts)=>{
    if(opts.method==='GET')return remote?new Response(remote.bytes,{headers:{ETag:'"remote"', 'X-Checkpoint-Meta':JSON.stringify(remote.meta)}}):new Response(null,{status:404});
    assert.equal(opts.method,'PUT');const sent={meta:JSON.parse(opts.headers['X-Checkpoint-Meta']),bytes:opts.body,expected:opts.headers['If-Match']};writes.push(sent);
    if(holdFirstPut&&first){first=false;await new Promise(r=>resolves=r);}
    return Response.json({revision:'"after-'+writes.length+'"'});
   },
 };
 for(const [key,value] of Object.entries(mocks)){const d=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{value,configurable:true});t.after(()=>d?Object.defineProperty(globalThis,key,d):Reflect.deleteProperty(globalThis,key));}
 const flush=async()=>{for(let i=0;i<16;i++) await Promise.resolve()};
 return {writes,status,flush,start:async()=>{const c=await prepareCheckpoint({code:'qa',secret:'test-only'},nativeRom,{revision:()=> 'none'});c.start(()=>sample);return c},tick:async(state,bytes=snapshot(),delay=250)=>{now+=delay;sample={state,bytes};timer(); await flush()},local:()=>local, release:async()=>{resolves();await flush();}};
}

test('captures the actual whiteout dialogue while it is still busy, ahead of an in-flight route checkpoint',async t=>{
 const e=env(t,{holdFirstPut:true});await e.start();
 await e.tick(route);await e.tick(route,snapshot(),16000);
 assert.equal(e.writes.length,1);
 await e.tick({active:false,inBattle:true});
 const bytes=snapshot(0x081a9911);
 await e.tick(home,bytes);
 assert.deepEqual(e.local()?.bytes,bytes);
 assert.equal(e.local().meta.mapNum,0);
 assert.equal(e.local().meta.source,'battle');
 await e.release();
 assert.equal(e.writes.length,2);
 assert.equal(e.writes[1].meta.mapNum,0);
 assert.equal(e.writes[1].expected,'"after-1"');
});
test('recognizes a nested whiteout heal, but not an ordinary busy dialogue or field menu',async t=>{
 const e=env(t);await e.start();
 await e.tick(route);await e.tick(route,snapshot(),16000);
 await e.tick({...home,fieldMenu:true},snapshot(0x081a9911));
 await e.tick({...home,fading:true},snapshot(0x081a9911));
 await e.tick(home,snapshot(0x081a9940));
 await e.tick({...home,movementState:'walk'},snapshot(0x081a9911));
 assert.equal(e.writes.length,1);
 await e.tick(home,snapshot(0x08000a00,[0x081a9911]));
 assert.equal(e.writes.length,2);
 assert.equal(e.writes[1].meta.mapGroup,4);
});
test('cannot pick a late-committed older upload over the same session’s later capture',async t=>{
 const meta={format:checkpointFormat,saveRevision:'none',captureSession:'a'.repeat(32)};
 const old={meta:{...meta,...route,captureSequence:1,updatedAt:9000},bytes:snapshot()};
 const bytes=snapshot(0x081a9911);
 const recent={meta:{...meta,...home,captureSequence:2,updatedAt:8000},bytes};
 const e=env(t,{local:recent,remote:old});const c=await e.start();
 let loaded;
 await c.restore({getState:()=>old.bytes,loadState:state=>{loaded=state},restart(){}},()=>home);
 assert.deepEqual(loaded,bytes);
 assert.match(e.status.textContent,/retomada do checkpoint/i);
});


test('captures the task-driven whiteout text before the mother or nurse script starts', async t => {
 const e=env(t);await e.start();
 const task=16+0x19000+0x5090;
 for(const phase of [0,2,3,5,6]){
   const bytes=snapshot();
   bytes.writeUInt32LE(0x0807fd61,task);bytes[task+4]=1;bytes.writeUInt16LE(phase,task+8);
   await e.tick(home,bytes);
 }
 assert.equal(e.writes.length,0);
 const bytes=snapshot();
 bytes.writeUInt32LE(0x0807fd61,task);bytes[task+4]=1;bytes.writeUInt16LE(4,task+8);
 await e.tick(home,bytes);
 assert.equal(e.writes.length,1);
 assert.equal(e.writes[0].meta.mapNum,0);
});

