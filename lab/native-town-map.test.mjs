import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as nativeUx from '../native-ux.js';

const {writeNativeTownMap, writeNativeUx}=nativeUx;
const townBytes=316, townMagic=0x3150414d;
function mailbox({bytes=townBytes,hasMap=true}={}){
  const view=new DataView(new ArrayBuffer(bytes));
  new Uint8Array(view.buffer).fill(0x2a);
  view.setUint32(164,nativeUx.UX_V1_MAGIC,true);
  if(hasMap && bytes===townBytes)view.setUint32(288,townMagic,true);
  return view;
}
const peer=regionSection=>({regionSection,inBattle:false});

test('regional map writes only coarse, deduplicated Kanto sections in the opted-in mailbox',()=>{
  const view=mailbox();
  const initial=new Uint8Array(view.buffer).slice(0,292);
  assert.equal(writeNativeTownMap(view,[peer(0x58),peer(0x8e),peer(0x58),
    peer(0x57),peer(0x8f),peer('88'),{...peer(0x60),inBattle:true}]),true);
  assert.deepEqual(new Uint8Array(view.buffer).subarray(0,292),initial);
  assert.deepEqual(Array.from(new Uint8Array(view.buffer).subarray(292,300)),[0x58,0x8e,255,255,255,255,255,255]);
  writeNativeTownMap(view,[]);
  assert.deepEqual(Array.from(new Uint8Array(view.buffer).subarray(292,300)),Array(8).fill(255));
});

test('town-map addon leaves older mailbox sizes and missing magic unchanged; 316 bytes keeps native UX',()=>{
  for (const view of [mailbox({bytes:288}),mailbox({hasMap:false})]){
    const before=new Uint8Array(view.buffer).slice();
    assert.equal(writeNativeTownMap(view,[peer(0x58)]),false);
    assert.deepEqual(new Uint8Array(view.buffer),before);
  }
  const view=mailbox();
  writeNativeTownMap(view,[peer(0x58)]);
  const tail=new Uint8Array(view.buffer).slice(288);
  assert.equal(writeNativeUx(view,['Nico'],null,null),true);
  assert.equal(view.getUint8(168),78);
  assert.deepEqual(new Uint8Array(view.buffer).subarray(288),tail);
});
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('native map screen refreshes the coarse tail without rewriting field peers or story',()=>{
  const source=readFileSync(new URL('../map.js',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/^export /gm,'');
  const create=vm.runInNewContext(source+'\ncreateMailbox',{
    ...nativeUx,DataView,Uint8Array,Uint32Array,
  });
  const heap=new Uint8Array(0x90000),view=new DataView(heap.buffer),addr=0x78000;
  view.setUint32(addr,0x434f4f50,true);
  view.setUint32(addr+12,1,true);
  view.setUint32(addr+16,0x4557524d,true);
  view.setUint32(addr+164,nativeUx.UX_V1_MAGIC,true);
  view.setUint32(addr+288,townMagic,true);
  const mailbox=create({Module:{HEAPU8:heap}},{symbols:{mailbox:0x02031dfc},mailboxBytes:316});
  const peers=new Map([
    ['aaaa',{...peer(0x58),playerId:'aaaa',mapGroup:3,mapNum:0,x:8,y:10,
      elevation:3,facing:1,movementState:'idle',gender:0,nickname:'Same map'}],
    ['bbbb',{...peer(0x5d),playerId:'bbbb',mapGroup:3,mapNum:5,x:12,y:22,
      elevation:3,facing:1,movementState:'idle',gender:0,nickname:'Other city'}],
  ]);
  const local={active:true,mapGroup:3,mapNum:0};
  mailbox.observe(local);
  view.setUint32(addr+12,2,true);
  mailbox.selectLiveAddress();
  mailbox.update(local,peers,{taken:1,flags:2,version:3,mine:4});
  assert.equal(view.getUint8(addr+20),1);
  assert.equal(view.getUint8(addr+36),0);
  assert.equal(view.getUint8(addr+292),0x58);
  assert.equal(view.getUint8(addr+293),0x5d);
  const fieldBytes=heap.slice(addr+20,addr+292),firstVersion=view.getUint32(addr+4,true);
  peers.delete('aaaa');
  mailbox.updateTownMap(peers);
  assert.deepEqual(heap.subarray(addr+20,addr+292),fieldBytes);
  assert.equal(view.getUint8(addr+292),0x5d);
  assert.equal(view.getUint8(addr+293),255);
  assert.notEqual(view.getUint32(addr+4,true),firstVersion);
  mailbox.updateTownMap(new Map());
  assert.deepEqual(Array.from(heap.subarray(addr+292,addr+300)),Array(8).fill(255));
});
test('same town distinguishes nearby from distant, different interior or different floor',()=>{
  const view=mailbox();
  const here={regionSection:0x59,mapGroup:3,mapNum:1,elevation:3,x:11,y:10};
  const check=(peers,want)=>{
    assert.equal(writeNativeTownMap(view,peers,here),true);
    assert.equal(view.getUint8(300),want);
    assert.deepEqual(Array.from(new Uint8Array(view.buffer).subarray(301,304)),[42,42,42]);
  };
  check([{...here,x:17}],1);
  check([{...here,x:18}],2);
  check([{...here,mapGroup:5,mapNum:5,x:11,y:10}],2);
  check([{...here,elevation:4}],2);
  check([{...here,x:16},{...here,x:30}],3);
  check([{...here,regionSection:0x5a},{...here,inBattle:true}],0);
  check([],0);
});
test('coarse markers carry each trainer appearance without guessing or replacing the fixed ABI',()=>{
  const view=mailbox();
  const here={regionSection:0x59,mapGroup:3,mapNum:1,elevation:3,x:11,y:10};
  writeNativeTownMap(view,[{...here,x:12,gender:1},{...here,x:30,gender:0},
    {...peer(0x5b),gender:1},{...peer(0x5e),gender:4}],here);
  assert.equal(view.getUint8(300),3);
  assert.equal(view.getUint8(312),1);
  assert.equal(view.getUint8(313),0);
  assert.deepEqual(Array.from(new Uint8Array(view.buffer).subarray(304,308)),[1,1,255,255]);
  assert.equal(view.getUint8(314),42);
  assert.equal(view.getUint8(315),42);
  writeNativeTownMap(view,[],here);
  assert.equal(view.getUint8(300),0);
  assert.deepEqual(Array.from(new Uint8Array(view.buffer).subarray(304,314)),Array(10).fill(255));
});
