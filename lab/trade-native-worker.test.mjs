import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTradeSave } from './trade-replay.mjs';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { fingerprintPartyRecord, verifyNativeTradeOutputs } from './trade-native-settlement.mjs';
import { nativeRom } from '../native-profile.js';
import { runNativeTrade } from './trade-native-worker.mjs';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;

function candidate() {
  const before = [0,1].map(seat=>({key:'qa-seat-'+seat,revision:1,bytes:buildTradeSave(seat)}));
  const grant = {id:'qa-worker',proposal:'a'.repeat(64),rom:nativeRom,
    changes:before.map(({key,bytes},seat)=>({
      playerId:'qa-player-'+seat,saveKey:key,saveRevision:1,slot:0,
      fingerprint:fingerprintPartyRecord(readCampaignPartySnapshot(bytes).party[0]),
    })),
  };
  return {assets:'unused-assets',rom:'unused-rom',grant,before};
}

test('declines unapproved ROM identity, a different slot, changed fixture bytes or stale grant', async()=>{
  const wrongROM=candidate(); wrongROM.grant.rom='0'.repeat(64);
  await assert.rejects(runNativeTrade(wrongROM),/pinned FireRed profile/);
  const wrongSlot=candidate(); wrongSlot.grant.changes[1].slot=1;
  await assert.rejects(runNativeTrade(wrongSlot),/slot 0/);
  const differentSave=candidate(); differentSave.before[0].bytes[0x1ffff]^=1;
  await assert.rejects(runNativeTrade(differentSave),/synthetic fixture bytes/);
  const stale=candidate(); stale.before[0].revision=2;
  await assert.rejects(runNativeTrade(stale),/approved revision/);
  const changedFingerprint=candidate(); changedFingerprint.grant.changes[1].fingerprint='3'.repeat(64);
  await assert.rejects(runNativeTrade(changedFingerprint),/approved fingerprint/);
});

test('refuses missing pinned assets without reporting successful outputs', async()=>{
  await assert.rejects(runNativeTrade(candidate()),/ENOENT/);
});

test('worker runs the native replay in isolation and returns two independently verified FLASH outputs', {
  skip:!assets||!rom, timeout:150000,
}, async()=>{
  const inputs={...candidate(),assets,rom};
  const original=inputs.before.map(entry=>Buffer.from(entry.bytes));
  const outputs=await runNativeTrade(inputs);
  assert.ok(outputs.every(output=>output instanceof Uint8Array && output.byteLength===0x20000));
  assert.deepEqual(inputs.before.map(entry=>entry.bytes),original);
  assert.doesNotThrow(()=>verifyNativeTradeOutputs({...inputs,outputs}));
});

test('a lease revoked before execution prevents accessing assets or starting a worker', async()=>{
  const leader=new AbortController();
  const reason=new Error('Trade lease has been revoked');
  leader.abort(reason);
  await assert.rejects(runNativeTrade({...candidate(),signal:leader.signal}),error=>error===reason);
});

test('lease revocation cancels an in-progress native worker without a pair of FLASH outputs', {
  skip:!assets||!rom, timeout:8000,
}, async()=>{
  const leader=new AbortController();
  const reason=new Error('Trade lease has been revoked');
  const inFlight=runNativeTrade({...candidate(),assets,rom,signal:leader.signal});
  const revoke=setTimeout(()=>leader.abort(reason),500);
  try {
    await assert.rejects(inFlight,error=>error===reason);
  } finally { clearTimeout(revoke); }
});
