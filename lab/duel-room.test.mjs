import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { nativeRom } from '../native-profile.js';

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;
async function until(read, ms=8000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {
    const value=read();
    if(value)return value;
    await delay(25);
  }
  throw new Error('Expected event did not arrive within '+ms+'ms');
}
function peer(base,path) {
  const ws=new WebSocket(base.replace('http:','ws:')+path,{origin:base}), events=[];
  let frame;
  ws.on('message',(raw,binary)=>{
    if(binary)frame=Buffer.from(raw);
    else events.push(JSON.parse(raw.toString()));
  });
  return {ws,events,frame:()=>frame,lastState:()=>events.findLast(m=>m.type==='state')};
}
test('native practice duel resumes on quick rejoin but times out without a winner after a sustained disconnect',
  {skip:!assets||!rom,timeout:165000}, async ()=>{
    const temp=resolve(tmpdir());
    const sandbox=await mkdtemp(join(temp,'pokecoop-duel-e2e-'));
    const clients=[];
    const child=spawn(process.execPath,['server.mjs'],{
      env:{...process.env,PORT:'0',HOST:'127.0.0.1',ROOM_ROM_FILE:rom,POKECOOP_DUEL_ASSETS:assets,ROOM_DATA:sandbox},
      stdio:['ignore','pipe','pipe'],
    });
    let stderr='',stdout='';
    child.stdout.on('data',x=>{stdout+=x;});
    child.stderr.on('data',x=>{stderr+=x;});
    try {
      const port=await until(()=>stdout.match(/HTTP port: (\d+)/)?.[1]);
      const base='http://127.0.0.1:'+port;
      const req=async(path,opts)=>fetch(base+path,opts);
      const {code}=await (await req('/api/rooms',{method:'POST'})).json();
      const savePath='/api/rooms/'+code+'/save/'+nativeRom;
      async function joinRoom(name){
        const {secret}=await (await req('/api/rooms/'+code+'/join',{method:'POST',body:JSON.stringify({name})})).json();
        const client=peer(base,'/api/map'); clients.push(client.ws);
        await once(client.ws,'open');
        client.ws.send(JSON.stringify({type:'join',code,secret,rom:nativeRom}));
        const {playerId}=await until(()=>client.events.find(x=>x.type==='snapshot'));
        const header={Authorization:'Bearer '+secret};
        const data=Buffer.from('qa-only-save-'+name);
        assert.equal((await req(savePath,{method:'PUT',headers:{...header,'If-Match':'none'},body:data})).status,200);
        return {...client,playerId,header,data};
      }
      const [a,b]=[await joinRoom('Alice'),await joinRoom('Bob')];
      a.ws.send(JSON.stringify({type:'interaction_start',mode:'duel',target:b.playerId}));
      const invitation=await until(()=>b.events.find(x=>x.status==='pending' && x.incoming));
      b.ws.send(JSON.stringify({type:'interaction_reply',id:invitation.id,action:'accept'}));
      const [one,two]=await Promise.all([a,b].map(p=>until(()=>p.events.find(x=>x.status==='duel_ready'))));
      assert.notEqual(one.duelUrl,two.duelUrl);
      assert.equal((await req('/duel')).status,200);
      const connectDuel=async path=>{
        const client=peer(base,'/api/duel'); clients.push(client.ws); await once(client.ws,'open'); client.ws.send(new URL(path,base).hash.slice(1)); return client;
      };
      const second=await connectDuel(two.duelUrl);
      assert.equal((await until(()=>second.lastState())).seat,1);
      const first=await connectDuel(one.duelUrl);
      assert.equal((await until(()=>first.lastState())).seat,0);
      // The WebSocket workers may be preparing a ROM, not blocking normal HTTP.
      assert.equal((await req('/')).status,200);
      await until(()=>first.lastState()?.running,85000);
      await until(()=>first.frame() && second.frame());
      assert.equal(first.frame().length,240*160*4);
      assert.equal(second.frame().length,240*160*4);
      assert.ok(!first.frame().equals(second.frame()),'distinct perspectives');
      await delay(110);
      second.ws.close();
      await until(()=>first.lastState()?.running===false);
      const resumed=await connectDuel(two.duelUrl);
      await until(()=>resumed.lastState()?.running);
      assert.equal(resumed.lastState().seat,1);
      assert.ok(await until(()=>resumed.frame()));
      // A second disconnect must close the match rather than award a win.
      const survivorClosed=once(first.ws,'close');
      resumed.ws.close();
      await until(()=>first.lastState()?.running===false);
      const ended=await until(()=>first.events.find(x=>x.type==='ended'),38000);
      assert.deepEqual(ended,{type:'ended',reason:'reconnect_timeout'});
      const [closeCode]=await survivorClosed;
      assert.equal(closeCode,1000);

      for(const p of [a,b]) {
        const response=await req(savePath,{headers:p.header});
        assert.equal(response.status,200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),p.data);
      }

      // The finished match must release the pilot for another accepted invitation.
      for(const p of [a,b]) assert.deepEqual(
        p.events.filter(x=>x.type==='interaction_invite' && x.id===invitation.id).map(x=>x.status),
        ['pending','duel_ready']);
      a.ws.send(JSON.stringify({type:'interaction_start',mode:'duel',target:b.playerId}));
      const fresh=await until(()=>b.events.find(x=>x.status==='pending' && x.incoming && x.id!==invitation.id));
      b.ws.send(JSON.stringify({type:'interaction_reply',id:fresh.id,action:'accept'}));
      const freshSeats=await Promise.all([a,b].map(p=>until(()=>p.events.find(x=>x.id===fresh.id && x.status!=='pending'))));
      for(const [index,seat] of freshSeats.entries()) {
        assert.equal(seat.status,'duel_ready');
        assert.match(seat.duelUrl,/^\/duel#[a-f0-9]{48}$/);
        assert.notEqual(seat.duelUrl,[one,two][index].duelUrl);
      }
    } catch (e) {
      if(stderr) console.error(stderr.slice(-1600));
      throw e;
    } finally {
      for(const ws of clients)ws.terminate();
      if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
      if(dirname(sandbox)===temp && basename(sandbox).startsWith('pokecoop-duel-e2e-'))await rm(sandbox,{recursive:true,force:true});
    }
});
