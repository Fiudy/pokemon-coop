import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { fingerprintPartyRecord, settleNativeTrade, verifyNativeTradeOutputs } from './trade-native-settlement.mjs';

const SIZE=0x20000;

function validInputs(grant,before) {
  try {
    return before.every((entry,seat)=>{
      const selection = grant.changes[seat];
      const record = readCampaignPartySnapshot(entry.bytes).party[selection.slot];
      return record && !(record[0x13] & 4) && record[85] === 0xff &&
        fingerprintPartyRecord(record) === selection.fingerprint;
    });
  } catch { return false; }
}

function copyOutputs(outputs) {
  if (!Array.isArray(outputs) || outputs.length !== 2 ||
      !Array.from(outputs).every(bytes=>bytes instanceof Uint8Array && bytes.byteLength===SIZE)) return null;
  return outputs.map(bytes=>Buffer.from(bytes));
}

// Private one-job runner. runNative gets disposable SRAM copies, an exact
// server-granted offer and an AbortSignal, and returns two independent FLASH1M
// exports in seat order. The queue lease and save CAS are separate boundaries:
// leases fence queue completion, while save revisions/receipts fence settlement.
export async function executeNextTrade({ jobs, store, runNative, now = Date.now, leaseMs = 120000 }) {
  if (typeof now !== 'function' || typeof runNative !== 'function') {
    throw new TypeError('Expected a native runner and worker clock');
  }
  const claim = jobs.claimNext({now:now(),leaseMs});
  if (claim.status !== 'claimed') return claim;
  const {grant,claimToken} = claim;
  const {id,proposal} = grant;
  const abort = new AbortController();
  const lost = () => ({status:'lease_lost',id});
  const retry = stage => ({status:'retry',id,stage});

  function renew() {
    try {
      if (jobs.renew(id,claimToken,{now:now(),leaseMs}).status==='renewed') return true;
    } catch { /* With no known lease, do not enter the save commit boundary. */ }
    abort.abort();
    return false;
  }

  function finish(receipt,recovered) {
    try {
      const done=jobs.complete(id,claimToken,receipt,{now:now()});
      if (done.status==='completed' || done.status==='replayed') {
        return {status:'completed',id,receipt:done.receipt,recovered};
      }
      if (done.status==='lease_lost' || done.status==='missing') return lost();
      return retry('receipt');
    } catch { return retry('receipt'); }
  }

  function fail(reason) {
    try {
      const done=jobs.fail(id,claimToken,reason,{now:now()});
      if (done.status==='failed') return {status:'failed',id,reason:done.reason};
      if (done.status==='lease_lost' || done.status==='missing') return lost();
      return retry('failure');
    } catch { return retry('failure'); }
  }

  function receipt() {
    return store.getReceipt(id,proposal);
  }

  // This lookup must precede input revision validation: a committed operation's
  // input revisions will have advanced; only the exact proposal receipt proves it.
  let before;
  try {
    const committed=receipt();
    if (committed) return finish(committed,true);
    before=store.read(grant.changes.map(x=>x.saveKey));
  } catch { return retry('store'); }
  if (before.length!==2 ||
      before.some((entry,seat)=>!entry || entry.key!==grant.changes[seat].saveKey || entry.revision!==grant.changes[seat].saveRevision)) {
    try { const committed=receipt(); if (committed) return finish(committed,true); }
    catch { return retry('store'); }
    return fail('save_changed');
  }
  if (!validInputs(grant,before)) return fail('invalid_input');
  if (!renew()) return lost();

  const heartbeat=setInterval(renew,Math.max(1,Math.min(0x7fffffff,Math.floor(leaseMs/3))));
  heartbeat.unref();
  let nativeOutput;
  try {
    nativeOutput=await runNative({
      grant, before:before.map(entry=>({...entry,bytes:Buffer.from(entry.bytes)})), signal:abort.signal,
    });
  } catch {
    return abort.signal.aborted ? lost() : retry('native');
  } finally {
    clearInterval(heartbeat);
  }
  if (abort.signal.aborted || !renew()) return lost();

  const outputs=copyOutputs(nativeOutput);
  if (!outputs) return fail('invalid_output');
  const prepared={grant,before,outputs};
  try { verifyNativeTradeOutputs(prepared); }
  catch { return fail('invalid_output'); }
  if (!renew()) return lost();
  let committed;
  try {
    committed=settleNativeTrade(store,prepared);
  } catch(error) {
    // Another process may have won the same operation. A different proposal's
    // receipt is never accepted for this job.
    try { const known=receipt(); if (known) return finish(known,true); }
    catch { return retry('store'); }
    if (error?.code==='SAVE_CONFLICT') return fail('save_changed');
    if (error?.code==='TRADE_ID_CONFLICT') return fail('operation_conflict');
    return retry('store');
  }
  return finish(committed,false);
}
