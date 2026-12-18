import { nativeRom } from '../native-profile.js';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { fingerprintPartyRecord, previewTradeRecord } from './trade-native-settlement.mjs';
import { createRoomTradeSession } from './trade-room-session.mjs';
import { createTradeStatus } from './trade-status.mjs';
import { executeNextTrade } from './trade-executor.mjs';

// Staging composition only: use a temporary room/store and a synthetic native runner.
// It is never mounted by server.mjs or bundled into the default container.
export function createIsolatedTradePilot({jobs,store,keyFor,runNative,now=Date.now}) {
  if(typeof keyFor!=='function' || typeof runNative!=='function')throw TypeError('Trade pilot requires a trusted save lookup and native worker');
  return Object.freeze({
    openTradeSession(context){
      if(context.rom!==nativeRom)return null;
      const record=playerId=>{
        if(!context.players.includes(playerId))return null;
        const key=keyFor({room:context.room,playerId,rom:context.rom});
        try{
          const [entry]=store.read([key]);
          return entry && {entry,party:readCampaignPartySnapshot(entry.bytes).party};
        }catch{ return null; }
      };
      return createRoomTradeSession({...context, jobs,now,expiresAt:now()+120000,
        describeParty(playerId){
          const current=record(playerId);
          return current ? current.party.map(previewTradeRecord) : [];
        },
        resolveSelection(playerId,slot){
          const current=record(playerId);
          const mon=current?.party[slot];
          if(!mon || mon[0x13]&4 || mon[85]!==0xff)return null;
          return {saveKey:current.entry.key,saveRevision:current.entry.revision,
            fingerprint:fingerprintPartyRecord(mon),preview:previewTradeRecord(mon)};
        },
      });
    },
    getTradeStatus:createTradeStatus({getRecord:id=>jobs.get(id)}),
    executeNext:()=>executeNextTrade({jobs,store,runNative,now,leaseMs:180000}),
  });
}
