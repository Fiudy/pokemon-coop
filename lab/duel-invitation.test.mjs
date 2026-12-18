import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInvitations } from '../invitations.mjs';
import { nativeRom } from '../native-profile.js';

test('accepting a native duel sends each campaign member only their own practice seat', () => {
  const events=[];
  const a={id:'a',code:'room',rom:nativeRom,name:'Alice',ws:{readyState:1}}, b={...a,id:'b',name:'Bob',ws:{readyState:1}};
  const room=new Map([['a',a],['b',b]]);
  let reserved=0;
  const invites=createInvitations((ws,data)=>events.push({ws,...data}),{reserveDuel:()=>{reserved++;return ['/duel#one','/duel#two'];}});
  invites.handle(room,a,{type:'interaction_start',target:'b',mode:'duel'});
  const id=events.at(-1).id;
  invites.handle(room,a,{type:'interaction_reply',id,action:'accept'});
  assert.equal(reserved,0);
  invites.handle(room,b,{type:'interaction_reply',id,action:'accept'});
  assert.equal(reserved,1);
  const result=events.slice(-2);
  assert.deepEqual(result.map(x=>[x.ws,x.status,x.duelUrl]),[[a.ws,'duel_ready','/duel#one'],[b.ws,'duel_ready','/duel#two']]);
});
