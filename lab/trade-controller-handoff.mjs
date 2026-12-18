import {nativeRom} from '../native-profile.js';
import {bindTradeControllerSeats} from './trade-controller-seats.mjs';

const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const exact=(value,n)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===n;
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);

// Lab-only handoff from the private accepted-room callback to a detached
// controller pair. This registers no routes and never exposes engine/storage
// handles. Connection objects and frame clock belong to trusted transport;
// the wire provides only an invitation, authenticating secret and controls.
export function createAcceptedTradeControllerHandoff({context,authenticate,engine,onEnd=()=>{}}={}){
  const {id:invitationId,room,rom,players}=context??{};
  if(!id(invitationId)||!hex(room,16)||rom!==nativeRom||!Array.isArray(players)||players.length!==2||
      !Array.from(players).every(id)||players[0]===players[1]||typeof authenticate!=='function'||
      typeof engine?.setKeys!=='function'||typeof engine.advance!=='function'||typeof onEnd!=='function')
    throw TypeError('Expected an accepted two-player native trade context');
  const owners=[...players];
  const pending=new Map(), joined=new Map(), handles=new Map();
  let scope, terminal=false;

  function finish(reason){
    terminal=true;
    pending.clear();
    joined.clear();
    handles.clear();
    onEnd(reason);
  }

  return Object.freeze({
    async admit(connection,hello){
      if(terminal||!connection||typeof connection!=='object'||pending.has(connection)||
          [...joined.values()].includes(connection)||!exact(hello,4)||hello.id!==invitationId||
          hello.room!==room||hello.rom!==rom||!hex(hello.secret,48))return false;
      const attempt={};
      pending.set(connection,attempt);
      let profile;
      try{profile=await authenticate(room,hello.secret);}catch{/* Reject without exposing authentication error details. */}
      if(pending.get(connection)!==attempt||terminal)return false;
      pending.delete(connection);
      if(!owners.includes(profile?.id)||joined.has(profile.id))return false;
      joined.set(profile.id,connection);
      if(joined.size===2){
        const invitation={id:invitationId,room,rom};
        const seats=owners.map(playerId=>({playerId,connection:joined.get(playerId)}));
        scope=bindTradeControllerSeats({invitation,seats,engine});
        for(const seat of seats)handles.set(seat.connection,scope.attach({...invitation,...seat}));
      }
      return true;
    },
    input(connection,packet){return handles.get(connection)?.input(packet)===true;},
    frame(){
      try{return !terminal&&scope?.frame()===true;}
      catch(error){finish('controller_failed');throw error;}
    },
    disconnect(connection){
      pending.delete(connection);
      if(terminal||![...joined.values()].includes(connection))return false;
      scope?.disconnect(connection);
      finish('disconnected');
      return true;
    },
  });
}
