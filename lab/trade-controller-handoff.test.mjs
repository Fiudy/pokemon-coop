import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket,WebSocketServer} from 'ws';
import {nativeRom} from '../native-profile.js';
import {attachMapSocket} from '../map-server.mjs';
import {createAcceptedTradeControllerHandoff} from './trade-controller-handoff.mjs';

const room='b'.repeat(16);
const players=[['qa-a','1'.repeat(48)],['qa-b','2'.repeat(48)],['qa-c','3'.repeat(48)]];
const authenticate=async(code,secret)=>{
  const participant=code===room&&players.find(([,token])=>token===secret);
  return participant ? {id:participant[0],name:participant[0]} : null;
};
const listen=async server=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return '127.0.0.1:'+server.address().port;
};
async function until(read){
  for(let i=0;i<200;i++){
    const value=read();
    if(value)return value;
    await delay(10);
  }
  throw Error('Missing isolated room event');
}
function wire(socket){
  const events=[];
  socket.on('message',data=>events.push(JSON.parse(data.toString())));
  return {socket,events,send:packet=>socket.send(JSON.stringify(packet))};
}

test('accepted room invitation binds two authenticated scratch sockets and cancels both after a real close',{
  timeout:18000,
},async()=>{
  const map=createServer(), link=createServer();
  const wss=new WebSocketServer({server:link,maxPayload:256});
  const clients=[];
  let handoff;
  const engineLog=[];
  const ended=[];
  try{
    attachMapSocket(map,authenticate,{read:async()=>({})},{
      openTradeSession:context=>{
        assert.equal(handoff,undefined,'only one accepted invitation can open this test worker');
        handoff=createAcceptedTradeControllerHandoff({
          context,authenticate,
          engine:{
            setKeys:(seat,mask)=>engineLog.push([seat,mask]),
            advance:()=>engineLog.push('advance'),
          },
          onEnd:reason=>ended.push(reason),
        });
        // Existing opt-in map hook is used only to signal acceptance to this
        // detached test. No web offer handlers or durable store are installed.
        return {snapshot:()=>({phase:'open',version:0,confirmed:[false,false]}),
          team:()=>[],offerPreview:()=>null,cancel:()=>{}};
      },
    });
    wss.on('connection',connection=>{
      // Scratch listener owned entirely by the test. It is not in server.mjs.
      connection.on('close',()=>handoff?.disconnect(connection));
      connection.on('message',async(raw,binary)=>{
        let packet;
        try{
          if(binary)throw Error('binary');
          packet=JSON.parse(raw.toString());
        }catch{return connection.close(1008);}
        if(packet?.type==='join'){
          const {type,...hello}=packet;
          const accepted=await handoff?.admit(connection,hello);
          if(connection.readyState===WebSocket.OPEN)connection.send(JSON.stringify({accepted:accepted===true}));
        }else if(connection.readyState===WebSocket.OPEN){
          const accepted=handoff?.input(connection,packet)===true;
          connection.send(JSON.stringify({accepted}));
        }
      });
    });
    const mapAddress=await listen(map),linkAddress=await listen(link);
    async function open(address,path){
      const client=wire(new WebSocket('ws://'+address+path,{origin:'http://'+address}));
      clients.push(client.socket);
      await once(client.socket,'open');
      return client;
    }
    async function joinMap([id,secret]){
      const client=await open(mapAddress,'/api/map');
      client.send({type:'join',code:room,secret,rom:nativeRom});
      await until(()=>client.events.find(event=>event.type==='snapshot'&&event.playerId===id));
      return client;
    }
    async function next(client,payload,accepted){
      const prior=client.events.length;
      client.send(payload);
      assert.deepEqual(await until(()=>client.events[prior]),{accepted});
    }
    const [a,b,c]=await Promise.all(players.map(joinMap));
    a.send({type:'interaction_start',mode:'trade',target:players[1][0]});
    const {id}=await until(()=>b.events.find(event=>event.status==='pending'&&event.incoming===true));
    const [sa,sb,outsider]=await Promise.all([0,1,2].map(()=>open(linkAddress,'')));
    const hello=secret=>({type:'join',id,room,rom:nativeRom,secret});
    await next(sa,hello(players[0][1]),false);
    assert.equal(handoff,undefined,'inviter cannot open scratch worker while pending');
    a.send({type:'interaction_reply',id,action:'accept'});
    c.send({type:'interaction_reply',id,action:'accept'});
    await next(outsider,hello(players[2][1]),false);
    assert.equal(handoff,undefined);
    b.send({type:'interaction_reply',id,action:'accept'});
    await until(()=>a.events.find(event=>event.status==='trade_open'));
    await next(outsider,hello(players[2][1]),false);
    await next(sa,hello(players[0][1]),true);
    await next(sa,{sequence:1,mask:1},false);
    await next(sb,hello(players[1][1]),true);
    await next(outsider,{sequence:2,mask:2},false);
    await next(sb,{sequence:1,mask:2,seat:0},false);
    await next(sa,{sequence:1,mask:1},true);
    await next(sb,{sequence:1,mask:2},true);
    assert.equal(handoff.frame(),true);
    assert.deepEqual(engineLog,[[0,1],[1,2],'advance']);
    const closed=once(sa.socket,'close');
    sa.socket.close(1000);
    await closed;
    assert.equal(await until(()=>ended[0]),'disconnected');
    assert.equal(handoff.frame(),false);
    await next(sb,{sequence:2,mask:1},false);
    const reconnected=await open(linkAddress,'');
    await next(reconnected,hello(players[0][1]),false);
    assert.deepEqual(engineLog,[[0,1],[1,2],'advance',[0,0],[1,0]]);
    assert.deepEqual(ended,['disconnected']);
  }finally{
    for(const socket of clients)socket.terminate();
    for(const peer of wss.clients)peer.terminate();
    const retire=[map,link].filter(server=>server.listening).map(server=>new Promise(resolve=>server.close(resolve)));
    await Promise.all([new Promise(resolve=>wss.close(resolve)),...retire]);
  }
});

test('pending auth cannot resurrect a closed connection and a bound owner cannot claim twice',async()=>{
  const old={},fresh={},alias={},other={};
  let resolveLogin;
  const blocked=new Promise(resolve=>{resolveLogin=resolve;});
  let first=true;
  const context={id:'isolated-qa',room,rom:nativeRom,players:players.slice(0,2).map(([name])=>name)};
  const log=[];
  const handoff=createAcceptedTradeControllerHandoff({
    context,
    authenticate(code,secret){
      if(first){first=false;return blocked;}
      return authenticate(code,secret);
    },
    engine:{setKeys:(seat,mask)=>log.push([seat,mask]),advance:()=>log.push('frame')},
  });
  const hello=([,secret])=>({id:context.id,room,rom:nativeRom,secret});
  const late=handoff.admit(old,hello(players[0]));
  assert.equal(handoff.disconnect(old),false,'there was no authenticated seat yet');
  resolveLogin({id:players[0][0]});
  assert.equal(await late,false);
  assert.equal(await handoff.admit(fresh,hello(players[0])),true);
  assert.equal(await handoff.admit(alias,hello(players[0])),false);
  assert.equal(await handoff.admit(other,hello(players[1])),true);
  assert.equal(handoff.input(old,{sequence:1,mask:1}),false);
  assert.equal(handoff.input(alias,{sequence:1,mask:1}),false);
  assert.equal(handoff.frame(),true);
  assert.deepEqual(log,[[0,0],[1,0],'frame']);
});
