import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeRom } from '../native-profile.js';
import { canStartNativeInteraction } from '../native-interaction.mjs';

const now=10000;
const base={mapGroup:3,mapNum:21,elevation:2,facing:1,x:8,y:8,inBattle:false,busy:false};
const member=(id,state={},extra={})=>({id,code:'a'.repeat(16),rom:nativeRom,last:now-100,state:{...base,...state},...extra});

test('allows exact front tile in each native cardinal direction',()=>{
  for (const [facing,x,y] of [[1,8,9],[2,8,7],[3,7,8],[4,9,8]]) {
    const sender=member('a',{facing}), target=member('b',{x,y});
    assert.equal(canStartNativeInteraction(sender,target,now),true);
  }
});
test('rejects diagonals, behind and beyond the facing tile; rejects invalid facing values',()=>{
  for (const [x,y] of [[9,9],[8,7],[8,10],[8,8],[7,8]]) {
    assert.equal(canStartNativeInteraction(member('a'),member('b',{x,y}),now),false);
  }
  for (const facing of [0,5,255,1.5,'1']) {
    assert.equal(canStartNativeInteraction(member('a',{facing}),member('b',{y:9}),now),false);
  }
});
test('matches FireRed floor checks including zero wildcard; excludes other maps',()=>{
  const sender=member('a');
  assert.equal(canStartNativeInteraction(sender,member('b',{y:9,elevation:3}),now),false);
  assert.equal(canStartNativeInteraction(sender,member('b',{y:9,elevation:0}),now),true);
  assert.equal(canStartNativeInteraction(member('a',{elevation:0}),member('b',{y:9,elevation:3}),now),true);
  for (const state of [{mapGroup:4},{mapNum:22},{elevation:16},{elevation:'0'}]) {
    assert.equal(canStartNativeInteraction(sender,member('b',{y:9,...state}),now),false);
  }
});
test('requires both live field samples, same room and pinned ROM, with distinct authenticated participants',()=>{
  const sender=member('a');
  const target=member('b',{y:9});
  assert.equal(canStartNativeInteraction(sender,member('b',{y:9},{last:now-3500}),now),true);
  assert.equal(canStartNativeInteraction({...sender,last:now-3501},target,now),false);
  for (const extra of [{last:now-3501},{last:now+1},{last:null},{last:undefined},{state:null},{code:'b'.repeat(16)},{rom:'other'},{id:'a'}]) {
    assert.equal(canStartNativeInteraction(sender,{...target,...extra},now),false);
  }
  assert.equal(canStartNativeInteraction(sender,sender,now),false);
});
test('allows sender native menu busy state but rejects combat and busy target',()=>{
  assert.equal(canStartNativeInteraction(member('a',{busy:true}),member('b',{y:9}),now),true);
  assert.equal(canStartNativeInteraction(member('a',{inBattle:true}),member('b',{y:9}),now),false);
  for (const state of [{busy:true},{inBattle:true}]) {
    assert.equal(canStartNativeInteraction(member('a'),member('b',{y:9,...state}),now),false);
  }
});
