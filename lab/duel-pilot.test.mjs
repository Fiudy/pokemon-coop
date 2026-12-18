import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDuelPilot } from './duel-pilot.mjs';

function harness() {
  const workers = [], alarms = [];
  const pilot = createDuelPilot({
    spawn() {
      const worker = new EventEmitter();
      worker.posted = [];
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
