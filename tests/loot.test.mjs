import assert from "node:assert/strict";
import test from "node:test";
import {CONTAINER, ID, LOOT, LOOT_ROOT, buildState, findSpace, fitLootGrid, gridError, lootStorage} from "../scripts/model.mjs";
import {adjacentTokens, isLootToken, lootAudio, lootItems, overallSearch, searchProgress, advanceSearch, unplacedLootItems} from "../scripts/loot-model.mjs";
import {installLootService} from "../scripts/loot-service.mjs";
import {installLootArtwork, setLootWindowArtwork} from "../scripts/loot-artwork.mjs";
import {installInventoryCaching, invalidateInventory} from "../scripts/inventory-cache.mjs";

test("loot adjacency covers occupied token squares, larger tokens, elevations and gridless reach", () => {
  const scene = {uuid: "Scene.test", grid: {size: 100, distance: 5, type: 1}};
  const token = (x, y, width = 1) => ({parent: scene, x, y, width, height: 1, elevation: 0});
  const target = token(100, 100);
  assert.equal(adjacentTokens(token(0, 100), target), true);
  assert.equal(adjacentTokens(token(0, 0), target), true);
  assert.equal(adjacentTokens(token(0, 100, 2), token(200, 100)), true);
  assert.equal(adjacentTokens(token(0, 100), token(200, 100)), false);
  assert.equal(adjacentTokens({...token(0, 100), elevation: 10}, target), false);
  assert.equal(adjacentTokens({...token(0, 100), parent: {uuid: "Scene.other"}}, target), false);
  scene.grid.type = 0;
  assert.equal(adjacentTokens(token(0, 100), token(180, 100)), true);
});

test("loot rows exclude natural weapons and preserve per-item partial search progress", () => {
  const gear = {id: "a", type: "armor", sort: 0};
  const natural = {id: "b", type: "weapon", flags: {[ID]: {naturalWeapon: true}}};
  const weapon = {id: "c", type: "weapon", sort: 1};
  const items = lootItems({items: [gear, natural, weapon, {id: "d", type: "skill"}]});
  assert.deepEqual(items, [gear, weapon]);
  let progress = searchProgress(items);
  progress = advanceSearch(progress, 350);
  assert.equal(progress.elapsed, 350);
  progress = searchProgress(items, progress);
  progress = advanceSearch(progress, progress.duration - 350);
  assert.deepEqual(progress.revealed, ["a"]);
  progress = searchProgress(items, progress);
  assert.equal(progress.pending, "c");
  assert.equal(progress.elapsed, 0);
  assert.equal(isLootToken({actor: {type: "npc"}, flags: {[ID]: {loot: {enabled: true}}}}), true);
  assert.equal(searchProgress(items, {}, () => 0).duration, 650);
  assert.equal(searchProgress(items, {}, () => 1).duration, 1800);
});

test("loot sounds use world defaults per cue on Loot actors and lootable NPCs", () => {
  const defaults = {open: "generic-open.ogg", close: "generic-close.ogg", search: "generic-loop*.ogg"};
  const loot = {actor: {type: LOOT, flags: {[ID]: {loot: {sounds: {open: "chest.ogg", close: "", search: " "}}}}}};
  assert.deepEqual(lootAudio(loot, defaults), {...defaults, open: "chest.ogg"});
  loot.actor.flags[ID].loot.mutedSounds = {open: true, close: true, search: false};
  assert.deepEqual(lootAudio(loot, defaults), {...defaults, open: "", close: ""});
  const npc = {actor: {type: "npc"}, flags: {[ID]: {loot: {enabled: true, sounds: {close: "corpse.ogg"}}}}};
  assert.equal(isLootToken(npc), true);
  assert.deepEqual(lootAudio(npc, defaults), {...defaults, close: "corpse.ogg"});
  assert.deepEqual(lootAudio({actor: {type: "npc"}}, defaults), defaults);
});

test("Loot token artwork follows local and remote windows, with lock taking priority", async () => {
  const original = {game: globalThis.game, canvas: globalThis.canvas, Hooks: globalThis.Hooks, foundry: globalThis.foundry};
  const hooks = new Map();
  const messages = [];
  const users = new Map([["player", {id: "player", active: true}]]);
  const loot = {images: {opened: "open.webp", locked: "locked.webp"}};
  const actor = {type: LOOT, flags: {[ID]: {loot}}};
  const document = {actor, uuid: "Scene.test.Token.loot", texture: {src: "closed.webp"}};
  const token = {actor, document, texture: "closed.webp", mesh: {texture: "closed.webp"}, renderFlags: {set() {}}};
  document.object = token;
  let receive;
  let finishOpen;
  globalThis.game = {user: {id: "gm"}, users, socket: {
    on(_channel, listener) { receive = listener; }, emit(_channel, message) { messages.push(message); }
  }};
  globalThis.Hooks = {on: (hook, callback) => hooks.set(hook, callback)};
  globalThis.canvas = {ready: true, tokens: {placeables: [token]}};
  globalThis.foundry = {canvas: {async loadTexture(path) {
    return path === "open.webp" ? new Promise(resolve => { finishOpen = () => resolve(path); }) : path;
  }}};
  const root = {}, nested = {};
  const settled = () => new Promise(resolve => setImmediate(resolve));
  try {
    installLootArtwork();
    assert.equal(messages.at(-1).kind, "lootArtworkQuery");
    setLootWindowArtwork(document, root, true);
    assert.deepEqual(messages.at(-1).tokens, [document.uuid]);
    loot.locked = true;
    hooks.get("updateToken")(document);
    finishOpen();
    await settled();
    assert.equal(token.mesh.texture, "locked.webp");
    loot.locked = false;
    hooks.get("updateToken")(document);
    finishOpen();
    await settled();
    assert.equal(token.mesh.texture, "open.webp");

    setLootWindowArtwork(document, nested, true);
    setLootWindowArtwork(document, root, false);
    assert.equal(token.mesh.texture, "open.webp");
    receive({kind: "lootArtworkPresence", user: "player", tokens: [document.uuid]});
    setLootWindowArtwork(document, nested, false);
    assert.deepEqual(messages.at(-1).tokens, []);
    assert.equal(token.mesh.texture, "open.webp");
    token.mesh.texture = "closed.webp";
    hooks.get("drawToken")(token);
    finishOpen();
    await settled();
    assert.equal(token.mesh.texture, "open.webp");
    hooks.get("userConnected")(users.get("player"), false);
    assert.equal(token.mesh.texture, "closed.webp");
    assert.equal(document.texture.src, "closed.webp");

    delete loot.images.locked;
    loot.locked = true;
    hooks.get("updateToken")(document);
    assert.equal(token.mesh.texture, "closed.webp");
  } finally {
    Object.assign(globalThis, original);
  }
});

test("overall search advances within an item and retains completed work after loot is removed", () => {
  const items = [{id: "first"}, {id: "second"}, {id: "third"}];
  let progress = searchProgress(items, {}, () => 0);
  let overall = overallSearch(items, progress, progress.duration / 2);
  assert.equal(overall.fraction, 1 / 6);
  assert.equal(overall.next, 1 / 3);
  progress = advanceSearch(progress, progress.duration);
  progress = searchProgress(items, progress, () => 1);
  overall = overallSearch(items, progress, progress.duration / 2);
  assert.equal(overall.fraction, 0.5);
  const remainingItems = items.slice(1);
  progress = searchProgress(remainingItems, progress);
  assert.equal(overallSearch(remainingItems, progress, progress.duration / 2).fraction, 0.5);
  assert.equal(overallSearch([], searchProgress([], progress), 0).fraction, 1);
});

test("dedicated Loot actors keep Unplaced items out of the loot and out of layout conversion", () => {
  const loot = {type: LOOT, name: "Supply cache"};
  assert.ok(isLootToken({actor: loot}));
  const direct = (id, type = "gear", extra = {}) => ({id, type, name: id, system: {weight: 1000, quantity: 100}, ...extra});
  const listed = {kind: "grid", container: LOOT_ROOT};
  const food = direct("food", "gear", {flags: {[ID]: {placement: listed}}});
  const bag = direct("bag", CONTAINER, {flags: {[ID]: {placement: listed}}});
  const nested = direct("gem", "gear", {flags: {[ID]: {placement: {kind: "grid", container: bag.id, x: 0, y: 0}}}});
  const large = direct("large", "weapon", {flags: {[ID]: {item: {width: 5, height: 5}, placement: listed}}});
  const coins = direct("coins");
  const items = [food, bag, nested, large, coins];
  loot.items = items;
  const list = lootStorage(loot);
  const original = buildState(items, [], new Map(), false, list);
  assert.equal(list.list, true);
  assert.equal(findSpace(original, large).container, LOOT_ROOT);
  assert.deepEqual(lootItems(loot, null, original), [bag, food, large]);
  assert.deepEqual(unplacedLootItems(original), [coins]);
  const root = lootStorage(loot, {enabled: true, pattern: ["##", ".#"]});
  const changes = fitLootGrid(items, original, root);
  const state = buildState(items, [], changes, false, root);
  assert.ok(changes.has(food.id) && changes.has(bag.id));
  assert.equal(changes.get(large.id).kind, "loose");
  assert.ok(!changes.has(nested.id) && !changes.has(coins.id));
  assert.match(gridError(state, large, {kind: "grid", container: LOOT_ROOT, x: 0, y: 0}), /beyond/);
  assert.deepEqual(lootItems(loot, null, state), [bag, food]);
  assert.deepEqual(lootItems(loot, bag.id, state), [nested]);
  assert.deepEqual(unplacedLootItems(state), [coins, large]);

  for (const item of items) if (changes.has(item.id)) item.flags[ID].placement = changes.get(item.id);
  const rejected = direct("rejected", "gear", {
    flags: {[ID]: {placement: {...listed, x: 4, y: 4}}}
  });
  items.push(rejected);
  const current = buildState(items, [], new Map(), false, root);
  const expanded = lootStorage(loot, {enabled: true, width: 6, height: 6});
  for (const target of [list, expanded]) {
    const changed = fitLootGrid(items, current, target);
    assert.deepEqual([...changed.keys()], [rejected.id]);
    assert.equal(changed.get(rejected.id).kind, "loose");
    const updated = buildState(items, [], changed, false, target);
    assert.deepEqual(lootItems(loot, null, updated), [bag, food]);
    assert.deepEqual(unplacedLootItems(updated), [coins, large, rejected]);
  }
});

test("GM loot service resumes individual searches, validates access, and transfers revealed items", async () => {
  const saved = {game: globalThis.game, Hooks: globalThis.Hooks, fromUuidSync: globalThis.fromUuidSync,
    fromUuid: globalThis.fromUuid, foundry: globalThis.foundry};
  const realNow = Date.now;
  const realRandom = Math.random;
  let now = 10000;
  let sequence = 0;
  const docs = new Map(), responses = new Map();
  class Items extends Map {
    [Symbol.iterator]() { return this.values(); }
    get contents() { return [...this.values()]; }
  }
  const scene = {id: "scene", uuid: "Scene.scene", grid: {size: 100, distance: 5, type: 1}};
  const actor = (uuid, type) => ({uuid, type, system: {}, isOwner: true, items: new Items(),
    prepareData() {},
    testUserPermission: user => user.isGM || uuid === user.character,
    async createEmbeddedDocuments(_type, data) {
      invalidateInventory(this);
      return data.map(source => {
        const item = {...source, id: source._id, actor: this};
        item.toObject = () => ({_id: item.id, type: item.type, name: item.name,
          system: structuredClone(item.system), flags: structuredClone(item.flags)});
        this.items.set(item.id, item);
        return item;
      });
    },
    async updateEmbeddedDocuments(_type, updates) {
      invalidateInventory(this);
      return updates.map(update => {
        const item = this.items.get(update._id);
        item.system.quantity = update["system.quantity"];
        return item;
      });
    },
    async deleteEmbeddedDocuments(_type, ids) {
      invalidateInventory(this);
      return ids.map(id => {
        const item = this.items.get(id);
        this.items.delete(id);
        return item;
      });
    }});
  const npc = actor("Actor.npc", "npc");
  const character = actor("Actor.player", "character");
  const token = {id: "npc", uuid: "Scene.scene.Token.npc", name: "Loot", parent: scene,
    actor: npc, flags: {[ID]: {loot: {enabled: true, sounds: {search: "loop.ogg"}}}}, x: 100, y: 0, width: 1, height: 1};
  const looter = {uuid: "Scene.scene.Token.player", parent: scene, actor: character, x: 0, y: 0, width: 1, height: 1};
  docs.set(token.uuid, token);
  docs.set(looter.uuid, looter);
  docs.set(character.uuid, character);
  docs.set(npc.uuid, npc);
  const makeItem = (id, type, extra = {}) => {
    const item = {id, type, name: id, actor: npc, system: {quantity: 3, equipStatus: 3}, flags: {}, ...extra};
    item.toObject = () => ({_id: id, type, name: id, system: structuredClone(item.system), flags: structuredClone(item.flags)});
    npc.items.set(id, item);
    invalidateInventory(npc);
    return item;
  };
  makeItem("a", "armor");
  makeItem("b", "weapon", {flags: {[ID]: {naturalWeapon: true}}});
  makeItem("c", "gear");
  const user = (id, isGM = false) => ({id, isGM, active: true, character: character.uuid, flags: {},
    getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async setFlag(scope, path, value) {
      const [key, subkey] = path.split(".");
      this.flags[scope] ??= {};
      (this.flags[scope][key] ??= {})[subkey] = structuredClone(value);
    }});
  const gm = user("gm", true), alice = user("alice"), bob = user("bob");
  const users = new Map([gm, alice, bob].map(user => [user.id, user]));
  users.activeGM = gm;
  let listener;
  const hooks = new Map();
  globalThis.Hooks = {on(event, callback) { hooks.set(event, callback); }};
  globalThis.fromUuidSync = uuid => docs.get(uuid);
  globalThis.fromUuid = async uuid => docs.get(uuid);
  const soundSettings = {soundRules: [], soundDefault: {drag: "pickup.ogg", place: "reveal.ogg", equip: "equip.ogg"},
    lootSoundDefaults: {open: "default-open.ogg", close: "default-close.ogg", search: "default-loop.ogg"}};
  globalThis.game = {user: gm, users, settings: {get: (_scope, key) => soundSettings[key] ?? false},
    socket: {on(channel, callback) { listener = callback; }, emit(channel, message) {
      if (message.kind === "response") {
        const response = responses.get(message.id);
        responses.delete(message.id);
        if (message.error) response.reject(new Error(message.error));
        else response.resolve(message.result);
      }
    }}};
  globalThis.foundry = {documents: {async modifyBatch(operations) {
    for (const {action, parent, data, ids} of operations) {
      if (action === "create") await parent.createEmbeddedDocuments("Item", data);
      else await parent.deleteEmbeddedDocuments("Item", ids);
    }
  }}, applications: {ux: {TextEditor: {implementation: {async enrichHTML(text, options) {
    assert.equal(options.secrets, false);
    return text;
  }}}}}, utils: {randomID: () => "new" + ++sequence, mergeObject(target, update) {
    for (const [path, value] of Object.entries(update)) {
      const keys = path.split(".");
      let node = target;
      for (const key of keys.slice(0, -1)) node = node[key] ??= {};
      node[keys.at(-1)] = value;
    }
    return target;
  }}};
  const send = (user, action, item, options = {}) => new Promise((resolve, reject) => {
    const id = "request" + ++sequence;
    responses.set(id, {resolve, reject});
    listener({kind: "request", id, user: user.id, token: token.uuid, looter: looter.uuid, action, item, ...options});
  });
  Date.now = () => now;
  Math.random = () => (1000 - 650) / (1800 - 650);
  try {
    installInventoryCaching(npc);
    npc.prepareData();
    installLootService();
    const initial = await send(alice, "open");
    assert.deepEqual(initial.sounds, {open: "default-open.ogg", close: "default-close.ogg", search: "loop.ogg"});
    assert.equal(initial.items.length, 2);
    assert.ok(initial.items.every(item => item.hidden && !item.id && !item.name));
    now += 400;
    alice.active = false;
    hooks.get("userConnected")(alice, false);
    now += 10000;
    alice.active = true;
    const resumed = await send(alice, "open");
    assert.equal(resumed.remaining, 600);
    assert.equal((await send(bob, "open")).remaining, 1000);
    now += 600;
    const partialResponse = await send(alice, "step", undefined, {frame: resumed.frame});
    assert.equal(partialResponse.items, undefined);
    assert.deepEqual(partialResponse.patches.map(({index}) => index), [0, 1]);
    assert.equal(partialResponse.patches[0].item.id, "a");
    assert.equal(partialResponse.patches[0].item.revealSound, "reveal.ogg");
    assert.equal(partialResponse.patches[1].item.searching, true);
    let result = await send(bob, "step", undefined, {frame: resumed.frame});
    assert.ok(result.items.every(item => item.hidden));
    assert.equal(result.remaining, 400);
    await assert.rejects(send(alice, "take", "c"), /Search this item/);
    looter.x = 500;
    await assert.rejects(send(alice, "refresh"), /next to/);
    looter.x = 0;
    await send(alice, "take", "a");
    assert.equal(npc.items.has("a"), false);
    assert.equal(character.items.size, 1);
    assert.equal([...character.items][0].system.quantity, 3);
    now += 1000;
    result = await send(alice, "step");
    assert.deepEqual(result.items.map(item => item.id), ["c"]);
    assert.equal(result.pending, false);
    assert.equal(npc.items.has("b"), true);
    const pack = makeItem("d", CONTAINER, {flags: {[ID]: {item: {container: {pattern: ["###", "#.#", "###"]}}}}});
    makeItem("e", "gear", {img: "icons/loot.png", system: {quantity: 3, equipStatus: 1, description: "<p>Inside the pack</p>"},
      flags: {[ID]: {item: {width: 2, height: 1, fillImage: true},
        placement: {kind: "grid", container: "d", x: 0, y: 0, rotated: 3}}}});
    result = await send(alice, "refresh");
    assert.equal(result.items.length, 2, "Nested contents must appear only inside their container.");
    await assert.rejects(send(bob, "open", undefined, {container: "d"}), /Search the container/);
    now += 1000;
    result = await send(alice, "step");
    assert.equal(result.items.find(item => item.id === "d").container, true);
    result = await send(alice, "open", undefined, {container: "d"});
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].hidden, true);
    assert.deepEqual(result.grid.pattern, ["###", "#.#", "###"]);
    assert.deepEqual(result.items[0].footprint, {x: 0, y: 0, width: 1, height: 2, rotated: 3});
    assert.equal(result.items[0].name, undefined);
    assert.equal(result.items[0].id, undefined);
    assert.equal(result.items[0].img, "icons/loot.png");
    assert.equal(result.items[0].fillImage, true);
    assert.equal(result.overall.fraction, 0);
    now += 1000;
    result = await send(alice, "step", undefined, {container: "d"});
    assert.equal(result.items[0].id, "e");
    assert.deepEqual(result.items[0].footprint, {x: 0, y: 0, width: 1, height: 2, rotated: 3});
    assert.equal(result.overall.fraction, 1);
    pack.flags[ID].item.container.layout = "list";
    invalidateInventory(npc);
    assert.equal((await send(alice, "refresh", undefined, {container: "d"})).grid, null);
    pack.flags[ID].item.container.layout = "grid";
    invalidateInventory(npc);
    const detail = await send(alice, "describe", "e", {container: "d"});
    assert.match(detail.description, /Inside the pack/);
    await send(alice, "take", "e", {container: "d", quantity: 1});
    assert.equal(npc.items.get("e").system.quantity, 2);
    const split = [...character.items].find(item => item.name === "e");
    assert.equal(split.system.quantity, 1);
    assert.equal(split.flags[ID].placement.rotated, 3);
    assert.equal((await send(alice, "refresh", undefined, {container: "d"})).overall.fraction, 1);
    await assert.rejects(send(alice, "take", "e", {container: "d", quantity: 9}), /stack changed/);
    assert.equal(npc.items.get("e").system.quantity, 2);
    await send(alice, "take", "e", {container: "d", quantity: 2});
    assert.equal(npc.items.has("e"), false);
    assert.equal((await send(alice, "refresh", undefined, {container: "d"})).overall.fraction, 1);
    npc.type = LOOT;
    npc.flags = {[ID]: {loot: {grid: {enabled: true, width: 4, height: 4}}}};
    invalidateInventory(npc);
    assert.deepEqual((await send(alice, "refresh")).items, []);
    await assert.rejects(send(alice, "take", "c"), /Search this item/);
    await assert.rejects(send(alice, "open", undefined, {container: "d"}), /no longer available/);
    npc.flags[ID].loot.locked = true;
    for (const user of [alice, gm]) {
      for (const action of ["open", "refresh", "step", "take", "describe", "deposit", "transfer"]) {
        await assert.rejects(send(user, action, "c"), /loot is locked/);
      }
    }
    await send(alice, "pause");
    npc.flags[ID].loot.locked = false;
    assert.deepEqual((await send(alice, "open")).items, []);

    const held = [...character.items].find(item => item.name === "a");
    const heldUuid = `${character.uuid}.Item.${held.id}`;
    docs.set(heldUuid, held);
    assert.equal(npc.testUserPermission(alice, "OWNER"), false);
    await assert.rejects(send(alice, "deposit", heldUuid, {drop: {kind: "grid", x: 4, y: 0}}), /beyond/);
    assert.equal(character.items.get(held.id), held);
    await send(alice, "deposit", heldUuid, {drop: {kind: "grid", x: 2, y: 3}});
    assert.equal(character.items.has(held.id), false);
    const [placed] = (await send(alice, "refresh")).items;
    assert.equal(placed.name, "a");
    assert.deepEqual([placed.footprint.x, placed.footprint.y], [2, 3]);
    await assert.rejects(send(bob, "transfer", placed.id, {destination: character.uuid}), /Search this item/);
    await assert.rejects(send(alice, "transfer", placed.id, {destination: npc.uuid}), /cannot move loot/);

    const returned = [...character.items].find(item => item.name === "e");
    const swapped = await send(alice, "transfer", placed.id, {destination: character.uuid, drop: {other: returned.id}});
    assert.equal(swapped.sound, "reveal.ogg");
    assert.equal(npc.items.has(placed.id), false);
    assert.equal(character.items.has(returned.id), false);
    assert.equal([...character.items].find(item => item.name === "a").system.quantity, 3);
    const [replacement] = (await send(alice, "refresh")).items;
    assert.equal(replacement.name, "e");
    assert.deepEqual([replacement.footprint.x, replacement.footprint.y], [2, 3]);

    npc.flags[ID].loot.grid.enabled = false;
    invalidateInventory(npc);
    const incoming = [...character.items].find(item => item.name === "a");
    const incomingUuid = `${character.uuid}.Item.${incoming.id}`;
    docs.set(incomingUuid, incoming);
    await send(alice, "deposit", incomingUuid, {drop: {kind: "container", other: replacement.id}});
    const list = await send(alice, "refresh");
    assert.equal(list.grid, null);
    assert.deepEqual(list.items.map(item => item.name), ["a"]);
    assert.equal(character.items.has(incoming.id), false);
    await send(alice, "transfer", list.items[0].id, {destination: character.uuid, drop: {kind: "loose"}, quantity: 1});
    assert.equal(npc.items.get(list.items[0].id).system.quantity, 2);
    assert.equal([...character.items].find(item => item.name === "a").system.quantity, 1);
    const equipped = await send(alice, "transfer", list.items[0].id,
      {destination: character.uuid, drop: {kind: "slot", slot: "main-hand"}});
    assert.equal(equipped.sound, "equip.ogg");
  } finally {
    Date.now = realNow;
    Math.random = realRandom;
    Object.assign(globalThis, saved);
  }
});
