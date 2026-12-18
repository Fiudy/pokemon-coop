import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createInvitations } from '../invitations.mjs';
import { nativeRom } from '../native-profile.js';

const ticketA='a'.repeat(48), ticketB='b'.repeat(48);
const revisionA='"' + 'c'.repeat(64) + '"', revisionB='"' + 'd'.repeat(64) + '"';

function setup(prepareCampaignDuel = async () => ({paths:['/duel#'+ticketA,'/duel#'+ticketB]})) {
  let time=5000;
  const code='1'.repeat(16);
  const player=(id,x,facing)=>({id,code,rom:nativeRom,name:id,last:time,ws:{readyState:1},
    state:{mapGroup:3,mapNum:5,x,y:10,elevation:3,facing,busy:false,inBattle:false}});
  const a=player('Alice',10,4),b=player('Bob',11,3),c=player('Carol',12,3);
  const room=new Map([a,b,c].map(p=>[p.id,p])), events=[], captured=[];
  let legacyCalls=0;
  const blocked=()=>{legacyCalls++;return ['/duel#'+ticketA,'/duel#'+ticketB];};
  const service=createInvitations((ws,data)=>events.push({ws,data}),{
    reserveDuel:blocked, prepareCampaignDuel:(ctx)=>{captured.push(ctx);return prepareCampaignDuel(ctx);},
    now:()=>time,
  });
  const act=(member,data)=>service.handle(room,member,data);
  const start=(source='native-field')=>act(a,{type:'interaction_start',source,mode:'duel',target:b.id});
  const inviteId=()=>events.find(({ws,data})=>ws===b.ws && data.status==='pending')?.data.id;
  const reply=(member,action,source='native-field',id=inviteId())=>act(member,{type:'interaction_reply',id,source,action});
  const ready=(member,revision,id=inviteId())=>act(member,{type:'campaign_duel_ready',id,revision});
  const ofType=type=>events.filter(x=>x.data.type===type);
  return {a,b,c,room,events,captured,service,act,start,inviteId,reply,ready,ofType,
    tick:value=>{time+=value;},legacy:()=>legacyCalls};
}

test('the legacy website cannot open the campaign duel, and only nearby current native peers qualify',()=>{
  const q=setup();
  q.act(q.a,{type:'interaction_start',mode:'duel',target:q.b.id});
  q.start('web');
  q.a.state.facing=3;
  q.start();
  q.a.state.facing=4;
  q.b.state.elevation=2;
  q.start();
  q.b.state.elevation=3;
  q.act({...q.a,ws:{readyState:1}},{type:'interaction_start',source:'native-field',mode:'duel',target:q.b.id});
  assert.equal(q.inviteId(),undefined);
  assert.equal(q.ofType('interaction_error').length,5);
  assert.equal(q.legacy(),0);
  assert.equal(q.captured.length,0);
});

test('only the designated native invitee accepts; both ready acknowledgements create one isolated pair',async()=>{
  const q=setup();
  q.start();
  const id=q.inviteId();
  assert.equal(typeof id,'string');
  q.act(q.b,{type:'interaction_reply',id,action:'accept'}); // old web payload
  q.reply(q.a,'accept');
  q.reply(q.c,'accept');
  q.ready(q.b,revisionB); // not accepted yet
  assert.equal(q.ofType('campaign_duel_prepare').length,0);
  q.b.state.busy=true; // currently in the FireRed invitation dialogue
  q.reply(q.b,'accept');
  assert.deepEqual(q.ofType('campaign_duel_prepare').map(x=>[x.ws,x.data]),[
    [q.a.ws,{type:'campaign_duel_prepare',id}],[q.b.ws,{type:'campaign_duel_prepare',id}],
  ]);
  q.ready(q.c,revisionA);
  q.ready(q.a,revisionA);
  q.ready(q.a,revisionA);
  assert.equal(q.captured.length,0);
  q.ready(q.b,revisionB);
  q.ready(q.b,revisionB);
  await flush();
  assert.equal(q.captured.length,1);
  assert.deepEqual(q.captured[0].players,[
    {playerId:q.a.id,room:q.a.code,rom:nativeRom,saveRevision:revisionA},
    {playerId:q.b.id,room:q.b.code,rom:nativeRom,saveRevision:revisionB},
  ]);
  assert.deepEqual(q.ofType('campaign_duel_open').map(x=>[x.ws,x.data]),[
    [q.a.ws,{type:'campaign_duel_open',id,ticket:ticketA}],
    [q.b.ws,{type:'campaign_duel_open',id,ticket:ticketB}],
  ]);
  assert.equal(q.legacy(),0);
});

test('decline and cancellation cannot execute; a stale pair is rejected before freezing clients',()=>{
  for(const action of ['decline','cancel']){
    const q=setup();
    q.start();
    q.reply(action==='cancel'?q.b:q.a,action);
    assert.equal(q.ofType('campaign_duel_cancel').length,0);
    q.reply(action==='cancel'?q.a:q.b,action);
    const notices=q.ofType('campaign_duel_cancel');
    assert.equal(notices.length,2);
    assert.equal(q.ofType('campaign_duel_prepare').length,0);
    assert.equal(q.captured.length,0);
  }
  const q=setup();
  q.start();
  q.b.state.x=12;
  q.reply(q.b,'accept');
  assert.equal(q.ofType('campaign_duel_cancel').length,2);
  assert.equal(q.ofType('campaign_duel_prepare').length,0);
});

test('a replaced/disconnected seat cannot receive late tickets; allocated session is released',async()=>{
  let resolveSession,cancelled=0;
  const q=setup(()=>new Promise(resolve=>{resolveSession=resolve;}));
  q.start(); q.reply(q.b,'accept'); q.ready(q.a,revisionA); q.ready(q.b,revisionB);
  await flush();
  assert.equal(q.captured[0].isCurrent(),true);
  q.room.set(q.b.id,{...q.b,ws:{readyState:1}});
  q.service.disconnect(q.b);
  assert.equal(q.captured[0].isCurrent(),false);
  resolveSession({paths:['/duel#'+ticketA,'/duel#'+ticketB],cancel(){cancelled++;}});
  await flush();
  assert.equal(cancelled,1);
  assert.equal(q.ofType('campaign_duel_cancel').length,2);
  assert.equal(q.ofType('campaign_duel_open').length,0);
});

test('an authenticated prepare cancellation or stale deadline never opens an arena',async()=>{
  const cancelled=setup();
  cancelled.start(); cancelled.reply(cancelled.b,'accept');
  cancelled.act(cancelled.c,{type:'campaign_duel_cancel',id:cancelled.inviteId()});
  assert.equal(cancelled.ofType('campaign_duel_cancel').length,0);
  cancelled.act(cancelled.b,{type:'campaign_duel_cancel',id:cancelled.inviteId()});
  cancelled.ready(cancelled.a,revisionA); cancelled.ready(cancelled.b,revisionB);
  assert.equal(cancelled.ofType('campaign_duel_cancel').length,2);
  assert.equal(cancelled.captured.length,0);
  const expired=setup();
  expired.start(); expired.reply(expired.b,'accept');
  expired.tick(60_000);
  expired.ready(expired.a,revisionA); expired.ready(expired.b,revisionB);
  await flush();
  assert.equal(expired.ofType('campaign_duel_cancel').length,2);
  assert.equal(expired.captured.length,0);
});

test('failed async preparation or malformed paths cancel both seats without leaking details',async()=>{
  for(const callback of [
    ()=>Promise.reject(new Error('internal file path')),
    async()=>({paths:['/duel#'+ticketA,'/duel#'+ticketA]}),
    async()=>({paths:['/duel#'+ticketA,'https://unexpected.example/duel#'+ticketB]}),
    async()=>null,
  ]){
    const q=setup(callback);
    q.start(); q.reply(q.b,'accept'); q.ready(q.a,revisionA); q.ready(q.b,revisionB);
    await flush();
    assert.equal(q.ofType('campaign_duel_open').length,0);
    assert.deepEqual(q.ofType('campaign_duel_cancel').map(x=>x.data.reason),['unavailable','unavailable']);
    assert.equal(JSON.stringify(q.events).includes('internal file path'),false);
  }
});

test('starting revisions are immutable once acknowledged and invalid revisions never reach the coordinator',()=>{
  for(const invalid of ['none','unquoted',0,Number.MAX_SAFE_INTEGER+1]){
    const q=setup();
    q.start(); q.reply(q.b,'accept');
    q.ready(q.a,invalid);
    assert.equal(q.captured.length,0);
    assert.deepEqual(q.ofType('campaign_duel_cancel').map(x=>x.data.reason),['invalid_revision','invalid_revision']);
  }
  const q=setup();
  q.start(); q.reply(q.b,'accept');
  q.ready(q.a,revisionA); q.ready(q.a,revisionB); q.ready(q.b,revisionB);
  assert.deepEqual(q.ofType('campaign_duel_cancel').map(x=>x.data.reason),['save_changed','save_changed']);
  assert.equal(q.captured.length,0);
});

test('a late native accept after the invite deadline never reaches prepare',()=>{
  const q=setup();
  q.start();
  q.tick(30000);
  q.reply(q.b,'accept');
  assert.deepEqual(q.ofType('campaign_duel_cancel').map(x=>x.data.reason),['expired','expired']);
  assert.equal(q.ofType('campaign_duel_prepare').length,0);
});
