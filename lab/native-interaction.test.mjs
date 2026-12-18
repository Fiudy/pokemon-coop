import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDuelEngine } from './emulator.mjs';
import { advance, duelState, playSteps } from './duel-replay.mjs';
import { tradeCenterBoot } from './trade-replay.mjs';
import { nativeSymbols } from '../native-profile.js';

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;
const targetKeys=[0x46a1357,0x57b2468];
const base=0x21000+nativeSymbols.mailbox-0x02000000;
const range=164;
const mailbox=(engine,seat)=>{
  const bytes=engine.snapshot(seat);
  return new DataView(bytes.buffer,bytes.byteOffset+base,range);
};

function publish(engine,seat,presence,incoming) {
  engine.updateScratchMailbox(seat,view=>{
    const version=((view.getUint32(4,true)+2)>>>0)||2;
    view.setUint32(4,version,true);
    const offset=20;
    view.setUint8(offset,1);
    view.setUint8(offset+1,presence.mapGroup);
    view.setUint8(offset+2,presence.mapNum);
    view.setUint8(offset+3,presence.elevation);
    view.setInt16(offset+4,presence.x,true);
    view.setInt16(offset+6,presence.y,true);
    view.setUint8(offset+8,presence.facing);
    view.setUint8(offset+9,0);
    view.setUint8(offset+10,presence.gender);
    view.setUint8(offset+11,0);
    view.setUint32(offset+12,targetKeys[seat^1],true);
    view.setUint8(160,incoming?.mode??0);
    if(incoming){
      view.setUint8(161,incoming.sequence);
      view.setUint8(163,0);
    }
  });
}

test('pressing A while facing the other trainer emits native ROM trade and duel requests', {
  skip:!assets||!rom,timeout:90000,
}, async()=>{
  const engine=await loadDuelEngine(assets,rom,{scratchMailbox:true});
  try {
    playSteps(engine,tradeCenterBoot);
    playSteps(engine,'1L,1L,W90');
    const states=duelState(engine);
    assert.ok(states.every(state=>state.active),'both seats must be actual controllable overworld players');
    assert.equal(states[0].x-states[1].x,1,'trainer is exactly one tile left');
    assert.equal(states[0].y,states[1].y);
    assert.throws(()=>engine.updateScratchMailbox(0,data=>{
      data.setUint8(155,(data.getUint8(155)+1)%256);
    }),/Cannot forge native outgoing mailbox fields/);
    publish(engine,0,states[1]);
    publish(engine,1,states[0]);
    advance(engine,4);
    const start=mailbox(engine,0).getUint8(155);
    playSteps(engine,'0L,0A,W15'); // turn left at the remote trainer and open the ROM menu
    const menu=mailbox(engine,0);
    assert.equal(menu.getUint8(155),start,'merely opening the menu must not issue a request');
    assert.equal(menu.getUint32(156,true),targetKeys[1]);
    playSteps(engine,'0A,W18'); // default Trade
    const trade=mailbox(engine,0);
    assert.equal(trade.getUint8(154),1);
    assert.equal(trade.getUint8(155),(start+1)%256);
    publish(engine,1,states[0],{mode:1,sequence:1});
    playSteps(engine,'W35,1A,W24,1A,W15');
    const accepted=mailbox(engine,1);
    assert.equal(accepted.getUint8(162),1,'native prompt acknowledges the exact invitation sequence');
    assert.equal(accepted.getUint8(163),1,'receiving seat chose Yes');
    publish(engine,1,states[0]); // server closes previous invitation
    publish(engine,0,states[1]);
    playSteps(engine,'W4,0A,W12,0D,0A,W18'); // menu -> Friendly duel
    const duel=mailbox(engine,0);
    assert.equal(duel.getUint8(154),2);
    assert.equal(duel.getUint8(155),(start+2)%256);
    publish(engine,1,states[0],{mode:2,sequence:2});
    playSteps(engine,'W90,1B,W35,1B,W24');
    const declined=mailbox(engine,1);
    assert.equal(declined.getUint8(162),2,'native prompt acknowledges the second invitation only');
    assert.equal(declined.getUint8(163),2,'receiving seat rejected with native B');
  } finally { engine.close(); }
});
