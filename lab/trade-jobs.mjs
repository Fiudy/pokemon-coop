import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);
const key = value => typeof value === 'string' && value.length >= 1 && value.length <= 512 &&
  value.isWellFormed() && !value.includes('\0');
const revision = value => Number.isSafeInteger(value) && value >= 1;
const time = value => Number.isSafeInteger(value) && value >= 0;
const failureReasons = Object.freeze([
  'save_changed','invalid_input','invalid_output','operation_conflict','worker_failed',
]);
const failureColumn = 'failure_reason TEXT CHECK (failure_reason IS NULL OR ' +
  '(receipt_json IS NULL AND failure_reason IN (' + failureReasons.map(reason => "'" + reason + "'").join(',') + ')))';
const hasLiveLease = (row, now) => row.lease_until !== null && row.lease_until > now;
const exactFields = (obj,fields) => obj && typeof obj === 'object' && Object.keys(obj).length === fields.length &&
  fields.every(field => Object.hasOwn(obj,field));
const freezeGrant = grant => Object.freeze({ ...grant, changes:Object.freeze(grant.changes.map(Object.freeze)) });

function canonicalGrant(grant) {
  if (!exactFields(grant,['id','room','rom','proposal','changes']) || !id(grant.id) ||
      !hex(grant.room,16) || !hex(grant.rom,64) || !hex(grant.proposal,64) ||
      !Array.isArray(grant.changes) || grant.changes.length !== 2) throw new TypeError('Invalid trade grant');
  const changes = Array.from(grant.changes, change => {
    if (!exactFields(change,['playerId','saveKey','saveRevision','slot','fingerprint']) ||
        !id(change.playerId) || !key(change.saveKey) || !revision(change.saveRevision) ||
        change.saveRevision >= Number.MAX_SAFE_INTEGER || !Number.isInteger(change.slot) ||
        change.slot < 0 || change.slot > 5 || !hex(change.fingerprint,64)) throw new TypeError('Invalid trade grant selection');
    return {
      playerId:change.playerId, saveKey:change.saveKey, saveRevision:change.saveRevision,
      slot:change.slot, fingerprint:change.fingerprint,
    };
  });
  if (changes[0].playerId === changes[1].playerId || changes[0].saveKey === changes[1].saveKey) {
    throw new TypeError('Expected distinct trade participants and saves');
  }
  return { id:grant.id, room:grant.room, rom:grant.rom, proposal:grant.proposal, changes };
}

function canonicalReceipt(receipt) {
  if (!receipt || ![1,2].includes(Object.keys(receipt).length) || !Object.hasOwn(receipt,'revisions') ||
      (Object.keys(receipt).length === 2 && (!Object.hasOwn(receipt,'replayed') || typeof receipt.replayed !== 'boolean')) ||
      !Array.isArray(receipt.revisions) || receipt.revisions.length !== 2 ||
      !Array.from(receipt.revisions).every(revision)) throw new TypeError('Invalid trade receipt');
  // "replayed" describes the storage call, not the durable result.
  return { revisions:[...receipt.revisions] };
}

// Private worker queue for already-authorized grants. Never expose enqueue,
// claim tokens or save keys in browser routes. This stores no SRAM payload and
// does not itself settle a trade: complete only after the atomic store commits.
export class TradeJobQueue {
  #db;
  #clock;
  #get;
  #getNext;
  #insert;
  #lease;
  #done;
  #failed;
  constructor(path,{ now = Date.now } = {}) {
    if (typeof path !== 'string' || !path || path === ':memory:' || typeof now !== 'function') {
      throw new TypeError('Expected a persistent trade queue path and clock');
    }
    this.#db = new DatabaseSync(path);
    this.#clock = now;
    try {
      this.#db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
      if (this.#db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') {
        throw new Error('Persistent WAL unavailable');
      }
      this.#write(() => {
        this.#db.exec(`
        CREATE TABLE IF NOT EXISTS pokecoop_trade_jobs (
          seq INTEGER PRIMARY KEY,
          id TEXT UNIQUE NOT NULL,
          grant_json TEXT NOT NULL,
          claim_token TEXT,
          lease_until INTEGER,
          receipt_json TEXT,
          ${failureColumn},
          CHECK ((claim_token IS NULL) = (lease_until IS NULL))
        ) STRICT;
        `);
        const columns = this.#db.prepare('PRAGMA table_info(pokecoop_trade_jobs)').all();
        if (!columns.some(column => column.name === 'failure_reason')) {
          this.#db.exec('ALTER TABLE pokecoop_trade_jobs ADD COLUMN ' + failureColumn);
        }
      });
      this.#get = this.#db.prepare('SELECT id, grant_json, claim_token, lease_until, receipt_json, failure_reason FROM pokecoop_trade_jobs WHERE id = ?');
      this.#getNext = this.#db.prepare(`
        SELECT id, grant_json, claim_token, lease_until, receipt_json, failure_reason
          FROM pokecoop_trade_jobs
         WHERE receipt_json IS NULL AND failure_reason IS NULL AND (lease_until IS NULL OR lease_until <= ?)
         ORDER BY seq LIMIT 1`);
      this.#insert = this.#db.prepare('INSERT INTO pokecoop_trade_jobs(id, grant_json) VALUES (?,?)');
      this.#lease = this.#db.prepare('UPDATE pokecoop_trade_jobs SET claim_token = ?, lease_until = ? WHERE id = ?');
      this.#done = this.#db.prepare('UPDATE pokecoop_trade_jobs SET receipt_json = ? WHERE id = ?');
      this.#failed = this.#db.prepare(
        'UPDATE pokecoop_trade_jobs SET failure_reason = ?, claim_token = NULL, lease_until = NULL WHERE id = ?'
      );
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    this.#db?.close();
    this.#db = undefined;
  }

  #write(run) {
    if (!this.#db) throw new Error('Trade job queue is closed');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) {
        try { this.#db.exec('ROLLBACK'); }
        catch (rollbackError) {
          this.close();
          throw new AggregateError([error,rollbackError],'Trade queue rollback failed');
        }
      }
      throw error;
    }
  }

  enqueue(grant) {
    const normalized = canonicalGrant(grant);
    const raw = JSON.stringify(normalized);
    return this.#write(() => {
      const existing = this.#get.get(normalized.id);
      if (existing && existing.grant_json !== raw) return {status:'conflict'};
      if (existing) return {status:'replayed'};
      this.#insert.run(normalized.id, raw);
      return {status:'enqueued'};
    });
  }

  #timing(now,leaseMs) {
    if (!time(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1 || !time(now + leaseMs)) {
      throw new TypeError('Invalid trade lease');
    }
    return now + leaseMs;
  }

  #reserve(row,leaseUntil) {
    const claimToken = randomBytes(24).toString('hex');
    this.#lease.run(claimToken,leaseUntil,row.id);
    return {
      status:'claimed', grant:freezeGrant(JSON.parse(row.grant_json)), claimToken, leaseUntil,
    };
  }

  claim(operationId,{ now = this.#clock(), leaseMs } = {}) {
    if (!id(operationId)) throw new TypeError('Invalid operation ID');
    const leaseUntil = this.#timing(now,leaseMs);
    return this.#write(() => {
      const row = this.#get.get(operationId);
      if (!row) return {status:'missing'};
      if (row.receipt_json !== null) return {status:'completed',receipt:JSON.parse(row.receipt_json)};
      if (row.failure_reason !== null) return {status:'failed',reason:row.failure_reason};
      if (hasLiveLease(row, now)) return {status:'busy',leaseUntil:row.lease_until};
      return this.#reserve(row,leaseUntil);
    });
  }

  claimNext({ now = this.#clock(), leaseMs } = {}) {
    const leaseUntil = this.#timing(now,leaseMs);
    return this.#write(() => {
      const row = this.#getNext.get(now);
      return row ? this.#reserve(row,leaseUntil) : {status:'empty'};
    });
  }

  // Internal authorization lookup only; it intentionally never returns the claim token.
  get(operationId,{ now = this.#clock() } = {}) {
    if (!id(operationId) || !time(now)) throw new TypeError('Invalid job lookup');
    if (!this.#db) throw new Error('Trade job queue is closed');
    const row = this.#get.get(operationId);
    if (!row) return {status:'missing'};
    const grant = freezeGrant(JSON.parse(row.grant_json));
    if (row.receipt_json !== null) return {status:'completed',grant,receipt:JSON.parse(row.receipt_json)};
    if (row.failure_reason !== null) return {status:'failed',grant,reason:row.failure_reason};
    if (hasLiveLease(row, now)) return {status:'claimed',grant,leaseUntil:row.lease_until};
    return {status:'queued',grant};
  }

  renew(operationId,claimToken,{ now = this.#clock(), leaseMs } = {}) {
    if (!id(operationId) || !hex(claimToken,48)) throw new TypeError('Invalid job renewal');
    const requestedUntil = this.#timing(now,leaseMs);
    return this.#write(() => {
      const row = this.#get.get(operationId);
      if (!row) return {status:'missing'};
      if (row.claim_token !== claimToken || !hasLiveLease(row,now) ||
          row.receipt_json !== null || row.failure_reason !== null) return {status:'lease_lost'};
      const leaseUntil = Math.max(requestedUntil,row.lease_until);
      this.#lease.run(claimToken,leaseUntil,operationId);
      return {status:'renewed',leaseUntil};
    });
  }

  fail(operationId,claimToken,reason,{ now = this.#clock() } = {}) {
    if (!id(operationId) || !hex(claimToken,48) || !time(now) || !failureReasons.includes(reason)) {
      throw new TypeError('Invalid job failure');
    }
    return this.#write(() => {
      const row = this.#get.get(operationId);
      if (!row) return {status:'missing'};
      if (row.claim_token !== claimToken || !hasLiveLease(row,now) ||
          row.receipt_json !== null || row.failure_reason !== null) return {status:'lease_lost'};
      this.#failed.run(reason,operationId);
      return {status:'failed',reason};
    });
  }

  complete(operationId,claimToken,receipt,{ now = this.#clock() } = {}) {
    if (!id(operationId) || !hex(claimToken,48) || !time(now)) throw new TypeError('Invalid job completion');
    const normalized = canonicalReceipt(receipt);
    const raw = JSON.stringify(normalized);
    return this.#write(() => {
      const row = this.#get.get(operationId);
      if (!row) return {status:'missing'};
      if (row.claim_token !== claimToken || row.failure_reason !== null) return {status:'lease_lost'};
      if (row.receipt_json !== null) {
        return row.receipt_json === raw ? {status:'replayed',receipt:normalized} : {status:'conflict'};
      }
      if (!hasLiveLease(row,now)) return {status:'lease_lost'};
      const { changes } = JSON.parse(row.grant_json);
      if (changes.some((change,seat) => normalized.revisions[seat] !== change.saveRevision + 1)) {
        return {status:'conflict'};
      }
      this.#done.run(raw,operationId);
      return {status:'completed',receipt:normalized};
    });
  }
}
