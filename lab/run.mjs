import { resolve } from 'node:path';
import { loadEngine } from './emulator.mjs';
import { openLab } from './socket-lab.mjs';

if (process.argv.length < 3) throw new Error('Uso: node lab/run.mjs <pasta-dos-artefatos> [porta]');
const port = Number(process.argv[3] ?? 8086);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Porta invalida.');
const engine = await loadEngine(resolve(process.argv[2]));
const lab = await openLab(engine);
lab.http.listen(port, '127.0.0.1', () => console.log('Laboratorio local: http://127.0.0.1:' + port));
const timer = setInterval(() => lab.tick(), 1000 / 60);
async function stop() { clearInterval(timer); await lab.close(); engine.close(); }
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
