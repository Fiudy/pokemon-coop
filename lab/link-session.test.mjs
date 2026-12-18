import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLinkSession } from './link-session.mjs';

const harness = () => {
  const keys = [0, 0], events = [];
  const engine = {
    setKeys(seat, mask) { keys[seat] = mask; },
    advance() { events.push([...keys]); },
    video(seat) { return Uint8Array.of(seat, keys[seat] & 0xff); },
  };
  const session = createLinkSession(engine);
  const makePeer = () => ({ frames: [], sendFrame(frame) { this.frames.push([...frame]); } });
  return { session, events, makePeer };
};

test('waiting room freezes emulation; each browser controls and sees only its own seat', () => {
  const { session, events, makePeer } = harness(), a = makePeer(), b = makePeer();
  assert.equal(session.join(a), 0);
  session.input(a, 1);
  assert.equal(session.tick(true), false);
  assert.equal(session.join(b), 1);
  assert.equal(session.join(makePeer()), null);
  assert.equal(session.input(b, 512), true);
  assert.equal(session.tick(true), true);
  assert.deepEqual(events, [[1, 512]]);
  assert.deepEqual(a.frames, [[0, 1]]);
  assert.deepEqual(b.frames, [[1, 0]]);
});

test('disconnect clears both controllers and pauses; reconnect does not inherit a held key', () => {
  const { session, events, makePeer } = harness(), a = makePeer(), b = makePeer(), c = makePeer();
  session.join(a); session.join(b);
  assert.equal(session.input(a, 16), true);
  assert.equal(session.input(b, 8), true);
  session.tick(false);
  session.leave(b);
  assert.equal(session.tick(true), false);
  assert.equal(session.input(b, 1), false);
  assert.equal(session.join(c), 1);
  session.tick(false);
  assert.deepEqual(events, [[16, 8], [0, 0]]);
});

test('malformed controller masks cannot pass to the emulator', () => {
  const { session, events, makePeer } = harness(), a = makePeer(), b = makePeer();
  session.join(a); session.join(b);
  for (const invalid of [-1, 1024, 0.5, '1', null, {}]) assert.equal(session.input(a, invalid), false);
  session.tick(false);
  assert.deepEqual(events, [[0, 0]]);
});

test('a fast press and release between ticks registers for exactly one emulated frame', () => {
  const {session, events, makePeer}=harness(), a=makePeer(), b=makePeer();
  session.join(a); session.join(b);
  session.input(a,1); session.input(a,0);
  session.tick(false); session.tick(false);
  assert.deepEqual(events,[[1,0],[0,0]]);
});
