import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {WebSocket} from 'ws';
import {nativeRom} from '../native-profile.js';

function onMessage(socket, predicate, ms=4000){
  return new Promise((ok,fail)=>{
    const time=setTimeout(()=>{dispose();fail(Error('Timeout waiting for room presence'));},ms);
    function dispose(){clearTimeout(time);socket.off('message',message);socket.off('close',closed);}
    function closed(){dispose();fail(Error('Map socket closed before the expected event'));}
    function message(raw){const data=JSON.parse(String(raw));if(predicate(data)){dispose();ok(data);}}
    socket.on('message',message);socket.on('close',closed);
  });
}

test('both clients opening the server home can join the fixed room and receive each other on the map', {timeout:14000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'pokecoop-home-presence-'));
  const code='4a'.repeat(8);
  const child=spawn(process.execPath,['server.mjs'],{
    cwd:new URL('../',import.meta.url),
    env:{...process.env,HOST:'127.0.0.1',PORT:'0',ROOM_DATA:root,
      ROOM_ROM_FILE:join(root,'absent.gba'),POKECOOP_DEFAULT_ROOM:code,POKECOOP_DUEL_ASSETS:''},
    stdio:['ignore','pipe','pipe'],
  });
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  let log='';
  child.stderr.on('data',s=>{log+=s;});
  const sockets=[];
  try{
    const port=await new Promise((ok,fail)=>{
      const timer=setTimeout(()=>fail(Error('Server did not start '+log)),4500);
      child.once('exit',()=>{clearTimeout(timer);fail(Error('Server exited '+log));});
      child.once('error',error=>{clearTimeout(timer);fail(error);});
      child.stdout.on('data',s=>{
        log+=s;
        const match=/HTTP port:\s*(\d+)/.exec(log);
        if(match){clearTimeout(timer);ok(Number(match[1]));}
      });
    });
    const origin='http://127.0.0.1:'+port;
    const heads=await Promise.all([fetch(origin),fetch(origin)]);
    assert.deepEqual(heads.map(r=>new URL(r.url).searchParams.get('sala')),[code,code]);

    async function enter(name){
      const joined=await fetch(origin+'/api/rooms/'+code+'/join',{
        method:'POST',body:JSON.stringify({name}),
      });
      assert.equal(joined.status,201);
      const {secret}=await joined.json();
      const socket=new WebSocket(origin.replace('http','ws')+'/api/map',{origin});
      sockets.push(socket);
      await once(socket,'open');
      const ready=onMessage(socket,m=>m.type==='snapshot');
      socket.send(JSON.stringify({type:'join',code,secret,rom:nativeRom}));
      return {socket,id:(await ready).playerId};
    }
    const [a,b]=await Promise.all([enter('Mapa A'),enter('Mapa B')]);
    assert.notEqual(a.id,b.id);
    const aSeesB=onMessage(a.socket,m=>m.type==='player_state'&&m.playerId===b.id);
    const bSeesA=onMessage(b.socket,m=>m.type==='player_state'&&m.playerId===a.id);
    const stand=x=>({type:'player_state',seq:1,mapGroup:6,mapNum:6,x,y:12,elevation:3,
      facing:x===17?3:4,movementState:'idle',gender:0,inBattle:false,busy:false});
    a.socket.send(JSON.stringify(stand(17)));
    b.socket.send(JSON.stringify(stand(16)));
    assert.deepEqual((await Promise.all([aSeesB,bSeesA])).map(m=>[m.mapGroup,m.mapNum,m.x,m.y]),[[6,6,16,12],[6,6,17,12]]);
  }finally{
    for(const socket of sockets)socket.terminate();
    if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    if(dirname(resolve(root))===resolve(tmpdir()) && basename(root).startsWith('pokecoop-home-presence-')){
      await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:125});
    }
  }
});
