import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomTradeSession } from './trade-room-session.mjs';

const identities=['qa-a','qa-b'];
function fixture(enqueue) {
  const accepted=[];
  const session=createRoomTradeSession({
    id:'test-id',room:'a'.repeat(16),rom:'b'.repeat(64),players:identities,
    resolveSelection(playerId,slot) {
      return {saveKey:'private:'+playerId,saveRevision:1,
        fingerprint:(playerId===identities[0]?'1':'2').repeat(64),preview:{species:playerId===identities[0]?25:39,level:5}};
    },
    jobs:{enqueue:grant=>{
      accepted.push(grant);
      return enqueue?.(accepted.length) ?? {status:'enqueued'};
    }},
  });
  return {session,accepted};
}
function offers(session) {
  assert.equal(session.offer({playerId:identities[0],version:0,slot:0}).status,'offered');
  const result=session.offer({playerId:identities[1],version:1,slot:0});
  return result.state.proposal;
}
test('only queues after the second authenticated confirmation and returns no private save identifiers',()=>{
  const {session,accepted}=fixture();
  const proposal=offers(session);
  assert.equal(session.confirm({playerId:'unrelated',proposal}).status,'forbidden');
  assert.equal(session.confirm({playerId:identities[0],proposal}).status,'confirmed');
  assert.equal(accepted.length,0);
  const queued=session.confirm({playerId:identities[1],proposal});
  assert.equal(queued.status,'queued');
  assert.equal(accepted.length,1);
  assert.equal(accepted[0].changes[0].saveKey,'private:qa-a');
  assert.doesNotMatch(JSON.stringify(queued),/saveKey|fingerprint|private:|grant/);
  assert.equal(session.confirm({playerId:identities[0],proposal}).status,'queued');
  assert.equal(accepted.length,1);
});
test('reports queue failure without pretending success, then retries the same frozen grant',()=>{
  const {session,accepted}=fixture(n=>{
    if(n===1)throw Error('disk not ready');
    return {status:'replayed'};
  });
  const proposal=offers(session);
  session.confirm({playerId:identities[0],proposal});
  assert.equal(session.confirm({playerId:identities[1],proposal}).status,'queue_unavailable');
  assert.equal(session.confirm({playerId:identities[1],proposal:'f'.repeat(64)}).status,'stale');
  assert.equal(accepted.length,1);
  assert.equal(session.confirm({playerId:identities[1],proposal}).status,'queued');
  assert.equal(accepted.length,2);
  assert.strictEqual(accepted[0],accepted[1]);
});
test('id conflict cannot be reported as queued or complete',()=>{
  const {session}=fixture(()=>({status:'conflict'}));
  const proposal=offers(session);
  session.confirm({playerId:identities[0],proposal});
  assert.equal(session.confirm({playerId:identities[1],proposal}).status,'queue_conflict');
});
