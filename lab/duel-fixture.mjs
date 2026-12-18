// Synthetic test fixture only: never reads or edits a player's SRAM.
const CHUNK = 3968;
const storageSize = 0x83d0;
function writeText(buffer, offset, size, text) {
  buffer.fill(0xff, offset, offset + size);
  for (let i = 0; i < Math.min(size, text.length); i++) buffer[offset + i] = 0xbb + text.charCodeAt(i) - 65;
}

export function checksum(bytes) {
  let sum = 0;
  for (let offset = 0; offset + 4 <= bytes.length; offset += 4) sum = (sum + bytes.readUInt32LE(offset)) >>> 0;
  return (sum + (sum >>> 16)) & 0xffff;
}

function buildMon(seat, trainerId, trainerName) {
  const mon = Buffer.alloc(100);
  const personality = seat * 24;  // The first of the four-substructure orders, G/A/E/M.
  mon.writeUInt32LE(personality, 0);
  mon.writeUInt32LE(trainerId, 4);
  writeText(mon, 8, 10, seat ? 'JIGGLYPUFF' : 'PIKACHU');
  mon[0x12] = 2; // English.
  mon[0x13] = 2; // Has species.
  writeText(mon, 0x14, 7, trainerName);
  const data = Buffer.alloc(48);
  data.writeUInt16LE(seat ? 39 : 25, 0);
  data.writeUInt32LE(125, 4);
  data[9] = 70;
  data.writeUInt16LE(33, 12); // Tackle.
  data[20] = 35;
  data.writeUInt16LE(5 | (4 << 7) | (4 << 11), 38);
  let innerSum = 0;
  for (let i = 0; i < data.length; i += 2) innerSum += data.readUInt16LE(i);
  mon.writeUInt16LE(innerSum & 0xffff, 0x1c);
  for (let i = 0; i < data.length; i += 4) mon.writeUInt32LE((data.readUInt32LE(i) ^ trainerId ^ personality) >>> 0, 32 + i);
  mon[84] = 5;
  mon[85] = 0xff;
  // Deliberately asymmetric synthetic stats make the smoke battle short.
  for (const [index, value] of [18, 18, seat ? 8 : 250, 9, seat ? 7 : 32, 9, 9].entries()) {
    mon.writeUInt16LE(value, 86 + index * 2);
  }
  return mon;
}

function setWarp(block, offset, group, map, x, y) {
  block[offset] = group;
  block[offset + 1] = map;
  block[offset + 2] = 0xff;
  block.writeInt16LE(x, offset + 4);
  block.writeInt16LE(y, offset + 6);
}

export function buildDuelSave(seat) {
  if (seat !== 0 && seat !== 1) throw new Error('Expected fixture seat 0 or 1');
  const trainerId = 0x00006101 + seat;
  const trainerName = seat ? 'BLAIR' : 'ALEX';
  const player = Buffer.alloc(0xf24), progress = Buffer.alloc(0x3d68), storage = Buffer.alloc(storageSize);
  writeText(player, 0, 8, trainerName);
  player.writeUInt32LE(trainerId, 0x0a);
  player[0x09] = 1; // Rebuild map from continuation warp instead of replaying a missing object-event snapshot.
  player[0x14] = 2; // Fast text.
  player[0x15] = 4; // No attack animations.
  progress.writeInt16LE(10, 0);
  progress.writeInt16LE(4, 2);
  setWarp(progress, 0x04, 6, 6, 10, 4); // Pewter Pokémon Center 2F.
  setWarp(progress, 0x0c, 6, 6, 10, 4);
  progress.writeUInt16LE(9, 0x32); // LAYOUT_POKEMON_CENTER_2F in this ROM.
  setWarp(progress, 0x1c, 6, 5, 6, 8); // Poké Center below.
  progress[0x34] = 1;
  buildMon(seat, trainerId, trainerName).copy(progress, 0x38);
  for (const flag of [0x70, 0x829]) progress[0xee0 + (flag >> 3)] |= 1 << (flag & 7);

  const flash = Buffer.alloc(0x20000, 0xff);
  const list = [player];
  for (const block of [progress,storage]) for (let i=0;i<block.length;i+=CHUNK) list.push(block.subarray(i,i+CHUNK));
  for (const [id, chunk] of list.entries()) {
    const start = id * 0x1000;
    flash.fill(0, start, start + 0x1000);
    chunk.copy(flash, start);
    flash.writeUInt16LE(id, start + 0xff4);
    flash.writeUInt16LE(checksum(chunk), start + 0xff6);
    flash.writeUInt32LE(0x08012025, start + 0xff8);
    flash.writeUInt32LE(2, start + 0xffc); // The game's even counter selects sectors 0–13.
  }
  return flash;
}
