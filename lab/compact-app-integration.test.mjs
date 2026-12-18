import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read=name=>readFile(new URL('../'+name,import.meta.url),'utf8');

test('the playable compact controls replace the video-only feature across the served app',async()=>{
  const [html,app,server,docker]=await Promise.all(['index.html','app.js','server.mjs','Dockerfile'].map(read));
  assert.match(html,/id="compact-mode"/);
  assert.match(html,/id="compact-window"/);
  assert.doesNotMatch(html,/emulator-pip-toggle/);
  assert.match(app,/from ['"]\.\/compact-game\.js['"]/);
  assert.doesNotMatch(app,/captureStream|emulator-pip/);
  assert.match(server,/\["\/compact-game\.js", "compact-game\.js", "text\/javascript"\]/);
  assert.match(docker,/COPY [^\n]*compact-game\.js/);
});
