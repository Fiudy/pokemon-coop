
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeNativeUx, inviteFeedbackCode, UX_V1_MAGIC} from '../native-ux.js';
const init=(length=288)=>new DataView(new ArrayBuffer(length));
const read=(view,i,n)=>String.fromCharCode(...new Uint8Array(view.buffer,view.byteOffset+i,n)).replace(/\0.*$/,'');
test('never writes the old mailbox or a mismatched preview mailbox',()=>{
 const old=init(164);assert.equal(writeNativeUx(old,['name'],null,null),false);
 const preview=init();preview.setUint8(180,0xaa);
 assert.equal(writeNativeUx(preview,['name'],{nickname:'incoming'},{sequence:1,code:2}),false);
 assert.equal(preview.getUint8(180),0xaa);
});
test('keeps base and magic bytes unchanged and writes only bounded ASCII fields',()=>{
 const v=init();v.setUint8(163,7);v.setUint32(164,UX_V1_MAGIC,true);
 const names=['  João–@_01 🐉 ',...Array(7).fill('ThirteenCharsHere'),'ignored'];
 assert.equal(writeNativeUx(v,names,{nickname:'Âna🔥 Bia'},{sequence:255,code:6}),true);
 assert.equal(v.getUint8(163),7);assert.equal(v.getUint32(164,true),UX_V1_MAGIC);
 assert.equal(read(v,168,13),'Joao_01');
 assert.equal(read(v,168+13*7,13),'ThirteenChar');
 assert.equal(read(v,272,13),'Ana Bia');
 assert.equal(v.getUint8(285),255);assert.equal(v.getUint8(286),6);
 assert.equal(v.getUint8(287),0);
 writeNativeUx(v,[],null,null);
 assert.equal(read(v,168,13),'');assert.equal(read(v,272,13),'');assert.equal(v.getUint8(286),0);
});
test('only server-derived or recognized interaction statuses become feedback',()=>{
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'pending',incoming:false}),1);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'pending',incoming:true}),0);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'declined'}),2);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'expired'}),3);
 assert.equal(inviteFeedbackCode({type:'interaction_error',message:'not reflected'}),4);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'disconnected'}),5);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',status:'campaign_preparing'}),6);
 assert.equal(inviteFeedbackCode({type:'party_update',status:'pending'}),0);
});

test('a campaign duel sender gets nonblocking field feedback; recipients and terminal ROM feedback are unchanged',()=>{
 const sender={type:'interaction_invite',mode:'duel',nativeCampaign:true,status:'pending',incoming:false};
 assert.equal(inviteFeedbackCode(sender),0);
 assert.equal(inviteFeedbackCode({...sender,incoming:true}),0);
 assert.equal(inviteFeedbackCode({...sender,nativeCampaign:false}),1);
 assert.equal(inviteFeedbackCode({...sender,mode:'npc-duo'}),1);
 assert.equal(inviteFeedbackCode({...sender,status:'declined'}),2);
 assert.equal(inviteFeedbackCode({...sender,status:'expired'}),3);
 assert.equal(inviteFeedbackCode({...sender,status:'campaign_preparing'}),6);
 assert.equal(inviteFeedbackCode({type:'interaction_invite',mode:'room-pair',nativePair:true,status:'accepted'}),7);
});
