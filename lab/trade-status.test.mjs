import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTradeStatus } from './trade-status.mjs';

const room='a'.repeat(16);
const operationId='trade-001';
const participant=(playerId,seat)=>({
  playerId,saveKey:'private/save-'+seat,saveRevision:17+seat,slot:seat,fingerprint:'c'.repeat(64),
});
const grant={
  id:operationId,room,rom:'b'.repeat(64),proposal:'d'.repeat(64),
  changes:[participant('p0',0),participant('p1',1)],
};
const request=playerId=>({operationId,room,playerId});

test('only room participants can see a projection, without any private fields',()=>{
  const read=createTradeStatus({getRecord:id=>id===operationId?{
    grant,status:'claimed',leaseUntil:1100,claimToken:'private-lease',receipt:{revisions:[18,19]},
  }:{status:'missing'}});
  assert.deepEqual(read(request('p0')),{id:operationId,status:'running'});
  assert.deepEqual(read(request('p1')),{id:operationId,status:'running'});
  assert.equal(read({...request('p0'),room:'0'.repeat(16)}),null);
  assert.equal(read(request('stranger')),null);
  assert.equal(read({...request('p0'),operationId:'not-found'}),null);
});

test('maps queue states and does not disclose private failure reasons or receipts',()=>{
  const record={grant,status:'queued',reason:'private save conflict',receipt:{revisions:[18,19]}};
  const read=createTradeStatus({getRecord:()=>record});
  for (const [stored, projected] of [
    ['queued','pending'],['claimed','running'],['queued','pending'],
    ['completed','completed'],['failed','failed'],
  ]) {
    record.status=stored;
    assert.deepEqual(read(request('p0')),{id:operationId,status:projected});
  }
  record.status='unknown';
  assert.equal(read(request('p0')),null);
  record.status='toString';
  assert.equal(read(request('p0')),null);
});

test('missing authentication never probes storage, and inconsistent stored grants fail closed',()=>{
  let reads=0;
  const record={grant,status:'queued'};
  const read=createTradeStatus({getRecord:()=>{reads++;return record;}});
  assert.equal(read(null),null);
  assert.equal(read(request(undefined)),null);
  assert.equal(read({...request('p0'),room:'invalid'}),null);
  assert.equal(reads,0);
  record.grant={...grant,id:'unrelated'};
  assert.equal(read(request('p0')),null);
  record.grant={...grant,changes:[participant('p0',0),participant('p0',1)]};
  assert.equal(read(request('p0')),null);
});
