import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMapState, speedchoice, startMap } from '../map.js';
import { nativeProfileFor, nativeRom, previewNativeRom, journeyNativeRom, townMapNativeRom } from '../native-profile.js';

function fieldSnapshot(elevation, rom, questState = 0, questAddress) {
  const profile = nativeProfileFor(rom)?.symbols ?? { main: 0x030030f0, saveBlock1: 0x03005008,
    overworld: 0x080565b4, objects: 0x02036e38, sprites: 0x0202063c };
  const bytes = new Uint8Array(0x61000);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x01000000, true);
  view.setUint32(0x19000 + profile.main - 0x03000000 + 4, profile.overworld, true);
  view.setUint32(0x19000 + profile.saveBlock1 - 0x03000000, 0x02001000, true);
  const object = 0x21000 + profile.objects - 0x02000000;
  view.setUint8(object, 1);
  view.setUint8(object + 2, 1);
  view.setUint8(object + 0x0b, elevation);
  view.setUint8(0x21000 + profile.sprites - 0x02000000 + 0x3e, 1);
  if (questAddress) view.setUint8(0x21000 + questAddress - 0x02000000, questState);
  return bytes;
}

function mapHarness(t) {
  let tick, readCheckpoint, socket, now = 1000;
  const messages = [];
  const node = {
    querySelector(selector) { return selector === '#game canvas' ? null : node; },
    querySelectorAll() { return []; },
    append() {}, after() {}, close() {}, replaceChildren() {}, removeAttribute() {}, setAttribute() {},
  };
  const pairPanel = { hidden: true };
  const pairStatus = {};
  const pairLeave = {};
  const pairCheck = {};
  const pairCheckStatus = {};
  const storyMilestone = {};
  const roomNodes = { '#room-pair': pairPanel, '#room-pair-status': pairStatus, '#room-pair-leave': pairLeave,
    '#room-pair-check': pairCheck, '#room-pair-check-status': pairCheckStatus, '#story-milestone': storyMilestone };
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() { socket = this; }
    send(raw) { messages.push(JSON.parse(raw)); }
    close() {}
  }
  const globals = {
    document: { querySelector: selector => roomNodes[selector] ?? node,
      createElement: () => ({ replaceChildren() {}, removeAttribute() {}, setAttribute() {} }) },
    window: { addEventListener() {} },
    location: { href: 'http://localhost/', protocol: 'http:' },
    performance: { now: () => now },
    Option: class {},
    WebSocket: Socket,
    setInterval: fn => { tick = fn; return 1; },
  };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => before
      ? Object.defineProperty(globalThis, key, before)
      : delete globalThis[key]);
  }

  return { messages, pairPanel, pairStatus, pairLeave, pairCheck, pairCheckStatus, storyMilestone,
    receive: event => socket.onmessage({ data: JSON.stringify(event) }),
    disconnect: () => socket.onclose({ code: 4001 }),
    connect(rom, manager, players = [], roomSave) {
      startMap(manager, { code: 'TEST' }, rom, { start(read) { readCheckpoint = read; }, stop() {} }, roomSave);
      socket.onmessage({ data: JSON.stringify({ type: 'snapshot', playerId: 'p1', players }) });
    }, tick(elapsed = 1000) { tick(); now += elapsed; }, sample: () => readCheckpoint() };
}

test('loading an earlier state does not show historical items as received in the open game', t => {
  const { connect, receive, tick, storyMilestone } = mapHarness(t);
  const older = fieldSnapshot(2, nativeRom);
  const newer = older.slice();
  const pokedexFlag = 0x829;
  newer[0x21000 + 0x1000 + 0x0ee0 + (pokedexFlag >> 3)] = 1 << (pokedexFlag & 7);
  const mailbox = nativeProfileFor(nativeRom).symbols.mailbox;
  newer[0x21000 + mailbox - 0x02000000 + 153] = 1;
  let bytes = newer;
  connect(nativeRom, { getState: () => bytes, Module: { HEAPU8: new Uint8Array(256) } });
  receive({ type: 'story_state_update', state: { startersTaken: {},
    sharedFlags: { pokedex: true, route1_intro_done: true }, ownMilestones: { pokedex: true, route1_intro_done: true } } });
  assert.match(storyMilestone.textContent, /sessão anterior/);
  tick();
  assert.match(storyMilestone.textContent, /Pokédex recebida no jogo aberto/);
  assert.match(storyMilestone.textContent, /Rota 1 concluído no jogo aberto/);
  bytes = older;
  tick();
  assert.match(storyMilestone.textContent, /ausente no jogo aberto/);
  assert.match(storyMilestone.textContent, /pendente no jogo aberto/);
});

test('the room shows the current partner, sends leave and clears the pair on disconnect', t => {
  const { messages, connect, receive, disconnect, pairPanel, pairStatus, pairLeave } = mapHarness(t);
  connect(nativeRom, { getState: () => fieldSnapshot(2, nativeRom) });
  assert.equal(pairPanel.hidden, true);
  receive({ type: 'campaign_pair', status: 'paired', id: 'pair-1', nickname: 'Bia' });
  assert.equal(pairPanel.hidden, false);
  assert.match(pairStatus.textContent, /Bia/);
  pairLeave.onclick();
  assert.deepEqual(messages.at(-1), { type: 'campaign_pair_leave', id: 'pair-1' });
  disconnect();
  assert.equal(pairPanel.hidden, true);
});

test('the pair check uses only a confirmed room save and shows the response in the room', t => {
  const { messages, connect, receive, pairCheck, pairCheckStatus } = mapHarness(t);
  let revision;
  connect(speedchoice, { getState: () => fieldSnapshot(2) }, [], { confirmedRevision: () => revision });
  receive({ type: 'campaign_pair', status: 'paired', id: 'pair-1', nickname: 'Bia' });
  pairCheck.onclick();
  assert.match(pairCheckStatus.textContent, /sincronização/);
  assert.equal(messages.length, 0);
  revision = `"${'a'.repeat(64)}"`;
  pairCheck.onclick();
  assert.deepEqual(messages.at(-1), { type: 'campaign_pair_check', id: 'pair-1', revision });
  receive({ type: 'campaign_pair_check', status: 'checking', id: 'pair-1' });
  assert.equal(pairCheck.disabled, true);
  receive({ type: 'campaign_pair_check', status: 'verified', id: 'pair-1' });
  assert.equal(pairCheck.disabled, false);
  assert.match(pairCheckStatus.textContent, /apt[oa] para batalha/);
});

test('checkpoint tracks native elevation immediately while room presence smooths a transition', t => {
  const { messages, connect, tick, sample } = mapHarness(t);
  let bytes = fieldSnapshot(2);
  connect(speedchoice, { getState: () => bytes });

  tick();
  assert.equal(sample().state.elevation, 2);

  bytes = fieldSnapshot(3);
  tick();
  assert.equal(messages.at(-1).elevation, 2, 'first changed sample is smoothed for presence');
  assert.equal(sample().bytes, bytes, 'checkpoint uses the unmodified emulator snapshot');
  assert.equal(sample().state.elevation, 3, 'metadata describes the same unsmoothed snapshot');

  tick();
  assert.equal(messages.at(-1).elevation, 3, 'second sample confirms the current floor');
});


test('native recap playback is never read as live field on any registered profile', () => {
  for (const [rom, address] of [[nativeRom, 0x0203af0e], [previewNativeRom, 0x0203af92], [journeyNativeRom, 0x0203af92]]) {
    for (const normal of [0,1]) assert.equal(readMapState(fieldSnapshot(2,rom,normal,address),rom,true).active,true);
    for (const playback of [2,3]) {
      assert.deepEqual(readMapState(fieldSnapshot(2,rom,playback,address),rom,true),
        { active:false, inBattle:false, recap:true });
    }
  }
  assert.equal(readMapState(fieldSnapshot(2,speedchoice,2,0x0203af0e),speedchoice,true).active,true);
});

test('the native starter request waits for room state and only the owner receives a mailbox confirmation', t => {
  const { messages, connect, receive, disconnect, tick } = mapHarness(t);
  const bytes = fieldSnapshot(2, nativeRom);
  bytes[0x21000 + 0x1004] = 4;
  bytes[0x21000 + 0x1005] = 3;
  const heap = new Uint8Array(256);
  const mailbox = new DataView(heap.buffer);
  mailbox.setUint32(0, 0x434f4f50, true);
  mailbox.setUint32(16, 0x4557524d, true);
  mailbox.setUint8(152, 2);
  connect(nativeRom, { getState: () => bytes, Module: { HEAPU8: heap } });
  tick();
  mailbox.setUint32(12, 1, true);
  tick();
  assert.equal(mailbox.getUint8(151), 0);
  assert.equal(messages.some(message => message.type === 'starter_claim'), false);

  const story = (revision, startersTaken) => receive({ type: 'story_state_update', state: {
    revision, startersTaken, sharedFlags: {},
  } });
  story(0, { bulbasaur: null, charmander: null, squirtle: null });
  tick();
  assert.deepEqual(messages.at(-1), { type: 'starter_claim', starter: 'charmander' });
  story(2, { bulbasaur: 'partner', charmander: 'p1', squirtle: null });
  story(1, { bulbasaur: 'partner', charmander: null, squirtle: null });
  tick();
  assert.equal(mailbox.getUint8(148), 3);
  assert.equal(mailbox.getUint8(151), 2);
  disconnect();
  assert.equal(mailbox.getUint8(148), 0);
  assert.equal(mailbox.getUint8(151), 0);
});

test('starting recap clears presence and native peers once, skips checkpoints, then republishes live tile', t => {
  const { messages, connect, tick, sample } = mapHarness(t);
  let bytes = fieldSnapshot(2,nativeRom);
  const HEAPU8 = new Uint8Array(256);
  const mailbox = new DataView(HEAPU8.buffer);
  mailbox.setUint32(0,0x434f4f50,true);
  mailbox.setUint32(16,0x4557524d,true);
  const peer = { playerId:'0123456700000000', nickname:'Partner', mapGroup:0, mapNum:0, x:3, y:3,
    elevation:2, facing:1, gender:1, movementState:'idle', seq:1 };
  connect(nativeRom,{getState:()=>bytes,Module:{HEAPU8}},[peer]);
  tick();
  mailbox.setUint32(12,1,true);
  tick();
  assert.equal(mailbox.getUint8(20),1);
  assert.equal(sample().state.active,true);
  const before = messages.length;
  const storyBytes = HEAPU8.slice(148,154);
  bytes = fieldSnapshot(2,nativeRom,2,0x0203af0e);
  tick();
  assert.deepEqual(messages.slice(before).map(m=>m.type),['player_hidden']);
  assert.equal(mailbox.getUint8(20),0);
  assert.deepEqual(HEAPU8.slice(148,154),storyBytes);
  assert.equal(sample(),null);
  bytes = fieldSnapshot(2,nativeRom,3,0x0203af0e);
  tick();
  assert.deepEqual(messages.slice(before).map(m=>m.type),['player_hidden']);
  bytes = fieldSnapshot(2,nativeRom,1,0x0203af0e);
  tick();
  assert.equal(messages.at(-1).type,'player_state');
  assert.equal(sample().state.active,true);
});

test('Town Map keeps its verified origin through the Bag without exposing old recap locations',t=>{
  const {messages,connect,tick,sample}=mapHarness(t);
  const {symbols,mailboxBytes}=nativeProfileFor(townMapNativeRom);
  const bytes=fieldSnapshot(3,townMapNativeRom);
  const snapshot=new DataView(bytes.buffer);
  const ew=address=>0x21000+address-0x02000000;
  const callback=0x19000+symbols.main-0x03000000+4;
  const save=ew(0x02001000), object=ew(symbols.objects);
  snapshot.setUint8(save+4,3);
  snapshot.setUint8(save+5,2);
  snapshot.setInt16(object+0x10,17,true);
  snapshot.setInt16(object+0x12,12,true);
  snapshot.setUint8(ew(symbols.mapHeader)+0x14,0x5a);
  const HEAPU8=new Uint8Array(mailboxBytes+32), mailbox=new DataView(HEAPU8.buffer);
  mailbox.setUint32(0,0x434f4f50,true);
  mailbox.setUint32(16,0x4557524d,true);
  mailbox.setUint32(164,0x31585550,true);
  mailbox.setUint32(288,0x3150414d,true);
  const teammate={playerId:'0123456700000000',nickname:'Leaf',mapGroup:3,mapNum:2,
    x:18,y:12,elevation:3,facing:1,gender:1,regionSection:0x5a,movementState:'idle',seq:1};
  connect(townMapNativeRom,{getState:()=>bytes,Module:{HEAPU8}},[teammate]);
  tick(100);
  mailbox.setUint32(12,1,true);
  tick(100);
  assert.equal(mailbox.getUint8(300),1,'same area and within six tiles');
  snapshot.setUint32(callback,symbols.menus[0],true);
  tick(100);
  assert.equal(messages.at(-1).type,'player_hidden','menu clears only outbound field presence');
  snapshot.setUint32(callback,symbols.townMap,true);
  tick(100);
  assert.equal(mailbox.getUint8(300),1,'native map keeps the last real field origin');
  assert.equal(mailbox.getUint8(312),1,'portrait matches the nearby female trainer');
  assert.equal(sample().state.active,false,'region map does not capture a field checkpoint');
  snapshot.setUint8(ew(symbols.questLogState),2);
  tick(100);
  assert.equal(mailbox.getUint8(300),0,'resume recap invalidates the old origin and the marker');
  assert.equal(mailbox.getUint8(312),0xff);
  assert.equal(sample(),null);
});

test('binds only native RAM before serialization mirrors the heartbeat into a cache',t=>{
 const {connect,tick,sample}=mapHarness(t);
 const bytes=fieldSnapshot(3,townMapNativeRom);
 const HEAPU8=new Uint8Array(1024);
 const live=new DataView(HEAPU8.buffer,0,316), mirror=new DataView(HEAPU8.buffer,512,316);
 for(const view of [live,mirror]){
   view.setUint32(0,0x434f4f50,true);
   view.setUint32(16,0x4557524d,true);
   view.setUint32(164,0x31585550,true);
   view.setUint32(288,0x3150414d,true);
 }
 const teammate={playerId:'0123456700000000',nickname:'Peer',mapGroup:0,mapNum:0,
   x:1,y:1,elevation:3,facing:1,gender:0,regionSection:0x5a,movementState:'idle',seq:1};
 const manager={Module:{HEAPU8},getState(){
   mirror.setUint32(12,live.getUint32(12,true),true);
   return bytes;
 }};
 connect(townMapNativeRom,manager,[teammate]);
 tick(100);
 live.setUint32(12,1,true);
 tick(100);
 assert.equal(live.getUint8(20),1,'write reaches the verified native mailbox');
 assert.equal(live.getUint8(292),0x5a);
 assert.equal(mirror.getUint8(20),0,'never writes into the serialization mirror');
 assert.equal(mirror.getUint8(292),0);
 assert.equal(sample().state.active,true);
});
