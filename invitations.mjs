import { randomUUID } from 'node:crypto';
import { isNativeRom, nativeRom } from './native-profile.js';
import { canStartNativeInteraction } from './native-interaction.mjs';
import {
  authorizeNativeDuelStart, authorizeNativeDuelReply, isCurrentNativeDuelMember, isCurrentNativeDuelPair,
  isAcknowledgedDuelRevision, campaignDuelTickets,
} from './lab/native-invitation-gate.mjs';

const modes = new Set(['trade', 'duel', 'npc-duo', 'room-pair']);
const ttl = 30000;
const campaignPrepareTtl = 25000;
const trainerName = 'Janice · Rota 3';

const isOnRoute3 = state => state?.mapGroup === 3 && state.mapNum === 21;

function isNearJanice(member, target, now, accepting = false) {
  const a = member.state;
  const b = target?.state;
  return isOnRoute3(a) && isOnRoute3(b) &&
    [member.last, target.last].every(last => last > 0 && last <= now && now - last <= 3500) &&
    Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 &&
    (a.elevation === b.elevation || a.elevation === 0 || b.elevation === 0) &&
    !a.inBattle && !b.inBattle && (accepting || !b.busy);
}

export function createInvitations(send, {
  reserveDuel, openTradeSession, validateNativeInteraction, prepareCampaignDuel, verifyCampaignPair, now=Date.now,
} = {}) {
  const campaignEnabled = typeof prepareCampaignDuel==='function';
  const byPlayer = new Map();
  const pairs = new Map();
  const handoffs = new Map();
  const key = member => member.code + ':' + member.id;
  const roster = member => JSON.stringify(member.party?.party || []);

  function publishTrade(invite) {
    for (const participant of [invite.from, invite.to]) {
      const partner = participant === invite.from ? invite.to : invite.from;
      send(participant.ws, {
        type: 'trade_state', id: invite.id, revision: invite.revision,
        team: participant.party?.party || [], own: invite.offers.get(participant.id) ?? null,
        partner: invite.offers.get(partner.id) ?? null, nickname: partner.name,
        confirmed: invite.confirmed.has(participant.id),
        partnerConfirmed: invite.confirmed.has(partner.id),
      });
    }
  }

  function publishNativeTrade(invite, status) {
    const state=invite.nativeTrade.snapshot();
    const participants=[invite.from,invite.to];
    for(let i=0;i<2;i++){
      const caller=participants[i], partner=participants[i^1];

      send(caller.ws,{
        type:'trade_state',id:invite.id,revision:state.version,status,
        team:invite.nativeTrade.team(caller.id), own:invite.nativeTrade.offerPreview(caller.id),
        partner:invite.nativeTrade.offerPreview(partner.id), nickname:partner.name,
        confirmed:state.confirmed[i],partnerConfirmed:state.confirmed[i^1],
      });
    }
  }

  const participants = invite => [invite.from,invite.to];
  const registry = invite => invite.status === 'paired' ? pairs : byPlayer;
  const tracked = invite => participants(invite).every(member=>registry(invite).get(key(member))===invite);
  function release(invite) {
    clearTimeout(invite.timer);
    const active = registry(invite);
    for (const member of participants(invite)) {
      if (active.get(key(member))===invite) active.delete(key(member));
    }
  }

  function cancelCampaign(invite,reason) {
    if (!tracked(invite)) return;
    const pending=invite.status==='pending';
    invite.status='cancelled';
    release(invite);
    for (const member of participants(invite)) {
      if (pending) send(member.ws,{type:'interaction_invite',id:invite.id,mode:invite.mode,status:reason,nativeCampaign:true});
      send(member.ws,{type:'campaign_duel_cancel',id:invite.id,reason});
    }
  }

  function beginCampaign(invite) {
    clearTimeout(invite.timer);
    invite.status='preparing';
    invite.ready=new Map();
    invite.expiresAt=now()+campaignPrepareTtl;
    invite.timer=setTimeout(()=>cancelCampaign(invite,'expired'),campaignPrepareTtl);
    invite.timer.unref();
    for (const member of participants(invite)) {
      send(member.ws,{type:'interaction_invite',id:invite.id,mode:invite.mode,status:'campaign_preparing',nativeCampaign:true});
      send(member.ws,{type:'campaign_duel_prepare',id:invite.id});
    }
  }

  function discardCampaignSession(session) {
    try { Promise.resolve(session?.cancel?.()).catch(()=>{}); }
    catch { /* A broken session is never sent to a client. */ }
  }

  function cancelHandoff(handoff, reason) {
    if (handoffs.get(handoff.invite.id)!==handoff) return;
    handoffs.delete(handoff.invite.id);
    clearTimeout(handoff.timer);
    discardCampaignSession(handoff.session);
    for (const member of participants(handoff.invite)) {
      send(member.ws,{type:'campaign_duel_cancel',id:handoff.invite.id,reason});
    }
  }

  async function launchCampaign(room,invite) {
    const isCurrent=()=>invite.status==='launching' && tracked(invite) &&
      invite.expiresAt>now() && isCurrentNativeDuelPair(room,invite.from,invite.to);
    let session;
    try {
      const players=participants(invite).map(member=>Object.freeze({
        playerId:member.id,room:member.code,rom:member.rom,saveRevision:invite.ready.get(member),
      }));
      session=await prepareCampaignDuel({room:invite.from.code,players:Object.freeze(players),isCurrent});
      const tickets=campaignDuelTickets(session);
      if (!isCurrent() || !tickets) {
        discardCampaignSession(session);
        cancelCampaign(invite,invite.expiresAt<=now()?'expired':!isCurrent()?'disconnected':'unavailable');
        return;
      }
      invite.status='opened';
      release(invite);
      // A browser may refuse the lens or fail to open its WebSocket after
      // ticket delivery. Let either original participant cancel the handoff.
      const handoff = {invite,session};
      handoff.timer = setTimeout(()=>handoffs.delete(invite.id),15000);
      handoff.timer.unref();
      handoffs.set(invite.id,handoff);
      participants(invite).forEach((member,seat)=>send(member.ws,{
        type:'campaign_duel_open',id:invite.id,ticket:tickets[seat],
      }));
    } catch (error) {
      discardCampaignSession(session);
      const reason = ['DUEL_SAVE_CHANGED','DUEL_SAVE_BUSY'].includes(error?.code) ? 'save_changed'
        : error?.code === 'DUEL_SAVE_INVALID' ? 'invalid_team' : 'unavailable';
      cancelCampaign(invite,reason);
    }
  }

  function finish(invite, status, seats) {
    if (invite.nativeCampaign) return cancelCampaign(invite,status);
    release(invite);
    if (invite.status === 'paired') {
      for (const member of participants(invite)) {
        send(member.ws, { type: 'campaign_pair', id: invite.id, status,
          ...(invite.nativePair || status === 'left_in_game' ? { nativePair: true } : {}) });
      }
      return;
    }
    for (const member of [invite.from, invite.to]) {
      send(member.ws, { type: 'interaction_invite', id: invite.id, mode: invite.mode, trainer: invite.trainer, status,
        ...(invite.nativePair ? { nativePair: true } : {}),
        ...(seats ? {duelUrl:seats[member===invite.from ? 0 : 1]} : {}) });
    }
  }

  async function verifyPair(invite) {
    const players = participants(invite);
    const submissions = players.map(player => invite.revisions.get(player));
    const revisions = players.map((player, seat) => ({ id: player.id, revision: submissions[seat].revision }));
    invite.checking = true;
    invite.revisions.clear();
    players.forEach((player, seat) => {
      if (!submissions[seat].native) send(player.ws, { type: 'campaign_pair_check', id: invite.id, status: 'checking' });
    });
    let results;
    try {
      results = await verifyCampaignPair(invite.from.code, revisions);
    } catch {
      results = ['unavailable', 'unavailable'];
    }
    invite.checking = false;
    if (!tracked(invite)) return;
    players.forEach((player, seat) => {
      const status = results[seat] === 'verified' && results[seat ^ 1] !== 'verified'
        ? 'partner_unavailable' : results[seat];
      send(player.ws, { type: 'campaign_pair_check', id: invite.id, status,
        ...(submissions[seat].native ? { native: true } : {}) });
    });
  }

  return {
    mapChanged(member) {
      const invite = pairs.get(key(member));
      if (invite?.status === 'paired' && invite.trainer && !isOnRoute3(member.state)) finish(invite, 'left_route');
    },
    partyChanged(member) {
      const invite = byPlayer.get(key(member));
      if (!invite?.offers || invite.rosters.get(member.id) === roster(member)) return;
      invite.rosters.set(member.id, roster(member));
      if(invite.nativeTrade){
        if(invite.nativeTrade.snapshot().phase==='open'){
          invite.nativeTrade.cancel({playerId:member.id});
          finish(invite,'trade_changed');
        }
        return;
      }
      invite.offers.delete(member.id);
      invite.confirmed.clear();
      invite.revision++;
      publishTrade(invite);
    },
    handle(room, member, data) {
      if (data?.type === 'campaign_pair_check') {
        const invite = pairs.get(key(member));
        const native = data.source === 'native-field';
        if (!verifyCampaignPair || invite?.status !== 'paired' || invite.id !== data.id ||
            invite.checking || room.get(member.id) !== member ||
            typeof data.revision !== 'string' || !isAcknowledgedDuelRevision(data.revision)) {
          if (native) send(member.ws, { type: 'interaction_error', nativePair: true });
          return true;
        }
        const partner = invite.from === member ? invite.to : invite.from;
        if (native && partner.id !== data.target) {
          send(member.ws, { type: 'interaction_error', nativePair: true });
          return true;
        }
        invite.revisions.set(member, { revision: data.revision, native });
        if (invite.revisions.size === 2) void verifyPair(invite);
        else send(member.ws, { type: 'campaign_pair_check', id: invite.id, status: 'waiting', ...(native ? { native: true } : {}) });
        return true;
      }
      if (data?.type === 'campaign_pair_leave') {
        const invite = pairs.get(key(member));
        const native = data.source === 'native-field';
        if (invite?.status === 'paired' && invite.id === data.id && room.get(member.id) === member) {
          const partner = invite.from === member ? invite.to : invite.from;
          if (!native || partner.id === data.target) {
            finish(invite, native ? 'left_in_game' : 'cancelled');
            return true;
          }
        }
        if (native) send(member.ws, { type: 'interaction_error', nativePair: true });
        return true;
      }
      if (['campaign_duel_ready','campaign_duel_cancel'].includes(data?.type)) {
        const handoff=handoffs.get(data.id);
        if (data.type==='campaign_duel_cancel' && handoff &&
            participants(handoff.invite).includes(member) && isCurrentNativeDuelMember(room,member)) {
          cancelHandoff(handoff,'cancelled');
          return true;
        }
        const invite=byPlayer.get(key(member));
        if (!invite?.nativeCampaign || invite.id!==data.id ||
            !['preparing','launching'].includes(invite.status) ||
            !participants(invite).includes(member) || !isCurrentNativeDuelMember(room,member)) return true;
        if (invite.expiresAt<=now()) {
          cancelCampaign(invite,'expired');
          return true;
        }
        if (data.type==='campaign_duel_cancel') {
          cancelCampaign(invite,'cancelled');
          return true;
        }
        if (!isCurrentNativeDuelPair(room,invite.from,invite.to)) {
          cancelCampaign(invite,'disconnected');
          return true;
        }
        if (!isAcknowledgedDuelRevision(data.revision)) {
          cancelCampaign(invite,'invalid_revision');
          return true;
        }
        if (invite.ready.has(member)) {
          if (invite.ready.get(member)!==data.revision) cancelCampaign(invite,'save_changed');
          return true;
        }
        invite.ready.set(member,data.revision);
        if (invite.ready.size===2) {
          invite.status='launching';
          void launchCampaign(room,invite);
        }
        return true;
      }
      if (['trade_offer', 'trade_confirm', 'trade_cancel'].includes(data?.type)) {
        const invite = byPlayer.get(key(member));
        if (!invite?.offers || invite.id !== data.id) return true;
        if(invite.nativeTrade){
          const session=invite.nativeTrade;
          if(data.type==='trade_cancel'){
            if(session.cancel({playerId:member.id}).status==='cancelled')finish(invite,'cancelled');
            return true;
          }
          const state=session.snapshot();
          if(data.revision!==state.version){
            publishNativeTrade(invite,'stale');
            return true;
          }
          const outcome=data.type==='trade_offer'
            ? session.offer({playerId:member.id,version:state.version,slot:data.slot})
            : session.confirm({playerId:member.id,proposal:state.proposal});
          if(outcome.status==='queued')finish(invite,'trade_queued');
          else if(outcome.status==='expired')finish(invite,'expired');
          else publishNativeTrade(invite,outcome.status);
          return true;
        }
        if (data.type === 'trade_cancel') {
          finish(invite, 'cancelled');
          return true;
        }
        if (data.revision !== invite.revision) {
          publishTrade(invite);
          return true;
        }
        if (data.type === 'trade_offer') {
          const mon = Number.isInteger(data.slot) && member.party?.party[data.slot];
          if (!mon || !mon.species) return true;
          if (invite.offers.get(member.id)?.slot === data.slot) return true;
          invite.offers.set(member.id, { slot: data.slot, ...mon });
          invite.confirmed.clear();
          invite.revision++;
        } else if (invite.offers.size === 2) {
          invite.confirmed.add(member.id);
          if (invite.confirmed.size === 2) {
            finish(invite, 'trade_agreed');
            return true;
          }
        }
        publishTrade(invite);
        return true;
      }
      if (data?.type === 'interaction_start') {
        const target = room.get(data.target);
        const nativeCampaign=campaignEnabled && data.mode==='duel';
        if (data.mode==='duel' && data.source==='native-field' && !campaignEnabled) {
          send(member.ws,{type:'interaction_error',nativeCampaign:true,message:'O amistoso no jogo ainda não está habilitado nesta sala.'});
          return true;
        }
        if(nativeCampaign){
          const permission=authorizeNativeDuelStart({room,from:member,to:target,message:data,now:now(),campaignEnabled});
          if(!permission.ok){
            send(member.ws,{type:'interaction_error',nativeCampaign:true,message:'Fique de frente para o outro jogador no jogo e aperte A.'});
            return true;
          }
        } else if(validateNativeInteraction && ['trade','duel'].includes(data.mode)){
          if(data.source!=='native-field'||!validateNativeInteraction(member,target)){
            send(member.ws,{type:'interaction_error',message:'Fique de frente para o outro jogador no jogo e aperte A.'});
            return true;
          }
          if(data.mode==='duel'){
            // The existing reserveDuel launches the training page. It is not
            // a same-game native handoff and must not qualify here.
            send(member.ws,{type:'interaction_error',message:'O duelo nesta sala ainda não está disponível no jogo.'});
            return true;
          }
        }
        const trainer = data.trainer === 'route3-janice' ? trainerName : undefined;
        const formsPair = data.mode === 'room-pair' || Boolean(trainer);
        const nativePair = data.mode === 'room-pair' && data.source === 'native-field';
        if (data.trainer !== undefined && (!trainer || data.mode !== 'npc-duo' ||
            data.source !== 'native-field' || !isNativeRom(member.rom) || !isNearJanice(member, target, now()))) {
          send(member.ws, { type: 'interaction_error', message: 'O parceiro precisa estar livre e próximo na Rota 3.' });
          return true;
        }
        if (!modes.has(data.mode) || (data.mode === 'room-pair' && !isNativeRom(member.rom)) ||
            !target || target === member || target.rom !== member.rom ||
            target.ws.readyState !== 1 || byPlayer.has(key(member)) || byPlayer.has(key(target)) ||
            (nativePair && !canStartNativeInteraction(member, target, now())) ||
            (formsPair && (pairs.has(key(member)) || pairs.has(key(target))))) {
          send(member.ws, data.mode === 'room-pair' && !nativePair
            ? { type: 'room_pair_error', message: 'Jogador indisponível para formar dupla.' }
            : { type: 'interaction_error', ...(nativePair ? { nativePair: true } : {}), message: 'Jogador indisponível para este convite.' });
          return true;
        }
        const invite = { id: randomUUID(), from: member, to: target, mode: data.mode, trainer,
          nativeCampaign,nativePair,source:data.source,status:'pending',expiresAt:now()+ttl };
        invite.timer = setTimeout(() => finish(invite, 'expired'), ttl);
        invite.timer.unref();
        for (const participant of [member, target]) {
          byPlayer.set(key(participant), invite);
          const incoming = participant === target;
          send(participant.ws, {
            type: 'interaction_invite', id: invite.id, mode: invite.mode,
            status: 'pending', incoming, nickname: incoming ? member.name : target.name, trainer,
            ...(nativeCampaign ? {nativeCampaign:true} : {}),
            ...(nativePair ? { nativePair: true } : {}),
          });
        }
        return true;
      }

      if (data?.type !== 'interaction_reply') return false;
      const invite = byPlayer.get(key(member));
      if (!invite || invite.id !== data.id || invite.offers || invite.status === 'paired') return true;
      if (invite.nativePair && data.source !== 'native-field') return true;
      if (invite.nativeCampaign) {
        const permission=authorizeNativeDuelReply({room,invite,member,message:data,now:now(),campaignEnabled});
        if (permission.ok) {
          if (permission.action==='accept') beginCampaign(invite);
          else cancelCampaign(invite,permission.action==='decline'?'declined':'cancelled');
        } else if (['unavailable','invalid_pair','expired'].includes(permission.reason)) {
          cancelCampaign(invite,permission.reason);
        }
        return true;
      }
      if (member === invite.from && data.action === 'cancel') finish(invite, 'cancelled');
      if (member === invite.to && data.action === 'decline') finish(invite, 'declined');
      if (member === invite.to && data.action === 'accept') {
        if (invite.mode === 'duel' && reserveDuel && invite.from.rom === nativeRom) {
          const seats=reserveDuel();
          finish(invite,seats ? 'duel_ready' : 'duel_busy',seats);
        } else if (invite.mode === 'duel') finish(invite, 'duel_unavailable');
        else if (invite.mode === 'room-pair' || (invite.mode === 'npc-duo' && invite.trainer)) {
          if (invite.trainer && data.source !== 'native-field') return true;
          if (invite.expiresAt <= now()) finish(invite, 'expired');
          else if (!participants(invite).every(player => room.get(player.id) === player && player.ws.readyState === 1) ||
              (invite.trainer && !isNearJanice(invite.from, invite.to, now(), true)) ||
              (invite.nativePair && (!invite.to.state || !canStartNativeInteraction(invite.from,
                { ...invite.to, state: { ...invite.to.state, busy: false } }, now())))) finish(invite, 'unavailable');
          else {
            release(invite);
            invite.status = 'paired';
            invite.revisions = new Map();
            for (const participant of participants(invite)) {
              pairs.set(key(participant), invite);
              const partner = participant === invite.from ? invite.to : invite.from;
              send(participant.ws, { type: 'interaction_invite', id: invite.id, mode: invite.mode, status: 'accepted',
                ...(invite.nativePair ? { nativePair: true } : {}) });
              send(participant.ws, { type: 'campaign_pair', id: invite.id, status: 'paired', nickname: partner.name });
            }
          }
        } else if (invite.mode !== 'trade') finish(invite, 'accepted');
        else {
          clearTimeout(invite.timer);
          if(openTradeSession && invite.from.rom===nativeRom){
            try{
              invite.nativeTrade=openTradeSession({id:invite.id,room:member.code,rom:member.rom,players:[invite.from.id,invite.to.id]});
              if(!invite.nativeTrade)throw Error('Trade session unavailable');
            }catch{
              finish(invite,'trade_unavailable');
              return true;
            }
          }
          invite.offers = new Map();
          invite.confirmed = new Set();
          invite.revision = 0;
          invite.rosters = new Map([invite.from, invite.to].map(player => [player.id, roster(player)]));
          invite.timer = setTimeout(() => finish(invite, 'expired'), 120000);
          invite.timer.unref();
          for (const player of [invite.from, invite.to]) {
            send(player.ws, { type: 'interaction_invite', id: invite.id, mode: 'trade', status: 'trade_open' });
          }
          if(invite.nativeTrade)publishNativeTrade(invite,'open');
          else publishTrade(invite);
        }
      }
      return true;
    },
    disconnect(member) {
      for (const handoff of handoffs.values()) {
        if (participants(handoff.invite).includes(member)) cancelHandoff(handoff,'disconnected');
      }
      const invite = byPlayer.get(key(member));
      if (invite && [invite.from, invite.to].includes(member)) finish(invite, 'disconnected');
      const pair = pairs.get(key(member));
      if (pair && participants(pair).includes(member)) finish(pair, 'disconnected');
    },
  };
}
