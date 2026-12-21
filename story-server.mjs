import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const starters = ['bulbasaur', 'charmander', 'squirtle'];

export function createStoryStore(root) {
  const operations = new Map();

  async function read(code) {
    try {
      return JSON.parse(await readFile(join(root, code, 'story.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {
        startersTaken: { bulbasaur: null, charmander: null, squirtle: null },
        sharedFlags: {},
        revision: 0,
      };
    }
  }

  function update(code, change) {
    const operation = (operations.get(code) || Promise.resolve()).catch(() => {}).then(async () => {
      const state = await read(code);
      if (!change(state)) return null;
      state.revision = (state.revision ?? 0) + 1;
      const path = join(root, code, 'story.json');
      await writeFile(path + '.tmp', JSON.stringify(state));
      await rename(path + '.tmp', path);
      return state;
    });
    operations.set(code, operation);
    const clear = () => { if (operations.get(code) === operation) operations.delete(code); };
    operation.then(clear, clear);
    return operation;
  }
  function claimStarter(code, playerId, starter) {
    if (!starters.includes(starter)) throw new TypeError('Unknown starter');
    let result;
    return update(code, state => {
      const owner = state.startersTaken[starter];
      if (owner === playerId) {
        result = { status: 'reserved', state };
        return false;
      }
      if (owner || Object.values(state.startersTaken).includes(playerId)) {
        result = { status: 'unavailable', state };
        return false;
      }
      state.startersTaken[starter] = playerId;
      result = { status: 'claimed', state };
      return true;
    }).then(() => result);
  }

  function recordMilestones(code, playerId, reported) {
    const milestones = ['pokedex', 'route1_intro_done'].filter(key => reported[key] === true);
    return update(code, state => {
      state.playerMilestones ??= {};
      const own = state.playerMilestones[playerId] ??= {};
      let changed = false;
      for (const key of milestones) {
        if (!own[key] || !state.sharedFlags[key]) changed = true;
        own[key] = true;
        state.sharedFlags[key] = true;
      }
      return changed;
    });
  }

  return { read, claimStarter, recordMilestones };
}

export function storyForPlayer(state, playerId) {
  return { startersTaken: state.startersTaken, sharedFlags: state.sharedFlags,
    ownMilestones: state.playerMilestones?.[playerId] ?? {}, revision: state.revision ?? 0 };
}
