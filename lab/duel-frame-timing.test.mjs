import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeDuelFrame, decodeDuelFrame, frameSize } from '../duel-pixels.js';
import { createFrameClock, framePeriod } from './duel-clock.mjs';

test('flat FireRed colors compress without losing a pixel', () => {
  const frame = new Uint8Array(frameSize);
  for (let i=0;i<frameSize;i+=4) frame.set([(i>>10)%256,24,170,255],i);
  const wire = encodeDuelFrame(frame);
  assert.ok(wire.byteLength < frameSize/10);
  assert.deepEqual(decodeDuelFrame(wire),frame);
});
test('noisy frames use the raw fallback and malformed packets get discarded', () => {
  const frame = new Uint8Array(frameSize);
  let seed=7;
  for (let i=0;i<frame.length;i++) {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    frame[i]=seed>>>24;
  }
  assert.equal(encodeDuelFrame(frame),frame);
  assert.deepEqual(decodeDuelFrame(frame),frame);
  assert.equal(decodeDuelFrame(Uint8Array.of(0x50,0x32,0xff,0)),null);
  assert.equal(decodeDuelFrame(Uint8Array.of(0x50,0x32,0x00,1,2,3,4)),null);
  assert.equal(decodeDuelFrame(new Uint8Array(frameSize+1)),null);
});
test('deadline-based pacing keeps 60 emulator ticks despite rounded timers', () => {
  const clock=createFrameClock();
  clock.reset(0);
  let count=0;
  for(let ms=0;ms<=999;ms+=1) count+=clock.due(ms);
  assert.equal(count,60);
  assert.ok(clock.delay(999)>0);
});
test('limits overdue work and resets time after pause', () => {
  const clock=createFrameClock();
  clock.reset(0);
  assert.equal(clock.due(0),1);
  assert.equal(clock.due(5000),2);
  assert.equal(clock.due(5000),0);
  assert.ok(Math.abs(clock.delay(5000)-framePeriod)<0.01);
  clock.reset(9000);
  assert.equal(clock.due(9000),1);
});
