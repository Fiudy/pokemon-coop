import { parentPort, workerData } from 'node:worker_threads';
import { loadDuelEngine } from './emulator.mjs';
import { duelState, prepareDuel } from './duel-replay.mjs';
import { buildDuelSave } from './duel-fixture.mjs';
import { createFrameClock } from './duel-clock.mjs';

// Prevent accidental import of campaign FLASH even if a future caller bypasses
// the server's fixture builder. Only the party section differs in this arena.
function disposableScratchSaves(saves) {
  if (saves===undefined) return undefined;
  if (!Array.isArray(saves)||saves.length!==2) throw new Error('Expected two disposable arena saves');
  return Array.from(saves,(bytes,seat)=>{
    const baseline=buildDuelSave(seat);
    if (!(bytes instanceof Uint8Array)||bytes.byteLength!==baseline.length) {
      throw new Error('Invalid disposable arena save size');
    }
    const scratch=Buffer.from(bytes);
    const unchanged=Buffer.concat([
      scratch.subarray(0,0x1034),scratch.subarray(0x1038+600,0x1ff6),scratch.subarray(0x1ff8),
    ]);
    const expected=Buffer.concat([
      baseline.subarray(0,0x1034),baseline.subarray(0x1038+600,0x1ff6),baseline.subarray(0x1ff8),
    ]);
    if (!unchanged.equals(expected) || scratch[0x1034]<1 || scratch[0x1034]>6 ||
        scratch[0x1035] || scratch[0x1036] || scratch[0x1037]) {
      throw new Error('Duel worker refuses non-arena campaign data');
    }
    return scratch;
  });
}
const engine=await loadDuelEngine(workerData.assets, workerData.rom,{scratchSaves:disposableScratchSaves(workerData.scratchSaves)});
try { prepareDuel(engine); } catch(error) { engine.close(); throw error; }
const masks=[0,0], presses=[0,0];
const clock=createFrameClock();
let running=false, frame=0, finishedOn=null, timer;
function schedule() {
  timer=setTimeout(tick,Math.max(1,Math.ceil(clock.delay(performance.now()))));
}
function tick() {
  if(!running)return;
  const due=clock.due(performance.now());
  let paint=false;
  for(let i=0;i<due;i++) {
    for(let seat=0;seat<2;seat++){
      engine.setKeys(seat,masks[seat]|presses[seat]);
      presses[seat]=0;
    }
    engine.advance();
    frame++;
    if(frame%2===0)paint=true;
    if(frame%60===0 && finishedOn===null &&
        duelState(engine).every(state=>state.fieldCallback && !state.inBattle)) finishedOn=frame;
    if(finishedOn!==null && frame-finishedOn>=180){
      running=false;
      engine.close();
      parentPort.postMessage({type:'finished'});
      parentPort.close();
      return;
    }
  }
  if(paint)for(const seat of [0,1]){
    const buffer=engine.video(seat);
    parentPort.postMessage({type:'frame',seat,buffer},[buffer.buffer]);
  }
  schedule();
}
parentPort.on('message', message=>{
  if(message.type==='running') {
    const next=Boolean(message.value);
    if(next===running)return;
    running=next;
    if(!running) {
      clearTimeout(timer);
      masks.fill(0);
      presses.fill(0);
    } else {
      clock.reset(performance.now());
      schedule();
    }
  } else if(message.type==='keys' && running && (message.seat===0 || message.seat===1)) {
    const {seat,mask}=message;
    presses[seat]|=mask&~masks[seat];
    masks[seat]=mask;
  }
});
parentPort.postMessage({type:'ready'});
