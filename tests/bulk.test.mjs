import assert from "node:assert/strict";
import test from "node:test";
import {bulkCapacity, bulkContainerError, bulkEnabled, bulkLimits, bulkMaximumError, bulkTotals, bulkValue,
  formatBulk, parseBulk, weightToBulk, wholeBulk} from "../scripts/bulk.mjs";
import {buildState, CONTAINER, DEFAULT_SLOTS, gridError, ID, PAPER_DOLL_DEFAULT, paperDollConfiguration, planMove} from "../scripts/model.mjs";
import {checkBulkPlacementUpdate, checkQuantityUpdate, inventory, move, prepareCarriedItems} from "../scripts/actions.mjs";
import {installInventoryCaching} from "../scripts/inventory-cache.mjs";
import exportedInventory from "./fixtures/bulk-carried-armor.json" with {type: "json"};

const values = {bulkEnabled: true, equippedWeight: true, weightUnit: "imperial"};
globalThis.game = {settings: {get: (_module, key) => values[key]}, user: {isGM: false}};
const slot = name => ({kind: "slot", slot: name});
const cell = (id, x = 0) => ({kind: "grid", container: id, x, y: 0});
function item(id, value = "—", placement, {type = "gear", quantity = 1, container, ...bulk} = {}) {
  return {id, name: id, type, system: {equipStatus: placement?.kind === "stored" ? 0 : 1, quantity},
    flags: {[ID]: {placement, item: {bulk: {value, ...bulk}, container}}}};
}
const pack = (id = "pack", config = {}, placement = slot("backpack")) => item(id, "—", placement,
  {type: CONTAINER, container: {layout: "list", ...config}});
const state = items => buildState(items, DEFAULT_SLOTS);
const actor = (items = [], strength = {sides: 4}) => ({type: "character", name: "Hero", uuid: "Actor.hero", isOwner: true,
  items: {contents: items, get: id => items.find(item => item.id === id)}, system: {attributes: {strength: {die: strength}}}});

test("Bulk defaults are optional, parse explicit values, and convert pounds and kilograms at boundaries", () => {
  assert.equal(bulkEnabled(), true);
  for (const [weight, expected] of [[0, 0], [0.099, 0], [0.1, 0.1], [4.999, 0.1], [5, 1], [10, 1], [10.01, 2], [20, 2]]) {
    assert.equal(weightToBulk(weight), expected);
    assert.equal(weightToBulk(weight / 2.20462262185, "metric"), expected);
  }
  for (const [value, expected] of [["—", 0], ["-", 0], ["0", 0], ["l", 0.1], [" 2 ", 2], ["", undefined]]) assert.equal(parseBulk(value), expected);
  for (const invalid of ["-1", "0.5", "word", "Infinity"]) assert.ok(Number.isNaN(parseBulk(invalid)));
  assert.equal(bulkCapacity({limit: 40}), 4);
  assert.equal(bulkCapacity({limit: 40, bulkLimit: 0}), 0);
});

test("Better Combat attachments count toward their host’s Bulk without taking a hand slot", () => {
  const combat = "swade-better-combat";
  globalThis.game.modules = new Map([[combat, {api: {mountParent() {}}}]]);
  try {
    const host = item("host", "2", slot("main-hand"), {type: "weapon"});
    const mounted = item("mounted", "1", slot("off-hand"), {type: "weapon"});
    const scope = item("scope", "L", undefined, {type: `${combat}.attachment`});
    for (const child of [mounted, scope]) child.flags[combat] = {mountedTo: host.id};
    const equipped = state([mounted, scope, host]);
    assert.equal(equipped.occupants.has("off-hand"), false);
    assert.deepEqual(equipped.attachedItems.get(host.id), [mounted, scope]);
    assert.equal(bulkTotals(equipped).carried, 3.1);
    delete mounted.flags[combat];
    const detached = state([mounted, scope, host]);
    assert.equal(detached.occupants.get("off-hand"), mounted);
    assert.equal(bulkTotals(detached).carried, 3.1);
  } finally {
    delete globalThis.game.modules;
  }
});

test("exported carried pads contribute 2 Bulk and the backpack's existing 50% discount applies automatically", () => {
  const items = structuredClone(exportedInventory.items);
  const hero = actor(items);
  const armor = items.find(item => item.type === "armor");
  const backpack = items.find(item => item.type === CONTAINER);
  assert.equal(armor.system.equipStatus, 1);
  assert.equal(backpack.flags[ID].item.container.factor, 0.5);
  assert.equal(formatBulk(bulkTotals(inventory(hero)).carried, true), "1, 1L");
  const config = backpack.flags[ID].item.container;
  config.bulkReduction = "percent";
  assert.equal(formatBulk(bulkTotals(inventory(hero)).carried, true), "1, 1L");
  config.bulkFactor = 0.75;
  assert.equal(formatBulk(bulkTotals(inventory(hero)).carried, true), "1, 6L");
  assert.equal(config.factor, 0.5, "Bulk edits preserve the physical-weight percentage");
  config.bulkReduction = "none";
  assert.equal(formatBulk(bulkTotals(inventory(hero)).carried, true), "2, 1L");
  const changes = planMove(items, DEFAULT_SLOTS, armor, slot("torso"));
  assert.equal(formatBulk(bulkTotals(buildState(items, DEFAULT_SLOTS, changes)).carried, true), "1, 1L");
});

test("prepared actors reuse inventory snapshots and invalidate for item/actor preparation, settings and exceptions", () => {
  class PreparedActor {
    prepareData(callback) { return callback?.(); }
  }
  class PreparedItem {
    prepareData(callback) { return callback?.(); }
  }
  installInventoryCaching(PreparedActor.prototype, PreparedItem.prototype);
  const hero = Object.assign(new PreparedActor(), actor(structuredClone(exportedInventory.items)));
  hero.prepareData();
  const first = inventory(hero);
  assert.equal(inventory(hero), first);
  const armor = hero.items.contents.find(item => item.type === "armor");
  const armorDocument = Object.assign(new PreparedItem(), armor, {actor: hero});
  armorDocument.prepareData(() => { armor.flags[ID].item.bulk.value = "4"; });
  const updated = inventory(hero);
  assert.notEqual(updated, first);
  assert.equal(formatBulk(bulkTotals(updated).carried, true), "2, 1L");
  values.equippedWeight = false;
  assert.notEqual(inventory(hero), updated);
  values.equippedWeight = true;
  const beforeReset = inventory(hero);
  hero.prepareData();
  assert.notEqual(inventory(hero), beforeReset);
  const beforeError = inventory(hero);
  assert.throws(() => armorDocument.prepareData(() => { throw new Error("failed preparation"); }));
  assert.notEqual(inventory(hero), beforeError);
});

test("PCs inherit world paper doll changes and existing personal layouts keep their slots and groups", () => {
  class PreparedActor {
    prepareData() {}
  }
  installInventoryCaching(PreparedActor.prototype);
  const hero = Object.assign(new PreparedActor(), actor());
  hero.prepareData();
  const initial = inventory(hero);
  const world = {slots: [{id: "feet"}], slotGroups: [{id: "rings"}], paperDoll: {image: "world.webp"}};
  values[PAPER_DOLL_DEFAULT] = world;
  try {
    assert.deepEqual(paperDollConfiguration(hero), world);
    const updated = inventory(hero);
    assert.notEqual(updated, initial);
    assert.equal(updated.slots.has("feet"), true);
    assert.equal(inventory(hero), updated);
    const personal = {slots: [{id: "shoulders"}], paperDoll: {image: "personal.webp"}};
    hero.flags = {[ID]: personal};
    assert.deepEqual(paperDollConfiguration(hero), {...personal, slotGroups: []});
    assert.equal(inventory(hero).slots.has("shoulders"), true);
    assert.deepEqual(paperDollConfiguration({type: "npc"}).slots, DEFAULT_SLOTS);
  } finally {
    delete values[PAPER_DOLL_DEFAULT];
  }
});

test("equipped Bulk honors the existing option, overrides, and automatic armor weight", () => {
  const armor = item("armor", "", slot("torso"), {type: "armor"});
  armor.system.weight = 20;
  assert.equal(bulkValue(armor), 2);
  assert.equal(bulkValue(armor, true), 1);
  armor.flags[ID].item.bulk.value = "3";
  assert.equal(bulkValue(armor, true), 2);
  armor.flags[ID].item.bulk.equipped = "L";
  assert.equal(bulkValue(armor, true), 0.1);
  values.equippedWeight = false;
  assert.equal(bulkValue(armor, true), 3);
  values.equippedWeight = true;
});

test("armor uses full Bulk in storage or hands and reduced Bulk only when worn", () => {
  const p = pack();
  const armor = item("armor", "4", cell("pack"), {type: "armor"});
  armor.system.locations = {torso: true};
  assert.equal(bulkTotals(state([p, armor])).carried, 4);
  for (const hand of ["main-hand", "off-hand"]) {
    armor.flags[ID].placement = slot(hand);
    assert.equal(bulkTotals(state([p, armor])).carried, 4);
  }
  armor.flags[ID].placement = slot("torso");
  armor.system.equipStatus = 3;
  assert.equal(bulkTotals(state([p, armor])).carried, 2);
  values.equippedWeight = false;
  assert.equal(bulkTotals(state([p, armor])).carried, 4);
  values.equippedWeight = true;
});

test("Carried armor keeps its full Bulk despite a saved body slot; move previews use the planned status", () => {
  const p = pack();
  const armor = item("armor", "2", slot("torso"), {type: "armor", equipped: "1"});
  armor.system.locations = {torso: true};
  armor.system.equipStatus = 1;
  const light = item("light", "L", cell("pack"));
  const items = [p, armor, light];
  assert.equal(formatBulk(bulkTotals(state(items)).carried, true), "2, 1L");
  const worn = buildState(items, DEFAULT_SLOTS, planMove(items, DEFAULT_SLOTS, armor, slot("torso")));
  assert.equal(formatBulk(bulkTotals(worn).carried, true), "1, 1L");
  armor.system.equipStatus = 3;
  assert.equal(formatBulk(bulkTotals(state(items)).carried, true), "1, 1L");
  const carried = buildState(items, DEFAULT_SLOTS, planMove(items, DEFAULT_SLOTS, armor, cell("pack", 1)));
  assert.equal(formatBulk(bulkTotals(carried).carried, true), "2, 1L");
});

test("light items pool across containers and bundles without rounding away split stacks", () => {
  const a = pack("a"), b = pack("b", {}, slot("belt"));
  const first = item("first", "L", cell("a"), {quantity: 9});
  const second = item("second", "L", cell("b"), {quantity: 1});
  assert.equal(wholeBulk(bulkTotals(state([a, b, first, second])).carried), 1);
  const shot = item("shot", "L", cell("a"), {quantity: 97, per: 10});
  const other = item("other", "L", cell("b"), {quantity: 3, per: 10});
  const total = bulkTotals(state([a, b, shot, other])).carried;
  assert.equal(wholeBulk(total), 1);
  assert.equal(formatBulk(total, true), "1, 0L");
  assert.equal(formatBulk(7.9, true), "7, 9L");
});

test("Unplaced, stored hierarchies and natural weapons do not contribute carried Bulk", () => {
  const p = pack(), worn = item("sword", "1", slot("main-hand"));
  const unplaced = pack("unplaced", {}, undefined);
  // Explicitly loose because the pack helper defaults its placement.
  unplaced.flags[ID].placement = {kind: "loose"};
  const stored = pack("stored", {}, {kind: "stored"});
  const natural = item("claws", "100", slot("off-hand"), {type: "weapon"});
  natural.flags[ID].naturalWeapon = true;
  const s = state([p, worn, unplaced, stored, natural, item("a", "2", cell("pack")),
    item("b", "20", cell("unplaced")), item("c", "20", cell("stored")), item("d", "50")]);
  assert.equal(bulkTotals(s).carried, 3);
});

test("container capacity precedes its discount and saved overloaded contents remain accessible", () => {
  const p = pack("pack", {bulkLimit: 4, bulkReduction: "flat", bulkIgnored: 2});
  const contents = item("contents", "4", cell("pack"));
  let s = state([p, contents]);
  assert.equal(bulkTotals(s).contents.get("pack"), 4);
  assert.equal(bulkTotals(s).carried, 2);
  assert.match(gridError(s, item("extra", "1"), cell("pack")), /Bulk capacity/);
  const overloaded = item("contents", "6", cell("pack"));
  s = state([p, overloaded]);
  assert.equal(s.gridItems.get("pack")[0].item, overloaded);
  assert.equal(bulkTotals(s).carried, 4);
  assert.doesNotThrow(() => planMove([p, overloaded], DEFAULT_SLOTS, overloaded, {kind: "loose"}, s));
});

test("ordinary nested reductions stop, special reductions persist, and ancestors enforce capacity", () => {
  const outer = pack("outer", {bulkLimit: 5});
  const inner = pack("inner", {bulkReduction: "percent", factor: 0.5}, slot("belt"));
  const contents = item("contents", "6", cell("inner"));
  assert.equal(bulkTotals(state([outer, inner, contents])).carried, 3);
  assert.throws(() => planMove([outer, inner, contents], DEFAULT_SLOTS, inner, cell("outer")), /Bulk capacity/);
  inner.flags[ID].item.container.bulkWhileNested = true;
  const changes = planMove([outer, inner, contents], DEFAULT_SLOTS, inner, cell("outer"));
  assert.equal(bulkTotals(buildState([outer, inner, contents], DEFAULT_SLOTS, changes)).carried, 3);
  inner.flags[ID].item.container.bulkWhileNested = false;
  outer.flags[ID].item.container.bulkLimit = 0;
  const next = buildState([contents, inner, outer], DEFAULT_SLOTS, changes);
  assert.equal(bulkTotals(next).carried, 6);
  assert.equal(bulkContainerError(state([outer, inner, contents]), next), "");
});

test("Bulk fit checks use the net change at a shared ancestor after flat and percentage reductions", () => {
  const outer = pack("outer", {bulkLimit: 4});
  const flat = pack("flat", {bulkWhileNested: true, bulkReduction: "flat", bulkIgnored: 2}, cell("outer"));
  const half = pack("half", {bulkWhileNested: true, bulkReduction: "percent", bulkFactor: 0.5}, cell("outer"));
  const moving = item("moving", "4", cell("flat"));
  const stationary = item("stationary", "2", cell("outer"));
  const items = [outer, flat, half, moving, stationary];
  const before = state(items);
  assert.equal(bulkTotals(before).contents.get(outer.id), 4);
  const target = cell(half.id);
  assert.equal(gridError(before, moving, target), "");
  const after = buildState(items, DEFAULT_SLOTS, planMove(items, DEFAULT_SLOTS, moving, target, before));
  assert.equal(bulkTotals(after).contents.get(outer.id), 4);
  assert.match(gridError(before, item("extra", "1"), target), /outer would exceed its Bulk capacity/);
});

test("Bulk fit checks account for ancestry through an attachment slot", () => {
  const outer = pack("outer", {bulkLimit: 2});
  const belt = item("belt", "—", cell(outer.id));
  belt.flags[ID].item.slots = [{id: "loop", types: ["*"]}];
  const attached = pack("attached", {}, slot("belt:loop"));
  const contents = item("contents", "2", cell(attached.id));
  const extra = item("extra", "1");
  const before = state([outer, belt, attached, contents, extra]);
  assert.equal(bulkTotals(before).contents.get(outer.id), 2);
  assert.equal(gridError(before, contents, cell(outer.id)), "");
  assert.match(gridError(before, extra, cell(attached.id)), /outer would exceed its Bulk capacity/);
});

test("preparing returned ammunition uses physical capacity when Bulk is disabled", () => {
  const previous = {CONFIG: globalThis.CONFIG, foundry: globalThis.foundry};
  globalThis.CONFIG = {SWADE: {CONST: {EQUIP_STATE: {CARRIED: 1}}}};
  globalThis.foundry = {utils: {
    randomID: () => "new-rounds",
    deepClone: structuredClone,
    mergeObject(data, updates) {
      const copy = structuredClone(data);
      copy.flags[ID].placement = updates[`flags.${ID}.placement`];
      return copy;
    }
  }};
  const host = actor([pack("bag", {limit: 1, bulkLimit: 1})]);
  const rounds = item("rounds", "2");
  rounds.system.weight = 0.2;
  try {
    assert.equal(prepareCarriedItems(host, [rounds])[0].flags[ID].placement, undefined);
    values.bulkEnabled = false;
    assert.equal(prepareCarriedItems(host, [rounds])[0].flags[ID].placement.container, "bag");
  } finally {
    values.bulkEnabled = true;
    Object.assign(globalThis, previous);
  }
});

test("Bulk capacity probes ignore an unrelated item whose saved grid cells are occupied", () => {
  const packItem = pack("pack", {layout: "grid", width: 3, height: 1, bulkLimit: 2});
  const outgoing = item("outgoing", "1", cell("pack"));
  const valid = item("valid", "1", cell("pack", 1));
  const rejected = item("rejected", "1", cell("pack", 1));
  const held = item("held", "1", slot("main-hand"));
  // A container forces the full capacity probe rather than the plain item check.
  held.flags[ID].item.container = {enabled: true};
  const items = [packItem, outgoing, valid, rejected, held];
  const changes = planMove(items, DEFAULT_SLOTS, outgoing, slot("main-hand"));
  const result = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(result.placements.has(rejected.id), false);
  assert.equal(result.placements.get(held.id).container, "pack");
  assert.equal(bulkTotals(result).contents.get(packItem.id), 2);
});

test("Strength steps, d12 modifiers and overrides determine the two thresholds", () => {
  for (const [sides, encumbered, maximum] of [[4, 5, 10], [6, 6, 11], [8, 7, 12], [10, 8, 13], [12, 9, 14]]) {
    assert.deepEqual(bulkLimits(actor([], {sides})), {encumbered, maximum});
  }
  const hero = actor([], {sides: 12, modifier: 1});
  hero.system.attributes.strength.encumbranceSteps = 2;
  assert.deepEqual(bulkLimits(hero), {encumbered: 12, maximum: 17});
  hero.flags = {[ID]: {bulkCapacity: {adjustment: -1}}};
  assert.deepEqual(bulkLimits(hero), {encumbered: 11, maximum: 16});
  hero.flags[ID].bulkCapacity = {encumbered: 3, maximum: 8};
  assert.deepEqual(bulkLimits(hero), {encumbered: 3, maximum: 8});
});

test("maximum capacity permits light remainders, GM overrides, and reducing an existing overload", () => {
  const p = pack(), hero = actor();
  const before = state([p]);
  const after = state([p, item("heavy", "10", cell("pack")), item("light", "L", cell("pack"), {quantity: 9})]);
  assert.equal(bulkMaximumError(hero, before, after), "");
  const overloaded = state([p, item("heavy", "11", cell("pack"))]);
  assert.match(bulkMaximumError(hero, before, overloaded), /maximum carrying/);
  assert.equal(bulkMaximumError(hero, before, overloaded, true), "");
  assert.equal(bulkMaximumError(hero, overloaded, after), "");
});

test("a rejected cross-actor transfer leaves the source intact; GM relay obeys the requesting player's limit", async () => {
  const p = pack(), hero = actor([p]);
  const source = item("heavy", "11");
  const origin = actor([source]); origin.uuid = "Actor.source"; source.actor = origin;
  source.toObject = () => ({_id: source.id, name: source.name, type: source.type, system: source.system, flags: source.flags});
  const oldFoundry = globalThis.foundry;
  globalThis.foundry = {utils: {randomID: () => "copied", mergeObject(target, update) {
    for (const [key, value] of Object.entries(update)) {
      const parts = key.split("."); let obj = target;
      for (const part of parts.slice(0, -1)) obj = obj[part] ??= {};
      obj[parts.at(-1)] = value;
    }
    return target;
  }}};
  game.user.isGM = true;
  try {
    await assert.rejects(move(hero, source, cell("pack"), {gmOverride: false}), /maximum carrying/);
    assert.equal(origin.items.get(source.id), source);
    assert.equal(hero.items.contents.length, 1);
  } finally { game.user.isGM = false; globalThis.foundry = oldFoundry; }
});

test("turning Bulk off restores physical container limits", () => {
  values.bulkEnabled = false;
  try {
    const p = pack("pack", {limit: 40, bulkLimit: 4});
    assert.equal(state([p]).grids.get("pack").limit, 40);
    assert.equal(bulkMaximumError(actor(), state([p]), state([p])), "");
  } finally { values.bulkEnabled = true; }
});

test("native quantity and equipment updates cannot bypass capacity; validated batch moves avoid partial-state checks", () => {
  const p = pack("pack", {bulkLimit: 3});
  const stack = item("stack", "1", cell("pack"), {quantity: 3});
  const loose = item("loose", "11", undefined, {type: "weapon"});
  const hero = actor([p, stack, loose]);
  for (const doc of hero.items.contents) {
    doc.actor = hero;
    doc.clone = changes => {
      const copy = {...doc, system: {...doc.system}, flags: structuredClone(doc.flags)};
      for (const [path, value] of Object.entries(changes)) {
        if (path === "system") Object.assign(copy.system, value);
        else {
          const keys = path.split("."); let obj = copy;
          for (const key of keys.slice(0, -1)) obj = obj[key] ??= {};
          obj[keys.at(-1)] = value;
        }
      }
      return copy;
    };
  }
  const warnings = [], oldUI = globalThis.ui;
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
  try {
    assert.equal(checkQuantityUpdate(stack, {system: {quantity: 4}}), false);
    assert.match(warnings.pop(), /Bulk capacity/);
    assert.equal(checkQuantityUpdate(stack, {system: {quantity: 2}}), undefined);
    assert.equal(checkBulkPlacementUpdate(loose, {"system.equipStatus": 4}), false);
    assert.match(warnings.pop(), /maximum carrying/);
    assert.equal(checkBulkPlacementUpdate(loose, {"system.equipStatus": 4}, {sgiBulkValidated: true}), undefined);
  } finally { globalThis.ui = oldUI; }
});
