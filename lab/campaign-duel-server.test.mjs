import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {WebSocket} from 'ws';
import {nativeRom} from '../native-profile.js';
import {speedchoice} from '../map.js';
import {buildTradeSave} from './trade-replay.mjs';
import {buildDuelSave} from './duel-fixture.mjs';

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;

async function until(socket,check,ms=60000){
  return new Promise((ok,fail)=>{
    const timeout=setTimeout(()=>{clean();fail(Error('Expected WebSocket event not received'));},ms);
    const clean=()=>{clearTimeout(timeout);socket.off('message',receive);socket.off('close',closed);};
    const closed=code=>{clean();fail(Error('Closed before expected WebSocket event: '+code));};
    const receive=(raw,binary)=>{
      const data=binary?raw:JSON.parse(raw);
      if(check(data,binary)){clean();ok(data);}
    };
    socket.on('message',receive);
    socket.on('close',closed);
  });
}

async function playScenario(ending){
  const root=await mkdtemp(join(tmpdir(),'pokecoop-friendly-http-'));
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:new URL('../',import.meta.url),
    env:{...process.env,HOST:'127.0.0.1',PORT:'0',ROOM_DATA:root,
      ROOM_ROM_FILE:resolve(rom),POKECOOP_DUEL_ASSETS:resolve(assets),POKECOOP_CAMPAIGN_DUEL:'1'},
    stdio:['ignore','pipe','pipe'],
  });
  const sockets=[];
  let serverLog='';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',s=>{serverLog+=s;});
  try{
    const port=await new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>fail(Error('Server did not bind: '+serverLog)),10000);
      child.stdout.on('data',s=>{
        serverLog+=s;
        const match=/HTTP port:\s*(\d+)/.exec(serverLog);
        if(match){clearTimeout(timeout);ok(Number(match[1]));}
      });
      child.once('exit',code=>{clearTimeout(timeout);fail(Error('Server exited '+code+': '+serverLog));});
      child.once('error',error=>{clearTimeout(timeout);fail(error);});
    });
    const origin='http://127.0.0.1:'+port;
    const req=(path,opts={})=>fetch(origin+path,opts);
    const room=(await (await req('/api/rooms',{method:'POST'})).json()).code;
    const open=async path=>{
      const socket=new WebSocket(origin.replace('http','ws')+path,{origin});
      sockets.push(socket);
      await once(socket,'open');
      return socket;
    };
    const send=(socket,event)=>socket.send(JSON.stringify(event));
    const players=await Promise.all([0,1].map(async seat=>{
      const joined=await req('/api/rooms/'+room+'/join',{method:'POST',body:JSON.stringify({name:'Seat '+seat})});
      assert.equal(joined.status,201);
      const {secret}=await joined.json();
      const path='/api/rooms/'+room+'/save/'+speedchoice;
      const body=ending==='finished' ? buildDuelSave(seat) : buildTradeSave(seat);
      const headers={Authorization:'Bearer '+secret};
      const saved=await req(path,{method:'PUT',headers:{...headers,'If-Match':'none'},body});
      assert.equal(saved.status,200);
      const {revision}=await saved.json();
      const map=await open('/api/map');
      const snapshot=until(map,msg=>msg.type==='snapshot');
      send(map,{type:'join',code:room,secret,rom:nativeRom});
      return {secret,path,body,headers,revision,map,playerId:(await snapshot).playerId};
    }));
    const [a,b]=players;
    const state=(seat)=>({type:'player_state',seq:1,mapGroup:3,mapNum:21,x:17+seat,y:12,elevation:3,
      facing:seat?3:4,movementState:'idle',gender:0,inBattle:false,busy:false});
    const echoes=[until(a.map,m=>m.type==='player_state'&&m.playerId===b.playerId),
      until(b.map,m=>m.type==='player_state'&&m.playerId===a.playerId)];
    send(a.map,state(0));send(b.map,state(1));await Promise.all(echoes);

    async function handoff(){
      const incoming=until(b.map,m=>m.type==='interaction_invite'&&m.status==='pending'&&m.incoming);
      send(a.map,{type:'interaction_start',source:'native-field',mode:'duel',target:b.playerId});
      const {id}=await incoming;
      const prep=players.map(p=>until(p.map,m=>m.type==='campaign_duel_prepare'&&m.id===id));
      send(b.map,{type:'interaction_reply',source:'native-field',id,action:'accept'});
      await Promise.all(prep);
      const opened=players.map(p=>until(p.map,m=>m.type==='campaign_duel_open'&&m.id===id));
      players.forEach(p=>send(p.map,{type:'campaign_duel_ready',id,revision:p.revision}));
      return Promise.all(opened);
    }

    const first=await handoff();
    const rejected=until(b.map,m=>m.type==='campaign_duel_cancel'&&m.id===first[0].id,3000);
    send(a.map,{type:'campaign_duel_cancel',id:first[0].id});
    assert.equal((await rejected).reason,'cancelled');
    const tickets=await handoff();
    assert.notEqual(tickets[0].ticket,tickets[1].ticket);

    const gameSockets=await Promise.all(players.map(()=>open('/api/duel')));
    const running=gameSockets.map((socket,seat)=>until(socket,m=>m.type==='state'&&m.seat===seat&&m.running));
    const frames=gameSockets.map(socket=>until(socket,(m,binary)=>binary&&m.byteLength===240*160*4));
    gameSockets.forEach((socket,seat)=>send(socket,{ticket:tickets[seat].ticket,room,secret:players[seat].secret}));
    await Promise.all(running);
    await Promise.all(frames);
    const quit=until(gameSockets[1],m=>m.type==='ended');
    if (ending==='finished') {
      // The two distinct connections drive the actual FireRed menu. A is
      // released after each press and keeps advancing dialogue after the KO.
      const ended=quit.then(()=>true);
      for (let index=0; index<80; index++) {
        if (gameSockets.some(ws=>ws.readyState!==WebSocket.OPEN)) break;
        for (const ws of gameSockets) ws.send('1');
        if (await Promise.race([ended,delay(100,false)])) break;
        for (const ws of gameSockets) if (ws.readyState===WebSocket.OPEN) ws.send('0');
        if (await Promise.race([ended,delay(600,false)])) break;
      }
    } else if (ending==='campaign_disconnect') gameSockets[0].terminate();
    else gameSockets[0].send('leave');
    assert.equal((await quit).reason,ending);
    for(const p of players){
      const restored=await req(p.path,{headers:p.headers});
      assert.equal(restored.headers.get('ETag'),p.revision);
      assert.deepEqual(Buffer.from(await restored.arrayBuffer()),p.body);
      assert.equal(p.map.readyState,WebSocket.OPEN,'stay in the original room');
    }
  }finally{
    sockets.forEach(ws=>ws.terminate());
    if(child.exitCode===null){
      const stopped=once(child,'exit');child.kill();await stopped;
    }
    const temporary=resolve(root);
    if (dirname(temporary)===resolve(tmpdir()) && basename(temporary).startsWith('pokecoop-friendly-http-')) {
      await rm(temporary,{recursive:true,force:true,maxRetries:8,retryDelay:125});
    }
  }
}

for (const [ending,scenario] of Object.entries({
  cancelled:'abandons the arena from one seat',
  campaign_disconnect:'loses one authenticated connection',
  finished:'wins one native match through separately controlled sockets',
})) {
  test('actual campaign duel '+scenario+' without altering either save', {
    skip:!assets||!rom,timeout:150000,
  },()=>playScenario(ending));
}
