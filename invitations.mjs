import { randomUUID } from 'node:crypto';
import { nativeRom } from './native-profile.js';

const modes = new Set(['trade', 'duel', 'npc-duo']);
const ttl = 30000;
const trainerName = 'Janice · Rota 3';

function isNearJanice(member, target) {
  const a = member.state;
  const b = target?.state;
  return a?.mapGroup === 3 && a.mapNum === 21 && b?.mapGroup === 3 && b.mapNum === 21 &&
    Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 &&
    !a.inBattle && !b.inBattle && !b.busy;
}

export function createInvitations(send, {reserveDuel, openTradeSession, validateNativeInteraction} = {}) {
  const byPlayer = new Map();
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

  function finish(invite, status, seats) {
    clearTimeout(invite.timer);
    for (const member of [invite.from, invite.to]) {
      byPlayer.delete(key(member));
      send(member.ws, { type: 'interaction_invite', id: invite.id, mode: invite.mode, trainer: invite.trainer, status,
        ...(seats ? {duelUrl:seats[member===invite.from ? 0 : 1]} : {}) });
    }
  }

  return {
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
        if(validateNativeInteraction && ['trade','duel'].includes(data.mode)){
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
        if (data.trainer !== undefined && (!trainer || data.mode !== 'npc-duo' || !isNearJanice(member, target))) {
          send(member.ws, { type: 'interaction_error', message: 'O parceiro precisa estar livre e próximo na Rota 3.' });
          return true;
        }
        if (!modes.has(data.mode) || !target || target === member || target.rom !== member.rom ||
            target.ws.readyState !== 1 || byPlayer.has(key(member)) || byPlayer.has(key(target))) {
          send(member.ws, { type: 'interaction_error', message: 'Jogador indispon?vel para este convite.' });
          return true;
        }
        const invite = { id: randomUUID(), from: member, to: target, mode: data.mode, trainer };
        invite.timer = setTimeout(() => finish(invite, 'expired'), ttl);
        invite.timer.unref();
        for (const participant of [member, target]) {
          byPlayer.set(key(participant), invite);
          const incoming = participant === target;
          send(participant.ws, {
            type: 'interaction_invite', id: invite.id, mode: invite.mode,
            status: 'pending', incoming, nickname: incoming ? member.name : target.name, trainer,
          });
        }
        return true;
      }

      if (data?.type !== 'interaction_reply') return false;
      const invite = byPlayer.get(key(member));
      if (!invite || invite.id !== data.id || invite.offers) return true;
      if (member === invite.from && data.action === 'cancel') finish(invite, 'cancelled');
      if (member === invite.to && data.action === 'decline') finish(invite, 'declined');
      if (member === invite.to && data.action === 'accept') {
        if (invite.mode === 'duel' && reserveDuel && invite.from.rom === nativeRom) {
          const seats=reserveDuel();
          finish(invite,seats ? 'duel_ready' : 'duel_busy',seats);
        } else if (invite.mode === 'duel') finish(invite, 'duel_unavailable');
        else if (invite.mode !== 'trade') finish(invite, 'accepted');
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
      const invite = byPlayer.get(key(member));
      if (invite && [invite.from, invite.to].includes(member)) finish(invite, 'disconnected');
    },
  };
}
