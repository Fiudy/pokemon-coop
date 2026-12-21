import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { isRoomCode } from '../room-code.js';

const source = readFileSync(new URL('../rooms.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'');
const html = readFileSync(new URL('../index.html',import.meta.url),'utf8');
const code = '0123456789abcdef';

function setup(query, initialSecret) {
  const elements = new Map(), requests = [], storage = new Map(), location = {
    search:query, href:'http://127.0.0.1:9999/'+query,
  };
  if(initialSecret) storage.set('pokecoop-room-'+code,initialSecret);
  const node = id => {
    if(!elements.has(id)) elements.set(id,{hidden:false, open:false,
      elements:{name:{value:'Trainer'},code:{value:''}},
      querySelectorAll:()=>[], addEventListener(event,callback){this[event]=callback;}});
    return elements.get(id);
  };
  const context = {
    document:{querySelector:node}, location, URL, URLSearchParams, Headers, isRoomCode,
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    fetch:async (url,options)=>{requests.push({url,options});return new Response(JSON.stringify(url.endsWith('/presence')?{players:['Trainer']}:{secret:'demo-auth'}));},
    setInterval:()=>0,
  };
  vm.runInNewContext(source,context);
  return {node,requests,storage,location,submit:submitter=>node('#room-form').submit({preventDefault(){},submitter})};
}

test('preselected room asks only name and enters without typing code, preserving compact/manual mode',async()=>{
  const h=setup('?sala='+code+'&janela=compacta&rom=manual&extra=discard');
  assert.equal(h.node('#room-panel').open,true);
  assert.equal(h.node('#room-code-field').hidden,true);
  assert.equal(h.node('#room-create').hidden,true);
  assert.equal(h.node('#room-first-nudge').hidden,false);
  assert.equal(h.node('#room-join').textContent,'Entrar nesta sala');
  await h.submit();
  assert.equal(h.requests[0].url,'/api/rooms/'+code+'/join');
  assert.equal(h.storage.get('pokecoop-room-'+code),'demo-auth');
  assert.equal(h.location.search,'?sala='+code+'&janela=compacta&rom=manual');
});

test('existing membership is retained; switching rooms uses the explicit lobby',async()=>{
  const h=setup('?sala='+code,'prior-member');
  await new Promise(r=>setTimeout(r,0));
  assert.equal(h.node('#room-form').hidden,true);
  assert.equal(h.node('#room-session').hidden,false);
  assert.match(h.node('#room-players').textContent,/No lobby: Trainer/);
  assert.deepEqual(h.requests.map(r=>r.url),['/api/rooms/'+code+'/presence']);
  assert.match(html,/id="room-exit" href="\/\?lobby=1"/);
  assert.match(html,/id="room-switch" href="\/\?lobby=1"/);
});

test('ordinary lobby remains available for manual entry and room creation',()=>{
  const h=setup('?lobby=1');
  assert.equal(h.node('#room-code-field').hidden,false);
  assert.equal(h.node('#room-create').hidden,false);
  assert.equal(h.node('#room-panel').open,true);
  assert.equal(h.node('#room-first-nudge').hidden,true);
});

test('a short invite entered in uppercase uses the canonical room and membership key', async () => {
  const h = setup('?sala=ABCDEF12');
  await h.submit();
  assert.equal(h.requests[0].url, '/api/rooms/abcdef12/join');
  assert.equal(h.storage.get('pokecoop-room-abcdef12'), 'demo-auth');
  assert.equal(h.location.search, '?sala=abcdef12');
});
