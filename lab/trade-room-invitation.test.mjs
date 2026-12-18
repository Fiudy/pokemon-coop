import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvitations } from '../invitations.mjs';
import { nativeRom } from '../native-profile.js';
import { createRoomTradeSession } from './trade-room-session.mjs';

function fixture(open=true) {
  const code='a'.repeat(16);
  const member=(id,species)=>({id,code,rom:nativeRom,name:id,ws:{readyState:1},party:{party:[{species}]}});
  const a=member('alice',25), b=member('blair',39), c=member('visitor',16);
  const room=new Map([a,b,c].map(x=>[x.id,x]));
  const events=[], jobs=[], saves=new Map([[a.id,1],[b.id,1]]);
  const invites=createInvitations((ws,data)=>events.push({ws,data}),open?{
    openTradeSession(context){
      return createRoomTradeSession({...context,jobs:{enqueue(grant){jobs.push(grant);return {status:'enqueued'};}},
        describeParty(playerId){
          return [{species:16,level:5,private:'ignore'}]; // Separate roster must not replace an accepted preview.
        },
        resolveSelection(playerId,slot){
          const rev=saves.get(playerId);
          return slot===0 && rev && {saveKey:'private:'+playerId,saveRevision:rev,
            fingerprint:(playerId===a.id?'1':'2').repeat(64),preview:{species:playerId===a.id?25:39,level:5}};
        },
      });
    },
  }:{});
  return {a,b,c,events,jobs,saves,act:(who,data)=>invites.handle(room,who,data)};
}
function propose(f) {
  f.act(f.a,{type:'interaction_start',target:f.b.id,mode:'trade'});
  const id=f.events.at(-1).data.id;
  f.act(f.b,{type:'interaction_reply',id,action:'accept'});
  f.act(f.a,{type:'trade_offer',id,revision:0,slot:0});
  f.act(f.b,{type:'trade_offer',id,revision:1,slot:0});
  return id;
}
test('opt-in room invite queues the private grant after both confirm; no completion or observer events',()=>{
  const f=fixture();
  const id=propose(f);
  const send=who=>f.act(who,{type:'trade_confirm',id,revision:2});
  send(f.c);send(f.a);
  assert.equal(f.jobs.length,0);
  send(f.b);send(f.b);
  assert.equal(f.jobs.length,1);
  assert.deepEqual(f.jobs[0].changes.map(x=>x.playerId),[f.a.id,f.b.id]);
  assert.deepEqual(f.events.slice(-2).map(x=>x.data.status),['trade_queued','trade_queued']);
  assert.equal(f.events.some(x=>x.ws===f.c.ws),false);
  const own = f.events.findLast(x=>x.ws===f.a.ws && x.data.type==='trade_state').data.own;
  assert.deepEqual(own,{species:25,level:5,slot:0});
  assert.doesNotMatch(JSON.stringify(f.events),/saveKey|fingerprint|private:|trade_agreed|trade_complete/);
});
test('if an authoritative save changed after the first confirmation, nothing is queued',()=>{
  const f=fixture();
  const id=propose(f);
  f.act(f.a,{type:'trade_confirm',id,revision:2});
  f.saves.set(f.b.id,2);
  f.act(f.b,{type:'trade_confirm',id,revision:2});
  assert.equal(f.jobs.length,0);
  const newest=f.events.findLast(x=>x.data.type==='trade_state').data;
  assert.equal(newest.status,'stale');
  assert.equal(newest.revision,3);
  assert.equal(newest.confirmed,false);
});
test('rooms without the explicit test adapter keep the previous behavior',()=>{
  const f=fixture(false);
  const id=propose(f);
  f.act(f.a,{type:'trade_confirm',id,revision:2});
  f.act(f.b,{type:'trade_confirm',id,revision:2});
  assert.deepEqual(f.events.slice(-2).map(x=>x.data.status),['trade_agreed','trade_agreed']);
  assert.equal(f.jobs.length,0);
});
