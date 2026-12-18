import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { nativeRom } from '../native-profile.js';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { loadDuelEngine } from './emulator.mjs';
import { fingerprintPartyRecord } from './trade-native-settlement.mjs';
import { buildTradeSave, playNativeTrade } from './trade-replay.mjs';

const flashSize = 0x20000;
const timeoutMs = 120000;
// Same approved binaries as prepare.ps1. Only copies of checked bytes reach vm/WASM.
const pinnedAssets = [
  ['mgba-splitscreen-web.js','a1876c78a8e01b3f443682c5f26b3cee0d786b07a590cba0905f91cd08052e59'],
  ['mgba-splitscreen-web.wasm','fabe384a48841445ce821ab079e7a22f2752f791ca2cec8017c6df01d2bbf94b'],
];
const isFlash = bytes=>bytes instanceof Uint8Array && bytes.byteLength===flashSize;
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');

function syntheticInput({assets,rom,grant,before}) {
  if (typeof assets!=='string'||!assets||typeof rom!=='string'||!rom) throw new TypeError('Expected local pinned ROM and mGBA assets');
  if (grant?.rom!==nativeRom) throw new Error('Expected the pinned FireRed profile');
  if (!Array.isArray(grant.changes)||grant.changes.length!==2||!Array.isArray(before)||before.length!==2) {
    throw new TypeError('Expected two approved synthetic save snapshots');
  }
  const scratchSaves = [0,1].map(seat=>{
    const approved=grant.changes[seat], current=before[seat];
    if (approved?.slot!==0) throw new Error('Rehearsal supports approved slot 0 only');
    if (!current || approved.saveKey!==current.key || approved.saveRevision!==current.revision ||
        !Number.isSafeInteger(current.revision) || current.revision<1) {
      throw new Error('Save snapshot does not match the approved revision');
    }
    const fixture=buildTradeSave(seat);
    if (!isFlash(current.bytes) || !fixture.equals(current.bytes)) {
      throw new Error('Rehearsal requires exact synthetic fixture bytes; campaign saves are unsupported');
    }
    if (fingerprintPartyRecord(readCampaignPartySnapshot(fixture).party[0])!==approved.fingerprint) {
      throw new Error('Save selection does not match the approved fingerprint');
    }
    return Uint8Array.from(fixture);
  });
  if (grant.changes[0].saveKey===grant.changes[1].saveKey ||
      grant.changes[0].playerId===grant.changes[1].playerId) throw new Error('Expected distinct save owners');
  return scratchSaves;
}

function startWorker({assets,rom,scratchSaves,signal}) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./trade-native-worker.mjs',import.meta.url),{
      workerData:{purpose:'pokecoop-trade-rehearsal',assets,rom,scratchSaves},
      env:{},
      execArgv:[],
    });
    let response, failure, terminating=false;
    const stop=reason=>{
      failure ??= reason;
      if (terminating) return;
      terminating=true;
      void worker.terminate().catch(reject);
    };
    const abort=()=>stop(signal.reason ?? new Error('Native trade worker aborted'));
    const timeout=setTimeout(()=>stop(new Error('Native trade worker timed out')),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    worker.on('message',value=>{
      if (response || !Array.isArray(value) || value.length!==2 || !Array.from(value).every(isFlash)) {
        stop(new Error('Native trade worker sent invalid FLASH outputs'));
        return;
      }
      response=value;
    });
    worker.on('error',error=>{ failure ||= error; });
    worker.once('exit',code=>{
      clearTimeout(timeout);
      signal?.removeEventListener('abort',abort);
      if (failure || code!==0 || !response) reject(failure || new Error('Native trade worker exited without two complete saves'));
      else resolve(response);
    });
  });
}

export async function runNativeTrade(options) {
  const {assets,rom,signal}=options;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('Expected a native trade AbortSignal');
  signal?.throwIfAborted();
  const scratchSaves=syntheticInput(options);
  let verified;
  try {
    verified=await Promise.all(pinnedAssets.map(async([file,digest])=>{
      const bytes=await readFile(join(assets,file),{signal});
      if (hash(bytes)!==digest) throw new Error('Pinned mGBA asset checksum mismatch: '+file);
      return [file,bytes];
    }));
  } catch(error) {
    signal?.throwIfAborted();
    throw error;
  }
  signal?.throwIfAborted();
  // Isolate the exact bytes accepted above from any subsequent changes to the input directory.
  // Parent owns cleanup even if the worker is forcibly stopped.
  const temporary=await mkdtemp(join(tmpdir(),'pokecoop-trade-worker-'));
  try {
    // All writes stay inside our fresh directory.
    const results = await Promise.allSettled(verified.map(([file,bytes])=>writeFile(join(temporary,file),bytes,{flag:'wx',mode:0o600})));
    const rejected=results.find(result=>result.status==='rejected');
    if (rejected) throw rejected.reason;
    return await startWorker({assets:temporary,rom,scratchSaves,signal});
  } finally {
    for(const [file] of pinnedAssets) await rm(join(temporary,file),{force:true});
    await rmdir(temporary);
  }
}

if (!isMainThread && workerData?.purpose==='pokecoop-trade-rehearsal') {
  const {assets,rom,scratchSaves}=workerData;
  if (!Array.isArray(scratchSaves) || scratchSaves.length!==2 ||
      !Array.from(scratchSaves).every((save,seat)=>isFlash(save)&&buildTradeSave(seat).equals(save))) {
    throw new Error('Worker requires exact synthetic fixture bytes');
  }
  const engine=await loadDuelEngine(assets,rom,{scratchSaves});
  try {
    parentPort.postMessage(playNativeTrade(engine,{expectedInitial:[[25,19],[39,16]],expectedFinal:[[39,19],[25,16]]}));
  } finally {
    engine.close();
  }
}
