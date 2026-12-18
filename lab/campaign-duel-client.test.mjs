import assert from 'node:assert/strict';
import test from 'node:test';
import {createCampaignDuelClient,connectCampaignArena} from '../campaign-duel-client.js';

const id='native-friend-1';
const event=(suffix,extras={})=>({type:'campaign_duel_'+suffix,id,...extras});
const revision='"'+'a'.repeat(64)+'"';
const ticket='b'.repeat(48);
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('readiness is bound to a frozen acknowledged save and the same surface',async()=>{
  const sends=[], opens=[], releases=[], notifications=[];
  const client=createCampaignDuelClient({
    hold:()=>({revision,release:()=>releases.push(1)}),
    send:msg=>{sends.push(msg);return true;},
    surface:{open:x=>opens.push(x),close(){throw Error('expected explicit return');}},
    notify:x=>notifications.push(x),
  });
  client.receive(event('prepare'));
  client.receive(event('prepare'));
  await flush();
  assert.deepEqual(sends,[event('ready',{revision})]);
  assert.equal(client.active,true);
  client.receive(event('open',{id:'other',ticket}));
  client.receive(event('open',{ticket}));
  client.receive(event('open',{ticket}));
  await flush();
  assert.deepEqual(opens,[{ticket}]);
  client.surfaceReturned();
  client.surfaceReturned();
  assert.equal(client.active,false);
  assert.deepEqual(releases,[1]);
  assert.match(notifications.at(-1),/campanha/);
});

test('disconnect during a delayed hold releases it once and never joins a late arena',async()=>{
  let resolve;
  const releases=[];
  const client=createCampaignDuelClient({
    hold:()=>new Promise(done=>{resolve=done;}),
    send(){throw Error('must never send readiness after disconnect');},
    notify(){},
    surface:{open(){throw Error('must never open');}},
  });
  client.receive(event('prepare'));
  await flush();
  client.disconnected();
  resolve({revision,release:()=>releases.push(1)});
  await flush();
  client.receive(event('open',{ticket}));
  assert.equal(client.active,false);
  assert.deepEqual(releases,[1]);
});

test('no save or refused overlay cancels without trapping the campaign',async()=>{
  for(const available of [false,true]){
    const sent=[],released=[];
    const client=createCampaignDuelClient({
      hold:()=>available?{revision,release:()=>released.push(1)}:null,
      send:x=>{sent.push(x);return true;},
      notify(){},
      surface:{open:()=>false,close(){}},
    });
    client.receive(event('prepare'));
    await flush();
    client.receive(event('open',{ticket}));
    await flush();
    assert.deepEqual(sent.at(-1),event('cancel'));
    assert.deepEqual(released,available?[1]:[]);
    assert.equal(client.active,false);
  }
});

test('arena failure returns the player immediately and broadcasts the cancellation',async()=>{
  const sent=[],closed=[],released=[];
  const client=createCampaignDuelClient({
    hold:()=>({revision,release:()=>released.push(1)}),
    send:x=>{sent.push(x);return true;},
    notify(){},
    surface:{open:()=>true,close(){closed.push(1);}},
  });
  client.receive(event('prepare'));
  await flush();
  client.receive(event('open',{ticket}));
  await flush();
  assert.equal(client.arenaEnded('finished'),false);
  assert.equal(client.active,true);
  assert.equal(client.arenaEnded('campaign_disconnect'),true);
  assert.equal(client.active,false);
  assert.deepEqual(closed,[1]);
  assert.deepEqual(released,[1]);
  assert.deepEqual(sent.at(-1),event('cancel'));
});

test('browser refusing to construct the arena socket fails without a stuck campaign',async()=>{
  const sent=[],closed=[],released=[];
  class RefusedSocket {
    constructor(){throw new DOMException('blocked browser policy','SecurityError');}
  }
  let client;
  let transport;
  client=createCampaignDuelClient({
    hold:()=>({revision,release:()=>released.push(1)}),
    send:x=>{sent.push(x);return true;},
    notify(){},
    surface:{
      open(admission){
        try {
          transport=connectCampaignArena({room:{code:'c'.repeat(16),secret:'d'.repeat(48)},admission,
            location:{href:'https://pokecoop.test/'},WebSocket:RefusedSocket,onState(){},onFrame(){},
            onEnd:event=>client.arenaEnded(event.reason)});
        } catch {
          // Surface's fallback keeps its feedback visible; it cannot release the
          // held campaign unless the client hears the terminal arena signal.
        }
        return true;
      },
      close(){closed.push(1);transport?.close();},
    },
  });
  client.receive(event('prepare'));
  await flush();
  client.receive(event('open',{ticket}));
  await flush();
  assert.equal(client.active,false);
  assert.deepEqual(closed,[1]);
  assert.deepEqual(released,[1]);
  assert.deepEqual(sent.at(-1),event('cancel'));
});

test('transport uses exact origin; room credentials never appear in the URL or renderer',()=>{
  class FakeSocket extends EventTarget {
    constructor(url){super();this.url=String(url);this.sent=[];this.readyState=1;FakeSocket.latest=this;}
    send(msg){this.sent.push(msg);}
    close(){this.dispatchEvent(new Event('close'));}
  }
  const received=[],room={code:'c'.repeat(16),secret:'d'.repeat(48)};
  const transport=connectCampaignArena({room,admission:{ticket},location:{href:'https://pokecoop.test/?x=y'},
    WebSocket:FakeSocket,onState:x=>received.push(x),onFrame:x=>received.push(x),onEnd:x=>received.push(x)});
  const ws=FakeSocket.latest;
  assert.equal(ws.url,'wss://pokecoop.test/api/duel');
  ws.dispatchEvent(new Event('open'));
  assert.deepEqual(JSON.parse(ws.sent[0]),{ticket,room:room.code,secret:room.secret});
  ws.dispatchEvent(new MessageEvent('message',{data:new ArrayBuffer(1)}));
  ws.dispatchEvent(new MessageEvent('message',{data:'bad input'}));
  ws.dispatchEvent(new MessageEvent('message',{data:'{"type":"state","seat":0,"running":true}'}));
  ws.dispatchEvent(new MessageEvent('message',{data:new ArrayBuffer(240*160*4)}));
  transport.sendMask(1);
  assert.equal(ws.sent.at(-1),'1');
  transport.sendMask(1024);
  assert.equal(ws.sent.length,2);
  ws.dispatchEvent(new MessageEvent('message',{data:'{"type":"ended","reason":"finished"}'}));
  ws.dispatchEvent(new Event('close'));
  assert.equal(received.length,3);
  assert.deepEqual(received[2],{reason:'finished'});
});
