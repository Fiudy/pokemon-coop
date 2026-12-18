export const checkpointFormat = 'emulatorjs-4.2.3-mgba-rastate-v1';
export const maxCheckpoint = 1024 * 1024;

// RetroArch v1 container, mGBA MEM block, and FireRed game code.
export function inspectCheckpoint(bytes) {
  if (bytes.byteLength < 16 + 0x61000 || bytes.byteLength > maxCheckpoint) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.getUint32(0, true) !== 0x54534152 ||
      data.getUint32(4, true) !== 0x01455441 ||
      data.getUint32(8, true) !== 0x204d454d ||
      data.getUint32(12, true) < 0x61000 ||
      data.getUint32(12, true) > bytes.byteLength - 16 ||
      data.getUint32(16, true) >>> 8 !== 0x010000 ||
      data.getUint32(44, true) !== 0x45525042) return null;
  return { core: data.getUint32(16, true), crc: data.getUint32(24, true) };
}
