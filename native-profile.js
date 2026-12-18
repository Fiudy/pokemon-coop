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
  questLogState: 0x0203af0e,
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
export const previewNativeRom = '25549be5f873c360aa1da7c8639e3c3bb6ae63534ffe4b4d7bba225120be27e4';
const previewSymbols = Object.freeze({
  ...nativeSymbols,
  avatar: 0x02037210,
  objects: 0x02036fd0,
  whiteoutHealTask: 0x0807ffa0,
  whiteoutHealScript: 0x081a9c8a,
  fieldPoisonScript: 0x081a9cf0,
  menus: Object.freeze([0x0800c2e8, 0x0800c314, 0x0800c320, 0x08079458, 0x080796e0]),
  mapHeader: 0x02036f94,
  paletteFade: 0x02037c50,
  questLogState: 0x0203af92,
  startMenuTask: 0x0806fd34,
});
export const journeyNativeRom = '09016e2b0bd917065c3325b0fa84677ab514e1af9e14eb2fd5c6c687ef37850b';
const journeySymbols = Object.freeze({
  ...previewSymbols,
  whiteoutHealTask: 0x0808008c,
  whiteoutHealScript: 0x081aa164,
  fieldPoisonScript: 0x081aa1ca,
  menus: Object.freeze([0x0800c2e8, 0x0800c314, 0x0800c320, 0x08079544, 0x080797cc]),
  startMenuTask: 0x0806fe20,
});
export const expeditionNativeRom = 'f9d0f2d2a085b7df68313215e94c0c4d3bafb4aff1ded849d25d4bdebb1693c5';
const expeditionSymbols = Object.freeze({
  ...journeySymbols,
  whiteoutHealScript: 0x081aa240,
  fieldPoisonScript: 0x081aa2a6,
});
export const townMapNativeRom = '8033e2a5da5202ec99a94cde329e7ec5853ffcbb6c0fdda729d50fe800a74f89';
const townMapSymbols = Object.freeze({
  ...expeditionSymbols,
  avatar: 0x0203722c,
  objects: 0x02036fec,
  whiteoutHealTask: 0x08080108,
  whiteoutHealScript: 0x081aaa78,
  fieldPoisonScript: 0x081aaade,
  menus: Object.freeze([0x0800c2e8, 0x0800c314, 0x0800c320, 0x080795c0, 0x08079848]),
  mapHeader: 0x02036fb0,
  paletteFade: 0x02037c6c,
  questLogState: 0x0203afe2,
  startMenuTask: 0x0806fe9c,
  townMap: 0x080c1568,
});
const nativeProfiles = new Map([
  [nativeRom, Object.freeze({symbols:nativeSymbols,mailboxBytes:164})],
  [previewNativeRom, Object.freeze({symbols:previewSymbols,mailboxBytes:288})],
  [journeyNativeRom, Object.freeze({symbols:journeySymbols,mailboxBytes:288})],
  [expeditionNativeRom, Object.freeze({symbols:expeditionSymbols,mailboxBytes:288})],
  [townMapNativeRom, Object.freeze({symbols:townMapSymbols,mailboxBytes:316})],
]);
export function nativeProfileFor(rom) { return nativeProfiles.get(rom); }
export function isNativeRom(rom) { return nativeProfiles.has(rom); }
