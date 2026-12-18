import { test } from 'node:test';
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
import { buildTradeSave } from './trade-replay.mjs';
import { TradeJobQueue } from './trade-jobs.mjs';
import { TradeStore } from './trade-transaction.mjs';
import { createIsolatedTradePilot } from './trade-pilot.mjs';
import { runNativeTrade } from './trade-native-worker.mjs';
import { loadDuelEngine } from './emulator.mjs';
import { parties, tradeCenterBoot } from './trade-replay.mjs';
import { playSteps } from './duel-replay.mjs';

const assets=process.env.POKECOOP_LINK_ASSETS, rom=process.env.POKECOOP_FIRERED_ROM;
const code='d'.repeat(16);
const paired=[['qa-a','a'.repeat(48)],['qa-b','b'.repeat(48)],['observer','c'.repeat(48)]];
async function until(read) {
  for(let i=0;i<150;i++){
    const data=read();
    if(data)return data;
    await delay(30);
  }
  throw Error('Timed out waiting for a QA trade event');
}

test('room invite -> durable queue -> native worker -> private result -> saved teams reopen', {skip:!assets||!rom,timeout:180000},async()=>{
  const temp=resolve(tmpdir());
  const directory=await mkdtemp(join(temp,'pokecoop-trade-pilot-'));
  const store=new TradeStore(join(directory,'saves.sqlite'));
  const queuePath=join(directory,'queue.sqlite');
  let jobs=new TradeJobQueue(queuePath);
  const openSockets=[], server=createServer();
  let engine;
  try{
    const playerKey=id=>code+':'+id;
    store.put(playerKey('qa-a'),null,buildTradeSave(0));
    store.put(playerKey('qa-b'),null,buildTradeSave(1));
    let calls=0;
    function pilot(){
      return createIsolatedTradePilot({jobs,store,keyFor:({room,playerId})=>room+':'+playerId,
        runNative: args=>{calls++;return runNativeTrade({assets,rom,...args});}});
    }
    attachMapSocket(server,async(room,token)=>{
      const who=room===code && paired.find(item=>item[1]===token);
      return who ? {id:who[0],name:who[0]} : null;
    },{read:async()=>({})},{
      openTradeSession: context=>pilot().openTradeSession(context),
      getTradeStatus: request=>pilot().getTradeStatus(request),
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const host='127.0.0.1:'+server.address().port;
    async function player([id,secret]){
      const ws=new WebSocket('ws://'+host+'/api/map',{origin:'http://'+host});
      openSockets.push(ws);
      const events=[];
      ws.on('message',bytes=>events.push(JSON.parse(bytes.toString())));
      await once(ws,'open');
      const send=data=>ws.send(JSON.stringify(data));
      const see=pred=>until(()=>events.find(pred));
      send({type:'join',code,secret,rom:nativeRom});
      await see(x=>x.type==='snapshot'&&x.playerId===id);
      return {send,see,events};
    }
    const [a,b,observer]=await Promise.all(paired.map(player));
    a.send({type:'interaction_start',target:'qa-b',mode:'trade'});
    const {id}=await b.see(x=>x.status==='pending'&&x.incoming);
    b.send({type:'interaction_reply',id,action:'accept'});
    await a.see(x=>x.type==='trade_state'&&x.revision===0);
    a.send({type:'trade_offer',id,revision:0,slot:0});
    await b.see(x=>x.type==='trade_state'&&x.revision===1);
    b.send({type:'trade_offer',id,revision:1,slot:0});
    const offer=await a.see(x=>x.type==='trade_state'&&x.revision===2);
    assert.equal(offer.own.species,25);assert.equal(offer.partner.species,39);
    a.send({type:'trade_confirm',id,revision:2});
    await a.see(x=>x.type==='trade_state'&&x.confirmed);
    assert.equal(jobs.get(id).status,'missing');
    b.send({type:'trade_confirm',id,revision:2});
    await Promise.all([a,b].map(p=>p.see(x=>x.status==='trade_queued'&&x.id===id)));
    assert.equal(calls,0,'durable authorization precedes worker startup');

    jobs.close();jobs=new TradeJobQueue(queuePath);
    const progress=who=>who.send({type:'trade_status_get',id});
    progress(a);progress(b);progress(observer);
    assert.deepEqual(await observer.see(x=>x.type==='trade_job_status'),{type:'trade_job_status',job:null});
    for(const p of [a,b])assert.deepEqual((await p.see(x=>x.type==='trade_job_status')).job,{id,status:'pending'});

    const done=await pilot().executeNext();
    assert.equal(done.status,'completed',JSON.stringify(done));
    assert.equal(calls,1);
    progress(a);progress(b);
    for(const p of [a,b])assert.deepEqual((await p.see(x=>x.job?.status==='completed')).job,{id,status:'completed'});
    assert.equal((await pilot().executeNext()).status,'empty');
    assert.equal(calls,1);
    assert.doesNotMatch(JSON.stringify([...a.events,...b.events,...observer.events]),/saveKey|fingerprint|claimToken|isolated:/);

    const pair=store.read(['qa-a','qa-b'].map(playerKey));
    assert.deepEqual(pair.map(save=>save.revision),[2,2]);
    engine=await loadDuelEngine(assets,rom,{scratchSaves:pair.map(save=>save.bytes)});
    playSteps(engine,tradeCenterBoot);
    assert.deepEqual(parties(engine),[[39,19],[25,16]]);
  }finally{
    engine?.close();
    openSockets.forEach(ws=>ws.terminate());
    if(server.listening)await new Promise(complete=>server.close(complete));
    jobs.close();store.close();
    if(dirname(directory)===temp && basename(directory).startsWith('pokecoop-trade-pilot-'))await rm(directory,{recursive:true,force:true});
  }
});
