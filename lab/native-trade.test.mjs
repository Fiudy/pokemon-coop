import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { loadDuelEngine } from './emulator.mjs';
import { playSteps } from './duel-replay.mjs';
import { buildTradeSave, parties, playNativeTrade, tradeCenterBoot } from './trade-replay.mjs';
import { readCampaignPartySnapshot } from './duel-campaign-party.mjs';
import { nativeRom } from '../native-profile.js';
import { createTradeConsent } from './trade-consent.mjs';
import { fingerprintPartyRecord, settleNativeTrade } from './trade-native-settlement.mjs';
import { TradeStore } from './trade-transaction.mjs';
import { TradeJobQueue } from './trade-jobs.mjs';

const assets = process.env.POKECOOP_LINK_ASSETS;
const rom = process.env.POKECOOP_FIRERED_ROM;
const expectedInitial = [[25,19],[39,16]];
const expectedFinal = [[39,19],[25,16]];

test('native Cable Club swaps both selected Pokémon and restores them after durable save reopen', {
  skip: !assets || !rom, timeout: 180000,
}, async () => {
  const romDigest = async () => createHash('sha256').update(await readFile(rom)).digest('hex');
  const originalROM = await romDigest();
  const fixtures = [buildTradeSave(0),buildTradeSave(1)];
  const originals = fixtures.map(data => Buffer.from(data));
  const temp = resolve(tmpdir());
  const path = await mkdtemp(join(temp,'pokecoop-native-trade-'));
  const db = join(path, 'saves.sqlite');
  let engine, store, jobs;
  try {
    store = new TradeStore(db);
    const players = ['alex-qa','blair-qa'];
    for (const [seat,key] of players.entries()) assert.equal(store.put(key,null,fixtures[seat]),1);
    const before = store.read(players);
    const consent = createTradeConsent({
      id:'native-trade-qa', room:'0000000000000001', rom:nativeRom, players,
      resolveSelection(playerId, slot) {
        const save = before[players.indexOf(playerId)];
        const party = readCampaignPartySnapshot(save.bytes).party;
        return party[slot] && {saveKey:save.key,saveRevision:save.revision,
          fingerprint:fingerprintPartyRecord(party[slot])};
      },
    });
    assert.equal(consent.offer({playerId:players[0],version:0,slot:0}).status,'offered');
    const proposal = consent.offer({playerId:players[1],version:1,slot:0}).state.proposal;
    assert.equal(consent.confirm({playerId:players[0],proposal}).status,'confirmed');
    const {grant} = consent.confirm({playerId:players[1],proposal});
    assert.ok(grant);
    const queuePath=join(path,'jobs.sqlite');
    jobs=new TradeJobQueue(queuePath);
    assert.equal(jobs.enqueue(grant).status,'enqueued');
    jobs.close(); jobs=new TradeJobQueue(queuePath);
    const task=jobs.claimNext({leaseMs:180000});
    assert.equal(task.status,'claimed');
    assert.deepEqual(task.grant,grant,'restart before dispatch retains the same authenticated authorization');

    engine = await loadDuelEngine(assets,rom,{scratchSaves:fixtures});
    const outputs = playNativeTrade(engine,{expectedInitial,expectedFinal});
    engine.close(); engine = undefined;
    assert.deepEqual(fixtures,originals,'synthetic input buffers are never mutated');
    assert.equal(await romDigest(),originalROM,'ROM file is never mutated');

    assert.deepEqual(settleNativeTrade(store,{grant,before,outputs}),{revisions:[2,2],replayed:false});
    store.close(); store = new TradeStore(db);
    assert.deepEqual(settleNativeTrade(store,{grant,before,outputs}),{revisions:[2,2],replayed:true});
    const receipt=store.getReceipt(task.grant.id,task.grant.proposal);
    assert.equal(jobs.complete(task.grant.id,task.claimToken,receipt).status,'completed');
    const recovered = store.read(players);
    assert.deepEqual(recovered.map(seat=>seat.revision),[2,2]);
    assert.deepEqual(recovered.map(seat=>seat.bytes),outputs);
    engine = await loadDuelEngine(assets,rom,{scratchSaves:recovered.map(seat=>seat.bytes)});
    playSteps(engine,tradeCenterBoot);
    assert.deepEqual(parties(engine),expectedFinal,'fresh Continue reloads both swapped Pokémon without moving either teammate');
  } finally {
    engine?.close();
    store?.close();
    jobs?.close();
    assert.equal(dirname(path),temp);
    assert.match(basename(path),/^pokecoop-native-trade-[A-Za-z0-9]+$/);
    await rm(path,{recursive:true,force:true});
  }
});
