import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeRom} from '../native-profile.js';
import {bindTradeControllerSeats} from './trade-controller-seats.mjs';

const invitation={id:'native-trade-qa',room:'a'.repeat(16),rom:nativeRom};
function setup(engine){
  const a={},b={},input=[];
  const transport=engine??{
    setKeys:(seat,mask)=>input.push([seat,mask]),
    advance:()=>input.push('frame'),
  };
  const scope=bindTradeControllerSeats({invitation,seats:[
    {playerId:'alice',connection:a},{playerId:'bob',connection:b},
  ],engine:transport});
  const join=(playerId,connection,context=invitation)=>scope.attach({...context,playerId,connection});
  return {a,b,input,scope,join};
}
const key=(sequence,mask)=>({sequence,mask});

test('pre-bound authenticated connection and exact invitation are jointly required',()=>{
  const {a,b,join,input,scope}=setup();
  assert.equal(join('alice',{}),null);
  assert.equal(join('alice',b),null);
  assert.equal(join('alice',a,{...invitation,room:'b'.repeat(16)}),null);
  assert.equal(join('alice',a,{...invitation,rom:'b'.repeat(64)}),null);
  assert.equal(join('alice',a,{...invitation,id:'different'}),null);
  const first=join('alice',a);
  assert.ok(first);
  assert.equal(join('alice',a),null);
  assert.equal(first.input(key(1,1)),false,'no input before both authenticated seats attach');
  assert.equal(scope.frame(),false);
  assert.deepEqual(input,[]);
  assert.ok(join('bob',b));
  assert.equal(first.input(key(1,1)),true,'rejected early input did not consume a sequence');
});

test('frames route each authenticated participant only to its own emulator and reject replay or injected seat',()=>{
  const {a,b,join,input,scope}=setup();
  const second=join('bob',b);
  const first=join('alice',a);
  assert.equal(second.input({sequence:1,mask:2,seat:0}),false);
  assert.equal(first.input(key(0,1)),false);
  assert.equal(first.input(key(1,0x400)),false);
  assert.equal(first.input(key(1n,1)),false);
  assert.equal(first.input(key(1,1)),true);
  assert.equal(second.input(key(1,2)),true,'second seat owns independent input sequencing');
  assert.equal(first.input(key(1,8)),false);
  assert.equal(scope.frame(),true);
  assert.deepEqual(input,[[0,1],[1,2],'frame']);
  assert.equal(second.input(key(2,0)),true);
  assert.equal(first.input(key(2,256)),true);
  assert.equal(scope.frame(),true);
  assert.deepEqual(input.slice(3),[[0,256],[1,0],'frame']);
});

test('disconnect neutralizes both seats and invalidates active and future handles',()=>{
  const {a,b,join,input,scope}=setup();
  const first=join('alice',a),second=join('bob',b);
  assert.equal(scope.disconnect({}),false,'unbound connection cannot cancel');
  assert.equal(first.input(key(1,1)),true);
  assert.equal(second.input(key(1,2)),true);
  assert.equal(scope.frame(),true);
  assert.equal(scope.disconnect(a),true);
  assert.deepEqual(input,[[0,1],[1,2],'frame',[0,0],[1,0]]);
  assert.equal(first.input(key(2,1)),false);
  assert.equal(second.input(key(2,2)),false);
  assert.equal(scope.frame(),false);
  assert.equal(join('alice',a),null);
  assert.equal(join('alice',{}),null);
  assert.equal(scope.disconnect(b),false);
  assert.equal(input.length,5);
});

test('disconnect before both joins also prevents a later ghost invitation',()=>{
  const {a,b,join,scope,input}=setup();
  join('alice',a);
  assert.equal(scope.disconnect(a),true);
  assert.equal(join('bob',b),null);
  assert.equal(scope.frame(),false);
  assert.deepEqual(input,[[0,0],[1,0]]);
});

test('rejects unbound/aliased seats and never advances after an emulator frame failure',()=>{
  const connection={};
  assert.throws(()=>bindTradeControllerSeats({invitation,
    seats:[{playerId:'alice',connection},{playerId:'bob',connection}],
    engine:{setKeys(){},advance(){}},
  }),/distinct/);
  const events=[];
  const {a,b,join,scope}=setup({
    setKeys:(seat,mask)=>events.push([seat,mask]),
    advance:()=>{throw Error('emulator failed');},
  });
  const first=join('alice',a);
  join('bob',b);
  first.input(key(1,1));
  assert.throws(()=>scope.frame(),/emulator failed/);
  assert.deepEqual(events,[[0,1],[1,0],[0,0],[1,0]]);
  assert.equal(first.input(key(2,1)),false);
  assert.equal(scope.frame(),false);
});

const assets=process.env.POKECOOP_LINK_ASSETS;
const rom=process.env.POKECOOP_FIRERED_ROM;
test('native Cable Club sees one authorized YES and an isolated disconnect never completes the exchange',{
  skip:!assets||!rom,timeout:160000,
},async()=>{
  const {loadDuelEngine}=await import('./emulator.mjs');
  const {playSteps}=await import('./duel-replay.mjs');
  const {buildTradeSave,tradeCenterBoot,parties}=await import('./trade-replay.mjs');
  const {createNativeTradeObserver}=await import('./trade-native-observer.mjs');
  const engine=await loadDuelEngine(assets,rom,{scratchSaves:[0,1].map(buildTradeSave)});
  try{
    playSteps(engine,tradeCenterBoot);
    playSteps(engine,[
      '*U12,*A15,W100,*A,W80,*A,W105,*A,W120,*A,W160',
      'W140,*A,W180,0A,W210,1A,W380,0A12,W370,*A,W120,0A,W380,*A,W240,W900,*A25,W600',
      '*U36,0L,1R,W100,*U,W150,*A,W180,W420',
    ].join(','));
    const {a,b,join,scope}=setup(engine);
    const players=[join('alice',a),join('bob',b)],seq=[0,0];
    const observer=createNativeTradeObserver({engine,rom:nativeRom});
    let observation;
    const controller={
      setKeys(seat,mask){assert.equal(players[seat].input(key(++seq[seat],mask)),true);},
      advance(){assert.equal(scope.frame(),true);observation=observer.sample();},
    };
    playSteps(controller,'0A,W80,0D,0A,W90,1A,W80,1D,1A,W90,0A,W100,1A,W400');
    assert.deepEqual(observation,{phase:'confirming',slots:[0,0],approvals:[false,true]});
    const teams=parties(engine), flash=[0,1].map(seat=>Buffer.from(engine.exportSave(seat)));
    assert.equal(scope.disconnect(a),true);
    assert.equal(players[0].input(key(++seq[0],1)),false,'disconnected seat cannot supply late YES');
    assert.equal(players[1].input(key(++seq[1],1)),false,'remaining seat cannot reuse abandoned worker');
    assert.equal(scope.frame(),false);
    assert.deepEqual(parties(engine),teams);
    assert.deepEqual([0,1].map(seat=>Buffer.from(engine.exportSave(seat))),flash);
  }finally{engine.close();}
});
