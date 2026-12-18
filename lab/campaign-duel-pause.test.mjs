import test from "node:test";
import assert from "node:assert/strict";
import { createCampaignDuelPause } from "../campaign-duel-pause.js";

function fixture(options = {}) {
  const calls = [];
  const gameManager = Object.create({
    simulateInput(...args) { assert.equal(this, gameManager); calls.push(args); },
  });
  const emulator = {
    started: true, paused: false, gameManager,
    pause() { this.paused = true; calls.push("pause"); },
    play() { this.paused = false; calls.push("play"); },
    ...options,
  };
  const root = { inert: false, ownerDocument: { fullscreenElement: null } };
  const guard = createCampaignDuelPause({getEmulator: () => emulator,getCampaignRoot: () => root});
  return { guard, gameManager, emulator, root, calls };
}

test("suspends one running campaign, isolates inputs, resumes same instance", () => {
  const { guard, gameManager, emulator, root, calls } = fixture();
  const original = gameManager.simulateInput;
  assert.equal(guard.enter(), true);
  assert.equal(emulator.paused, true);
  assert.equal(root.inert, true);
  assert.ok(calls.some(([port, id, value]) => port === 0 && id === 4 && value === 0));
  assert.equal(guard.enter(), true);
  for (const id of [0, 8, 24]) gameManager.simulateInput(0, id, 1);
  assert.equal(calls.filter(call => Array.isArray(call) && call[2] === 1).length, 0);
  assert.equal(guard.leave(), true);
  assert.equal(guard.leave(), true);
  assert.equal(emulator.paused, false);
  assert.equal(root.inert, false);
  assert.equal(gameManager.simulateInput, original);
  assert.equal(Object.hasOwn(gameManager, "simulateInput"), false);
  gameManager.simulateInput(0, 4, 1);
  assert.deepEqual(calls.slice(-2), ["play",[0,4,1]]);
  assert.equal(calls.filter(call => call === "pause").length, 1);
});

test("preserves prior paused/inert state", () => {
  const { guard, emulator, root, calls } = fixture({paused: true});
  root.inert = true;
  assert.equal(guard.enter(), true);
  assert.equal(guard.leave(), true);
  assert.equal(emulator.paused, true);
  assert.equal(root.inert, true);
  assert.ok(!calls.includes("play"));
});

test("does not interrupt unavailable, netplay, or fullscreen sessions", () => {
  for (const options of [{started: false}, {isNetplay: true}, {pause: undefined}]) {
    const { guard, root, calls } = fixture(options);
    assert.equal(guard.enter(), false);
    assert.equal(root.inert, false);
    assert.deepEqual(calls, []);
  }
  const { guard, root } = fixture();
  root.ownerDocument.fullscreenElement = {};
  assert.equal(guard.enter(), false);
  assert.equal(root.inert, false);
});

test("restores input and inert if pause fails after changing state", () => {
  const { guard, root, emulator, gameManager } = fixture({
    pause() { this.paused = true; throw Error("core cannot pause"); },
  });
  const original = gameManager.simulateInput;
  assert.equal(guard.enter(), false);
  assert.equal(root.inert, false);
  assert.equal(emulator.paused, false);
  assert.equal(gameManager.simulateInput, original);
});
