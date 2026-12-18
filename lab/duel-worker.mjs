import { parentPort, workerData } from 'node:worker_threads';
import { loadDuelEngine } from './emulator.mjs';
import { duelState, prepareDuel } from './duel-replay.mjs';

const engine=await loadDuelEngine(workerData.assets, workerData.rom);
prepareDuel(engine);
const masks=[0,0], presses=[0,0];
let running=false, frame=0, finishedOn=null;
parentPort.on('message', message=>{
  if(message.type==='running') {
    running=Boolean(message.value);
    if(!running){masks.fill(0);presses.fill(0);}
  } else if(message.type==='keys' && running && (message.seat===0 || message.seat===1)) {
    const {seat,mask}=message;
    presses[seat]|=mask&~masks[seat];
    masks[seat]=mask;
  }
});
const interval=setInterval(()=>{
  if(!running)return;
  for(let seat=0;seat<2;seat++){
    engine.setKeys(seat,masks[seat]|presses[seat]);
    presses[seat]=0;
  }
  engine.advance();
  frame++;
  if(frame%4===0)for(const seat of [0,1]){
    const buffer=engine.video(seat);
    parentPort.postMessage({type:'frame',seat,buffer},[buffer.buffer]);
  }
  if(frame%60===0 && finishedOn===null && duelState(engine).every(state=>state.fieldCallback && !state.inBattle)) finishedOn=frame;
  if(finishedOn!==null && frame-finishedOn>=180){
    clearInterval(interval);
    engine.close();
    parentPort.postMessage({type:'finished'});
  }
},1000/60);
parentPort.postMessage({type:'ready'});
