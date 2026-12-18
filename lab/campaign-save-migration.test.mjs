import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {speedchoice} from '../map.js';
import {nativeRom} from '../native-profile.js';
import {preflightCampaignSaveMigration} from './campaign-save-migration.mjs';

const room='1a'.repeat(8), a='2b'.repeat(32), b='3c'.repeat(32);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const input=(playerId=a,rom=speedchoice,bytes=Buffer.alloc(0x20000,5))=>({room,playerId,rom,bytes});

test('aliases with equal bytes collapse to one canonical row plus two source digests',()=>{
  const native=input(a,nativeRom);
  const legacy=input();
  const other=input(b,nativeRom,Buffer.alloc(0x20000,7));
  const rows=preflightCampaignSaveMigration([other,native,legacy]);
  assert.deepEqual(rows.map(row=>row.key),[room+':'+a+':'+speedchoice,room+':'+b+':'+speedchoice]);
  assert.deepEqual(rows[0].bytes,legacy.bytes);
  assert.equal(rows[0].digest,sha(legacy.bytes));
  assert.deepEqual(rows[0].sources,[{rom:speedchoice,digest:sha(legacy.bytes)},{rom:nativeRom,digest:sha(native.bytes)}]);
  assert.deepEqual(rows[1].sources,[{rom:nativeRom,digest:sha(other.bytes)}]);
  legacy.bytes[0]=0;
  assert.equal(rows[0].bytes[0],5);
});

test('divergent aliases and duplicate claims fail the full preflight',()=>{
  assert.throws(()=>preflightCampaignSaveMigration([input(),input(a,nativeRom,Buffer.alloc(0x20000,6))]),
    {code:'MIGRATION_ALIAS_CONFLICT'});
  assert.throws(()=>preflightCampaignSaveMigration([input(),input()]),{code:'MIGRATION_DUPLICATE_SOURCE'});
});

test('rejects invalid identities, unknown ROMs and empty or oversized payloads',()=>{
  for(const invalid of [
    {...input(),room:'../escape'}, {...input(),room:room.toUpperCase()}, {...input(),playerId:a+'\n'},
    {...input(),rom:'0'.repeat(64)}, {...input(),bytes:Buffer.alloc(0)},
    {...input(),bytes:Buffer.alloc(512*1024+1)}, {...input(),key:'claimed-key'},
  ]) assert.throws(()=>preflightCampaignSaveMigration([input(b),invalid]),{code:'MIGRATION_INVALID_SOURCE'});
});

test('preserves historical nonempty bytes exactly; it is not gameplay eligibility',()=>{
  const bytes=Uint8Array.from([0,4,5,6]);
  const [row]=preflightCampaignSaveMigration([input(a,speedchoice,bytes)]);
  assert.deepEqual(row.bytes,Buffer.from(bytes));
  assert.deepEqual(preflightCampaignSaveMigration([]),[]);
});
