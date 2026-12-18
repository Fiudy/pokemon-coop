import { createTradeConsent } from './trade-consent.mjs';

// A detached, per-invitation bridge. The room must supply server-authenticated
// player IDs and safe save lookup. Only projected status crosses to the client.
export function createRoomTradeSession({ jobs, describeParty = () => [], resolveSelection, ...context }) {
  if (typeof jobs?.enqueue !== 'function') throw TypeError('Trade queue required');
  if(typeof resolveSelection!=='function')throw TypeError('Authoritative party lookup required');
  const previews=new Map();
  const consent=createTradeConsent({...context,resolveSelection(playerId,slot){
    const resolved=resolveSelection(playerId,slot);
    const {species,level}=resolved?.preview ?? {};
    if(!Number.isInteger(species)||species<=0||!Number.isInteger(level)||level<1||level>100)return null;
    previews.set(playerId,{species,level,slot});
    return resolved;
  }});
  let queued=false;
  function project(result) {
    if (!result.state) return {status:result.status};
    const state=publicState(result.state);
    return {status:result.status,state};
  }
  function publicState(state) {
    return {...state,phase:state.phase==='granted' ? queued ? 'queued' : 'authorizing' : state.phase};
  }
  return Object.freeze({
    snapshot() {return publicState(consent.snapshot());},
    offerPreview(playerId) {
      const index=context.players.indexOf(playerId);
      if(index<0)return null;
      const slot=consent.snapshot().slots[index];
      const preview=previews.get(playerId);
      return slot!==null && preview?.slot===slot ? {...preview} : null;
    },
    team(playerId) {
      if(!context.players.includes(playerId))return [];
      const roster=describeParty(playerId);
      if(!Array.isArray(roster))return [];
      return roster.slice(0,6).map(mon=>Number.isInteger(mon?.species) && mon.species>0
        ? {species:mon.species,level:Number.isInteger(mon.level)?mon.level:0}
        : {species:0,level:0});
    },
    offer(input) {return project(consent.offer(input));},
    cancel(input) {return project(consent.cancel(input));},
    confirm(input) {
      const decision=consent.confirm(input);
      if (!['granted','already_granted'].includes(decision.status)) return project(decision);
      if (!queued) {
        let result;
        try { result=jobs.enqueue(consent.granted()); }
        catch { return project({...decision,status:'queue_unavailable'}); }
        if (result?.status==='conflict') return project({...decision,status:'queue_conflict'});
        if (!['enqueued','replayed'].includes(result?.status)) return project({...decision,status:'queue_unavailable'});
        queued=true;
      }
      return project({...decision,status:'queued'});
    },
  });
}
