import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { attachDuelPilot } from './duel-gateway.mjs';
import { decodeDuelFrame, frameSize, pixelProtocol } from '../duel-pixels.js';

const room='a'.repeat(16);
const ids=['c'.repeat(64),'d'.repeat(64)];
const keys=['1'.repeat(48),'2'.repeat(48)];
const scratchSaves=()=>[Buffer.alloc(0x20000,1),Buffer.alloc(0x20000,2)];
const decode=([bytes])=>JSON.parse(bytes.toString());
const ticket=link=>new URL(link,'http://training.invalid').hash.slice(1);
const claim=(ticket,secret)=>JSON.stringify({ticket,room,secret});

async function isolated(options,run) {
  const server=createServer();
  const gateway=attachDuelPilot(server,options);
  const clients=[];
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='127.0.0.1:'+server.address().port;
  async function open(protocol) {
    const ws=new WebSocket('ws://'+base+'/api/duel',protocol ? [protocol] : [],{origin:'http://'+base});
    clients.push(ws);
    await once(ws,'open');
    return ws;
  }
  try {
    await run(gateway,open);
  } finally {
    for(const ws of clients)ws.terminate();
    gateway.close();
    await new Promise(resolve=>server.close(resolve));
  }
}

async function denied(open,payload,code=1008) {
  const ws=await open();
  const outcome=Promise.race([
    once(ws,'close').then(([value])=>value),
    once(ws,'message').then(()=> 'message'),
  ]);
  ws.send(payload);
  assert.equal(await outcome,code);
}

test('campaign seats are disabled unless campaign authentication is injected', {timeout:5000}, async ()=>{
  await isolated({},async(gateway,open)=>{
    assert.equal(gateway.reserveCampaign({room,players:ids,scratchSaves:scratchSaves()}),null);
    const [url]=gateway.reserve();
    const client=await open();
    const state=once(client,'message');
    client.send(ticket(url));
    assert.equal(decode(await state).seat,0);
  });
});

test('campaign seats require the exact authorized room and player, and end for both on disconnect', {timeout:5000}, async ()=>{
  const attempts=[];
  const starts=[];
  const spawn=(options)=>{
    starts.push(options);
    const fake=new EventEmitter();
    fake.postMessage=()=>{};
    fake.terminate=()=>{};
    return fake;
  };
  await isolated({spawn, async authenticateCampaign(r,key) {
    attempts.push([r,key]);
    const id=ids[keys.indexOf(key)];
    return r===room&&id?{id}:null;
  }}, async(gateway,open)=>{
    const scratch=scratchSaves();
    const {paths:links}=gateway.reserveCampaign({room,players:ids,scratchSaves:scratch});
    assert.equal(links.length,2);
    assert.ok(links.every(url=>/^\/duel#[0-9a-f]{48}$/.test(url)));
    const [one,two]=links.map(ticket);
    await denied(open,one);
    await denied(open,JSON.stringify({ticket:one,room:'b'.repeat(16),secret:keys[0]}));
    await denied(open,JSON.stringify({ticket:one,room,secret:keys[0],playerId:'extra'}));
    assert.equal(attempts.length,0,'bare, different-room or noncanonical requests never reach credential lookup');
    await denied(open,claim(one,keys[1]));
    const first=await open();
    const state=once(first,'message');
    first.send(claim(one,keys[0]));
    assert.deepEqual(decode(await state),{type:'state',running:false,seat:0,waiting:'partner'});
    await denied(open,claim(one,keys[1]),1008);
    await denied(open,claim(one,keys[0]),4009);

    const second=await open();
    const partner=once(second,'message');
    second.send(claim(two,keys[1]));
    assert.equal(decode(await partner).seat,1);
    assert.deepEqual(starts.map(options=>options.scratchSaves.map(save=>Buffer.from(save))),[scratch]);

    const sentinel=once(second,'message');
    const partnerClosed=once(second,'close');
    const closed=once(first,'close');
    first.terminate();
    await closed;
    assert.deepEqual(decode(await sentinel),{type:'ended',reason:'campaign_disconnect'});
    assert.equal((await partnerClosed)[0],1000);
    await denied(open,claim(one,keys[0]));
    assert.equal(starts.length,1);
  });
});

test('a late credential lookup cannot take a seat after its connection closed', {timeout:5000}, async()=>{
  let entered, resolveAuth;
  const waiting=new Promise(resolve=>{entered=resolve;});
  const auth=new Promise(resolve=>{resolveAuth=resolve;});
  let count=0;
  await isolated({async authenticateCampaign(){
    if(++count===1){ entered(); return auth; }
    return {id:ids[0]};
  }},async(gateway,open)=>{
    const {paths:[url],cancel}=gateway.reserveCampaign({room,players:ids,scratchSaves:scratchSaves()});
    const value=claim(ticket(url),keys[0]);
    const former=await open();
    former.send(value);
    await waiting;
    const closed=once(former,'close');
    former.terminate();
    await closed;
    resolveAuth({id:ids[0]});
    const replacement=await open();
    const state=once(replacement,'message');
    replacement.send(value);
    assert.equal(decode(await state).seat,0);
    const ended=once(replacement,'message');
    const endedClose=once(replacement,'close');
    cancel();
    assert.deepEqual(decode(await ended),{type:'ended',reason:'cancelled'});
    assert.equal((await endedClose)[0],1000);
  });
});

test('pixel stream opts in per peer and legacy raw frames still work', {timeout:5000}, async()=>{
  let fake;
  const idFor=(r,key)=>r===room ? {id:ids[keys.indexOf(key)]} : null;
  await isolated({authenticateCampaign:idFor,spawn(){
    fake=new EventEmitter();
    fake.postMessage=()=>{};
    fake.terminate=()=>{};
    return fake;
  }},async(gateway,open)=>{
    const {paths}=gateway.reserveCampaign({room,players:ids,scratchSaves:scratchSaves()});
    const modern=await open(pixelProtocol), legacy=await open();
    assert.equal(modern.protocol,pixelProtocol);
    assert.equal(legacy.protocol,'');
    let state=once(modern,'message');
    modern.send(claim(ticket(paths[0]),keys[0]));
    await state;
    const seated=once(legacy,'message');
    legacy.send(claim(ticket(paths[1]),keys[1]));
    await seated;
    const future=[once(modern,'message'),once(legacy,'message')];
    fake.emit('message',{type:'ready'});
    await Promise.all(future);
    const raw=Buffer.alloc(frameSize);
    raw[0]=82;
    const received=[once(modern,'message'),once(legacy,'message')];
    fake.emit('message',{type:'frame',seat:0,buffer:raw});
    fake.emit('message',{type:'frame',seat:1,buffer:raw});
    const [[packed,bin0],[plain,bin1]]=await Promise.all(received);
    assert.equal(bin0,true);assert.equal(bin1,true);
    assert.ok(packed.byteLength<raw.byteLength/10);
    assert.deepEqual(Buffer.from(decodeDuelFrame(packed)),raw);
    assert.deepEqual(plain,raw);
  });
});
