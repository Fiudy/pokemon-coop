import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { nativeRom } from '../native-profile.js';
import { loadDuelEngine } from './emulator.mjs';
import { playSteps } from './duel-replay.mjs';
import { buildTradeSave, tradeCenterBoot } from './trade-replay.mjs';
import { readNativeTradeMenu, createNativeTradeObserver } from './trade-native-observer.mjs';

const own = 0x54300;
function nativeFrame({menu=3,slot=0,peer=1,command=0,callback=0x0804d64d}={}){
  const bytes=new Uint8Array(0x61000);
  const data=new DataView(bytes.buffer);
  data.setUint32(0,0x01000007,true);
  data.setUint32(0x1c,0x45525042,true);
  data.setUint32(0x1c0f4,callback,true);
  data.setUint32(0x52da8,0x02000000+own-0x21000,true);
  data.setUint8(own+0x6f,menu);
  data.setUint8(own+0x35,slot);
  data.setUint8(own+0x7e,peer+6);
  data.setUint8(own+0x36,2);
  data.setUint8(own+0x37,2);
  data.setUint16(own+0x80,command,true);
  return bytes;
}

function simulation(){
  let frames;
  const engine={ snapshot(seat){return frames[seat];} };
  const observer=createNativeTradeObserver({engine,rom:nativeRom});
  function next(a,b){
    frames=[nativeFrame({slot:0,peer:1,...a}),nativeFrame({slot:1,peer:0,...b})];
    return observer.sample();
  }
  return {observer,next};
}

test('only the pinned native trade callback and a bounded live pointer can describe the open menu',()=>{
  const sample=nativeFrame({slot:1,peer:0,command:0xbbbb});
  assert.deepEqual(readNativeTradeMenu(sample),{menu:3,localSlot:1,remoteSlot:0,command:0xbbbb});
  assert.equal(readNativeTradeMenu(nativeFrame({callback:0x080565f4})),null);
  const malformedPointer=new DataView(sample.buffer);
  malformedPointer.setUint32(0x52da8,0x09000000,true);
  assert.equal(readNativeTradeMenu(sample),null);
  assert.equal(readNativeTradeMenu(new Uint8Array(32)),null);
  assert.throws(()=>createNativeTradeObserver({engine:{snapshot(){}},rom:'wrong'}),/pinned/);
});

test('an emulator snapshot from a separate VM realm retains its authentic Uint8Array brand',()=>{
  const exported=runInNewContext('Uint8Array.from(input)',{input:nativeFrame({slot:1,peer:0,command:0xbbbb})});
  assert.equal(exported instanceof Uint8Array,false);
  assert.deepEqual(readNativeTradeMenu(exported),{menu:3,localSlot:1,remoteSlot:0,command:0xbbbb});
});

test('settlement guard needs a mirrored real prompt, two menu responses, and master agreement',()=>{
  const {next}=simulation();
  assert.notEqual(next({menu:100,command:0xbbbb},{menu:100,command:0xbbbb}).phase,'approved');
  assert.notEqual(next({peer:0},{peer:1}).phase,'confirming','unmirrored offer is not accepted');
  assert.deepEqual(next({},{}),{phase:'confirming',slots:[0,1],approvals:[false,false]});
  assert.deepEqual(next({}, {menu:100,command:0xbbbb}),{phase:'confirming',slots:[0,1],approvals:[false,true]});
  assert.notEqual(next({menu:100,command:0xbbbb},{menu:100,command:0xbbbb}).phase,'approved');
  assert.deepEqual(next({menu:9,command:0xccdd},{menu:100,command:0xbbbb}),
    {phase:'approved',slots:[0,1],approvals:[true,true]});
});

test('native NO or rejection after one YES never looks like dual approval',()=>{
  const {next}=simulation();
  next({},{});
  next({}, {menu:100,command:0xbbbb});
  assert.equal(next({menu:100,command:0xbbcc},{menu:100,command:0xbbbb}).phase,'declined');
  assert.equal(next({menu:9,command:0xccdd},{menu:100,command:0xbbbb}).phase,'declined');
});

const assets=process.env.POKECOOP_LINK_ASSETS, romFile=process.env.POKECOOP_FIRERED_ROM;
const prepare = engine => {
  playSteps(engine,tradeCenterBoot);
  playSteps(engine,[
    '*U12,*A15,W100,*A,W80,*A,W105,*A,W120,*A,W160',
    'W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380,*A,W240,W900,*A25,W600',
    '*U36,0L,1R,W100,*U,W150,*A,W180,W420',
  ].join(','));
};
for(const secondDecision of ['approve','decline']){
  test('real native asymmetric slots and independent YES followed by '+secondDecision,{
    skip:!assets||!romFile,timeout:180000,
  },async()=>{
    const engine=await loadDuelEngine(assets,romFile,{scratchSaves:[0,1].map(buildTradeSave)});
    try{
      prepare(engine);
      const observer=createNativeTradeObserver({engine,rom:nativeRom});
      const observed=[];
      function push(){
        const value=observer.sample();
        const last=observed.at(-1);
        if(JSON.stringify(last)!==JSON.stringify(value))observed.push(value);
      }
      // This test driver supplies inputs one seat at a time; the observer has
      // only the read-only engine snapshot interface and cannot press a button.
      const playerInputs={setKeys:engine.setKeys,advance(){engine.advance();push();}};
      push();
      playSteps(playerInputs,'1R,W30,0A,W80,0D,0A,W90,1A,W80,1D,1A,W90,0A,W100');
      assert.deepEqual(observed.at(-1),{phase:'confirming',slots:[0,1],approvals:[false,false]});
      playSteps(playerInputs,'1A,W400');
      assert.deepEqual(observed.at(-1),{phase:'confirming',slots:[0,1],approvals:[false,true]});
      playSteps(playerInputs,secondDecision==='approve'?'0A,W450':'0B,W450');
      const finished=observed.at(-1);
      assert.equal(finished.phase,secondDecision==='approve'?'approved':'declined',JSON.stringify(observed));
      assert.deepEqual(finished.slots,[0,1]);
    }finally{engine.close();}
  });
}
