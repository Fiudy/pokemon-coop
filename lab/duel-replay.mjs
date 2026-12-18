import { readMapState } from '../map.js';
import { nativeRom } from '../native-profile.js';

const commands = {A:1,B:2,S:8,R:16,L:32,U:64,D:128};

export function advance(engine, frames) {
  for (let i = 0; i < frames; i++) engine.advance();
}

export function playSteps(engine, sequence) {
  for (const step of sequence.split(',')) {
    if (/^W[1-9]\d{0,3}$/.test(step)) { advance(engine, Number(step.slice(1))); continue; }
    const action = /^([01*])([ABSRLUD])(\d{1,2})?$/.exec(step);
    if (!action) throw new Error('Invalid replay step: ' + step);
    const [,selector,key,hold] = action;
    const players = selector === '*' ? [0,1] : [Number(selector)];
    try {
      for (const seat of players) engine.setKeys(seat, commands[key]);
      advance(engine, Number(hold ?? 2));
    } finally {
      for (const seat of players) engine.setKeys(seat, 0);
    }
    advance(engine, 15);
  }
}

export function duelState(engine) {
  return [0,1].map(seat => {
    const bytes = engine.snapshot(seat);
    const state = readMapState(bytes, nativeRom, true);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const callback = view.getUint32(0x19000 + 0x30f0 + 4, true) & ~1;
    return { ...state, fieldCallback: callback === 0x080565f4 };
  });
}

// Scripted controller input to the original game on the pinned ROM and WASM build.
// This is test setup only. There are no forced battle flags or emulator memory mutations.
const intoArena = [
  'W180,W500,*S,W60,*A,W100,*A,W160,*A20,W310', // Continue the two synthetic saves.
  '*U10,*A15,W90,*U12,*A15,W100,*D,*A14,W120,*D,*A,W80', // Right-hand attendant, Colosseum.
  '*A,W105,*A,W120,*A,W160,W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380', // Save and 2P link handshake.
  '*A,W240,W900,*A25,W600', // Original transition into the Colosseum.
  '*U36,0L35,1R35,W120,*A,W180', // Each player's starting tile.
  'W360,W520,*A12,W260', // Trainer intro through FIGHT prompt.
].join(',');

export function prepareDuel(engine) {
  playSteps(engine, intoArena);
  const state = duelState(engine);
  if (!state.every(p => p.inBattle)) throw Error('FireRed did not start the native battle');
  return state;
}
