import { isRoomCode } from '../room-code.js';
import { nativeRom } from '../native-profile.js';

const opaqueId=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const ref=value=>value!==null && typeof value==='object';

// Detached synchronous controller scope for one accepted invitation. The
// caller must supply its own already-authenticated connection objects, pinned
// private scratch engine, and server frame clock, never values off the wire.
// This surface exposes no save, snapshot, network or lifecycle capabilities.
export function bindTradeControllerSeats({invitation,seats,engine}={}){
  const {id,room,rom}=invitation??{};
  if(!opaqueId(id)||!isRoomCode(room)||rom!==nativeRom)
    throw TypeError('Expected an exact pinned trade invitation');
  if(!Array.isArray(seats)||seats.length!==2||
      Array.from(seats).some(seat=>!opaqueId(seat?.playerId)||!ref(seat?.connection))||
      seats[0].playerId===seats[1].playerId||seats[0].connection===seats[1].connection)
    throw TypeError('Expected two distinct authenticated controller seats');
  if(typeof engine?.setKeys!=='function'||typeof engine.advance!=='function')
    throw TypeError('Expected the native dual-seat engine');

  const controllers=seats.map(({playerId,connection})=>({playerId,connection,attached:false,last:0,mask:0}));
  let terminal=false;
  const ready=()=>!terminal&&controllers.every(seat=>seat.attached);

  function stop(){
    terminal=true;
    for(const [index,state] of controllers.entries()){
      state.mask=0;
      try{engine.setKeys(index,0);}catch{/* Best effort on a dead engine; never advance it again. */}
    }
  }

  return Object.freeze({
    attach(context){
      if(terminal||context?.id!==id||context.room!==room||context.rom!==rom)return null;
      const state=controllers.find(seat=>context.connection===seat.connection&&context.playerId===seat.playerId);
      if(!state||state.attached)return null;
      state.attached=true;
      // Never trust an index in a controller packet. Only this returned
      // capability may update its closed-over seat's input or sequence.
      return Object.freeze({
        input(packet){
          if(!ready()||!ref(packet)||Reflect.ownKeys(packet).length!==2||
              !Object.hasOwn(packet,'sequence')||!Object.hasOwn(packet,'mask'))return false;
          const {sequence,mask}=packet;
          if(!Number.isSafeInteger(sequence)||sequence<=state.last||
              !Number.isInteger(mask)||mask<0||mask>0x3ff)return false;
          state.last=sequence;
          state.mask=mask;
          return true;
        },
      });
    },
    frame(){
      if(!ready())return false;
      try{
        controllers.forEach((state,index)=>engine.setKeys(index,state.mask));
        engine.advance();
        return true;
      }catch(error){
        stop();
        throw error;
      }
    },
    disconnect(connection){
      if(terminal||!controllers.some(seat=>seat.connection===connection))return false;
      stop();
      return true;
    },
  });
}
