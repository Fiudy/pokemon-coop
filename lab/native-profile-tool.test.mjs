
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildNativeProfile, profileSymbols} from './native-profile-tool.mjs';
const bytes=Buffer.alloc(1024);
bytes.write('BPRE',0xac);
const named={
  gSaveBlock1Ptr:0x03005008,gMain:0x030030f0,gPlayerAvatar:0x0203718c,gObjectEvents:0x02036f4c,
  gSprites:0x0202063c,gSpriteCoordOffsetX:0x02021bc8,sScriptContext2Enabled:0x03000f9c,
  sScriptContext1:0x03000eb0,Task_RushInjuredPokemonToCenter:0x0807fd61,
  EventScript_AfterWhiteOutHeal:0x081a98be,EventScript_FieldPoison:0x081a9924,
  CB2_Overworld:0x080565f4,BattleMainCB2:0x08011114,CB2_MainMenu:0x0800c2e8,
  CB2_InitMainMenu:0x0800c314,CB2_InitMainMenu_2:0x0800c320,CB2_InitTitleScreen:0x08079218,
  CB2_TitleScreenRun:0x080794a0,gCoopMailbox:0x02031dfc,gMapHeader:0x02036f10,
  gPlayerParty:0x02024284,gPlayerPartyCount:0x02024029,gPaletteFade:0x02037bcc,gQuestLogState:0x0203af0e,gTasks:0x03005090,
  Task_StartMenuHandleInput:0x0806faf4,gBattleMons:0x02023be4,gBattlerPartyIndexes:0x02023bce,
  gBattlerPositions:0x02023bd6,gBattlersCount:0x02023bcc,gAbsentBattlerFlags:0x02023d70
};
const text=Object.entries(named).map(([name,addr])=>addr.toString(16).padStart(8,'0')+' T '+name).join('\n');
test('generates every address for exactly this FireRed image, preserving unaligned bytecode/data',()=>{
 const {rom,symbols,mailboxBytes}=buildNativeProfile(bytes,text);
 assert.equal(rom,createHash('sha256').update(bytes).digest('hex'));
 assert.deepEqual(Object.keys(symbols),Object.keys(profileSymbols));
 assert.equal(symbols.mailbox,named.gCoopMailbox);
 assert.equal(symbols.whiteoutHealTask,0x0807fd60);
 assert.equal(symbols.fieldPoisonScript,named.EventScript_FieldPoison);
 assert.equal(symbols.partyCount,named.gPlayerPartyCount);
 assert.equal(symbols.questLogState,named.gQuestLogState);
 assert.equal(symbols.menus.length,5);
 assert.equal(mailboxBytes,164);
});
test('refuses SRAM, conflicting symbol identity, wrong address region and oversized mailbox',()=>{
 assert.throws(()=>buildNativeProfile(Buffer.alloc(1024),text),/FireRed/i);
 assert.throws(()=>buildNativeProfile(bytes,text+'\n02030000 B gCoopMailbox'),/duplicad/i);
 assert.throws(()=>buildNativeProfile(bytes,text.replace('02031dfc','03031dfc')),/gCoopMailbox/);
 assert.throws(()=>buildNativeProfile(bytes,text.replace('02031dfc','0203fff0')),/mailbox/i);
});
test('refuses missing symbols and reversed recovery bounds',()=>{
 assert.throws(()=>buildNativeProfile(bytes,text.replace('sScriptContext1','other')),/sScriptContext1/);
 assert.throws(()=>buildNativeProfile(bytes,text.replace('0203af0e','0303af0e')),/gQuestLogState/);
 assert.throws(()=>buildNativeProfile(bytes,text.replace('081a9924','081a9800')),/recupera/i);
});
test('opts into the 300-byte native Town Map only with an exact Thumb callback',()=>{
 const nativeText=text+'\n0800d001 T CB2_RegionMap';
 const feature=buildNativeProfile(bytes,nativeText,{townMap:true});
 assert.equal(feature.mailboxBytes,300);
 assert.equal(feature.symbols.townMap,0x0800d000);
 assert.equal(buildNativeProfile(bytes,nativeText,{ux:true}).mailboxBytes,288);
 assert.equal(buildNativeProfile(bytes,nativeText,{ux:true}).symbols.townMap,undefined);
 assert.throws(()=>buildNativeProfile(bytes,text,{townMap:true}),/CB2_RegionMap/);
});
