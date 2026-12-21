
export const UX_V1_MAGIC=0x31585550;
export const UX_V1_BYTES=288;
export const TOWN_MAP_MAGIC=0x3150414d;
export const TOWN_MAP_BYTES=316;
export const isKantoMapSection=section=>Number.isInteger(section)&&section>=0x58&&section<=0x8e;

export function hasNativeTownMap(view) {
  return view instanceof DataView && view.byteLength===TOWN_MAP_BYTES &&
    view.getUint32(288,true)===TOWN_MAP_MAGIC;
}

export function writeNativeTownMap(view,peers,local) {
  if(!hasNativeTownMap(view))return false;
  const sections=new Map();
  let nearbyOrFar=0, nearGender=0xff, farGender=0xff;
  const localSection=local?.regionSection;
  const localInCity=isKantoMapSection(localSection)&&localSection<=0x62;
  for(const peer of peers) {
    if(peer.inBattle || !isKantoMapSection(peer.regionSection))continue;
    const gender=peer.gender===0||peer.gender===1 ? peer.gender : 0xff;
    if (sections.has(peer.regionSection)) {
      if (sections.get(peer.regionSection)===0xff)sections.set(peer.regionSection,gender);
    } else if (sections.size<8)sections.set(peer.regionSection,gender);
    if(!localInCity || peer.regionSection!==localSection)continue;
    const sameArea=peer.mapGroup===local.mapGroup && peer.mapNum===local.mapNum &&
      (peer.elevation===local.elevation || peer.elevation===0 || local.elevation===0);
    const distance=Math.abs(peer.x-local.x)+Math.abs(peer.y-local.y);
    if (sameArea&&distance<=6) {
      nearbyOrFar|=1;
      if(nearGender===0xff)nearGender=gender;
    } else {
      nearbyOrFar|=2;
      if(farGender===0xff)farGender=gender;
    }
  }
  const markers=[...sections];
  if(nearbyOrFar && !sections.has(localSection))markers.unshift([localSection, nearGender!==0xff ? nearGender : farGender]);
  for(let i=0;i<8;i++) {
    view.setUint8(292+i,markers[i]?.[0]??0xff);
    view.setUint8(304+i,markers[i]?.[1]??0xff);
  }
  view.setUint8(300,nearbyOrFar);
  view.setUint8(312,nearGender);
  view.setUint8(313,farGender);
  return true;
}

function writeName(view,offset,value) {
  const ascii=typeof value==='string'
    ? value.slice(0,64).normalize('NFKD').replace(/[^A-Za-z0-9 _-]/g,'').trim().slice(0,12)
    : '';
  for(let i=0;i<13;i++)view.setUint8(offset+i,i<ascii.length?ascii.charCodeAt(i):0);
}

export function writeNativeUx(view,names,incoming,feedback) {
  if(!(view instanceof DataView) || (view.byteLength!==UX_V1_BYTES && !hasNativeTownMap(view)) ||
      view.getUint32(164,true)!==UX_V1_MAGIC)return false;
  for(let i=0;i<8;i++)writeName(view,168+13*i,names[i]);
  writeName(view,272,incoming?.nickname);
  const valid=Number.isInteger(feedback?.sequence)&&feedback.sequence>=1&&feedback.sequence<=255&&
    Number.isInteger(feedback?.code)&&feedback.code>=1&&feedback.code<=14;
  view.setUint8(285,valid?feedback.sequence:0);
  view.setUint8(286,valid?feedback.code:0);
  return true;
}

export function inviteFeedbackCode(event) {
  if(event.type==='interaction_error')return 4;
  if(event.type!=='interaction_invite')return 0;
  if(event.nativePair && event.status==='accepted')return 7;
  if(event.status==='pending'){
    // The campaign duel can pause at any time after the other player accepts.
    // A ROM MSGBOX_DEFAULT would freeze the sent acknowledgment and block
    // movement after return. Let the nonblocking game-screen notice handle it.
    if(event.nativeCampaign===true&&event.mode==='duel')return 0;
    return event.incoming===false?1:0;
  }
  if(event.status==='declined')return 2;
  if(event.status==='expired')return 3;
  if(['unavailable','invalid_pair','duel_unavailable','duel_busy','trade_unavailable'].includes(event.status))return 4;
  if(['cancelled','disconnected'].includes(event.status))return 5;
  if(['campaign_preparing','accepted'].includes(event.status))return 6;
  return 0;
}
