import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '');

function harness({auto, joined=true, search='', success=true}) {
  const nodes = new Map(), fetches = [], scripts = [];
  function makeNode() {
    const listeners=new Map();
    return {hidden:false,disabled:false,addEventListener:(k,v)=>listeners.set(k,v),
      fire:(k,ev)=>listeners.get(k)?.(ev), querySelector:()=>get('#load'), remove(){}};
  }
  function get(id) { if(!nodes.has(id)) nodes.set(id,makeNode());return nodes.get(id); }
  get('#game').hidden=true;
  get('#room-start-rom').hidden=true;
  let grant;
  let locked=false;
  const ctx={
    File, URL, URLSearchParams, Uint8Array, joinedRoom:joined, isNativeRom: id => id === '0'.repeat(64),
    mapRoom:joined ? {code:'0123456789abcdef',secret:'synthetic'} : null,
    location:{search}, window:{setTimeout:()=>0,clearTimeout:()=>{}},
    crypto:{subtle:{digest:async()=>new Uint8Array(32)}},
    document:{querySelector:get, documentElement:{dataset:{autoRom:auto?'yes':undefined}},
      createElement:makeNode,head:{append:n=>scripts.push(n)}},
    attachCompactGame:()=>({
      canStart:()=>!locked, markStarting(){if(locked)return false;locked=true;return true;}, markIdle(){locked=false;},
    }),
    fetch:(...args)=>{fetches.push(args);return new Promise(resolve=>{grant=()=>resolve(new Response(new Uint8Array(192),{status:success?200:404}));});},
    prepareRoomSave:async()=>null,prepareCheckpoint:async()=>null,
  };
  vm.runInNewContext(source,ctx);
  return {get,fetches,scripts,locked:()=>locked,flush:async()=>{grant();await new Promise(r=>setImmediate(r));}};
}

test('fixed room starts once and reserves popup ownership while downloading',async()=>{
  const h=harness({auto:true});
  assert.equal(h.fetches.length,1);
  assert.equal(h.get('#rom-form').hidden,true);
  assert.equal(h.locked(),true);
  await h.get('#room-start-rom').fire('click');
  assert.equal(h.fetches.length,1);
  await h.flush();
  assert.equal(h.scripts.length,1);
  assert.equal(h.get('#game').hidden,false);
  assert.equal(h.locked(),true);
});

test('launcher and manual ROM are opt-outs; compact popup stays autoplay',()=>{
  for(const search of ['?inicio=manual','?rom=manual','?rom=manual&janela=compacta']) {
    assert.equal(harness({auto:true,search}).fetches.length,0);
  }
  assert.equal(harness({auto:false,search:'?janela=compacta'}).fetches.length,1);
  assert.equal(harness({auto:false}).fetches.length,0);
  assert.equal(harness({auto:true,joined:false}).fetches.length,0);
});

test('failed download unlocks and exposes manual fallback and retry',async()=>{
  const h=harness({auto:true,success:false});
  await h.flush();
  assert.equal(h.locked(),false);
  assert.equal(h.get('#rom-form').hidden,false);
  assert.equal(h.get('#room-start-rom').disabled,false);
  assert.equal(h.get('#room-start-rom').hidden,false);
  assert.equal(h.scripts.length,0);
});
