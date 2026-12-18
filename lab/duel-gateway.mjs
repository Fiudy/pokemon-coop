import { Worker } from 'node:worker_threads';
import { WebSocketServer, WebSocket } from 'ws';
import { createDuelPilot } from './duel-pilot.mjs';
import { encodeDuelFrame, pixelProtocol } from '../duel-pixels.js';

const ticketPattern = /^[a-f0-9]{48}$/;
const roomPattern = /^[a-f0-9]{16}$/;
const profilePattern = /^[a-f0-9]{64}$/;
const hex = (pattern,value) => typeof value==='string' && pattern.test(value);
const isSave = bytes => bytes instanceof Uint8Array && bytes.byteLength===0x20000;

export function attachDuelPilot(server, { assets, rom, spawn, authenticateCampaign } = {}) {
  const pilot = createDuelPilot({
    spawn: spawn ?? ((options)=>new Worker(new URL('./duel-worker.mjs',import.meta.url),{
      workerData:{assets,rom,...options},
    })),
  });
  // Only one match exists. These two bindings are never returned to a client.
  const campaign = new Map();
  const campaignAvailable = typeof authenticateCampaign==='function';
  const sockets = new WebSocketServer({ noServer:true, maxPayload:192 });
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
    let activeCampaignTicket;
    let verifying=false;
    let alive=true;
    const timeout=setTimeout(()=>ws.close(1008),5000).unref();
    const ping=setInterval(()=>{
      if(!alive)return ws.terminate();
      alive=false;
      ws.ping();
    },5000).unref();
    ws.on('pong',()=>{alive=true;});
    ws.on('error',()=>ws.terminate());
    ws.once('close',()=>{
      clearTimeout(timeout);
      clearInterval(ping);
      if(activeCampaignTicket)pilot.endReservation(activeCampaignTicket,'campaign_disconnect');
      else seat?.leave();
    });
    let legacyFrame=0;
    const peer={
      notify(value){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(value));},
      frame(buffer) {
        if(ws.protocol!==pixelProtocol && legacyFrame++%2!==0)return;
        if(ws.readyState!==WebSocket.OPEN || ws.bufferedAmount!==0)return;
        const payload=ws.protocol===pixelProtocol ? encodeDuelFrame(buffer) : buffer;
        if(payload)ws.send(payload,{binary:true});
      },
      end(){ws.close(1000,'Duel closed');},
    };
    function admit(ticket, mode) {
      if(ws.readyState!==WebSocket.OPEN)return;
      seat=pilot.connect(ticket,peer);
      if(!seat){
        // A half-open training socket keeps its old seat until heartbeat eviction.
        return pilot.seatOccupied(ticket) ? ws.close(4009,'Seat still connected') : ws.close(1008);
      }
      if(mode==='campaign')activeCampaignTicket=ticket;
      clearTimeout(timeout);
    }
    ws.on('message',async(raw,binary)=>{
      if(binary){ws.close(1008);return;}
      const value=raw.toString();
      if(seat){
        if(activeCampaignTicket && value==='leave'){
          pilot.endReservation(activeCampaignTicket,'cancelled');
        } else if(/^\d{1,4}$/.test(value)) seat.input(Number(value));
        return;
      }
      if(verifying)return;
      if(hex(ticketPattern,value)){
        if(campaign.has(value))return ws.close(1008);
        return admit(value,'training');
      }
      if(!campaignAvailable)return ws.close(1008);
      let body;
      try{body=JSON.parse(value);}catch{return ws.close(1008);}
      if(!body || Array.isArray(body) || Object.keys(body).length!==3 ||
        !hex(ticketPattern,body.ticket) || !hex(roomPattern,body.room) || !hex(ticketPattern,body.secret)){
        return ws.close(1008);
      }
      const bound=campaign.get(body.ticket);
      if(!bound || bound.room!==body.room || !pilot.isReserved(body.ticket))return ws.close(1008);
      verifying=true;
      let profile;
      try{profile=await authenticateCampaign(body.room,body.secret);}catch{/* Close without exposing lookup details. */}
      if(ws.readyState!==WebSocket.OPEN)return;
      if(profile?.id!==bound.playerId || campaign.get(body.ticket)!==bound || !pilot.isReserved(body.ticket)){
        return ws.close(1008);
      }
      admit(body.ticket,'campaign');
    });
  });
  return {
    reserve(){
      const paths=pilot.reserve();
      if(paths)campaign.clear();
      return paths;
    },
    reserveCampaign({room,players,scratchSaves}={}){
      if(!campaignAvailable || !hex(roomPattern,room) || !Array.isArray(players) || players.length!==2 ||
        !Array.from(players).every(player=>hex(profilePattern,player)) || players[0]===players[1] ||
        !Array.isArray(scratchSaves) || scratchSaves.length!==2 || !Array.from(scratchSaves).every(isSave))return null;
      const paths=pilot.reserve({scratchSaves});
      if(!paths)return null;
      campaign.clear();
      const tickets=paths.map(path=>path.slice('/duel#'.length));
      tickets.forEach((ticket,index)=>campaign.set(ticket,{room,playerId:players[index]}));
      return Object.freeze({
        paths:Object.freeze(paths),
        cancel:()=>pilot.endReservation(tickets[0],'cancelled'),
      });
    },
    close(){
      pilot.close();
      campaign.clear();
      for(const ws of sockets.clients)ws.terminate();
      sockets.close();
    },
  };
}
