import { buildCampaignTradeDelta } from './trade-campaign-delta.mjs';

// Internal boundary only. The trusted worker must bind this report and these
// post-trade exports to its own pinned engine, the authenticated seats and a
// single frozen invitation. A wire payload is never evidence of a native YES.
export function settleObservedCampaignTrade(store,{grant,before,outputs,observation,scratchBefore}={}){
  const changes=grant?.changes;
  if(!Array.isArray(changes)||changes.length!==2||!changes[0]?.playerId||
      !changes[1]?.playerId||changes[0].playerId===changes[1].playerId||
      !/^[0-9a-f]{64}$/.test(grant.proposal??'')||
      observation?.phase!=='approved'||!Array.isArray(observation.approvals)||observation.approvals.length!==2||
      observation.approvals[0]!==true||observation.approvals[1]!==true||
      !Array.isArray(observation.slots)||observation.slots.length!==2||
      observation.slots[0]!==changes[0].slot||observation.slots[1]!==changes[1].slot){
    throw Error('Expected dual native approval for the exact authorized slots');
  }
  const candidates=buildCampaignTradeDelta({grant,before,outputs,scratchBefore});
  // Compare the full approved originals under the same SQLite writer lock as
  // both save replacements and the receipt; revisions alone don't verify a
  // scratch snapshot is the exact authoritative save image.
  return store.commit({id:grant.id,proposal:grant.proposal,changes:changes.map((selection,seat)=>({
    key:selection.saveKey,expected:selection.saveRevision,expectedBytes:before[seat].bytes,bytes:candidates[seat],
  }))});
}
