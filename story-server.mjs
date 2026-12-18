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
      };
    }
  }

  function update(code, change) {
    const operation = (operations.get(code) || Promise.resolve()).catch(() => {}).then(async () => {
      const state = await read(code);
      if (!change(state)) return null;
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
  return { read, update };
}
