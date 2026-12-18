
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {TOWN_MAP_BYTES, UX_V1_BYTES} from '../native-ux.js';

const iwram = [0x03000000, 0x03008000];
const ewram = [0x02000000, 0x02040000];
const code = [0x08000000, 0x0a000000];
export const profileSymbols = Object.freeze({
  saveBlock1:['gSaveBlock1Ptr',iwram], main:['gMain',iwram], avatar:['gPlayerAvatar',ewram],
  objects:['gObjectEvents',ewram], sprites:['gSprites',ewram], camera:['gSpriteCoordOffsetX',ewram],
  scriptBusy:['sScriptContext2Enabled',iwram], scriptContext:['sScriptContext1',iwram],
  whiteoutHealTask:['Task_RushInjuredPokemonToCenter',code,true],
  whiteoutHealScript:['EventScript_AfterWhiteOutHeal',code], fieldPoisonScript:['EventScript_FieldPoison',code],
  overworld:['CB2_Overworld',code,true], battle:['BattleMainCB2',code,true],
  menus:['CB2_MainMenu','CB2_InitMainMenu','CB2_InitMainMenu_2','CB2_InitTitleScreen','CB2_TitleScreenRun'],
  mailbox:['gCoopMailbox',ewram], mapHeader:['gMapHeader',ewram], party:['gPlayerParty',ewram],
  partyCount:['gPlayerPartyCount',ewram], paletteFade:['gPaletteFade',ewram], questLogState:['gQuestLogState',ewram],
  tasks:['gTasks',iwram],
  startMenuTask:['Task_StartMenuHandleInput',code,true], battleMons:['gBattleMons',ewram],
  battlerPartyIndexes:['gBattlerPartyIndexes',ewram], battlerPositions:['gBattlerPositions',ewram],
  battlersCount:['gBattlersCount',ewram], absentBattlers:['gAbsentBattlerFlags',ewram],
});
export function buildNativeProfile(bytes, symbolLines, { ux = false, townMap = false } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 192 || bytes.length > 33554432 ||
      String.fromCharCode(...bytes.subarray(0xac,0xb0)) !== 'BPRE') throw Error('ROM FireRed (BPRE) incompatível.');
  const names = new Map();
  for (const line of symbolLines.split(/\r?\n/)) {
    const match = line.match(/^([0-9a-fA-F]{8})\s+[A-Za-z]\s+(\S+)$/);
    if (!match) continue;
    const addr = parseInt(match[1],16), name = match[2];
    const options = names.get(name) || new Set();
    options.add(addr); names.set(name, options);
  }
  function address(name,[min,max],thumb=false) {
    const options = names.get(name);
    if (options?.size > 1) throw Error('Símbolo duplicado: '+name);
    const addr = options?.values().next().value;
    if (addr === undefined || addr < min || addr >= max) throw Error('Símbolo ausente ou fora da região: '+name);
    return thumb ? addr & ~1 : addr;
  }
  const symbols=Object.fromEntries(Object.entries(profileSymbols).map(([key, spec])=>[
    key, key==='menus' ? spec.map(name=>address(name,code,true)) : address(...spec),
  ]));
  if (townMap) symbols.townMap = address('CB2_RegionMap',code,true);
  const mailboxBytes = townMap ? TOWN_MAP_BYTES : ux ? UX_V1_BYTES : 164;
  if (symbols.mailbox%4 || symbols.mailbox+mailboxBytes>ewram[1]) throw Error('mailbox inválido na EWRAM.');
  if (symbols.whiteoutHealScript>=symbols.fieldPoisonScript) throw Error('Intervalo de recuperação inválido.');
  return { rom:createHash('sha256').update(bytes).digest('hex'), symbols, mailboxBytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rom, sym, option, ...rest] = process.argv.slice(2);
  if (!rom || !sym || (option && !['--ux-v1','--town-map'].includes(option)) || rest.length) {
    console.error('Uso: node lab/native-profile-tool.mjs <rom.gba> <rom.sym> [--ux-v1|--town-map]');
    process.exitCode = 1;
  } else {
    try {
      const result = buildNativeProfile(await readFile(rom), await readFile(sym,'utf8'),{ux:option==='--ux-v1',townMap:option==='--town-map'});
      console.log(JSON.stringify(result,null,2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
