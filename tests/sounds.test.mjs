import assert from "node:assert/strict";
import test from "node:test";
import {playFileSound, playSound, preloadSounds} from "../scripts/sounds.mjs";
import {ID} from "../scripts/model.mjs";

function effects(t, fetchAudio) {
  const saved = new Map(Object.entries({game: globalThis.game, fetch: globalThis.fetch, foundry: globalThis.foundry,
    CONFIG: globalThis.CONFIG, ForgeVTT: globalThis.ForgeVTT}));
  t.after(() => { for (const [key, value] of saved) globalThis[key] = value; });
  const events = [];
  const network = [];
  const context = {state: "running", decodeAudioData: async buffer => buffer};
  const buffers = new Map();
  buffers.setBuffer = buffers.set;
  const audio = {buffers, interface: context, locked: false};
  const settings = {soundRules: [], soundDefault: {}, soundsEnabled: true};
  globalThis.game = {audio, settings: {get: (_scope, key) => settings[key]}};
  globalThis.fetch = async src => {
    network.push(src);
    return {ok: true, arrayBuffer: () => fetchAudio?.(src) ?? new ArrayBuffer(4)};
  };
  globalThis.foundry = {audio: {Sound: class {
    constructor(src, options) {
      this.src = src;
      assert.equal(options.context, context);
    }
    async load() {
      assert.equal(buffers.has(this.src), true);
      this.loaded = true;
    }
    async play({loop}) { events.push({src: this.src, loop}); }
    async stop() { events.push({src: this.src, stop: true}); }
  }}};
  return {audio, events, network, settings};
}

test("inventory cues share a cold download and only the latest repeated cue plays", async t => {
  const path = "https://assets.forge-vtt.com/test/pickup.ogg";
  const audioFile = Promise.withResolvers();
  const {events, network, settings} = effects(t, () => audioFile.promise);
  settings.soundDefault.drag = path;
  const item = {flags: {[ID]: {item: {}}}};
  preloadSounds([path]);
  const pending = [playSound(item, "drag"), playSound(item, "drag"), playSound(item, "drag")];
  audioFile.resolve(new ArrayBuffer(4));
  await Promise.all(pending);
  assert.deepEqual(network, [path]);
  assert.deepEqual(events, [{src: path, loop: false}]);
  await playSound(item, "drag");
  assert.equal(network.length, 1);
  assert.equal(events.length, 2);
});

test("old cues expire while browser audio is locked and a later cue plays from cache", async t => {
  const path = "sounds/locked-browser.ogg";
  const {audio, events, network} = effects(t);
  const unlocked = Promise.withResolvers();
  audio.locked = true;
  audio.unlock = unlocked.promise;
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const pending = playFileSound(path);
  now = 5100;
  audio.locked = false;
  unlocked.resolve();
  await pending;
  assert.deepEqual(events, []);
  assert.equal(audio.buffers.has(path), true);
  await playFileSound(path);
  assert.deepEqual(network, [path]);
  assert.deepEqual(events, [{src: path, loop: false}]);
});

test("closing loot aborts a cold search loop without affecting the next open", async t => {
  const path = "sounds/search-loop.ogg";
  const audioFile = Promise.withResolvers();
  const {events, network} = effects(t, () => audioFile.promise);
  const dialog = new AbortController();
  const pending = playFileSound(path, {loop: true, signal: dialog.signal});
  dialog.abort();
  assert.equal(await pending, undefined);
  audioFile.resolve(new ArrayBuffer(4));
  const sound = await playFileSound(path, {loop: true});
  assert.deepEqual(network, [path]);
  assert.deepEqual(events, [{src: path, loop: true}]);
  await sound.stop();
  assert.deepEqual(events.at(-1), {src: path, stop: true});
});

test("absolute Forge wildcards use one Assets Library lookup and the resolved CDN files", async t => {
  const prefix = "https://assets.forge-vtt.com/";
  const path = `${prefix}test/potion*.ogg`;
  const file = `${prefix}test/potion-01.ogg`;
  const {events, network} = effects(t);
  const lookups = [];
  globalThis.ForgeVTT = {ASSETS_LIBRARY_URL_PREFIX: prefix};
  globalThis.CONFIG = {ux: {FilePicker: {async browse(source, path, options) {
    lookups.push({source, path, wildcard: options.wildcard});
    return {files: [file]};
  }}}};
  await Promise.all([playFileSound(path), playFileSound(path)]);
  assert.deepEqual(lookups, [{source: "forgevtt", path, wildcard: true}]);
  assert.deepEqual(network, [file]);
  assert.deepEqual(events, [{src: file, loop: false}]);
});
