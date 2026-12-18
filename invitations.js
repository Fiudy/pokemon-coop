import { speciesName } from './party.js';

const labels = { trade: 'Troca', duel: 'Duelo de treino', 'npc-duo': 'NPC em dupla 2v2' };
const describe = mon => mon ? speciesName(mon.species) + ' · Nv. ' + mon.level : 'Aguardando oferta';

export function showInvitations(send) {
  const panel = document.querySelector('#interaction-panel');
  const select = panel.querySelector('select');
  const status = panel.querySelector('[role=status]');
  const kind = panel.querySelector('[name=interaction-mode]');
  const start = panel.querySelector('[data-invite]');
  const actions = panel.querySelector('[data-actions]');
  const duelLink = document.createElement('a');
  duelLink.hidden = true;
  duelLink.target = '_blank';
  duelLink.rel = 'noopener noreferrer';
  duelLink.textContent = 'Abrir duelo de treino';
  status.after(duelLink);
  const players = new Map();
  let me;
  let active;
  let trade;
  let queuedTrade;
  let queuedTimer;
  function checkTrade(){
    if(queuedTrade)send({type:'trade_status_get',id:queuedTrade});
  }
  function watchTrade(id){
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(id ?? ''))return;
    queuedTrade=id;
    if(queuedTimer)clearInterval(queuedTimer);
    checkTrade();
    queuedTimer=setInterval(checkTrade,2500);
    queuedTimer.unref?.();
  }
  const dialog = document.querySelector('#trade-dialog');
  const team = dialog.querySelector('#trade-team');
  const offer = dialog.querySelector('#trade-offer');
  const confirm = dialog.querySelector('#trade-confirm');
  const summary = dialog.querySelector('#trade-summary');

  function tradeAction(type, fields = {}) {
    if (trade) send({ type, id: trade.id, revision: trade.revision, ...fields });
  }
  offer.onclick = () => tradeAction('trade_offer', { slot: Number(team.value) });
  confirm.onclick = () => tradeAction('trade_confirm');
  dialog.querySelector('#trade-cancel').onclick = () => tradeAction('trade_cancel');
  dialog.oncancel = event => {
    event.preventDefault();
    tradeAction('trade_cancel');
  };

  function renderPlayers() {
    const selected = select.value;
    const placeholder = new Option('Escolha um jogador', '');
    select.replaceChildren(placeholder);
    for (const [id, name] of players) if (id !== me) select.add(new Option(name, id));
    select.value = players.has(selected) ? selected : '';
    start.disabled = Boolean(active || trade) || !select.value;
  }

  select.onchange = renderPlayers;
  start.onclick = () => send({ type: 'interaction_start', target: select.value, mode: kind.value });
  actions.onclick = event => {
    const action = event.target.dataset.reply;
    if (active && action) send({ type: 'interaction_reply', id: active.id, action });
  };

  return {
    snapshot(id, party) {
      me = id;
      active = null;
      trade = null;
      dialog.close();
      players.clear();
      actions.hidden = true;
      duelLink.hidden = true;
      duelLink.removeAttribute('href');
      panel.hidden = !id;
      for (const player of party) players.set(player.playerId, player.nickname);
      checkTrade();
      renderPlayers();
    },
    update(player) {
      players.set(player.playerId, player.nickname);
      renderPlayers();
    },
    remove(id) {
      players.delete(id);
      renderPlayers();
    },
    receive(event) {
      if(event.type==='trade_job_status'){
        const job=event.job;
        if(!queuedTrade || job?.id!==queuedTrade)return;
        const states={
          pending:'Autorização registrada. Aguardando a troca.',
          running:'Executando a troca de Pokémon.',
          completed:'Troca concluída. Reabra o jogo para carregar o save atualizado.',
          failed:'A troca não foi confirmada. Confira seu save antes de tentar novamente.',
        };
        if(Object.hasOwn(states,job.status))status.textContent=states[job.status];
        if(job.status==='completed'||job.status==='failed'){
          clearInterval(queuedTimer);
          queuedTimer=undefined;
          queuedTrade=undefined;
        }
        return;
      }
      if (event.type === 'trade_state') {
        trade = event;
        const selected = event.own?.slot ?? team.value;
        team.replaceChildren();
        event.team.forEach((mon, index) => {
          if (mon.species) team.add(new Option(describe(mon), index));
        });
        if ([...team.options].some(option => option.value === String(selected))) team.value = selected;
        offer.disabled = !team.options.length;
        const retry = event.status === 'queue_unavailable';
        confirm.textContent = retry ? 'Tentar registrar novamente' : 'Confirmar troca';
        confirm.disabled = !event.own || !event.partner || (event.confirmed && !retry);
        summary.textContent = 'Você: ' + describe(event.own) + (event.confirmed ? ' (confirmou)' : '') +
          ' | ' + event.nickname + ': ' + describe(event.partner) + (event.partnerConfirmed ? ' (confirmou)' : '');
        if (retry) summary.textContent += ' | A autorização ainda não foi registrada. Tente novamente.';
        if (event.status === 'stale') summary.textContent += ' | A oferta ou o save mudou. Selecione e confirme novamente.';
        if (event.status === 'queue_conflict') summary.textContent += ' | Não foi possível registrar esta troca.';
        if (!dialog.open) dialog.showModal();
        renderPlayers();
        return;
      }
      if (event.type === 'interaction_error') {
        status.textContent = event.message;
        return;
      }
      if (event.status === 'pending') {
        duelLink.hidden = true;
        duelLink.removeAttribute('href');
        active = event;
        status.textContent = labels[event.mode] + (event.trainer ? " · " + event.trainer : "") + (event.incoming ? ' · convite de ' : ' · convite enviado a ') + event.nickname;
        actions.hidden = false;
        for (const button of actions.querySelectorAll('button')) {
          button.hidden = event.incoming ? button.dataset.reply === 'cancel' : button.dataset.reply !== 'cancel';
        }
      } else {
        active = null;
        actions.hidden = true;
        if (event.status !== 'trade_open') {
          trade = null;
          dialog.close();
        }
        status.textContent = {
          duel_unavailable: 'Não há duelo disponível nesta sala. Nenhuma partida foi iniciada.',
          trade_open: 'Troca aberta. Selecione sua oferta.',
          trade_agreed: 'Os dois confirmaram a proposta. Os Pokémon continuam nos times de origem.',
          duel_ready: 'Duelo de treino aceito. Abra o jogo em outra aba; os saves da campanha ficam intactos.',
          duel_busy: 'Já existe um duelo de treino em andamento. Tente novamente quando terminar.',
          accepted: 'Convite aceito. A integração com o jogo ainda está em desenvolvimento.',
          trade_queued: 'Autorização registrada. A troca ainda não foi executada.',
          trade_unavailable: 'Não foi possível abrir a troca nesta sala.',
          trade_changed: 'A equipe mudou. Abra um novo convite para trocar.',
          expired: 'O convite expirou.',
          declined: 'Convite recusado.',
          cancelled: 'Convite cancelado.',
          disconnected: 'O outro jogador se desconectou.',
        }[event.status];
        if(event.status==='trade_queued')watchTrade(event.id);
        if (event.status === 'duel_ready' &&/^\/duel#[a-f0-9]{48}$/.test(event.duelUrl || '')) {
          duelLink.href = event.duelUrl;
          duelLink.hidden = false;
        }
      }
      renderPlayers();
    },
  };
}
