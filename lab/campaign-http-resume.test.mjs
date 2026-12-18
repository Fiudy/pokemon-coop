import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { buildDuelSave } from './duel-fixture.mjs';
import { nativeRom } from '../native-profile.js';
import { speedchoice } from '../map.js';
import { checkpointFormat } from '../checkpoint-format.js';

const cwd = fileURLToPath(new URL('../', import.meta.url));

function fixtureCheckpoint(fill) {
  // Structurally valid HTTP checkpoint; not a runnable emulated snapshot.
  const bytes = Buffer.alloc(16 + 0x61000, fill);
  bytes.writeUInt32LE(0x54534152, 0);
  bytes.writeUInt32LE(0x01455441, 4);
  bytes.writeUInt32LE(0x204d454d, 8);
  bytes.writeUInt32LE(0x61000, 12);
  bytes.writeUInt32LE(0x01000000, 16);
  bytes.writeUInt32LE(0x45525042, 44);
  return bytes;
}

async function boot(root) {
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0',
    ROOM_DATA: root, ROOM_ROM_FILE: join(root, 'not-supplied.gba'),
    POKECOOP_DUEL_ASSETS: '' };
  const child = spawn(process.execPath, ['server.mjs'], { cwd, env, stdio: ['ignore','pipe','pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  try {
    for (let n = 0; n < 250; n++) {
      const port = stdout.match(/HTTP port: (\d+)/)?.[1];
      if (port) return { base: 'http://127.0.0.1:' + port, stop };
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(20);
    }
    throw new Error('Isolated server startup failed: ' + stderr);
  } catch (error) {
    await stop();
    throw error;
  }
}

test('menu saves and matching exact-resume checkpoints survive independent server restart', {timeout: 25000}, async () => {
  const temp = resolve(tmpdir());
  const root = await mkdtemp(join(temp, 'pokecoop-http-resume-'));
  let server;
  try {
    server = await boot(root);
    const request = (path, options) => fetch(server.base + path, { ...options, signal: AbortSignal.timeout(4500) });
    const room = await request('/api/rooms', {method:'POST'});
    assert.equal(room.status, 201);
    const { code } = await room.json();
    const roomPath = '/api/rooms/' + code;
    const savePath = roomPath + '/save/' + speedchoice;
    const checkpointPath = roomPath + '/checkpoint/' + nativeRom;

    async function createProfile(seat) {
      const response = await request(roomPath + '/join', {method:'POST', body:JSON.stringify({name:'QA Seat ' + seat})});
      assert.equal(response.status, 201);
      const { secret } = await response.json();
      const headers = {Authorization:'Bearer ' + secret};
      const raw = buildDuelSave(seat);
      const saved = await request(savePath, {method:'PUT', headers:{...headers, 'If-Match':'none'}, body:raw});
      assert.equal(saved.status, 200);
      const { revision:saveRevision } = await saved.json();
      const point = {format:checkpointFormat, mapGroup:6, mapNum:6,
        x:7 + 2 * seat, y:5 + 3 * seat, elevation:0, source:'exit', saveRevision};
      const bytes = fixtureCheckpoint(31 + seat);
      const checked = await request(checkpointPath, {method:'PUT', headers:{
        ...headers, 'If-Match':'none', 'X-Checkpoint-Meta':JSON.stringify(point),
      }, body:bytes});
      assert.equal(checked.status, 200);
      const { revision:checkpointRevision } = await checked.json();
      return { headers, raw, point, bytes, checkpointRevision };
    }

    const profiles = [await createProfile(0), await createProfile(1)];
    assert.notDeepEqual(profiles[0].raw, profiles[1].raw);
    assert.notDeepEqual(profiles[0].bytes, profiles[1].bytes);

    await server.stop();
    server = await boot(root);
    for (const profile of profiles) {
      const save = await request(savePath, { headers:profile.headers });
      assert.equal(save.status,200);
      assert.equal(save.headers.get('etag'),profile.point.saveRevision);
      assert.deepEqual(Buffer.from(await save.arrayBuffer()), profile.raw);
      const checkpoint = await request(checkpointPath, {headers:profile.headers});
      assert.equal(checkpoint.status,200);
      assert.equal(checkpoint.headers.get('etag'),profile.checkpointRevision);
      const {updatedAt, digest, ...point} = JSON.parse(checkpoint.headers.get('x-checkpoint-meta'));
      assert.deepEqual(point, profile.point, 'same map and tile metadata');
      assert.ok(Number.isSafeInteger(updatedAt));
      assert.match(digest, /^[a-f0-9]{64}$/);
      assert.deepEqual(Buffer.from(await checkpoint.arrayBuffer()), profile.bytes);
    }

    const [a,b] = profiles;
    const changedSave = Buffer.from(a.raw);
    changedSave[0x1ffff] ^= 1; // Mutate unused final byte; this is a new HTTP revision.
    const latest = await request(savePath, {method:'PUT', headers:{
      ...a.headers, 'If-Match':a.point.saveRevision,
    }, body:changedSave});
    assert.equal(latest.status,200);
    assert.notEqual((await latest.json()).revision,a.point.saveRevision);

    const stale = await request(checkpointPath,{headers:a.headers});
    assert.equal(stale.status,204,'must ignore an exact-resume snapshot from an older menu save');
    assert.equal(stale.headers.get('etag'),a.checkpointRevision);
    const unchanged = await request(checkpointPath,{headers:b.headers});
    assert.equal(unchanged.status,200,'updating A must not invalidate B');
    assert.deepEqual(Buffer.from(await unchanged.arrayBuffer()),b.bytes);
  } finally {
    await server?.stop();
    assert.equal(dirname(root),temp);
    assert.match(basename(root),/^pokecoop-http-resume-[A-Za-z0-9]+$/);
    await rm(root, {recursive:true, force:true});
  }
});
