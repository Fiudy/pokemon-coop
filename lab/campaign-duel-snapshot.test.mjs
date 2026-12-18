import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { nativeRom } from '../native-profile.js';
import { speedchoice } from '../map.js';
import { TradeStore } from './trade-transaction.mjs';
import { buildDuelSave } from './duel-fixture.mjs';
import { copyCampaignParty } from './duel-campaign-party.mjs';
import { campaignDuelSaveKey, prepareCampaignDuelSnapshot } from './campaign-duel-snapshot.mjs';

const room='a'.repeat(16);
const playerIds=['a','b'];
const errorCode = wanted => error => error.code === wanted;

function scenario() {
  const players=playerIds.map((playerId,seat)=>({playerId,room,rom:nativeRom,saveRevision:seat+4}));
  const keys=playerIds.map(playerId=>[room,playerId,speedchoice].join(':'));
  // Reverse fixture seats to prove neither scratch party comes from its default shell.
  const saves=[buildDuelSave(1),buildDuelSave(0)];
  const rows=saves.map((bytes,seat)=>({key:keys[seat],revision:players[seat].saveRevision,bytes}));
  const reads=[];
  return {
    rows,keys,players,reads,saves,
    input:{room,rom:nativeRom,players,store:{read(keys){ reads.push(keys);return rows; }}}
  };
}

test('derives only canonical room/player/SRAM keys and reads both in one batch',()=>{
  const { input, keys, reads, saves }=scenario();
  assert.equal(campaignDuelSaveKey(room,playerIds[0]),keys[0]);
  const snapshot=prepareCampaignDuelSnapshot(input);
  assert.deepEqual(reads,[keys]);
  assert.deepEqual(Object.keys(snapshot),['scratchSaves']);
  assert.deepEqual(snapshot.scratchSaves.map(copyCampaignParty),saves.map(copyCampaignParty));
  const source=Buffer.from(saves[0]);
  snapshot.scratchSaves[0].fill(0);
  assert.deepEqual(saves[0],source,'worker scratch must not alias the campaign save');
  assert.notDeepEqual(snapshot.scratchSaves[1],Buffer.alloc(0x20000),'seats are separate');
});

test('rejects opposing save row changes before building either battle fixture',()=>{
  for (const change of [
    rows=>{ rows[1].revision++; },
    rows=>{ rows[1].key=rows[0].key; },
    rows=>{ rows[1]=null; },
    rows=>{ rows.reverse(); },
  ]) {
    const { input, rows }=scenario();
    change(rows);
    assert.throws(()=>prepareCampaignDuelSnapshot(input),errorCode('DUEL_SAVE_CHANGED'));
  }
});

test('rejects incompatible invites, duplicate accounts and cross-room membership before any save reads',()=>{
  const invalid=[
    input=>{input.rom=speedchoice;},
    input=>{input.players[0].rom=speedchoice;},
    input=>{input.players[0].room='b'.repeat(16);},
    input=>{input.players[1].playerId=input.players[0].playerId;},
    input=>{input.players[1].playerId='../someone';},
    input=>{input.players[1].saveRevision='none';},
    input=>{input.players[1].saveKey='another-player';},
    input=>{input.room='../../etc';},
  ];
  for(const change of invalid){
    const {input,reads}=scenario();
    change(input);
    assert.throws(()=>prepareCampaignDuelSnapshot(input),errorCode('DUEL_CONTEXT_INVALID'));
    assert.deepEqual(reads,[]);
  }
});

test('never substitutes default training party for an invalid campaign save',()=>{
  const { input,rows }=scenario();
  rows[1].bytes=Buffer.alloc(0x20000);
  assert.throws(()=>prepareCampaignDuelSnapshot(input),errorCode('DUEL_SAVE_INVALID'));
});

test('optional quoted strong ETag is correctly bound to the raw-compatible snapshot row',()=>{
  const {input,rows}=scenario();
  input.players[0].saveRevision=rows[0].revision='"'+createHash('sha256').update(rows[0].bytes).digest('hex')+'"';
  assert.equal(prepareCampaignDuelSnapshot(input).scratchSaves.length,2);
  rows[0].bytes[0x1ffff]^=1; // A valid save with a mismatched whole-image ETag must still reject.
  assert.throws(()=>prepareCampaignDuelSnapshot(input),errorCode('DUEL_SAVE_CHANGED'));
  rows[0].bytes[0x1ffff]^=1;
  rows[0].revision='"'+'a'.repeat(64)+'"';
  assert.throws(()=>prepareCampaignDuelSnapshot(input),errorCode('DUEL_SAVE_CHANGED'));
});

test('actual stored 128 KiB saves remain at identical bytes and revisions',()=>{
  const temp=resolve(tmpdir());
  const dir=mkdtempSync(join(temp,'pokecoop-duel-snapshot-'));
  const {input,keys,saves}=scenario();
  let store;
  try {
    store=new TradeStore(join(dir,'saves.db'));
    for(const [seat,saveKey] of keys.entries())store.put(saveKey,null,saves[seat]);
    for(const member of input.players)member.saveRevision=1;
    input.store=store;
    const {scratchSaves}=prepareCampaignDuelSnapshot(input);
    assert.deepEqual(scratchSaves.map(copyCampaignParty),saves.map(copyCampaignParty));
    scratchSaves.forEach(bytes=>bytes.fill(255));
    const persisted=store.read(keys);
    assert.deepEqual(persisted.map(x=>x.bytes),saves);
    assert.deepEqual(persisted.map(x=>x.revision),[1,1]);
  } finally {
    store?.close();
    assert.equal(dirname(dir),temp);
    assert.match(basename(dir),/^pokecoop-duel-snapshot-[A-Za-z0-9]+$/);
    rmSync(dir,{recursive:true,force:true});
  }
});
