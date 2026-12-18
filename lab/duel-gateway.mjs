import { Worker } from 'node:worker_threads';
import { WebSocketServer, WebSocket } from 'ws';
import { createDuelPilot } from './duel-pilot.mjs';

export function attachDuelPilot(server, { assets, rom, spawn } = {}) {
  const pilot = createDuelPilot({
    spawn: spawn ?? (()=>new Worker(new URL('./duel-worker.mjs',import.meta.url),{workerData:{assets,rom}})),
  });
  const sockets = new WebSocketServer({ noServer:true, maxPayload:128 });
  // Every upgrade listener must leave the other path to its owner.
  server.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/api/duel')return;
    try {
      const origin=new URL(req.headers.origin);
      if(!['http:','https:'].includes(origin.protocol)||origin.host!==req.headers.host) return socket.destroy();
    } catch { return socket.destroy(); }
    sockets.handleUpgrade(req,socket,head,ws=>sockets.emit('connection',ws));
  });
  sockets.on('connection',ws=>{
    let seat;
    let alive=true;
    const timeout=setTimeout(()=>ws.close(1008),5000).unref();
    const ping=setInterval(()=>{
      if(!alive)return ws.terminate();
      alive=false;
      ws.ping();
    },5000).unref();
    ws.on('pong',()=>{alive=true;});
    ws.on('error',()=>ws.terminate());
    ws.once('close',()=>{clearTimeout(timeout);clearInterval(ping);seat?.leave();});
    const peer={
      notify(value){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(value));},
      frame(buffer){if(ws.readyState===WebSocket.OPEN&&ws.bufferedAmount===0)ws.send(buffer,{binary:true});},
      end(){ws.close(1000,'Duel closed');},
    };
    ws.on('message',(raw,binary)=>{
      if(binary){ws.close(1008);return;}
      const value=raw.toString();
      if(!seat){
        if(!/^[a-f0-9]{48}$/.test(value))return ws.close(1008);
        seat=pilot.connect(value,peer);
        if(!seat){
          // An abrupt drop can leave the original socket alive until heartbeat eviction.
          return pilot.seatOccupied(value) ? ws.close(4009,'Seat still connected') : ws.close(1008);
        }
        clearTimeout(timeout);
      } else if(/^\d{1,4}$/.test(value)) seat.input(Number(value));
    });
  });
  // For application shutdown and clean integration tests.
  return {
    reserve:()=>pilot.reserve(),
    close(){
      pilot.close();
      for(const ws of sockets.clients)ws.terminate();
      sockets.close();
    },
  };
}
