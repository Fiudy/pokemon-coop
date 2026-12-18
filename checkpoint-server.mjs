import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkpointFormat, inspectCheckpoint, maxCheckpoint } from './checkpoint-format.js';

const legacySaveRom = '3d0c79f1627022e18765766f6cb5ea067f6b5bf7dca115552189ad65a5c3a8ac';
const bounded = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

export async function checkpointRoute({ req, res, folder, id, rom, body, hash, readOptional, reply, writes }) {
  const path = join(folder, id + '-' + rom + '.checkpoint');
  const etag = data => data ? '"' + hash(data) + '"' : 'none';

  async function currentSaveRevision() {
    return etag(await readOptional(join(folder, id + '-' + legacySaveRom + '.sav')));
  }

  if (req.method === 'GET') {
    const data = await readOptional(path);
    if (!data) return reply(res, 404, { error: 'Sem checkpoint.' });
    const headers = { ETag: etag(data), 'Cache-Control': 'no-store' };
    const end = data.indexOf(10);
    let meta;
    if (end >= 0 && end <= 1024) {
      try { meta = JSON.parse(data.subarray(0, end)); }
      catch { /* An invalid payload keeps its revision so it can be replaced. */ }
    }
    const bytes = data.subarray(end + 1);
    if (meta?.format !== checkpointFormat || meta.digest !== hash(bytes) ||
        !inspectCheckpoint(bytes) || meta.saveRevision !== await currentSaveRevision()) {
      res.writeHead(204, headers);
      return res.end();
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream',
      'X-Checkpoint-Meta': JSON.stringify(meta) });
    return res.end(bytes);
  }

  if (!['PUT', 'DELETE'].includes(req.method)) return reply(res, 405, { error: 'Método inválido.' });
  const bytes = req.method === 'PUT' ? await body(req, maxCheckpoint) : null;
  if (writes.has(path)) return reply(res, 409, { error: 'Checkpoint em atualização.' });
  writes.add(path);
  try {
    const existing = await readOptional(path);
    if (req.headers['if-match'] !== etag(existing)) {
      return reply(res, 409, { error: 'Checkpoint atualizado por outra sessão.' });
    }
    if (req.method === 'DELETE') {
      if (existing) await unlink(path);
      return reply(res, 200, { revision: 'none' });
    }
    let meta;
    try { meta = JSON.parse(req.headers['x-checkpoint-meta'] || ''); }
    catch { return reply(res, 400, { error: 'Metadados inválidos.' }); }
    if (!meta || meta.format !== checkpointFormat || !inspectCheckpoint(bytes) ||
        !bounded(meta.mapGroup, 0, 255) || !bounded(meta.mapNum, 0, 255) ||
        !bounded(meta.x, -32768, 32767) || !bounded(meta.y, -32768, 32767) ||
        !bounded(meta.elevation, 0, 15) || !['map', 'interval', 'exit', 'battle'].includes(meta.source)) {
      return reply(res, 400, { error: 'Checkpoint incompatível.' });
    }
    const { mapGroup, mapNum, x, y, elevation, source, saveRevision } = meta;
    if (saveRevision !== await currentSaveRevision()) return reply(res, 412, { error: 'O save da sala mudou.' });
    const capture = typeof meta.captureSession === 'string' && /^[a-f0-9]{32}$/.test(meta.captureSession) &&
      Number.isSafeInteger(meta.captureSequence) && meta.captureSequence > 0
      ? { captureSession: meta.captureSession, captureSequence: meta.captureSequence } : {};
    const header = { format: checkpointFormat, mapGroup, mapNum, x, y, elevation, source,
      saveRevision, updatedAt: Date.now(), digest: hash(bytes), ...capture };
    const data = Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), bytes]);
    await writeFile(path + '.tmp', data);
    await rename(path + '.tmp', path);
    return reply(res, 200, { revision: etag(data), updatedAt: header.updatedAt });
  } finally {
    writes.delete(path);
  }
}
