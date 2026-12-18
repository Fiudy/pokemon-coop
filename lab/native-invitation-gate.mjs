import { isNativeRom } from '../native-profile.js';
import { canStartNativeInteraction } from '../native-interaction.mjs';

const deny = reason => ({ok:false,reason});
const nowValid = value => Number.isSafeInteger(value) && value >= 0;
const open = member => Boolean(member && typeof member.id==='string' && member.id &&
  isNativeRom(member.rom) && member.ws?.readyState===1);

export function isCurrentNativeDuelMember(room,member) {
  return open(member) && room?.get(member.id)===member;
}

export function isCurrentNativeDuelPair(room,from,to) {
  return isCurrentNativeDuelMember(room,from) && isCurrentNativeDuelMember(room,to) &&
    from!==to && from.id!==to.id && Boolean(from.code) && to.code===from.code && from.rom===to.rom;
}

// Native field messages distinguish the UI path. They are not remote
// attestation that the browser really executed GBA code. Authenticated room
// membership, a live invite, bilateral consent and save validation remain
// server responsibilities.
export function authorizeNativeDuelStart({room,from,to,message,now=Date.now(),campaignEnabled=false}) {
  if (!campaignEnabled) return deny('unavailable');
  if (message?.type!=='interaction_start' || message.mode!=='duel' ||
      message.source!=='native-field' || message.target!==to?.id) return deny('native_required');
  if (!isCurrentNativeDuelPair(room,from,to) || !canStartNativeInteraction(from,to,now)) return deny('invalid_pair');
  return {ok:true};
}

export function authorizeNativeDuelReply({room,invite,member,message,now=Date.now(),campaignEnabled=false}) {
  if (message?.type!=='interaction_reply' || message.source!=='native-field') return deny('native_required');
  if (!invite || invite.id!==message.id || invite.source!=='native-field' ||
      invite.mode!=='duel' || invite.status!=='pending') return deny('stale');
  const {action}=message;
  if (!['accept','decline','cancel'].includes(action)) return deny('invalid_action');
  const actor=action==='cancel'?invite.from:invite.to;
  if (actor!==member || !isCurrentNativeDuelMember(room,member)) return deny('not_authorized');
  if (!nowValid(now) || !nowValid(invite.expiresAt) || invite.expiresAt<=now) return deny('expired');
  if (action==='accept') {
    if (!campaignEnabled) return deny('unavailable');
    const {from,to}=invite;
    if (!isCurrentNativeDuelPair(room,from,to) || typeof to.state?.busy!=='boolean') return deny('invalid_pair');
    // The native confirmation cutscene is allowed to mark the receiver busy.
    // Current geography, facing, battles and live presence still must agree.
    const answering={...to,state:{...to.state,busy:false}};
    if (!canStartNativeInteraction(from,answering,now)) return deny('invalid_pair');
  }
  return {ok:true,action};
}

export const isAcknowledgedDuelRevision = value => (Number.isSafeInteger(value) && value>=1) ||
  (typeof value==='string' && /^"[0-9a-f]{64}"$/.test(value));

export function campaignDuelTickets(session) {
  const paths=Array.isArray(session)?session:session?.paths;
  if (!Array.isArray(paths) || paths.length!==2) return null;
  const tickets=Array.from(paths,path=>typeof path==='string'?/^\/duel#([0-9a-f]{48})$/.exec(path)?.[1]:undefined);
  return tickets.every(Boolean) && tickets[0]!==tickets[1] ? tickets : null;
}
