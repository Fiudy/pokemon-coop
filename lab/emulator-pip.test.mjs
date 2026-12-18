import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachEmulatorPip } from '../emulator-pip.js';

const pending = () => {
  let resolve, reject;
  const promise = new Promise((ok, bad) => { resolve = ok; reject = bad; });
  return {promise, resolve, reject};
};
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const makeCanvas = () => {
  const state = {captures: [], stops: 0};
  return Object.assign(state, {width: 240, height: 160, captureStream(rate) {
    state.captures.push(rate);
    return {getTracks() { return [{stop() { state.stops++; }}]; }};
  }});
};
function harness({supported = true, needsMetadata = false, failRequest = null} = {}) {
  let now = makeCanvas();
  const button = Object.assign(new EventTarget(), {
    disabled: false, attributes: new Map(),
    setAttribute(key, val) { this.attributes.set(key, val); }
  });
  const status = {textContent: ''};
  const videos = [];
  const doc = {
    pictureInPictureEnabled: supported, pictureInPictureElement: null, requests: 0, exits: 0,
    body: {append(video) { video.attached = true; }},
    createElement(tag) {
      assert.equal(tag, 'video');
      const video = Object.assign(new EventTarget(), {
        readyState: needsMetadata ? 0 : 1, videoWidth: needsMetadata ? 0 : 240,
        style: {}, srcObject: null, pause() {}, play() { return Promise.resolve(); },
        remove() { this.attached = false; }, setAttribute() {},
        requestPictureInPicture() {
          ++doc.requests;
          if (failRequest) return failRequest.promise;
          doc.pictureInPictureElement = this;
          return Promise.resolve({});
        }
      });
      videos.push(video);
      return video;
    },
    exitPictureInPicture() {
      ++this.exits;
      const previous = this.pictureInPictureElement;
      this.pictureInPictureElement = null;
      previous?.dispatchEvent(new Event('leavepictureinpicture'));
      return Promise.resolve();
    }
  };
  const window = Object.assign(new EventTarget(), {
    timers: new Map(), sequence: 0,
    setTimeout(fn) { this.timers.set(++this.sequence, fn); return this.sequence; },
    clearTimeout(id) { this.timers.delete(id); },
    runTimers() { for (const fn of [...this.timers.values()]) fn(); }
  });
  const api = attachEmulatorPip({button, status, getCanvas: () => now, document: doc, window});
  return {api, button, status, doc, videos, window, canvas: now,
    press() { button.dispatchEvent(new Event('click')); },
    replace(canvas = makeCanvas()) { now = canvas; api.refresh(); return now; }};
}

test('unsupported browser disables the button without opening or capturing', async () => {
  const h = harness({supported: false});
  assert.equal(h.button.disabled, true);
  assert.match(h.status.textContent, /navegador/i);
  h.press();
  await settle();
  assert.deepEqual(h.canvas.captures, []);
  assert.equal(h.doc.requests, 0);
  h.api.destroy();
});

test('a user click mirrors the original canvas silently and closes without altering it', async () => {
  const h = harness();
  assert.equal(h.button.disabled, false);
  assert.deepEqual(h.canvas.captures, []);
  h.press();
  await settle();
  assert.equal(h.doc.requests, 1);
  assert.equal(h.doc.pictureInPictureElement, h.videos[0]);
  assert.equal(h.videos[0].muted, true);
  assert.equal(h.button.attributes.get('aria-pressed'), 'true');
  assert.equal(h.canvas.width, 240);
  h.press();
  await settle();
  assert.equal(h.doc.exits, 1);
  assert.equal(h.canvas.stops, 1);
  assert.equal(h.videos[0].srcObject, null);
  assert.equal(h.videos[0].attached, false);
  assert.equal(h.button.attributes.get('aria-pressed'), 'false');
  h.api.destroy();
});

test('one opening attempt waits for metadata and timeouts free resources', async () => {
  const h = harness({needsMetadata: true});
  h.press(); h.press();
  assert.equal(h.canvas.captures.length, 1);
  assert.equal(h.doc.requests, 0);
  h.window.runTimers();
  await settle();
  assert.equal(h.canvas.stops, 1);
  assert.equal(h.videos[0].attached, false);
  assert.match(h.status.textContent, /imagem|quadro/i);
  assert.equal(h.button.disabled, false);
  h.press();
  h.videos[1].readyState = 1;
  h.videos[1].videoWidth = 240;
  h.videos[1].dispatchEvent(new Event('loadedmetadata'));
  await settle();
  assert.equal(h.doc.requests, 1);
  h.api.destroy();
  await settle();
});

test('ROM replacement, pagehide and destroy release each mirror and never auto-reopen', async () => {
  const h = harness();
  h.press(); await settle();
  const next = h.replace();
  await settle();
  assert.equal(h.canvas.stops, 1);
  assert.deepEqual(next.captures, []);
  assert.equal(h.doc.pictureInPictureElement, null);
  h.press(); await settle();
  h.window.dispatchEvent(new Event('pagehide'));
  await settle();
  assert.equal(next.stops, 1);
  assert.equal(h.doc.pictureInPictureElement, null);
  h.api.destroy(); h.api.destroy();
  h.press(); await settle();
  assert.equal(h.doc.requests, 2);
});

test('a rejected PiP request does not leak the MediaStream or prevent retries', async () => {
  const rejection = pending();
  const h = harness({failRequest: rejection});
  h.press();
  await settle();
  rejection.reject(new Error('Browser declined'));
  await settle();
  assert.equal(h.canvas.stops, 1);
  assert.equal(h.videos[0].attached, false);
  assert.match(h.status.textContent, /não foi possível/i);
  assert.equal(h.button.disabled, false);
  h.api.destroy();
});

test('browser close via native control cleans up and lets a later click reopen', async () => {
  const h = harness();
  h.press(); await settle();
  await h.doc.exitPictureInPicture();
  await settle();
  assert.equal(h.canvas.stops, 1);
  assert.equal(h.button.attributes.get('aria-pressed'), 'false');
  h.press(); await settle();
  assert.equal(h.doc.requests, 2);
  h.api.destroy();
});


test('a stale request resolving after the ROM changed cannot retain the native window', async () => {
  const delayed = pending();
  const h = harness({failRequest: delayed});
  h.press();
  await settle();
  assert.equal(h.doc.requests, 1);
  h.replace();
  assert.equal(h.canvas.stops, 1);
  h.doc.pictureInPictureElement = h.videos[0];
  delayed.resolve({});
  await settle();
  assert.equal(h.doc.pictureInPictureElement, null);
  assert.equal(h.doc.exits, 1);
  assert.equal(h.button.attributes.get('aria-pressed'), 'false');
  h.api.destroy();
});

test('a browser without canvas capture identifies unsupported functionality', async () => {
  const h = harness();
  h.replace({width: 240, height: 160});
  assert.equal(h.button.disabled, true);
  assert.match(h.status.textContent, /navegador/i);
  h.press();
  await settle();
  assert.equal(h.doc.requests, 0);
  h.api.destroy();
});
