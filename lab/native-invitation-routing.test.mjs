import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvitations } from '../invitations.mjs';
import { nativeRom } from '../native-profile.js';
import { canStartNativeInteraction } from '../native-interaction.mjs';

const setup=()=>{
  const now=5000, code='room-qa';
  const q=(id,x,facing)=>({id,code,rom:nativeRom,name:id,ws:{readyState:1},last:now,
    state:{mapGroup:3,mapNum:5,x,y:10,elevation:3,facing,busy:false,inBattle:false}});
  const a=q('a',10,4),b=q('b',11,3),c=q('c',12,3);
  const room=new Map([a,b,c].map(p=>[p.id,p]));
  const events=[];
  const service=createInvitations((ws,data)=>events.push({ws,data}),{
    validateNativeInteraction:(from,to)=>canStartNativeInteraction(from,to,now),
  });
  return {a,b,c,events,act(player,data){return service.handle(room,player,data);}};
};
test('native-only trade rejects a website start and a remote target; close facing A flow gets only the target',()=>{
  const {a,b,c,events,act}=setup();
  act(a,{type:'interaction_start',mode:'trade',target:b.id});
  assert.equal(events.at(-1).data.type,'interaction_error');
  act(a,{type:'interaction_start',source:'native-field',mode:'trade',target:c.id});
  assert.equal(events.at(-1).data.type,'interaction_error');
  act(a,{type:'interaction_start',source:'native-field',mode:'trade',target:b.id});
  const notices=events.filter(x=>x.data.status==='pending');
  assert.deepEqual(notices.map(x=>[x.ws,x.data.incoming]),[[a.ws,false],[b.ws,true]]);
  const invite=notices[1].data.id;
  act(c,{type:'interaction_reply',id:invite,action:'accept'});
  assert.equal(events.filter(x=>x.data.status==='trade_open').length,0);
  act(b,{type:'interaction_reply',id:invite,action:'decline'});
  assert.deepEqual(events.slice(-2).map(x=>x.data.status),['declined','declined']);
});
test('a nearby friendly invite cannot be accepted into a placeholder when its native arena is unavailable',()=>{
  const {a,b,events,act}=setup();
  act(a,{type:'interaction_start',source:'native-field',mode:'duel',target:b.id});
  assert.equal(events.at(-1).data.type,'interaction_error');
  assert.equal(events.some(x=>x.data.status==='accepted'||x.data.duelUrl),false);
});
