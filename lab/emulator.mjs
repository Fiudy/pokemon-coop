import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { buildDuelSave } from './duel-fixture.mjs';
import { nativeSymbols } from '../native-profile.js';
import vm from 'node:vm';

export const width = 240;
export const height = 160;

export async function loadEngine(directory, players = 2) {
  return loadCore(directory, players);
}

export async function loadDuelEngine(directory, romFile, { scratchSaves, scratchMailbox = false } = {}) {
  if (scratchSaves !== undefined) {
    assert.ok(Array.isArray(scratchSaves) && scratchSaves.length === 2
      && Array.from(scratchSaves).every(save => save instanceof Uint8Array && save.byteLength === 0x20000),
    'Expected two disposable 128 KiB arena saves');
  }
  return loadCore(directory, 2, romFile, scratchSaves, scratchMailbox);
}
async function loadCore(directory, players, romFile, scratchSaves, scratchMailbox = false) {
  const read = (name) => readFile(resolve(directory, name));
  const [glue, binary, diagnosticRom] = await Promise.all([
    read('mgba-splitscreen-web.js'), read('mgba-splitscreen-web.wasm'), romFile ? readFile(romFile) : read('linktest.gba'),
  ]);
  let rom = diagnosticRom;
  if (romFile) {
    assert.equal(createHash('sha256').update(rom).digest('hex'), '13b2704981da87ea869e08bd6d468d2cd97d1c036b0cc61a248afb76e09b25ad', 'Revision FireRed Speedchoice incompatible with these fixtures.');
  } else {
    assert.ok(diagnosticRom.length > 0xc0 && diagnosticRom.length <= 1024 * 1024);
    assert.equal(diagnosticRom.toString('ascii', 0xac, 0xb0), 'DLNK');
    // This GBA test needs a power-of-two mapping in the browser core.
    rom = Buffer.alloc(1024 * 1024, 0xff);
    diagnosticRom.copy(rom);
  }
  // Supply only the local WASM bytes. The upstream browser loader gets no fs or network.
  const quietConsole = { log() {}, warn() {}, error: console.error };
  const scope = vm.createContext({ console: quietConsole, performance, setTimeout, clearTimeout, URL, TextDecoder, TextEncoder, crypto });
  const factory = new vm.Script(glue.toString() + '\nMgbaSplitScreenWasm', {filename: 'mgba-splitscreen-web.js'}).runInContext(scope);
  const module = await WebAssembly.compile(binary);
  const api = await factory({ instantiateWasm(imports, done) { done(new WebAssembly.Instance(module, imports)); } });
  api._mgs_init(players);
  const pointer = api._malloc(rom.length);
  try {
    api.HEAPU8.set(rom, pointer);
    assert.equal(api._mgs_load_rom(pointer, rom.length), 0, 'mGBA did not load the diagnostic ROM');
  } finally {
    api._free(pointer);
  }
  if (romFile) for (const seat of [0,1]) {
    const save = scratchSaves?.[seat] ?? buildDuelSave(seat);
    const address = api._malloc(save.length);
    try {
      api.HEAPU8.set(save, address);
      assert.equal(api._mgs_import_save(seat, address, save.length), 0, 'Fixture SRAM import failed');
    } finally { api._free(address); }
  }
  function snapshot(seat) {
    const size = api._mgs_save_state(seat);
    assert.ok(size >= 0x61000, 'Expected mGBA GBA snapshot');
    const address = api._mgs_state_ptr();
    return api.HEAPU8.slice(address, address + size);
  }

  return {
    snapshot,
    ...(romFile && scratchMailbox ? {updateScratchMailbox(seat,write) {
      // Test-only transport: both scratch ROMs still execute real controller input and scripts.
      // Do not mutate callbacks, outgoing invite/request/answer sequence, or any other RAM.
      const state = snapshot(seat);
      const bytes = new DataView(state.buffer,state.byteOffset,state.byteLength);
      assert.equal(bytes.getUint32(0x19000 + nativeSymbols.main - 0x03000000 + 4,true) & ~1,
        nativeSymbols.overworld,'Scratch mailbox transport requires an active field, not a linked session');
      const offset = 0x21000 + nativeSymbols.mailbox - 0x02000000;
      assert.equal(bytes.getUint32(offset,true),0x434f4f50);
      const original = state.slice(offset,offset+164);
      const updated = original.slice();
      write(new DataView(updated.buffer,updated.byteOffset,updated.byteLength));
      for (const [index,value] of updated.entries()) {
        const canWrite=(index>=4&&index<8)||(index>=20&&index<=151)||index===160||index===161||
          (index===163&&value===0);
        if (!canWrite) assert.equal(value,original[index],'Cannot forge native outgoing mailbox fields');
      }
      state.set(updated,offset);
      const address=api._malloc(state.byteLength);
      assert.ok(address,'Cannot allocate scratch mailbox state');
      try {
        api.HEAPU8.set(state,address);
        assert.equal(api._mgs_load_state_bytes(seat,address,state.byteLength),0,'Scratch mailbox state restore failed');
      } finally { api._free(address); }
      api._mgs_reset_sio();
    }} : {}),
    exportSave(seat) {
      const size = api._mgs_export_save(seat);
      assert.ok(size > 0 && size <= 512 * 1024);
      const address = api._mgs_save_ptr(seat);
      return api.HEAPU8.slice(address, address + size);
    },
    setKeys: (seat, mask) => api._mgs_set_keys(seat, mask),
    advance: () => api._mgs_run_frame(),
    video(seat) {
      const pointer = api._mgs_get_video(seat);
      return api.HEAPU8.slice(pointer, pointer + width * height * 4);
    },
    close: () => api._mgs_quit(),
  };
}

export function diagnosticColors(frame) {
  const colors = { red: 0, green: 0 };
  for (let y = 82; y < 89; y++) for (let x = 2; x < 194; x++) {
    const i = (y * width + x) * 4;
    const r = frame[i], g = frame[i + 1], b = frame[i + 2];
    if (g > 120 && r < 50 && b < 50) colors.green++;
    if (r > 120 && g < 50 && b < 50) colors.red++;
  }
  return colors;
}
