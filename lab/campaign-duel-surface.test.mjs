import assert from 'node:assert/strict';
import test from 'node:test';
import { attachCampaignDuelSurface } from '../campaign-duel-surface.js';

class Node extends EventTarget {
  constructor(doc, tag) {
    super(); this.doc = doc; this.tag = tag; this.children = []; this.attrs = {};
    this.style = {}; this.dataset = {}; this.textContent = ''; this.isConnected = true;
  }
  append(...items) {
    for (const node of items) { node.parent = this; node.isConnected = this.isConnected; this.children.push(node); }
  }
  remove() {
    this.isConnected = false;
    if (this.parent) this.parent.children = this.parent.children.filter(v => v !== this);
  }
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  focus() { this.doc.activeElement = this; }
  contains(node) { return node === this || this.children.some(v => v.contains(node)); }
  closest() { return ['button', 'input', 'select', 'textarea', 'a'].includes(this.tag) ? this : null; }
  getContext(kind) { return kind === '2d' ? { putImageData: data => this.frame = data } : null; }
  setPointerCapture() {}
}

function harness({ suspend = () => 'lease', resume, link } = {}) {
  const doc = new EventTarget(), win = new EventTarget(), host = new Node(doc, 'main');
  doc.createElement = tag => new Node(doc, tag);
  doc.activeElement = new Node(doc, 'button');
  const opener = doc.activeElement;
  class FakeImageData { constructor(data, width, height){ Object.assign(this,{data,width,height}); } }
  const frames = new Map(), masks = [], events = [];
  let raf = 1, session;
  win.navigator = { getGamepads: () => [] };
  win.ImageData = FakeImageData;
  win.requestAnimationFrame = fn => { const id = raf++; frames.set(id, fn); return id; };
  win.cancelAnimationFrame = id => frames.delete(id);
  const present = attachCampaignDuelSurface({
    host, document: doc, window: win,
    connect(args) {
      session = args; events.push('connect');
      return (link && link(args)) ?? {
        sendMask(mask) { masks.push(mask); },
        close() { events.push('disconnect'); },
      };
    },
    suspendCampaign() { events.push('suspend'); return suspend(); },
    resumeCampaign(value) { events.push(['resume', value]); return resume?.(value); },
  });
  const traverse = (node, find) => find(node) ? node : node.children.map(child=>traverse(child,find)).find(Boolean);
  function frame() {
    const [id,fn] = frames.entries().next().value || [];
    if(fn) { frames.delete(id); fn(); }
  }
  function dispatch(target, type, data = {}) {
    const ev = new Event(type, {cancelable:true});
    for (const [key, value] of Object.entries(data)) Object.defineProperty(ev,key,{value});
    target.dispatchEvent(ev);
    return ev;
  }
  return {
    present, host, win, doc, opener, frame, masks, events, frames, dispatch,
    session:()=>session, canvas:()=>traverse(host,n=>n.tag==='canvas'),
    status:()=>traverse(host,n=>n.attrs.role==='status'),
    exit:()=>traverse(host,n=>n.tag==='button' && n.textContent==='Voltar à campanha'),
  };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

test('same screen waits for suspended campaign; readiness draws exact frames without navigation', async () => {
  let suspended;
  const h = harness({suspend:()=>new Promise(resolve=>suspended=resolve)});
  const admission = Object.freeze({ ticket: 'private-admission', room: 'room-code' });
  assert.equal(h.present.open(admission), true);
  assert.equal(h.present.open(admission), false);
  assert.equal(h.present.active, true);
  assert.deepEqual(h.events,['suspend']);
  assert.equal(h.doc.activeElement,h.opener);
  suspended('safe-lease');
  await flush();
  assert.deepEqual(h.events,['suspend','connect']);
  assert.equal(h.session().admission,admission);
  h.session().onState({running:false,waiting:'engine',seat:0});
  assert.equal(h.doc.activeElement,h.opener,'waiting must not steal focus');
  h.session().onState({running:true,seat:0});
  assert.equal(h.doc.activeElement,h.canvas());
  assert.equal(h.canvas().width,240);
  assert.equal(h.canvas().height,160);
  h.session().onFrame(new Uint8Array(11));
  assert.equal(h.canvas().frame,undefined);
  const rgba = new Uint8Array(240 * 160 * 4); rgba[0]=203;
  h.session().onFrame(rgba.buffer);
  assert.equal(h.canvas().frame.data[0],203);
  assert.equal(JSON.stringify(h.status().textContent).includes('private-admission'), false);
  h.exit().dispatchEvent(new Event('click'));
  await flush();
  assert.equal(h.present.active,false);
  assert.equal(h.host.children.length,0);
  assert.equal(h.doc.activeElement,h.opener);
  assert.deepEqual(h.events,['suspend','connect','disconnect',['resume','safe-lease']]);
});

test('keyboard, pointer and physical controller compose with release on pause and return', async () => {
  const h = harness();
  h.present.open('private');
  await flush();
  const s = h.session();
  s.onState({running:true,seat:1});
  assert.equal(h.dispatch(h.win,'keydown',{code:'ArrowRight'}).defaultPrevented,true);
  h.dispatch(h.win,'keydown',{code:'KeyZ'});
  h.dispatch(h.win,'keyup',{code:'ArrowRight'});
  assert.deepEqual(h.masks,[16,17,1]);
  // The same key is also held on a physical controller; its release must not clear keyboard A.
  const pad = {connected:true, mapping:'standard', axes:[1,0], buttons:Array.from({length:16},()=>({pressed:false}))};
  h.frame(); // Enable the virtual pad only after a neutral sample.
  pad.buttons[0].pressed=true;
  h.win.navigator.getGamepads=()=>[pad];
  h.frame();
  assert.equal(h.masks.at(-1),17);
  pad.buttons[0].pressed=false;
  h.frame();
  assert.equal(h.masks.at(-1),17);
  s.onState({running:false,waiting:'partner'});
  assert.equal(h.masks.at(-1),0);
  s.onState({running:true,seat:1});
  const length = h.masks.length;
  h.frame();
  assert.equal(h.masks.length,length,'held gamepad cannot sneak input through resume');
  pad.axes[0]=0; h.frame();
  pad.axes[0]=-1; h.frame();
  assert.equal(h.masks.at(-1),32);
  h.dispatch(h.win,'blur');
  assert.equal(h.masks.at(-1),0);
  const beforeFocus = h.masks.length;
  pad.axes[0]=0; h.frame();
  pad.axes[0]=1; h.frame();
  assert.equal(h.masks.length,beforeFocus,'gamepad cannot send while an unfocused window is visible');
  h.dispatch(h.win,'focus');
  pad.axes[0]=0; h.frame();
  const touch = h.host.children[0].children.flatMap(x=>x.children).find(x=>x.dataset.gbaKey==='0');
  assert.ok(touch);
  h.dispatch(touch,'pointerdown',{pointerId:1,button:0});
  assert.equal(h.masks.at(-1),1);
  h.dispatch(touch,'pointercancel',{pointerId:1});
  assert.equal(h.masks.at(-1),0);
  h.present.destroy();
  assert.equal(h.frames.size,0);
});

test('terminal feedback preserves campaign until return and a stray stale event cannot affect a new match', async () => {
  const h = harness();
  h.present.open('old');
  await flush();
  const old = h.session();
  old.onState({running:true});
  h.dispatch(h.win,'keydown',{code:'KeyZ'});
  old.onEnd({reason:'reconnect_timeout'});
  assert.match(h.status().textContent,/prazo.*reconectar/i);
  assert.equal(h.present.active,true);
  assert.equal(h.masks.at(-1),0);
  assert.equal(h.events.filter(e=>e==='disconnect').length,1);
  assert.equal(h.events.filter(Array.isArray).length,0);
  h.present.close();
  await flush();
  h.present.open('fresh');
  await flush();
  h.session().onState({running:true});
  old.onEnd({reason:'finished'});
  assert.match(h.status().textContent,/duelo/i);
  assert.doesNotMatch(h.status().textContent,/encerrou|encerrado/i);
  h.present.destroy();
});

test('closing while async suspend is pending gates a second open and restores once after resolve', async () => {
  let resolveSuspension;
  const h = harness({suspend:()=>new Promise(resolve=>resolveSuspension=resolve)});
  h.present.open('one');
  h.present.close();
  assert.equal(h.present.open('two'),false);
  assert.equal(h.host.children.length,0);
  resolveSuspension('lease');
  await flush();
  await flush();
  assert.deepEqual(h.events,['suspend',['resume','lease']]);
});

test('failed suspension does not connect or resume a session that never paused', async () => {
  const h = harness({suspend:async()=>{throw Error('test details should not be shown');}});
  h.present.open('one');
  await flush();
  assert.match(h.status().textContent,/preparar a campanha/i);
  assert.doesNotMatch(h.status().textContent,/test details/);
  assert.deepEqual(h.events,['suspend']);
  h.present.close();
  await flush();
  assert.deepEqual(h.events,['suspend']);
});

test('returns from the battle using its own A/B controls, without a site button', async () => {
  const h = harness();
  h.present.open('one');
  await flush();
  const s = h.session();
  s.onState({running:true,seat:0});
  assert.equal(h.host.children[0].dataset.phase,'running');
  assert.equal(h.exit().hidden,true);
  s.onEnd({reason:'finished'});
  assert.equal(h.host.children[0].dataset.phase,'ended');
  h.dispatch(h.win,'keydown',{code:'KeyX'});
  await flush();
  assert.equal(h.present.active,false);
  assert.deepEqual(h.events.at(-1),['resume','lease']);
});

test('gamepad A cannot dismiss the result until released and newly pressed', async () => {
  const h = harness();
  const pad = {connected:true,mapping:'standard',axes:[0,0],buttons:Array.from({length:16},()=>({pressed:false}))};
  h.win.navigator.getGamepads=()=>[pad];
  h.present.open('one');
  await flush();
  h.session().onState({running:true,seat:0});
  pad.buttons[0].pressed=true;
  h.session().onEnd({reason:'finished'});
  h.frame();
  assert.equal(h.present.active,true);
  pad.buttons[0].pressed=false;
  h.frame();
  pad.buttons[0].pressed=true;
  h.frame();
  await flush();
  assert.equal(h.present.active,false);
  assert.deepEqual(h.events.at(-1),['resume','lease']);
});test('touch players can leave a running duel without a dialog or keyboard', async () => {
  const h=harness();h.present.open('local-qa');await flush();
  const surface=h.host.children[0];
  const touchExit=surface.children.find(node=>node.className==='campaign-duel-surface__touch-exit');
  assert.ok(touchExit,'touch exit belongs to the game viewport');
  assert.equal(touchExit.hidden,true);
  h.session().onState({running:true,seat:0});
  assert.equal(touchExit.hidden,false);
  h.dispatch(h.win,'keydown',{code:'ArrowRight'});
  assert.equal(h.masks.at(-1),16);
  touchExit.dispatchEvent(new Event('click'));await flush();
  assert.equal(h.masks.at(-1),0);
  assert.equal(h.host.children.length,0);
  assert.equal(h.events.filter(event=>event==='disconnect').length,1);
  assert.deepEqual(h.events.at(-1),['resume','lease']);
});
