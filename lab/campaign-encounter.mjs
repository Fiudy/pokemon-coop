export const JANICE_ROUTE_3 = Object.freeze({
  id: 'route3-janice',
  mapGroup: 3,
  mapNum: 21,
});

// Lab-only policy. The future adapter must derive access from each player's own
// native save and bind player IDs to authenticated seats. "cleared" is a helper;
// "eligible" means the player's prerequisites hold and the NPC is undefeated.
// No route, save mutation, native battle command, or client authority lives here.
export function createCampaignEncounter({ id, encounter, players }) {
  const validId = value => typeof value === 'string' && value.trim().length > 0;
  if (!validId(id) || !validId(encounter?.id)) throw new TypeError('A battle and encounter ID are required');
  if (!Array.isArray(players) || players.length !== 2 ||
      players.some(player => !validId(player?.id)) || players[0].id === players[1].id) {
    throw new TypeError('Two distinct player seats are required');
  }
  if (players[0].access !== 'eligible') throw new TypeError('The initiator must be eligible');
  if (!['eligible', 'cleared'].includes(players[1].access)) {
    throw new TypeError('The partner must be eligible or cleared');
  }

  const encounterId = encounter.id;
  const seats = new Map(players.map(player => [player.id, player.access]));
  const confirmations = new Map();
  let nativeOutcome;
  let closed = false;

  const matches = event => !closed && event?.battleId === id && event.encounterId === encounterId;
  const validOutcome = outcome => ['win', 'loss', 'abort'].includes(outcome);

  // A terminal receipt is emitted once only. Any durable adapter must still
  // atomically dedupe by (playerId, encounterId) and recheck current save state.
  function close(state) {
    closed = true;
    const creditPlayerIds = state === 'won'
      ? [...seats].filter(([, access]) => access === 'eligible').map(([playerId]) => playerId)
      : [];
    return Object.freeze({ battleId: id, encounterId, state, creditPlayerIds: Object.freeze(creditPlayerIds) });
  }

  function settle() {
    const outcomes = new Set(confirmations.values());
    if (nativeOutcome !== undefined) outcomes.add(nativeOutcome);
    if (outcomes.size > 1) return close('conflict');
    if (nativeOutcome === 'win' && confirmations.size === seats.size) return close('won');
    return null;
  }

  return Object.freeze({
    confirm(event) {
      if (!matches(event) || !seats.has(event.playerId) || !validOutcome(event.outcome)) return null;
      const previous = confirmations.get(event.playerId);
      if (previous !== undefined && previous !== event.outcome) return close('conflict');
      confirmations.set(event.playerId, event.outcome);
      return settle();
    },
    // Reserved for an authoritative adapter at the end of the native battle.
    // Never expose this method as a browser-facing action.
    recordNativeResult(event) {
      if (!matches(event) || !validOutcome(event.outcome)) return null;
      if (event.outcome !== 'win') return close(event.outcome);
      nativeOutcome = event.outcome;
      return settle();
    },
  });
}
