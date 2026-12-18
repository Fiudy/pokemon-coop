import { EventEmitter, once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { buildDuelSave } from './duel-fixture.mjs';
import { buildCampaignDuelFixture } from './duel-campaign-party.mjs';
import { buildTradeSave } from './trade-replay.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDuelPilot } from './duel-pilot.mjs';

function harness() {
  const workers = [], alarms = [];
  const pilot = createDuelPilot({
    spawn(options) {
      const worker = new EventEmitter();
      worker.posted = [];
      worker.spawnOptions = options;
      worker.postMessage = message => worker.posted.push(message);
      worker.terminate = () => { worker.terminated = true; };
      workers.push(worker);
      return worker;
    },
    setTimer(callback, ms) { const alarm={callback,ms}; alarms.push(alarm); return alarm; },
    clearTimer(alarm) { alarm.cleared = true; },
  });
  return { pilot, workers, alarms };
}
const peer = () => ({messages:[], video:[], notify(m) {this.messages.push(m);}, frame(f){this.video.push([...f]);}, end(){this.ended=true;}});
const ticket = path => path.slice('/duel#'.length);
test('reserves two distinct fixed seats and lazily starts exactly one worker',()=>{
  const {pilot,workers}=harness();
  const [first,second]=pilot.reserve();
  assert.notEqual(first,second);
  assert.equal(pilot.reserve(),null);
  const b=peer(), a=peer();
  const bSeat=pilot.connect(ticket(second),b);
  assert.equal(bSeat.seat,1);
  assert.equal(pilot.connect(ticket(second),peer()),null);
  assert.equal(workers.length,0);
  const aSeat=pilot.connect(ticket(first),a);
  assert.equal(aSeat.seat,0);
  assert.equal(workers.length,1);
  const worker=workers[0];
  worker.emit('message',{type:'ready'});
  aSeat.input(1);
  bSeat.input(8);
  assert.deepEqual(worker.posted.slice(-2),[{type:'keys',seat:0,mask:1},{type:'keys',seat:1,mask:8}]);
  worker.emit('message',{type:'frame',seat:1,buffer:Uint8Array.of(12)});
  assert.deepEqual(a.video,[]);
  assert.deepEqual(b.video,[[12]]);
});
test('a disconnect pauses, reserves the original seat and expires cleanly',()=>{
  const {pilot,workers,alarms}=harness();
  const [first,second]=pilot.reserve();
  const a=peer(), b=peer();
  const aSeat=pilot.connect(ticket(first),a);
  const bSeat=pilot.connect(ticket(second),b);
  const worker=workers[0];
  worker.emit('message',{type:'ready'});
  bSeat.leave();
  assert.deepEqual(worker.posted.at(-1),{type:'running',value:false});
  bSeat.input(1);
  assert.deepEqual(worker.posted.at(-1),{type:'running',value:false});
  assert.equal(pilot.connect(ticket(second),peer()).seat,1);
  assert.deepEqual(worker.posted.at(-1),{type:'running',value:true});
  aSeat.leave();
  const timer=alarms.findLast(x=>x.ms===30000);
  assert.ok(timer);
  timer.callback();
  assert.equal(worker.terminated,true);
  assert.equal(pilot.connect(ticket(first),peer()),null);
  assert.equal(pilot.reserve().length,2);
});
test('unused reservations and worker failures release resources',()=>{
  const {pilot,workers,alarms}=harness();
  const [first]=pilot.reserve();
  const a=peer();
  pilot.connect(ticket(first),a);
  alarms.find(x=>x.ms===90000).callback();
  assert.equal(a.ended,true);
  const [new1,new2]=pilot.reserve();
  pilot.connect(ticket(new1),peer());pilot.connect(ticket(new2),peer());
  workers[0].emit('error',new Error('engine unavailable'));
  assert.equal(workers[0].terminated,true);
  assert.equal(pilot.reserve().length,2);
});

test('a campaign reservation snapshots exactly two disposable arena saves before lazy worker startup',()=>{
  const {pilot,workers}=harness();
  const left=Buffer.alloc(0x20000,0x61), right=Uint8Array.from(left,()=>0x62);
  const [one,two]=pilot.reserve({scratchSaves:[left,right]});
  left.fill(0); right.fill(0);
  assert.equal(workers.length,0,'no native worker until both seats join');
  pilot.connect(ticket(two),peer());
  pilot.connect(ticket(one),peer());
  assert.equal(workers.length,1);
  const [snap0,snap1]=workers[0].spawnOptions.scratchSaves;
  assert.equal(snap0.length,0x20000);
  assert.equal(snap1.length,0x20000);
  assert.ok(snap0.every(byte=>byte===0x61));
  assert.ok(snap1.every(byte=>byte===0x62));
  assert.notEqual(snap0.buffer,left.buffer);
  assert.notEqual(snap1.buffer,right.buffer);
});

test('malformed requested campaign saves never fall back silently to training parties',()=>{
  const {pilot,workers}=harness();
  assert.throws(()=>pilot.reserve({scratchSaves:[Buffer.alloc(0x20000)]}),/two disposable arena saves/);
  assert.throws(()=>pilot.reserve({scratchSaves:[Buffer.alloc(0x20000),Buffer.alloc(2)]}),/two disposable arena saves/);
  assert.throws(()=>pilot.reserve({scratchSaves:[,Buffer.alloc(0x20000)]}),/two disposable arena saves/);
  assert.equal(workers.length,0);
  assert.equal(pilot.reserve().length,2,'rejected setup did not reserve a room');
});

test('ending a reservation by its ticket releases both seats and reaches the remaining peer',()=>{
  const {pilot,workers}=harness();
  const [one,two]=pilot.reserve();
  const active=peer(), partner=peer();
  pilot.connect(ticket(one),active);
  pilot.connect(ticket(two),partner);
  assert.equal(pilot.isReserved(ticket(one)),true);
  assert.equal(pilot.endReservation('wrong-ticket','campaign_disconnect'),false);
  assert.equal(pilot.endReservation(ticket(one),'unsupported'),false);
  assert.equal(pilot.endReservation(ticket(one),'campaign_disconnect'),true);
  assert.equal(pilot.isReserved(ticket(two)),false);
  assert.equal(workers[0].terminated,true);
  assert.deepEqual(active.messages.at(-1),{type:'ended',reason:'campaign_disconnect'});
  assert.deepEqual(partner.messages.at(-1),{type:'ended',reason:'campaign_disconnect'});
});


test('native worker rejects accidental campaign FLASH before attempting to load ROM/assets',async()=>{
  const data=buildDuelSave(0);
  data[0x2000]^=1; // outside the permitted party region
  const worker=new Worker(new URL('./duel-worker.mjs',import.meta.url),{
    workerData:{assets:'missing-assets',rom:'missing-rom',scratchSaves:[data,buildDuelSave(1)]},
  });
  try {
    await assert.rejects(once(worker,'exit'),/refuses non-arena campaign data/);
  } finally { await worker.terminate(); }
});

function messageMatching(worker,predicate) {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{
      worker.off('message',receive);
      worker.off('error',failed);
      worker.off('exit',exited);
    };
    const receive=message=>{if(predicate(message)){cleanup();resolve(message);}};
    const failed=error=>{cleanup();reject(error);};
    const exited=code=>failed(new Error('Native duel worker exited before producing frames: '+code));
    worker.on('message',receive);
    worker.once('error',failed);
    worker.once('exit',exited);
  });
}

const assets=process.env.POKECOOP_LINK_ASSETS, rom=process.env.POKECOOP_FIRERED_ROM;
test('native worker reaches an active battle using copied multi-mon parties and renders both seats', {
  skip:!assets||!rom, timeout:90000,
}, async()=>{
  const campaign=[buildTradeSave(0),buildTradeSave(1)];
  const prior=campaign.map(bytes=>Buffer.from(bytes));
  const scratchSaves=campaign.map((bytes,seat)=>buildCampaignDuelFixture(seat,bytes));
  const worker=new Worker(new URL('./duel-worker.mjs',import.meta.url),{workerData:{assets,rom,scratchSaves}});
  try {
    await messageMatching(worker,event=>event.type==='ready');
    const frames=[0,1].map(seat=>messageMatching(worker,event=>event.type==='frame'&&event.seat===seat));
    worker.postMessage({type:'running',value:true});
    const outputs=await Promise.all(frames);
    assert.ok(outputs.every(e=>e.buffer instanceof Uint8Array&&e.buffer.byteLength===240*160*4));
    assert.notDeepEqual(outputs[0].buffer,outputs[1].buffer);
    assert.deepEqual(campaign,prior);
  } finally { await worker.terminate(); }
});
