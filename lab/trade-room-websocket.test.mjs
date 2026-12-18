import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, basename, resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { nativeRom } from '../native-profile.js';
import { attachMapSocket } from '../map-server.mjs';
import { createRoomTradeSession } from './trade-room-session.mjs';
import { TradeJobQueue } from './trade-jobs.mjs';

const room='f'.repeat(16);
const participants=[['qa-a','a'.repeat(48)],['qa-b','b'.repeat(48)],['observer','c'.repeat(48)]];
const ack=(predicate,events)=>events.find(predicate);
async function until(fn) {
  for(let index=0; index<150; index++){
    const result=fn();
    if(result)return result;
    await delay(20);
  }
  throw Error('Timed out waiting for isolated trade-room event');
}

test('authenticated room queues one private trade, then a fresh queue worker can resume it', {timeout:20000}, async()=>{
  const temp=resolve(tmpdir());
  const root=await mkdtemp(join(temp,'pokecoop-ws-trade-'));
  const path=join(root,'queue.sqlite');
  const server=createServer();
  const clients=[];
  let jobs=new TradeJobQueue(path);
  const stop=async()=>{
    for(const w of clients)w.terminate();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
  };
  try {
    attachMapSocket(server,async(code,token)=>{
      const member=code===room&&participants.find(entry=>entry[1]===token);
      return member?{id:member[0],name:member[0]}:null;
    },{read:async()=>({})},{openTradeSession:context=>createRoomTradeSession({
      ...context,jobs, describeParty:id=>[{species:id==='qa-a'?25:39,level:5}],
      resolveSelection(id,slot){return slot===0&&{saveKey:'isolated:'+id,saveRevision:1,
        fingerprint:(id==='qa-a'?'1':'2').repeat(64),preview:{species:id==='qa-a'?25:39,level:5}};},
    })});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address='127.0.0.1:'+server.address().port;
    async function joinRoom([id,secret]){
      const ws=new WebSocket('ws://'+address+'/api/map',{origin:'http://'+address});
      clients.push(ws);
      const events=[];
      ws.on('message',buffer=>events.push(JSON.parse(buffer.toString())));
      await once(ws,'open');
      const send = raw=>ws.send(JSON.stringify(raw));
      send({type:'join',code:room,secret,rom:nativeRom});
      await until(()=>ack(x=>x.type==='snapshot'&&x.playerId===id,events));
      return {send,events};
    }
    const [a,b,c]=await Promise.all(participants.map(joinRoom));
    a.send({type:'interaction_start',mode:'trade',target:'qa-b'});
    const {id}=await until(()=>ack(x=>x.status==='pending'&&x.incoming===true,b.events));
    b.send({type:'interaction_reply',id,action:'accept'});
    await until(()=>ack(x=>x.type==='trade_state'&&x.revision===0,a.events));
    a.send({type:'trade_offer',id,revision:0,slot:0});
    await until(()=>ack(x=>x.type==='trade_state'&&x.revision===1,b.events));
    b.send({type:'trade_offer',id,revision:1,slot:0});
    const state=await until(()=>ack(x=>x.type==='trade_state'&&x.revision===2,a.events));
    assert.equal(state.partner.species,39);
    a.send({type:'trade_confirm',id,revision:2});
    await until(()=>ack(x=>x.type==='trade_state'&&x.confirmed,a.events));
    assert.equal(jobs.claim(id,{leaseMs:5000}).status,'missing','first confirmation cannot queue the job');
    b.send({type:'trade_confirm',id,revision:2});
    await Promise.all([a,b].map(p=>until(()=>ack(x=>x.id===id&&x.status==='trade_queued',p.events))));
    assert.equal(c.events.some(x=>x.id===id),false);
    assert.doesNotMatch(JSON.stringify([...a.events,...b.events]),/isolated:|fingerprint|saveKey|claimToken/);
    await stop();
    jobs.close();jobs=new TradeJobQueue(path);
    const job=jobs.claimNext({leaseMs:5000});
    assert.equal(job.status,'claimed');
    assert.equal(job.grant.id,id);
    assert.deepEqual(job.grant.changes.map(x=>x.playerId),['qa-a','qa-b']);
    assert.equal(jobs.claim(id,{leaseMs:5000}).status,'busy','recovery starts only one worker lease');
  }finally {
    await stop();
    jobs.close();
    if(dirname(root)===temp && basename(root).startsWith('pokecoop-ws-trade-'))await rm(root,{recursive:true,force:true});
  }
});
