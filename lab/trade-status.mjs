const opaqueId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const roomCode = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
const projection = new Map([
  ['queued','pending'],['claimed','running'],['completed','completed'],['failed','failed'],
]);

// The adapter owns a trusted read-only queue lookup (e.g. id => queue.get(id))
// and must pass a server-authenticated playerId for the requested room.
export function createTradeStatus({getRecord} = {}) {
  if (typeof getRecord !== 'function') throw new TypeError('Expected a trusted trade record lookup');
  return function readTradeStatus(request) {
    const {operationId,room,playerId}=request ?? {};
    if (!opaqueId(operationId) || !roomCode(room) || !opaqueId(playerId)) return null;
    const row=getRecord(operationId);
    const grant=row?.grant;
    if (grant?.id !== operationId || grant?.room !== room || !Array.isArray(grant?.changes) ||
        grant.changes.length !== 2) return null;
    const [first,second]=Array.from(grant.changes,change=>change?.playerId);
    if (!opaqueId(first) || !opaqueId(second) || first === second ||
        (playerId !== first && playerId !== second)) return null;
    const status=projection.get(row.status);
    return status ? Object.freeze({id:operationId,status}) : null;
  };
}
