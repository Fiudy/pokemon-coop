import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDuelEngine } from './emulator.mjs';
import { buildDuelSave } from './duel-fixture.mjs';
import { advance, duelState, playSteps } from './duel-replay.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { speedchoice } from '../map.js';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;
const boot = 'W180,W500,*S,W60,*A,W100,*A,W160,*A20,W310,*A15,W160';
const position = ({ mapGroup, mapNum, x, y, elevation }) => [mapGroup, mapNum, x, y, elevation];

async function launchSaveServer(directory) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: {...process.env, HOST:'127.0.0.1', PORT:'0', ROOM_DATA:directory,
      ROOM_ROM_FILE:join(directory,'no-server-rom.gba'), POKECOOP_DUEL_ASSETS:''},
    stdio:['ignore','pipe','pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const result = once(child,'exit');
    child.kill();
    await result;
  };
  try {
    for (let i=0; i<250; i++) {
      const match = /HTTP port: (\d+)/.exec(stdout);
      if (match) return {url:'http://127.0.0.1:' + match[1], stop};
      if (child.exitCode !== null || child.signalCode !== null) break;
      await sleep(20);
    }
    throw new Error('Disposable save server did not start: ' + stderr);
  } catch (err) {
    await stop();
    throw err;
  }
}

async function persistAndDownloadAfterRestart(flash) {
  const temp = resolve(tmpdir());
  const directory = await mkdtemp(join(temp,'pokecoop-native-save-'));
  let server;
  const request = (path, options) => fetch(server.url + path, {...options, signal:AbortSignal.timeout(5000)});
  try {
    server = await launchSaveServer(directory);
    const created = await request('/api/rooms',{method:'POST'});
    assert.equal(created.status,201);
    const {code} = await created.json();
    const room = '/api/rooms/' + code;
    const joined = await request(room + '/join',{method:'POST',body:JSON.stringify({name:'Player QA'})});
    assert.equal(joined.status,201);
    const {secret} = await joined.json();
    const auth = {Authorization:'Bearer ' + secret};
    const path = room + '/save/' + speedchoice; // Canonical campaign key, even for patched native ROM.
    const put = await request(path,{method:'PUT',headers:{...auth,'If-Match':'none'},body:flash});
    assert.equal(put.status,200);
    const {revision} = await put.json();
    await server.stop();
    server = await launchSaveServer(directory);
    const recovered = await request(path,{headers:auth});
    assert.equal(recovered.status,200);
    assert.equal(recovered.headers.get('etag'),revision);
    const downloaded = Buffer.from(await recovered.arrayBuffer());
    assert.ok(downloaded.equals(flash),'authenticated save bytes survive server process restart');
    return downloaded;
  } finally {
    await server?.stop();
    assert.equal(dirname(directory),temp);
    assert.match(basename(directory),/^pokecoop-native-save-[A-Za-z0-9]+$/);
    await rm(directory,{recursive:true,force:true});
  }
}

test('native SAVE survives an authenticated server restart and restores the exact tile and party in a fresh mGBA', {
  skip: !assets || !rom, timeout: 120000,
}, async () => {
  const other = buildDuelSave(1);
  const snapshot = engine => duelState(engine)[0];
  let expected, flash;
  const first = await loadDuelEngine(assets, rom);
  try {
    playSteps(first, boot);
    const origin = snapshot(first);
    assert.equal(origin.active, true, 'fixture must start in the overworld');
    playSteps(first, '0D16,W80');
    const moved = snapshot(first);
    assert.equal(moved.active, true);
    assert.notDeepEqual(position(moved),position(origin), 'native direction input must reach a different tile');
    expected = {position:position(moved), party:moved.party.party};
    const before = Buffer.from(first.exportSave(0));
    // START: Pokédex, Bag, Trainer Card, Save.
    playSteps(first, '0S,W40,0D,0D,0D,0A,W60');
    for (let i=0; i<4; i++) playSteps(first,'0A,W80');
    advance(first, 300);
    flash = Buffer.from(first.exportSave(0));
    assert.ok(!flash.equals(before), 'the native SAVE menu writes new FLASH bytes');
    playSteps(first, '0L24,W90');
    const unsaved = snapshot(first);
    assert.equal(unsaved.active,true);
    assert.notDeepEqual(position(unsaved),expected.position,'walk beyond the saved tile without saving again');
    assert.ok(Buffer.from(first.exportSave(0)).equals(flash), 'walking without SAVE must not change FLASH');
  } finally { first.close(); }
  const downloaded = await persistAndDownloadAfterRestart(flash);
  const resumed = await loadDuelEngine(assets, rom, {scratchSaves:[downloaded,other]});
  try {
    playSteps(resumed, boot);
    const loaded = snapshot(resumed);
    assert.equal(loaded.active,true, 'Continue loads a playable overworld');
    assert.deepEqual(position(loaded),expected.position,'same map and exact tile');
    assert.deepEqual(loaded.party.party,expected.party,'same party');
    console.log('Synthetic restored map/group, tile and elevation:', position(loaded));
  } finally { resumed.close(); }
});
