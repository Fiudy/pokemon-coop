import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import vm from 'node:vm';

export const width = 240;
export const height = 160;

export async function loadEngine(directory, players = 2) {
  const read = (name) => readFile(resolve(directory, name));
  const [glue, binary, diagnosticRom] = await Promise.all([
    read('mgba-splitscreen-web.js'), read('mgba-splitscreen-web.wasm'), read('linktest.gba'),
  ]);
  assert.ok(diagnosticRom.length > 0xc0 && diagnosticRom.length <= 1024 * 1024);
  assert.equal(diagnosticRom.toString('ascii', 0xac, 0xb0), 'DLNK', 'Use a ROM diagnostica, nao o jogo ou seus saves.');

  // The fork's browser build did not boot this short diagnostic at its raw size.
  const rom = Buffer.alloc(1024 * 1024, 0xff);
  diagnosticRom.copy(rom);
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
  return {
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
