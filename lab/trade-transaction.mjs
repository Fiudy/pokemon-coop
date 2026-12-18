import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Detached lab repository. It must be authoritative: every save reader/writer
// must use this database. Mirroring back into independent files is not atomic.
// Callers authenticate both participants and bind consent to the exact input
// revisions and output bytes before calling commit. No native save semantics
// are implied here. Retain trade receipts for as long as command IDs can retry.
function identifier(value) {
  if (typeof value !== 'string' || !value.length || value.length > 512 || !value.isWellFormed() || value.includes('\0')) {
    throw new TypeError('Invalid trade or save identifier');
  }
  return value;
}

function revision(value, canCreate = false) {
  if ((canCreate && value === null) || (Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER)) {
    return value;
  }
  throw new TypeError('Invalid expected save revision');
}

function payload(value) {
  if (!(value instanceof Uint8Array) || !value.length || value.length > 1024 * 1024) {
    throw new TypeError('Expected 1 to 1048576 save bytes');
  }
  return Buffer.from(value);
}

function fault(code, message) {
  return Object.assign(new Error(message), { code });
}

export class TradeStore {
  #db;
  #get;
  #upsert;
  #receipt;
  #insertReceipt;
  #getProposal;
  #insertProposal;
  #afterFirstWrite;

  constructor(path, { afterFirstWrite } = {}) {
    if (typeof path !== 'string' || !path || path === ':memory:') {
      throw new TypeError('A persistent SQLite path is required');
    }
    if (afterFirstWrite !== undefined && typeof afterFirstWrite !== 'function') {
      throw new TypeError('Expected synchronous fault-injection hook');
    }
    this.#afterFirstWrite = afterFirstWrite;
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
      const { journal_mode } = this.#db.prepare('PRAGMA journal_mode = WAL').get();
      if (journal_mode !== 'wal') throw new Error('Persistent WAL unavailable');
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS trade_saves (
          key TEXT PRIMARY KEY NOT NULL,
          revision INTEGER NOT NULL CHECK (revision > 0),
          bytes BLOB NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS trade_receipts (
          id TEXT PRIMARY KEY NOT NULL,
          digest TEXT NOT NULL,
          first INTEGER NOT NULL,
          second INTEGER NOT NULL
        ) STRICT;
      `);
      this.#db.exec('CREATE TABLE IF NOT EXISTS trade_receipt_proposals (id TEXT PRIMARY KEY NOT NULL, proposal TEXT NOT NULL) STRICT');
      this.#getProposal = this.#db.prepare('SELECT proposal FROM trade_receipt_proposals WHERE id = ?');
      this.#insertProposal = this.#db.prepare('INSERT INTO trade_receipt_proposals(id, proposal) VALUES (?, ?)');
      this.#get = this.#db.prepare('SELECT revision, bytes FROM trade_saves WHERE key = ?');
      this.#upsert = this.#db.prepare(`
        INSERT INTO trade_saves(key, revision, bytes) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, bytes=excluded.bytes
      `);
      this.#receipt = this.#db.prepare('SELECT digest, first, second FROM trade_receipts WHERE id = ?');
      this.#insertReceipt = this.#db.prepare('INSERT INTO trade_receipts VALUES (?, ?, ?, ?)');
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    this.#db?.close();
    this.#db = undefined;
  }

  #transaction(write, run) {
    if (!this.#db) throw new Error('Save repository is closed');
    this.#db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const value = run();
      this.#db.exec('COMMIT');
      return value;
    } catch (error) {
      // SQLite may already have rolled back, e.g. on certain I/O errors.
      if (this.#db.isTransaction) {
        try { this.#db.exec('ROLLBACK'); }
        catch (rollbackError) {
          this.close();
          throw new AggregateError([error, rollbackError], 'Save transaction rollback failed');
        }
      }
      throw error;
    }
  }

  // Use a single read for a multi-save response; separate calls can straddle
  // a complete commit, as with any separate snapshots.
  read(keys) {
    if (!Array.isArray(keys)) throw new TypeError('Expected save keys');
    const ids = Array.from(keys, identifier);
    return this.#transaction(false, () => ids.map(key => {
      const row = this.#get.get(key);
      return row ? { key, revision: row.revision, bytes: Buffer.from(row.bytes) } : null;
    }));
  }

  #assertRevision({ key, expected, expectedBytes }) {
    const row = this.#get.get(key);
    if ((row?.revision ?? null) !== expected || (expectedBytes && !expectedBytes.equals(row?.bytes ?? Buffer.alloc(0)))) {
      throw fault('SAVE_CONFLICT', 'Save missing or revision no longer current');
    }
  }

  #write({ key, expected, bytes }) {
    const next = (expected ?? 0) + 1;
    this.#upsert.run(key, next, bytes);
    return next;
  }

  put(key, expected, bytes) {
    const change = { key: identifier(key), expected: revision(expected, true), bytes: payload(bytes) };
    return this.#transaction(true, () => {
      this.#assertRevision(change);
      return this.#write(change);
    });
  }

  // Stable id plus exact ordered request fingerprint. Same id + changed
  // arguments are rejected; successful replay never reevaluates stale CAS.
  // Trusted worker lookup: recover commit evidence without regenerating native output.
  getReceipt(id, proposal) {
    identifier(id);
    if (typeof proposal !== 'string' || !/^[0-9a-f]{64}$/.test(proposal)) throw new TypeError('Invalid exact proposal');
    return this.#transaction(false, () => {
      const bound = this.#getProposal.get(id);
      if (bound?.proposal !== proposal) return null;
      const receipt = this.#receipt.get(id);
      return receipt ? { revisions:[receipt.first,receipt.second], replayed:true } : null;
    });
  }

  commit({ id, changes, proposal }) {
    if (proposal !== undefined && (typeof proposal !== 'string' || !/^[0-9a-f]{64}$/.test(proposal))) {
      throw new TypeError('Invalid exact proposal');
    }
    identifier(id);
    if (!Array.isArray(changes) || changes.length !== 2) throw new TypeError('Expected two save replacements');
    const updates = Array.from(changes, ({ key, expected, expectedBytes, bytes }) =>
      ({ key: identifier(key), expected: revision(expected), bytes: payload(bytes),
        ...(expectedBytes !== undefined && {expectedBytes:payload(expectedBytes)}) }));
    if (updates[0].key === updates[1].key) throw new TypeError('Expected distinct save keys');
    const digest = createHash('sha256').update(JSON.stringify(updates.map(({ key, expected, bytes, expectedBytes }) =>
      [key, expected, createHash('sha256').update(bytes).digest('hex'),
       ...(expectedBytes ? [createHash('sha256').update(expectedBytes).digest('hex')] : [])]))).digest('hex');

    return this.#transaction(true, () => {
      const receipt = this.#receipt.get(id);
      if (receipt) {
        if (receipt.digest !== digest || this.#getProposal.get(id)?.proposal !== proposal) {
          throw fault('TRADE_ID_CONFLICT', 'Trade ID already bound to different input');
        }
        return { revisions: [receipt.first, receipt.second], replayed: true };
      }
      for (const update of updates) this.#assertRevision(update);
      const first = this.#write(updates[0]);
      this.#afterFirstWrite?.();
      const second = this.#write(updates[1]);
      this.#insertReceipt.run(id, digest, first, second);
      if (proposal !== undefined) this.#insertProposal.run(id, proposal);
      return { revisions: [first, second], replayed: false };
    });
  }
}
