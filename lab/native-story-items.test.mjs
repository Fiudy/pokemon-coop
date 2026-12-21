import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
import { duelState, playSteps } from './duel-replay.mjs';
import { loadDuelEngine } from './emulator.mjs';
import { nativeSymbols } from '../native-profile.js';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;
const boot = 'W180,W500,*S,W60,*A,W100,*A,W160,*A20,W310,*A15,W160';
const ewram = address => 0x21000 + address - 0x02000000;
const iwram = address => 0x19000 + address - 0x03000000;

function storySave(seat, { group, map, layout, x, y, beforeDex = false, parcel = false, scene = [] }) {
  const save = buildDuelSave(seat);
  const progress = save.subarray(0x1000, 0x1000 + 3968);
  progress.writeInt16LE(x, 0);
  progress.writeInt16LE(y, 2);
  for (const offset of [4, 12]) {
    progress.set([group, map, 0xff, 0], offset);
    progress.writeInt16LE(x, offset + 4);
    progress.writeInt16LE(y, offset + 6);
  }
  progress.writeUInt16LE(layout, 0x32);
  const section2 = save.subarray(0x2000, 0x2000 + 3968);
  if (beforeDex) section2[0xee0 + (0x829 >> 3) - 3968] &= ~(1 << (0x829 & 7));
  if (parcel) {
    for (const flag of [0x28, 0x29, 0x2a, 0x2d]) progress[0xee0 + (flag >> 3)] |= 1 << (flag & 7);
    progress.writeUInt16LE(349, 0x3b8);
    progress.writeUInt16LE(1, 0x3ba);
    // Dialogues expand the rival name as a terminated GBA string.
    const lastProgressSection = 0x4000;
    save.set(buildDuelSave(seat ^ 1).subarray(0, 8), lastProgressSection + 0x3a4c - 3 * 3968);
    save.writeUInt16LE(checksum(save.subarray(lastProgressSection, lastProgressSection + 0x3d68 - 3 * 3968)), lastProgressSection + 0xff6);
  }
  for (const [id, value] of scene) section2.writeUInt16LE(value, 0x1000 + (id - 0x4000) * 2 - 3968);
  save.writeUInt16LE(checksum(progress), 0x1ff6);
  save.writeUInt16LE(checksum(section2), 0x2ff6);
  return save;
}

function bagCount(engine, seat, pocket, slots, item) {
  const bytes = new DataView(engine.snapshot(seat).buffer);
  const bag = ewram(bytes.getUint32(iwram(nativeSymbols.saveBlock1), true));
  const player = ewram(bytes.getUint32(iwram(nativeSymbols.saveBlock1 + 4), true));
  const key = bytes.getUint32(player + 0xf20, true) & 0xffff;
  let count = 0;
  for (let i = 0; i < slots; i++) {
    const offset = bag + pocket + i * 4;
    if (bytes.getUint16(offset, true) === item) count += bytes.getUint16(offset + 2, true) ^ key;
  }
  return count;
}

function dismissDialogue(engine, seat, limit = 55) {
  for (let i = 0; i < limit; i++) {
    const state = duelState(engine)[seat];
    if (state.active && !state.busy) return;
    playSteps(engine, `${seat}A,W40`);
  }
  const bytes = new DataView(engine.snapshot(seat).buffer);
  const ctx = iwram(nativeSymbols.scriptContext);
  const stack = Array.from({ length: bytes.getUint8(ctx) }, (_, i) => bytes.getUint32(ctx + 12 + i * 4, true).toString(16));
  assert.fail(`Story dialogue did not end at ${bytes.getUint32(ctx + 8, true).toString(16)} [${stack}]`);
}

test('the Route 1 Potion is granted once per player and stays claimed after a native save and reload', {
  skip: !assets || !rom, timeout: 120000,
}, async () => {
  const setup = [0, 1].map(seat => storySave(seat, { group: 3, map: 19, layout: 89, x: 6, y: 29 }));
  const potions = (engine, seat) => bagCount(engine, seat, 0x310, 42, 13);
  const engine = await loadDuelEngine(assets, rom, { scratchSaves: setup });
  let saved;
  try {
    playSteps(engine, boot);
    assert.deepEqual(duelState(engine).map(state => [state.mapGroup, state.mapNum]), [[3, 19], [3, 19]]);
    for (const seat of [0, 1]) {
      assert.equal(potions(engine, seat), 0);
      playSteps(engine, `${seat}U,${seat}A,W45`);
      assert.equal(duelState(engine)[seat].busy, true);
      dismissDialogue(engine, seat);
      assert.equal(potions(engine, seat), 1);
      playSteps(engine, `${seat}A,W45`);
      dismissDialogue(engine, seat);
      assert.equal(potions(engine, seat), 1);
      assert.deepEqual(Buffer.from(engine.exportSave(seat)), setup[seat]);
    }
    playSteps(engine, '0S,W40,0D,0D,0D,0A,W60');
    for (let i = 0; i < 4; i++) playSteps(engine, '0A,W80');
    playSteps(engine, 'W350');
    saved = Buffer.from(engine.exportSave(0));
    assert.notDeepEqual(saved, setup[0]);
  } finally { engine.close(); }
  const resumed = await loadDuelEngine(assets, rom, { scratchSaves: [saved, setup[1]] });
  try {
    playSteps(resumed, boot);
    dismissDialogue(resumed, 0, 12);
    assert.equal(potions(resumed, 0), 1);
    assert.equal(potions(resumed, 1), 0);
    playSteps(resumed, '0U,0A,W45');
    dismissDialogue(resumed, 0);
    assert.equal(potions(resumed, 0), 1);
  } finally { resumed.close(); }
});

test('the Mart grants the parcel and Oak exchanges it for a Pokédex and five Poké Balls once', {
  skip: !assets || !rom, timeout: 120000,
}, async () => {
  const parcelCount = (engine, seat) => bagCount(engine, seat, 0x3b8, 30, 349);
  const pokeBalls = (engine, seat) => bagCount(engine, seat, 0x430, 13, 4);
  const mart = storySave(0, { group: 5, map: 3, layout: 10, x: 4, y: 6, beforeDex: true });
  const oak = storySave(1, { group: 4, map: 3, layout: 5, x: 6, y: 4, beforeDex: true, parcel: true,
    scene: [[0x4055, 5], [0x4057, 1]] });
  const engine = await loadDuelEngine(assets, rom, { scratchSaves: [mart, oak], scratchMailbox: true });
  try {
    playSteps(engine, boot);
    dismissDialogue(engine, 0);
    dismissDialogue(engine, 1);
    assert.deepEqual(duelState(engine).map(state => [state.mapGroup, state.mapNum]), [[5, 3], [4, 3]]);
    assert.equal(parcelCount(engine, 0), 1);
    assert.equal(parcelCount(engine, 1), 1);
    assert.equal(pokeBalls(engine, 1), 0);
    assert.equal(duelState(engine)[1].party.pokedex, false);
    engine.updateScratchMailbox(1, view => {
      view.setUint8(149, 1);
      view.setUint8(150, 1);
    });
    assert.equal(duelState(engine)[1].party.pokedex, false);
    playSteps(engine, '1U,1A,W45');
    assert.equal(duelState(engine)[1].busy, true);
    dismissDialogue(engine, 1, 100);
    assert.equal(parcelCount(engine, 1), 0);
    assert.equal(pokeBalls(engine, 1), 5);
    assert.equal(duelState(engine)[1].party.pokedex, true);
    assert.equal(parcelCount(engine, 0), 1);
    assert.equal(duelState(engine)[0].party.pokedex, false);
    playSteps(engine, '1A,W45');
    dismissDialogue(engine, 1);
    assert.equal(pokeBalls(engine, 1), 5);
  } finally { engine.close(); }
});

test('Daisy gives each trainer a Town Map only once', { skip: !assets || !rom, timeout: 120000 }, async () => {
  const saves = [0, 1].map(seat => storySave(seat, { group: 4, map: 2, layout: 3, x: 5, y: 5,
    scene: [[0x4058, 1]] }));
  const count = (engine, seat) => bagCount(engine, seat, 0x3b8, 30, 361);
  const engine = await loadDuelEngine(assets, rom, { scratchSaves: saves });
  try {
    playSteps(engine, boot);
    for (const seat of [0, 1]) {
      assert.equal(count(engine, seat), 0);
      playSteps(engine, `${seat}U,${seat}A,W45`);
      assert.equal(duelState(engine)[seat].busy, true);
      dismissDialogue(engine, seat);
      assert.equal(count(engine, seat), 1);
      playSteps(engine, `${seat}A,W45`);
      dismissDialogue(engine, seat);
      assert.equal(count(engine, seat), 1);
    }
  } finally { engine.close(); }
});
