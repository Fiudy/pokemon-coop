import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadDuelEngine } from './emulator.mjs';
import { playSteps } from './duel-replay.mjs';
import { buildTradeSave, parties, tradeCenterBoot } from './trade-replay.mjs';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;
const rosters = [[25,19],[39,16]];
const flash = engine => [0,1].map(seat=>Buffer.from(engine.exportSave(seat)));

function confirmationBox(engine, seat) {
  // Sample the inside of the native Yes/No dialog; exclude terrain, blinking
  // characters and the timer. The FireRed tile window begins at (168,104).
  const frame = engine.video(seat);
  const rows = [];
  for (let y=110;y<132;y++) {
    rows.push(Buffer.from(frame.subarray((y*240+178)*4,(y*240+211)*4)));
  }
  return Buffer.concat(rows);
}

test('declining the native Cable Club confirmation after the other seat accepts leaves both saves intact', {
  skip: !assets || !rom, timeout: 180000,
}, async () => {
  const originals = [buildTradeSave(0),buildTradeSave(1)];
  const pristine = originals.map(bytes=>Buffer.from(bytes));
  let engine = await loadDuelEngine(assets,rom,{scratchSaves:originals});
  try {
    playSteps(engine,tradeCenterBoot);
    assert.deepEqual(parties(engine),rosters);
    playSteps(engine,[
      '*U12,*A15,W100,*A,W80,*A,W105,*A,W120,*A,W160',
      'W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380,*A,W240,W900,*A25,W600',
      '*U36,0L,1R,W100,*U,W150,*A,W180,W420',
      '0A,W80,0D,0A,W90,1A,W80,1D,1A,W90',
      '0A,W100',
    ].join(','));

    const initialPrompts = [0,1].map(seat=>confirmationBox(engine,seat));
    // Only seat 1 accepts: seat 0 must still show the same native choice.
    playSteps(engine,'1A,W400');
    assert.deepEqual(parties(engine),rosters);
    assert.deepEqual(confirmationBox(engine,0),initialPrompts[0]);
    assert.notDeepEqual(confirmationBox(engine,1),initialPrompts[1]);
    const beforeDecline = flash(engine);
    assert.ok(beforeDecline.every((bytes,seat)=>!bytes.equals(pristine[seat])),
      'the native Cable Club entry already wrote each pre-trade save');

    // B is equivalent to "No" in the game's native yes/no handler. Advance
    // before acknowledging the cancellation so no extra confirmation is sent.
    playSteps(engine,'0B,W400');
    assert.notDeepEqual(confirmationBox(engine,0),initialPrompts[0]);
    playSteps(engine,'*A,W500');
    assert.deepEqual(parties(engine),rosters,'neither scratch roster was exchanged');
    const afterDecline = flash(engine);
    assert.deepEqual(afterDecline,beforeDecline,'neither native save advanced on decline');
    assert.deepEqual(originals,pristine,'the external synthetic snapshots were never modified');

    engine.close();
    engine=undefined;
    engine=await loadDuelEngine(assets,rom,{scratchSaves:afterDecline});
    playSteps(engine,tradeCenterBoot);
    assert.deepEqual(parties(engine),rosters,'a restart preserves both original rosters');
  } finally {
    engine?.close();
  }
});
