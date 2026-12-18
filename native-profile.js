// Generated from arm-none-eabi-nm on the patched ELF.
export const nativeRom = '13b2704981da87ea869e08bd6d468d2cd97d1c036b0cc61a248afb76e09b25ad';
export const nativeSymbols = {
  saveBlock1: 0x03005008,
  main: 0x030030f0,
  avatar: 0x0203718c,
  objects: 0x02036f4c,
  sprites: 0x0202063c,
  camera: 0x02021bc8,
  scriptBusy: 0x03000f9c,
  scriptContext: 0x03000eb0,
  whiteoutHealTask: 0x0807fd60,
  whiteoutHealScript: 0x081a98be,
  fieldPoisonScript: 0x081a9924,
  overworld: 0x080565f4,
  battle: 0x08011114,
  menus: [0x0800c2e8, 0x0800c314, 0x0800c320, 0x08079218, 0x080794a0],
  mailbox: 0x02031dfc,
  mapHeader: 0x02036f10,
  party: 0x02024284,
  partyCount: 0x02024029,
  paletteFade: 0x02037bcc,
  tasks: 0x03005090,
  startMenuTask: 0x0806faf4,
  battleMons: 0x02023be4,
  battlerPartyIndexes: 0x02023bce,
  battlerPositions: 0x02023bd6,
  battlersCount: 0x02023bcc,
  absentBattlers: 0x02023d70
};

// Only compiled, verified ROM hashes may be registered here. The previous
// working binary stays the default until a new release is explicitly staged.
const nativeProfiles = new Map([[nativeRom, Object.freeze({symbols:nativeSymbols,mailboxBytes:164})]]);
export function nativeProfileFor(rom) { return nativeProfiles.get(rom); }
export function isNativeRom(rom) { return nativeProfiles.has(rom); }
