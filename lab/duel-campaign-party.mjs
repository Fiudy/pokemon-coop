import { buildDuelSave, checksum } from './duel-fixture.mjs';

// FireRed FLASH1M layout, verified against the pinned Speedchoice fixture.
const sectorLength = 0x1000;
const sectorsPerSlot = 14;
const chunk = 0xf80;
const sectionLengths = [0xf24, chunk, chunk, chunk, 0xee8,
  chunk, chunk, chunk, chunk, chunk, chunk, chunk, chunk, 0x7d0];
const partyCountOffset = 0x34;
const partyOffset = 0x38;
const recordLength = 100;
const maxParty = 6;
const magic = 0x08012025;

function readSlot(save, bank) {
  const offsets = [];
  let counter;
  for (let index = 0; index < sectorsPerSlot; index++) {
    const offset = (bank * sectorsPerSlot + index) * sectorLength;
    const section = save.readUInt16LE(offset + 0xff4);
    const generation = save.readUInt32LE(offset + 0xffc);
    if (section >= sectorsPerSlot || offsets[section] !== undefined ||
        save.readUInt32LE(offset + 0xff8) !== magic ||
        generation % 2 !== bank || (counter !== undefined && counter !== generation) ||
        checksum(save.subarray(offset, offset + sectionLengths[section])) !== save.readUInt16LE(offset + 0xff6)) {
      return null;
    }
    offsets[section] = offset;
    counter = generation;
  }
  return { counter, playerSection: offsets[0], partySection: offsets[1] };
}

function readPartyRecord(save, offset) {
  const data = Buffer.from(save.subarray(offset, offset + recordLength));
  const key = data.readUInt32LE(0) ^ data.readUInt32LE(4);
  let sum = 0;
  for (let position = 32; position < 80; position += 4) {
    const decoded = data.readUInt32LE(position) ^ key;
    sum += (decoded & 0xffff) + (decoded >>> 16);
  }
  if ((sum & 0xffff) !== data.readUInt16LE(0x1c)) throw new Error('Invalid Pokémon checksum');
  if (!(data[0x13] & 2) || (data[0x13] & 1)) throw new Error('Invalid party Pokémon');
  return data;
}

export function readCampaignPartySnapshot(input) {
  if (!(input instanceof Uint8Array) || input.byteLength !== 0x20000) {
    throw new Error('Expected a 128 KiB raw FireRed FLASH save');
  }
  const save = Buffer.from(input);
  const even = readSlot(save, 0);
  const odd = readSlot(save, 1);
  if (!even && !odd) throw new Error('No valid FireRed save slot');
  const latest = !odd || (even && ((even.counter === 0 && odd.counter === 0xffffffff) || even.counter > odd.counter))
    ? even : odd;
  const offset = latest.partySection;
  const count = save[offset + partyCountOffset];
  if (count < 1 || count > maxParty) throw new Error('Invalid party count');
  const monsters = Array.from({ length: count }, (_, index) =>
    readPartyRecord(save, offset + partyOffset + index * recordLength));
  if (!monsters.some(mon => !(mon[0x13] & 4) && mon.readUInt16LE(0x56) > 0)) {
    throw new Error('The campaign party has no Pokémon able to battle');
  }
  return { party:monsters, trainer:save.readUInt32LE(latest.playerSection+0x0a), generation:latest.counter };
}

export function copyCampaignParty(input) {
  return readCampaignPartySnapshot(input).party;
}

// Never use this disposable arena save as an output to campaign storage.
export function buildCampaignDuelFixture(seat, input) {
  const party = copyCampaignParty(input);
  const scratch = buildDuelSave(seat);
  const offset = sectorLength; // Our synthetic fixture is always bank 0, unrotated.
  scratch[offset + partyCountOffset] = party.length;
  scratch.fill(0, offset + partyOffset, offset + partyOffset + maxParty * recordLength);
  party.forEach((mon, index) => mon.copy(scratch, offset + partyOffset + index * recordLength));
  scratch.writeUInt16LE(checksum(scratch.subarray(offset, offset + chunk)), offset + 0xff6);
  return scratch;
}
