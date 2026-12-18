import { createHash } from 'node:crypto';
import { writeFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoomSaveSnapshotRepository } from './campaign-duel-repository.mjs';
import { campaignDuelSaveKey, prepareCampaignDuelSnapshot } from './campaign-duel-snapshot.mjs';
import { nativeRom } from '../native-profile.js';
import { speedchoice } from '../map.js';
import { buildDuelSave } from './duel-fixture.mjs';
import { copyCampaignParty } from './duel-campaign-party.mjs';

const room='a'.repeat(16);
const players=['b'.repeat(64),'c'.repeat(64)];
function roomFixture(root) {
  const keys=players.map(player=>campaignDuelSaveKey(room,player));
  const paths=players.map(player=>join(root,room,player+'-'+speedchoice+'.sav'));
  return {keys,paths};
}
const deferred = () => {
  let resolve;
  const promise=new Promise(yes=>{resolve=yes;});
  return {promise,resolve};
};
const code = wanted => error => error.code===wanted;

test('blocks both exact legacy save paths before starting any async reads',async()=>{
  const root=join(tmpdir(),'pokecoop-room-read-only');
  const {keys,paths}=roomFixture(root);
  const writes=new Set();
  const running=deferred();
  const used=[];
  const repo=createRoomSaveSnapshotRepository({root,writes,readOptional:async path=>{
    used.push(path);
    assert.ok(paths.every(file=>writes.has(file)),'both writer exclusion flags must already be held');
    await running.promise;
    return Buffer.from(path===paths[0]?'one':'two');
  }});
  const reading=repo.capture(keys);
  assert.deepEqual(used,paths);
  assert.ok(paths.every(path=>writes.has(path)));
  await assert.rejects(repo.capture(keys),code('DUEL_SAVE_BUSY'));
  running.resolve();
  const snapshot=await reading;
  assert.equal(writes.size,0);
  assert.deepEqual(snapshot.read(keys).map(x=>x.bytes.toString()),['one','two']);
  await assert.rejects(repo.capture([...keys].reverse().slice(0,1)),code('DUEL_REPOSITORY_CONTEXT'));
});

test('busy input rejects without removing a writer lock or dispatching either read',async()=>{
  const root=join(tmpdir(),'pokecoop-room-read-only');
  const {keys,paths}=roomFixture(root);
  const writes=new Set([paths[1]]);
  const repo=createRoomSaveSnapshotRepository({root,writes,readOptional:async()=>{
    assert.fail('must not start a partial pair');
  }});
  await assert.rejects(repo.capture(keys),code('DUEL_SAVE_BUSY'));
  assert.deepEqual([...writes],[paths[1]]);
});

test('a failing read waits for its sibling to settle before releasing either exclusion flag',async()=>{
  const root=join(tmpdir(),'pokecoop-room-read-only');
  const {keys,paths}=roomFixture(root);
  const writes=new Set();
  const sibling=deferred();
  const repo=createRoomSaveSnapshotRepository({root,writes,readOptional:async path=>{
    if(path===paths[0])throw new Error('simulated read failure');
    await sibling.promise;
    return Buffer.from('two');
  }});
  const check=assert.rejects(repo.capture(keys),code('DUEL_STORE_UNAVAILABLE'));
  await Promise.resolve();
  assert.ok(paths.every(path=>writes.has(path)));
  sibling.resolve();
  await check;
  assert.equal(writes.size,0);
});

test('rejects off-room, duplicate, traversal and patched-ROM paths before touching repository',async()=>{
  const root=join(tmpdir(),'pokecoop-room-read-only');
  const {keys}=roomFixture(root);
  const writes=new Set();
  const repo=createRoomSaveSnapshotRepository({root,writes,readOptional:async()=>{
    assert.fail('bad canonical key must not touch storage');
  }});
  const mixed=[keys[0],campaignDuelSaveKey('d'.repeat(16),players[1])];
  const traversal=[keys[0],[room,'../someone',speedchoice].join(':')];
  const patched=[keys[0],[room,players[1],nativeRom].join(':')];
  for(const candidate of [mixed,traversal,patched,[keys[0],keys[0]]]) {
    await assert.rejects(repo.capture(candidate),code('DUEL_REPOSITORY_CONTEXT'));
  }
  assert.equal(writes.size,0);
});

test('real files feed the detached worker fixture without changing either acknowledged revision',async()=>{
  const temp=resolve(tmpdir());
  const root=await mkdtemp(join(temp,'pokecoop-room-snapshots-'));
  try {
    const {keys,paths}=roomFixture(root);
    await mkdir(join(root,room));
    const source=[buildDuelSave(1),buildDuelSave(0)];
    await Promise.all(paths.map((path,seat)=>writeFile(path,source[seat])));
    const repo=createRoomSaveSnapshotRepository({root,writes:new Set()});
    const store=await repo.capture(keys);
    const expected=source.map(bytes=>'"'+createHash('sha256').update(bytes).digest('hex')+'"');
    assert.deepEqual(store.read(keys).map(row=>row.revision),expected);
    assert.throws(()=>store.read([...keys].reverse()),code('DUEL_REPOSITORY_CONTEXT'));
    store.read(keys)[0].bytes.fill(255);
    const {scratchSaves}=prepareCampaignDuelSnapshot({
      room,rom:nativeRom,store,players:players.map((playerId,seat)=>({
        playerId,room,rom:nativeRom,saveRevision:expected[seat]
      })),
    });
    assert.deepEqual(scratchSaves.map(copyCampaignParty),source.map(copyCampaignParty));
    assert.deepEqual(await Promise.all(paths.map(path=>readFile(path))),source);
  } finally {
    assert.equal(dirname(root),temp);
    assert.match(basename(root),/^pokecoop-room-snapshots-[A-Za-z0-9]+$/);
    await rm(root,{recursive:true,force:true});
  }
});
