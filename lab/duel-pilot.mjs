import { randomBytes } from 'node:crypto';

const defaultTimer = (fn, delay) => setTimeout(fn, delay).unref();
const validMask = mask => Number.isInteger(mask) && mask >= 0 && mask <= 1023;
const arenaBytes = 0x20000;
function copyScratchSaves(saves) {
  if (saves === undefined) return undefined;
  if (!Array.isArray(saves) || saves.length !== 2 ||
      !Array.from(saves).every(save=>save instanceof Uint8Array && save.byteLength===arenaBytes)) {
    throw new TypeError('Expected two disposable arena saves');
  }
  return saves.map(save=>Uint8Array.from(save));
}

// Pilot only: one isolated emulation pair per server, no campaign-save capability.
export function createDuelPilot({ spawn, setTimer = defaultTimer, clearTimer = clearTimeout }) {
  let match;
  function finish(m, reason) {
    if (match !== m) return;
    match = undefined;
    clearTimer(m.deadline);
    if(m.reconnect)clearTimer(m.reconnect);
    m.worker?.terminate();
    for (const peer of m.peers) if (peer) {
      peer.notify({type:'ended', reason});
      peer.end();
    }
  }
  function sync(m) {
    const running = m.ready && m.peers.every(Boolean);
    m.worker?.postMessage({type:'running', value:running});
    for (let seat=0;seat<2;seat++) m.peers[seat]?.notify({
      type:'state', running, seat, waiting:m.ready ? 'partner' : m.worker ? 'engine' : 'partner',
    });
  }
  function boot(m) {
    clearTimer(m.deadline);
    m.deadline=setTimer(()=>finish(m,'startup_timeout'),90000);
    try {
      const options=m.scratchSaves === undefined ? {} : {scratchSaves:m.scratchSaves};
      m.worker=spawn(options);
      m.scratchSaves=undefined;
      m.worker.on('message', message=>{
        if (match!==m) return;
        if(message.type==='ready') {
          m.ready=true;
          clearTimer(m.deadline);
          m.deadline=setTimer(()=>finish(m,'match_timeout'),15*60000);
          sync(m);
        }
        if(message.type==='finished') {
          finish(m,'finished');
        }
        if(message.type==='frame' && m.ready && m.peers.every(Boolean) && (message.seat===0 || message.seat===1)) {
          m.peers[message.seat].frame(message.buffer);
        }
      });
      m.worker.on('error',()=>finish(m,'engine_failed'));
      m.worker.on('exit',()=>finish(m,'engine_failed'));
    } catch { finish(m,'engine_failed'); }
  }
  return {
    reserve({ scratchSaves } = {}) {
      if(match) return null;
      const tickets=[0,1].map(()=>randomBytes(24).toString('hex'));
      const m={tickets,peers:[null,null],ready:false,scratchSaves:copyScratchSaves(scratchSaves)};
      match=m;
      m.deadline=setTimer(()=>finish(m,'join_timeout'),90000);
      return tickets.map(value=>'/duel#'+value);
    },
    isReserved(ticket) {
      return Boolean(match && typeof ticket==='string' && match.tickets.includes(ticket));
    },
    endReservation(ticket,reason='cancelled') {
      if (!match || typeof ticket!=='string' || !match.tickets.includes(ticket) ||
          !['cancelled','campaign_disconnect'].includes(reason)) return false;
      finish(match,reason);
      return true;
    },
    seatOccupied(ticket) {
      if (!match || typeof ticket !== 'string') return false;
      const seat = match.tickets.indexOf(ticket);
      return seat >= 0 && Boolean(match.peers[seat]);
    },
    connect(ticket,peer) {
      if(!match || typeof ticket!=='string')return null;
      const m=match, seat=m.tickets.indexOf(ticket);
      if(seat<0 || m.peers[seat])return null;
      m.peers[seat]=peer;
      if(m.peers.every(Boolean)) {
        if(m.reconnect)clearTimer(m.reconnect);
        m.reconnect=undefined;
        if(!m.worker)boot(m);
      }
      if(match!==m)return null;
      sync(m);
      return {
        seat,
        input(mask) {
          if(match!==m || m.peers[seat]!==peer || !m.ready || !m.peers.every(Boolean) || !validMask(mask))return;
          m.worker.postMessage({type:'keys',seat,mask});
        },
        leave() {
          if(match!==m || m.peers[seat]!==peer)return;
          m.peers[seat]=null;
          if(m.worker && !m.reconnect)m.reconnect=setTimer(()=>finish(m,'reconnect_timeout'),30000);
          sync(m);
        },
      };
    },
    close() { if(match)finish(match,'server_closed'); },
  };
}
