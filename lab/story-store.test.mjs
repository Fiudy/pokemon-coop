import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createStoryStore, storyForPlayer } from '../story-server.mjs';

test('starter reservations survive races, retries and server restart', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'pokecoop-story-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const store = createStoryStore(tmpdir());
  const room = folder.split(/[/\\]/).at(-1);
  const claims = await Promise.all([
    store.claimStarter(room, 'alice', 'bulbasaur'),
    store.claimStarter(room, 'bia', 'bulbasaur'),
    store.claimStarter(room, 'alice', 'squirtle'),
  ]);
  assert.deepEqual(claims.map(claim => claim.status), ['claimed', 'unavailable', 'unavailable']);
  assert.deepEqual(claims.map(claim => claim.state.revision), [1, 1, 1]);
  const restarted = createStoryStore(tmpdir());
  assert.equal((await restarted.claimStarter(room, 'alice', 'bulbasaur')).status, 'reserved');
  assert.equal((await restarted.claimStarter(room, 'bia', 'squirtle')).status, 'claimed');
});

test('a legacy shared milestone stays separate from each player’s own recorded progress', async t => {
  const root = tmpdir();
  const folder = await mkdtemp(join(root, 'pokecoop-story-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const room = folder.split(/[/\\]/).at(-1);
  await writeFile(join(folder, 'story.json'), JSON.stringify({ startersTaken: {}, sharedFlags: { pokedex: true } }));
  const store = createStoryStore(root);
  assert.deepEqual(storyForPlayer(await store.read(room), 'alice').ownMilestones, {});
  await store.recordMilestones(room, 'alice', { pokedex: true });
  assert.equal(await store.recordMilestones(room, 'alice', { pokedex: true }), null);
  const state = await createStoryStore(root).read(room);
  assert.deepEqual(storyForPlayer(state, 'alice').ownMilestones, { pokedex: true });
  assert.deepEqual(storyForPlayer(state, 'bia').ownMilestones, {});
  assert.equal(storyForPlayer(state, 'bia').sharedFlags.pokedex, true);
  assert.equal(storyForPlayer(state, 'bia').playerMilestones, undefined);
});

test('a failed write leaves the previous story intact and allows a safe retry', async t => {
  const root = tmpdir();
  const folder = await mkdtemp(join(root, 'pokecoop-story-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const room = folder.split(/[/\\]/).at(-1);
  const store = createStoryStore(root);
  await store.claimStarter(room, 'alice', 'bulbasaur');
  const blockedPath = join(folder, 'story.json.tmp');
  await mkdir(blockedPath);
  await assert.rejects(store.recordMilestones(room, 'alice', { pokedex: true }));
  const before = await store.read(room);
  assert.equal(before.revision, 1);
  assert.deepEqual(storyForPlayer(before, 'alice').ownMilestones, {});
  await rmdir(blockedPath);
  const after = await store.recordMilestones(room, 'alice', { pokedex: true });
  assert.equal(after.revision, 2);
  assert.deepEqual(storyForPlayer(after, 'alice').ownMilestones, { pokedex: true });
  assert.equal(after.startersTaken.bulbasaur, 'alice');
});
