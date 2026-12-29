import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTAINER, DEFAULT_SLOTS, ID, MONEY, bestSlotPlacement, buildState, contentsWeight, equipStatus, equippedWeightOf, findSpace, isHudInventoryItem,
  canEquipInSlot, canRepositionInGrid, containerQuantities, fitListContents, fitsSlot, gridDrop, gridError, loadedWeight,
  isActiveSlotItem, matchesInventoryQuery, planMove, replacementFits, repositionGridPair, slotItems, swapPlacements
} from "../scripts/model.mjs";
import {layeredArmorSources, layeredArmorStrength} from "../scripts/armor.mjs";
import {packGrids} from "../scripts/board.mjs";
import {cellKey, containerShape, displayedShape, serializeCells, shapeCells, traceCells} from "../scripts/container-shape.mjs";
import {firstSlotPosition, placeLayoutEntry, slotCells} from "../scripts/slot-layout.mjs";
import {canSplit, checkConfiguration, checkQuantityUpdate, duplicateItem, equip, grip, move, previewSwap, rotate, rotation, trySwap} from "../scripts/actions.mjs";
import {preserveTransferPlacement, transferActorDrop} from "../scripts/transfers.mjs";
import {soundPath} from "../scripts/sounds.mjs";
import {soundFlagSuggestions} from "../scripts/sound-flag-input.mjs";
import {installNativeDragPreview, previewPickup} from "../scripts/drag.mjs";
import {gridTarget, lootGridOccupancy, previewGridSwap} from "../scripts/grid-preview.mjs";

const slot = (slot, twoHands = false) => ({kind: "slot", slot, twoHands});
const cell = (container, x = 0, y = 0, rotated = false) => ({kind: "grid", container, x, y, rotated});

test("shields record the hand or grip selected in Grid Inventory", () => {
  const shield = {type: "shield", system: {equipStatus: 3}};
  assert.equal(equipStatus(shield, slot("main-hand")), 4);
  assert.equal(equipStatus(shield, slot("off-hand")), 2);
  assert.equal(equipStatus(shield, slot("off-hand", true)), 5);
});

function item(id, type, {config = {}, system = {}, placement} = {}) {
  return {id, name: id, type, system: {equipStatus: 1, ...system}, flags: {[ID]: {item: config, placement}}};
}

function bag(config = {}) {
  return item("bag", "gear", {config: {container: {enabled: true, width: 3, height: 2, ...config}},
    placement: slot("backpack")});
}

test("native compendium drags resolve the full footprint once and clear it after dropping", async () => {
  const original = {foundry: globalThis.foundry, CONFIG: globalThis.CONFIG};
  const callbacks = new Map();
  const doc = {addEventListener(name, callback, {capture} = {}) { callbacks.set(`${name}:${!!capture}`, callback); }};
  const row = {ownerDocument: doc, closest: () => row, addEventListener(_name, callback) { row.start = callback; }};
  const blade = item("blade", "weapon", {config: {width: 3, height: 2, footprint: ["###", ".#."]}});
  const data = {type: "Item", uuid: "Compendium.test.inventory.Item.blade"};
  let requests = 0;
  globalThis.foundry = {applications: {ux: {TextEditor: {implementation: {getDragEventData: event => event.data}}}}};
  globalThis.CONFIG = {Item: {documentClass: {async fromDropData(received) {
    assert.equal(received, data);
    requests++;
    return blade;
  }}}};
  try {
    installNativeDragPreview(doc);
    callbacks.get("dragstart:true")({target: row});
    row.start({data});
    callbacks.get("dragstart:false")({data});
    await Promise.resolve();
    assert.equal(requests, 1);
    assert.equal(previewPickup({target: row}).item, blade);
    callbacks.get("drop:true")();
    assert.equal(previewPickup({target: row}), undefined);
  } finally {
    Object.assign(globalThis, original);
  }
});

test("loot grid previews account for hidden footprints, painted holes, and swap rotation", () => {
  const container = "loot";
  const surface = {dataset: {sgiGrid: container}};
  const shape = {width: 4, height: 2, pattern: ["##.#", "####"]};
  const replaced = {id: "revealed", footprint: {x: 0, y: 0, width: 1, height: 1}};
  const hidden = {footprint: {x: 0, y: 1, width: 1, height: 1}};
  const state = lootGridOccupancy(container, shape, [replaced, hidden]);
  const blade = item("blade", "weapon", {config: {width: 1, height: 2}});
  const target = gridTarget(surface, {x: 1, y: 1}, blade, false, {x: 0, y: 1});
  assert.deepEqual(target, cell(container, 1, 0));
  assert.equal(replacementFits(state, blade, null, target), true);
  assert.equal(replacementFits(state, blade, null, cell(container, 2, 0)), false);
  assert.equal(replacementFits(state, blade, replaced, cell(container, 0, 0)), false);
  assert.deepEqual(previewGridSwap(state, blade, replaced, cell(container), false), cell(container, 0, 0, true));
});

test("attachment settings stow an incompatible occupant with its contents or send it to Unplaced", () => {
  const parent = bag({width: 1, height: 1});
  const host = parent.flags[ID].item;
  host.slots = [{id: "holster", types: [], containerOnly: true}];
  const holster = item("holster", CONTAINER, {placement: slot("bag:holster")});
  const cargo = item("cargo", "gear", {placement: cell("holster")});
  const actor = {type: "character", items: {contents: [parent, holster, cargo]}};
  const edited = structuredClone(parent);
  edited.flags[ID].item.slots[0].types = ["weapon"];
  edited.flags[ID].item.slots[0].containerOnly = false;
  const change = () => checkConfiguration(actor, DEFAULT_SLOTS, edited, {relocateAttachments: true});
  const path = `flags.${ID}.placement`;
  assert.deepEqual(checkConfiguration(actor, DEFAULT_SLOTS, parent, {relocateAttachments: true}), []);
  const [update] = change();
  assert.equal(update._id, "holster");
  assert.equal(update[path].container, "bag");
  const relocated = buildState([edited, holster, cargo], DEFAULT_SLOTS, new Map([["holster", update[path]]]));
  assert.equal(relocated.gridItems.get("holster")[0].item, cargo);

  actor.items.contents.push(item("blocker", "gear", {placement: cell("bag")}));
  assert.equal(change()[0][path].kind, "loose");
});

test("painted item footprints allow another item in the hole and rotate square shapes", () => {
  const pack = bag({width: 2, height: 2, pattern: ["##", ".#"]});
  const shape = item("shape", "gear", {config: {width: 2, height: 2, footprint: ["##", "#."]}});
  const sameSize = findSpace(buildState([pack], DEFAULT_SLOTS), shape);
  assert.deepEqual(sameSize, cell(pack.id, 0, 0, true));
  assert.match(gridError(buildState([pack], DEFAULT_SLOTS), shape, cell(pack.id)), /unpainted cell/);

  const solid = bag({width: 2, height: 2});
  shape.flags[ID].placement = cell(solid.id);
  const gem = item("gem", "gear", {placement: cell(solid.id, 1, 1)});
  const other = item("other", "gear");
  const state = buildState([solid, shape, gem], DEFAULT_SLOTS);
  assert.equal(state.gridItems.get(solid.id).length, 2);
  assert.match(gridError(state, other, cell(solid.id, 1, 1)), /occupied by gem/);
  assert.match(gridError(state, shape, sameSize), /occupied by gem/);
  assert.doesNotThrow(() => planMove([solid, shape, gem], DEFAULT_SLOTS, gem, {kind: "loose"}, state));
});

test("automatic placement and swaps can use either of the two new orientations", () => {
  const shape = item("holster", "gear", {config: {width: 2, height: 3, footprint: ["##", "#.", "#."]}});
  for (const [turn, pattern] of [[2, [".#", ".#", "##"]], [3, ["#..", "###"]]]) {
    const pack = bag({pattern});
    const state = buildState([pack], DEFAULT_SLOTS);
    const placement = cell(pack.id, 0, 0, turn);
    assert.deepEqual(findSpace(state, shape), placement);
  }
  const pack = bag({pattern: ["#..", "###"]});
  const other = item("small", "gear", {placement: cell(pack.id)});
  shape.flags[ID].placement = slot("main-hand");
  const swap = swapPlacements(buildState([pack, shape, other], DEFAULT_SLOTS), DEFAULT_SLOTS, shape, other);
  assert.deepEqual(swap.changes.get(shape.id), cell(pack.id, 0, 0, 3));
});

test("same-grid swaps match full planning without modifying the original occupancy", () => {
  const pack = bag({width: 5, height: 3, limit: 10, quantityLimit: 5});
  const shaped = item("shaped", "gear", {config: {width: 2, height: 2, footprint: ["##", "#."]},
    system: {weight: 3}, placement: cell(pack.id)});
  const small = item("small", "gear", {system: {weight: 2}, placement: cell(pack.id, 2, 0)});
  const blocker = item("blocker", "gear", {placement: cell(pack.id, 3, 1)});
  const items = [pack, shaped, small, blocker];
  const state = buildState(items, DEFAULT_SLOTS);
  const original = state.grids.get(pack.id).cells.slice();
  for (const rotated of [false, true, 2, 3]) {
    const full = swapPlacements(state, DEFAULT_SLOTS, shaped, small, rotated);
    assert.deepEqual(repositionGridPair(state, shaped, small, rotated), full?.changes ?? null);
    assert.deepEqual(state.grids.get(pack.id).cells, original);
  }
  const rejected = item("rejected", "gear", {placement: cell(pack.id)});
  const conflict = buildState([...items, rejected], DEFAULT_SLOTS);
  assert.equal(canRepositionInGrid(conflict, shaped, cell(pack.id, 1, 1)), false);
  assert.equal(repositionGridPair(conflict, shaped, small), undefined);
});

test("the cross-grid move shortcut respects quantity limits and defers weight-limited moves", () => {
  const pack = bag();
  const pouch = item("pouch", CONTAINER, {config: {container: {width: 2, height: 1, quantityLimit: 2}}});
  const itemToMove = item("gear", "gear", {placement: cell(pack.id), system: {quantity: 2}});
  const existing = item("existing", "gear", {placement: cell(pouch.id, 1)});
  const target = cell(pouch.id);
  const items = [pack, pouch, itemToMove, existing];
  const before = buildState(items, DEFAULT_SLOTS);
  assert.equal(canRepositionInGrid(before, itemToMove, target, {betweenGrids: true}), true);
  assert.match(gridError(before, itemToMove, target), /at most 2/);
  const clear = buildState(items.slice(0, -1), DEFAULT_SLOTS);
  assert.equal(gridError(clear, itemToMove, target), "");
  assert.deepEqual(planMove(items.slice(0, -1), DEFAULT_SLOTS, itemToMove, target, clear), new Map([[itemToMove.id, target]]));
  pouch.flags[ID].item.container.limit = 1;
  const limited = buildState(items.slice(0, -1), DEFAULT_SLOTS);
  assert.equal(canRepositionInGrid(limited, itemToMove, target, {betweenGrids: true}), false);
});

test("occupied equipment slots swap only when both items are eligible", () => {
  const sword = item("sword", "weapon", {placement: slot("main-hand")});
  const dagger = item("dagger", "weapon", {placement: slot("off-hand")});
  const state = buildState([sword, dagger], DEFAULT_SLOTS);
  const plan = swapPlacements(state, DEFAULT_SLOTS, sword, dagger);
  assert.equal(plan.next.occupants.get("main-hand"), dagger);
  assert.equal(plan.next.occupants.get("off-hand"), sword);

  const restricted = [{id: "gear-only", types: ["gear"]}, {id: "either", types: ["*"]}];
  const gear = item("gear", "gear", {placement: slot("gear-only")});
  dagger.flags[ID].placement = slot("either");
  assert.equal(swapPlacements(buildState([gear, dagger], restricted), restricted, gear, dagger), null);
});

test("grid swaps vacate both footprints, can rotate to fit, and never displace a third item", () => {
  const pack = bag({width: 3, height: 3, pattern: ["##.", ".#.", "..."], quantityLimit: 3});
  const long = item("long", "gear", {config: {width: 2}, system: {quantity: 2}, placement: cell("bag")});
  const short = item("short", "gear", {placement: cell("bag", 1, 1)});
  assert.equal(swapPlacements(buildState([pack, long, short], DEFAULT_SLOTS), DEFAULT_SLOTS, long, short), null);

  const right = item("right", CONTAINER, {config: {container: {width: 1, height: 2, quantityLimit: 2}}});
  short.flags[ID].placement = cell("right");
  let initial = buildState([pack, long, right, short], DEFAULT_SLOTS);
  const plan = swapPlacements(initial, DEFAULT_SLOTS, long, short);
  assert.deepEqual(plan.changes.get(long.id), cell("right", 0, 0, true));
  assert.deepEqual(plan.changes.get(short.id), cell("bag"));
  const filler = item("filler", "gear", {placement: cell("right", 0, 1)});
  initial = buildState([pack, long, right, short, filler], DEFAULT_SLOTS);
  assert.equal(swapPlacements(initial, DEFAULT_SLOTS, long, short), null);
});

test("a held item and a grid item swap in either direction when both replacements fit", () => {
  const pack = bag({width: 1, height: 1, quantityLimit: 1});
  const held = item("held", "weapon", {placement: slot("main-hand"), system: {equipStatus: 4}});
  const potion = item("Potion of Heal", "consumable", {placement: cell("bag")});
  const state = buildState([pack, held, potion], DEFAULT_SLOTS);
  for (const [source, target] of [[held, potion], [potion, held]]) {
    const plan = swapPlacements(state, DEFAULT_SLOTS, source, target);
    assert.equal(plan.next.occupants.get("main-hand"), potion);
    assert.deepEqual(plan.next.placements.get(held.id), cell("bag"));
    assert.equal(equipStatus(held, plan.changes.get(held.id)), 1);
  }
  const restricted = bag({width: 1, height: 1, types: ["consumable"]});
  assert.equal(swapPlacements(buildState([restricted, held, potion], DEFAULT_SLOTS), DEFAULT_SLOTS, held, potion), null);
});

test("two-handed grip stows the opposite hand at the first acceptable position", () => {
  const sword = item("sword", "weapon", {placement: slot("off-hand")});
  const dagger = item("dagger", "weapon", {placement: slot("main-hand")});
  const filler = item("filler", "gear", {placement: cell("bag")});
  const items = [sword, dagger, bag(), filler];
  const changes = planMove(items, DEFAULT_SLOTS, sword, slot("off-hand", true));
  assert.deepEqual(changes.get("dagger"), cell("bag", 1, 0));
  const state = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(state.locks.get("main-hand"), sword);
  assert.equal(equipStatus(sword, changes.get("sword")), 5);
});

test("a failed grip leaves both existing hand placements intact", () => {
  const sword = item("sword", "weapon", {placement: slot("main-hand")});
  const dagger = item("dagger", "weapon", {placement: slot("off-hand")});
  const items = [sword, dagger, bag({types: ["consumable"]})];
  assert.throws(() => planMove(items, DEFAULT_SLOTS, sword, slot("main-hand", true)), /No space to stow dagger/);
  assert.equal(buildState(items, DEFAULT_SLOTS).occupants.get("off-hand"), dagger);
});

test("armor can layer over a body part without displacing an equipped piece", () => {
  const helm = item("helm", "armor", {system: {armor: 3, minStr: "d6", locations: {head: true}}, placement: slot("head")});
  const suit = item("suit", "armor", {system: {armor: 5, minStr: "d8", locations: {head: true, torso: true, arms: true}}});
  const items = [helm, suit, bag()];
  const changes = planMove(items, DEFAULT_SLOTS, suit, slot("torso"));
  const state = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(state.locks.get("head"), suit);
  assert.equal(state.locks.get("arms"), suit);
  assert.deepEqual(state.placements.get("helm"), slot("head"));
  assert.deepEqual(layeredArmorSources(state.armorCoverage.get("head")), {suit: 5, helm: 1});
  assert.equal(layeredArmorSources(state.armorCoverage.get("torso")), null);
  assert.equal(layeredArmorStrength(state, suit), "d10");
  assert.equal(layeredArmorStrength(state, helm), "d6");
  assert.equal(equipStatus(suit, slot("main-hand")), 1);
});

test("two pieces in the same armor slot remain individually equipped and a third cannot replace them", () => {
  const outer = item("outer", "armor", {system: {armor: 5, minStr: "d12+1", locations: {torso: true}}, placement: slot("torso")});
  const inner = item("inner", "armor", {system: {armor: 4, locations: {torso: true}}});
  outer.name = inner.name = "Armor";
  const extra = item("extra", "armor", {system: {armor: 2, locations: {torso: true}}});
  const items = [outer, inner, extra];
  const changes = planMove(items, DEFAULT_SLOTS, inner, slot("torso"));
  const layered = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(changes.size, 1);
  assert.deepEqual(new Set(slotItems(layered, "torso")), new Set([outer, inner]));
  assert.ok(isActiveSlotItem(layered, "torso", outer.id) && isActiveSlotItem(layered, "torso", inner.id));
  assert.equal(Object.values(layeredArmorSources(layered.armorCoverage.get("torso"))).reduce((sum, n) => sum + n, 0), 7);
  assert.equal(layeredArmorStrength(layered, outer), "d12+2");
  assert.equal(layeredArmorStrength(layered, inner), "");
  assert.equal(swapPlacements(layered, DEFAULT_SLOTS, inner, outer), null);
  assert.throws(() => planMove(items, DEFAULT_SLOTS, extra, slot("torso"), layered), /two layers/);
  changes.set(inner.id, {kind: "loose"});
  assert.equal(layeredArmorStrength(buildState(items, DEFAULT_SLOTS, changes), outer), "d12+1");
});

test("container filters, footprints, and stack weights affect fit", () => {
  const coins = item("coins", MONEY, {system: {quantity: 3, weight: 1}});
  const tonic = item("tonic", "gear", {system: {weight: 1}, config: {tags: ["potion"], width: 1, height: 3}});
  const stone = item("stone", "gear");
  const state = buildState([bag({limit: 2, types: ["money"], flags: ["#potion"]})], DEFAULT_SLOTS);
  assert.match(gridError(state, stone, cell("bag")), /does not accept/);
  assert.match(gridError(state, coins, cell("bag")), /weight limit/);
  assert.match(gridError(state, tonic, cell("bag")), /extends beyond/);
  assert.equal(gridError(state, tonic, cell("bag", 0, 0, true)), "");
});

test("saved overweight contents stay accessible in any document order and can be unloaded", () => {
  const outer = bag({limit: 4});
  const inner = item("inner", CONTAINER, {config: {container: {factor: 0.5}}, placement: cell(outer.id)});
  const heavy = item("heavy", "gear", {system: {weight: 10}, placement: cell(inner.id)});
  const extra = item("extra", "gear", {system: {weight: 1}});
  for (const items of [[outer, inner, heavy, extra], [outer, heavy, inner, extra]]) {
    const state = buildState(items, DEFAULT_SLOTS);
    assert.equal(contentsWeight(state, outer.id), 5);
    assert.equal(state.gridItems.get(inner.id)[0].item, heavy);
    assert.match(gridError(state, extra, cell(inner.id, 1)), /weight limit/);
    assert.doesNotThrow(() => planMove(items, DEFAULT_SLOTS, heavy, cell(inner.id, 1), state));
    assert.doesNotThrow(() => planMove(items, DEFAULT_SLOTS, heavy, {kind: "loose"}, state));
  }
});

test("growing a stack in a nested container checks the additional weight against the outer limit", () => {
  const outer = bag({limit: 4});
  const inner = item("pouch", CONTAINER, {config: {container: {factor: 0.5}}, placement: cell(outer.id)});
  const stack = item("stack", "gear", {placement: cell(inner.id), system: {quantity: 1, weight: 4}});
  const items = [outer, inner, stack];
  const originalUI = globalThis.ui;
  const warnings = [];
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
  try {
    for (const type of ["character", "npc"]) {
      stack.actor = {type, items: {contents: items}};
      assert.equal(checkQuantityUpdate(stack, {"system.quantity": 2}), undefined);
      assert.equal(checkQuantityUpdate(stack, {"system.quantity": 3}), false);
      assert.match(warnings.pop(), /bag would exceed its weight limit/);
    }
  } finally {
    globalThis.ui = originalUI;
  }
});

test("portable containers keep their contents when worn, nested, or stored", () => {
  const pack = bag();
  const pouch = item("pouch", CONTAINER, {system: {weight: 2}, placement: slot("belt"),
    config: {container: {factor: 0.5, limit: 7}}});
  const vials = item("vials", "consumable", {system: {weight: 2, quantity: 3}, placement: cell("pouch")});
  const items = [vials, pouch, pack];
  const initial = buildState(items, DEFAULT_SLOTS);
  assert.equal(initial.rootGrids.has(pouch.id), true);
  const placement = cell(pack.id);
  const nested = buildState(items, DEFAULT_SLOTS, planMove(items, DEFAULT_SLOTS, pouch, placement, initial));
  assert.equal(nested.rootGrids.has(pouch.id), false);
  assert.equal(nested.gridItems.get(pouch.id)[0].item, vials);
  assert.equal(contentsWeight(nested, pouch.id), 6);
  assert.equal(loadedWeight(nested, pouch), 5);
  assert.equal(contentsWeight(nested, pack.id), 5);
  const stored = buildState(items, DEFAULT_SLOTS, planMove(items, DEFAULT_SLOTS, pouch, {kind: "stored"}, nested));
  assert.equal(stored.stored.get(pouch.id), pouch);
  assert.equal(stored.gridItems.get(pouch.id)[0].item, vials);
});

test("nested weight changes respect ancestor limits and cannot form a cycle", () => {
  const pack = bag({limit: 5});
  const pouch = item("pouch", CONTAINER, {system: {weight: 2}, placement: cell(pack.id),
    config: {container: {factor: 0.5, types: ["container"], flags: ["#ammo"]}}});
  const caseItem = item("case", CONTAINER, {system: {weight: 1}, placement: cell(pouch.id),
    config: {container: {factor: 0.5}}});
  const stones = item("stones", "gear", {system: {weight: 12}});
  const shot = item("shot", "gear", {system: {weight: 4}, config: {tags: ["ammo"]}, placement: cell(caseItem.id)});
  const items = [pack, pouch, caseItem, shot, stones];
  const state = buildState(items, DEFAULT_SLOTS);
  assert.equal(contentsWeight(state, pack.id), 3.5);
  assert.match(gridError(state, pouch, cell(caseItem.id, 1)), /inside itself or one of its contents/);
  assert.match(gridError(state, stones, cell(pouch.id, 1)), /does not accept/);
  assert.match(gridError(state, stones, cell(caseItem.id, 1)), /bag would exceed its weight limit/);
  assert.doesNotThrow(() => planMove(items, DEFAULT_SLOTS, shot, cell(pouch.id, 1), state));
});

test("list containers ignore item dimensions and retain filters, capacity, and loaded weight", () => {
  const caseItem = item("case", CONTAINER, {placement: slot("backpack"), system: {weight: 2},
    config: {container: {layout: "list", width: 1, height: 1, factor: 0.5, limit: 4, types: ["weapon"]}}});
  const sword = item("sword", "weapon", {system: {weight: 3}, config: {width: 8, height: 4}});
  const dagger = item("dagger", "weapon", {system: {weight: 1}});
  const club = item("club", "weapon", {system: {weight: 1}});
  const stone = item("stone", "gear");
  const items = [caseItem, sword, dagger, club, stone];
  for (const weapon of [sword, dagger]) {
    const state = buildState(items, DEFAULT_SLOTS);
    const target = findSpace(state, weapon);
    assert.deepEqual(target, {kind: "grid", container: caseItem.id, rotated: false});
    weapon.flags[ID].placement = planMove(items, DEFAULT_SLOTS, weapon, target, state).get(weapon.id);
  }
  const state = buildState(items, DEFAULT_SLOTS);
  assert.equal(state.gridItems.get(caseItem.id).length, 2);
  assert.equal(loadedWeight(state, caseItem), 4);
  assert.match(gridError(state, club, cell(caseItem.id)), /exceed its weight limit/);
  assert.match(gridError(state, stone, cell(caseItem.id)), /does not accept/);
  assert.match(gridError(state, caseItem, cell(caseItem.id)), /inside itself/);
});

test("switching from List to Grid repacks as needed and rejects a grid that cannot hold everything", () => {
  const container = layout => item("case", CONTAINER, {config: {container: {layout, width: 3, height: 1}}});
  const blocker = item("blocker", "gear", {placement: cell("case", 1)});
  const sword = item("sword", "weapon", {config: {width: 2}, placement: {kind: "grid", container: "case"}});
  const original = buildState([container("list"), blocker, sword], DEFAULT_SLOTS);
  const items = [container("grid"), blocker, sword];
  const fitted = fitListContents(items, DEFAULT_SLOTS, original, "case");
  assert.deepEqual(fitted.get(sword.id), cell("case"));
  assert.deepEqual(fitted.get(blocker.id), cell("case", 2));
  assert.equal(buildState(items, DEFAULT_SLOTS, fitted).gridItems.get("case").length, 2);

  const small = item("case", CONTAINER, {config: {container: {width: 1, height: 1}}});
  assert.throws(() => fitListContents([small, blocker, sword], DEFAULT_SLOTS, original, "case"), /sword does not fit/);
  assert.equal(original.gridItems.get("case").length, 2);
  assert.deepEqual(original.placements.get(blocker.id), cell("case", 1));
});

test("stowing loaded gear retains its grid and attachments and restores them on equip", () => {
  const caseItem = item("case", "gear", {placement: slot("belt"),
    system: {weight: 1}, config: {container: {enabled: true}, slots: [{id: "vial", label: "Vial", types: ["potion"]}]}});
  const tonic = item("tonic", "gear", {placement: slot("case:vial"), system: {weight: 2, equipStatus: 3, equippable: true},
    config: {customType: "potion", slot: "vial"}});
  const notes = item("notes", "gear", {placement: cell(caseItem.id), system: {weight: 3}});
  const container = item("outer", CONTAINER, {config: {container: {layout: "list", limit: 6, factor: 0.5}}});
  const items = [tonic, notes, caseItem, container];
  const initial = buildState(items, DEFAULT_SLOTS);
  assert.equal(initial.occupants.get("case:vial"), tonic);
  const stowed = planMove(items, DEFAULT_SLOTS, caseItem, {kind: "grid", container: container.id}, initial);
  assert.equal(equipStatus(tonic, stowed.get(tonic.id)), 1);
  const nested = buildState(items, DEFAULT_SLOTS, stowed);
  assert.equal(nested.slots.has("case:vial"), false);
  assert.equal(nested.placements.get(tonic.id).slot, "case:vial");
  assert.equal(nested.gridItems.get(caseItem.id)[0].item, notes);
  assert.equal(contentsWeight(nested, container.id), 6);
  assert.equal(loadedWeight(nested, container), 3);
  assert.match(gridError(nested, container, cell(caseItem.id, 1)), /inside itself or one of its contents/);

  const worn = buildState(items, DEFAULT_SLOTS, new Map([[caseItem.id, slot("belt")]]));
  assert.equal(worn.occupants.get("case:vial"), tonic);
  assert.equal(worn.gridItems.get(caseItem.id)[0].item, notes);

  const shallow = item("shallow", CONTAINER, {config: {container: {limit: 5}}});
  assert.throws(() => planMove([...items, shallow], DEFAULT_SLOTS, caseItem, cell(shallow.id)), /exceed its weight limit/);
});

test("editing a stowed attachment keeps it inactive and stows the previous occupant nearby", () => {
  const outer = item("outer", CONTAINER, {config: {container: {limit: 3}}});
  const belt = item("belt", "gear", {placement: cell(outer.id), config: {
    container: {enabled: true}, slots: [{id: "loop", label: "Loop", types: ["armor", "container"]}]
  }});
  const old = item("old", "armor", {placement: slot("belt:loop"), system: {weight: 1}});
  const replacement = item("replacement", "armor", {system: {weight: 2}});
  const heavy = item("heavy", "armor", {system: {weight: 4}});
  const items = [outer, belt, old, replacement, heavy];
  const state = buildState(items, DEFAULT_SLOTS);
  assert.equal(state.slots.has("belt:loop"), false);
  assert.equal(state.inactiveOccupants.get("belt:loop"), old);
  const target = slot("belt:loop");
  assert.throws(() => planMove(items, DEFAULT_SLOTS, outer, target, state), /descendant/);
  assert.throws(() => planMove(items, DEFAULT_SLOTS, heavy, target, state), /space|invalidate|Move/);
  const changes = planMove(items, DEFAULT_SLOTS, replacement, target, state);
  assert.deepEqual(changes.get(old.id), cell(belt.id));
  assert.equal(equipStatus(replacement, changes.get(replacement.id)), 1);
  const next = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(next.inactiveOccupants.get("belt:loop"), replacement);
  assert.equal(contentsWeight(next, outer.id), 3);
});

test("SWADE Stored items move out of the carried layout and can be retrieved", () => {
  const worn = item("worn", "weapon", {system: {equipStatus: 0}, placement: slot("main-hand")});
  const items = [worn, bag()];
  const state = buildState(items, DEFAULT_SLOTS);
  assert.equal(state.stored.get("worn"), worn);
  assert.equal(state.occupants.has("main-hand"), false);
  const target = cell("bag");
  const changes = planMove(items, DEFAULT_SLOTS, worn, target);
  assert.equal(buildState(items, DEFAULT_SLOTS, changes).placements.get("worn"), target);
  assert.equal(equipStatus(worn, target), 1);
  assert.equal(equipStatus(worn, {kind: "stored"}), 0);
});

test("new container placement finds a free cell and rotates only when necessary", () => {
  const blocker = item("blocker", "gear", {placement: cell("bag")});
  const tall = item("tall", "gear", {config: {width: 1, height: 3}});
  const wide = item("wide", "gear", {config: {width: 2, height: 1}});
  const state = buildState([bag(), blocker, tall, wide], DEFAULT_SLOTS);
  assert.deepEqual(gridDrop(state, tall, cell("bag", 2, 1)), cell("bag", 0, 1, true));
  assert.deepEqual(gridDrop(state, wide, cell("bag", 2, 1)), cell("bag", 1, 0));
  const request = cell("bag", 2, 1, true);
  assert.equal(gridDrop(state, blocker, request), request);
});

test("grid-to-grid transfers keep the requested position and rotation", () => {
  const pack = bag();
  const belt = item("belt", CONTAINER, {placement: slot("belt"), config: {container: {pattern: ["###", "#.#"]}}});
  const blade = item("blade", "weapon", {config: {width: 2}, placement: cell(pack.id)});
  const items = [pack, belt, blade];
  const state = buildState(items, DEFAULT_SLOTS);
  const selected = cell(belt.id, 1);
  assert.equal(gridDrop(state, blade, selected), selected);
  assert.equal(planMove(items, DEFAULT_SLOTS, blade, selected, state).get(blade.id), selected);
  const blocked = cell(belt.id, 0, 1);
  assert.equal(gridDrop(state, blade, blocked), blocked);
  assert.throws(() => planMove(items, DEFAULT_SLOTS, blade, blocked, state), /unpainted cell/);
  assert.deepEqual(findSpace(state, blade, false, belt.id), cell(belt.id));
});

test("blank sound flags provide per-action defaults after item and flag-specific sounds", () => {
  const rules = [
    {flag: "", drag: "sfx/default*.ogg", place: "sfx/place.ogg"},
    {flag: "#potion", drag: "sfx/potion.ogg"}
  ];
  const potion = item("potion", "consumable", {config: {tags: ["potion"], sounds: {place: "sfx/custom.ogg"}}});
  const pack = bag();
  assert.equal(soundPath(pack, "drag", rules), "sfx/default*.ogg");
  assert.equal(soundPath(pack, "place", rules), "sfx/place.ogg");
  assert.equal(soundPath(potion, "drag", rules), "sfx/potion.ogg");
  assert.equal(soundPath(potion, "place", rules), "sfx/custom.ogg");
  assert.equal(soundPath(potion, "equip", rules), undefined);
});

test("sound flag suggestions split compound rules and preserve the flag namespace", () => {
  const rules = [{flag: "#Metal,metal; #leather"}, {flag: "weapon;#metal;#*sword*; *sword*"}, {flag: ""}];
  assert.deepEqual(soundFlagSuggestions(rules, true), ["leather", "metal", "sword"]);
  assert.deepEqual(soundFlagSuggestions(rules, false), ["metal", "sword", "weapon"]);
});

test("sound rule wildcards retain flag namespaces and AND/OR grouping", () => {
  const previous = globalThis.game;
  const longsword = item("longsword", "weapon", {config: {tags: ["metal", "longsword"]}});
  const shortsword = item("shortsword", "weapon", {config: {tags: ["wood", "shortsword"]}});
  const api = {
    getFlags: document => document === longsword ? ["longsword", "sharp"] : ["shortsword"],
    normalizeFlag: name => name.toLowerCase()
  };
  globalThis.game = {modules: new Map([["swade-better-effects", {api}]])};
  try {
    for (const sword of [longsword, shortsword]) {
      for (const flag of ["*sword*", "#*sword*"]) {
        assert.equal(soundPath(sword, "drag", [{flag, drag: "blade*.ogg"}]), "blade*.ogg");
      }
    }
    const rules = [{flag: "long*, #met*; short*, #met*", drag: "metal.ogg"}];
    assert.equal(soundPath(longsword, "drag", rules), "metal.ogg");
    assert.equal(soundPath(shortsword, "drag", rules), undefined);
    assert.equal(soundPath(longsword, "drag", [{flag: "#sh*; met*", drag: "wrong.ogg"}]), undefined);
    assert.equal(soundPath(longsword, "drag", [{flag: "#*s.ord*", drag: "wrong.ogg"}]), undefined);
  } finally {
    globalThis.game = previous;
  }
});

test("sound rules match SWADE types without item flags and combine types with tags", () => {
  const sword = item("sword", "weapon");
  const taggedSword = item("tagged-sword", "weapon", {config: {tags: ["metal"]}});
  const helmet = item("helmet", "armor");
  for (const flag of ["weapon", "WEAP*", "armor;weapon"]) {
    assert.equal(soundPath(sword, "drag", [{flag, drag: "item.ogg"}]), "item.ogg");
  }
  const rules = [{flag: "weapon,#met*;armor", drag: "item.ogg"}];
  assert.equal(soundPath(sword, "drag", rules), undefined);
  assert.equal(soundPath(taggedSword, "drag", rules), "item.ogg");
  assert.equal(soundPath(helmet, "drag", rules), "item.ogg");
  assert.equal(soundPath(sword, "drag", [{flag: "#weapon", drag: "item.ogg"}]), undefined);
});

test("sound priority uses the best matching branch per action and preserves rule order for ties", () => {
  const previous = globalThis.game;
  const sword = item("sword", "weapon", {config: {tags: ["metal"], sounds: {place: "custom.ogg"}}});
  const bow = item("bow", "weapon");
  const api = {getFlags: document => document === sword ? ["sword"] : [], normalizeFlag: name => name};
  globalThis.game = {modules: new Map([["swade-better-effects", {api}]])};
  try {
    const rules = [
      {flag: "weapon", drag: "weapon.ogg", equip: "weapon-equip.ogg"},
      {flag: "sword;weapon", drag: "alternative.ogg"},
      {flag: "weapon,*sword*", drag: "wildcard.ogg"},
      {flag: "weapon,#metal", drag: "tag.ogg", place: "tag-place.ogg"},
      {flag: "weapon,sword", drag: "sword.ogg"}
    ];
    assert.equal(soundPath(sword, "drag", rules), "tag.ogg");
    assert.equal(soundPath(bow, "drag", rules), "weapon.ogg");
    assert.equal(soundPath(sword, "equip", rules), "weapon-equip.ogg");
    assert.equal(soundPath(sword, "place", rules), "custom.ogg");
    assert.equal(soundPath(sword, "drag", [rules[0], rules[1]]), "alternative.ogg");
    assert.equal(soundPath(sword, "drag", [rules[0], {flag: "*sword*", drag: "flag.ogg"}]), "flag.ogg");
  } finally {
    globalThis.game = previous;
  }
});

test("sound actions fall through matching rules independently before using their own default", () => {
  const money = item("notes", MONEY, {config: {tags: ["money", "paper"]}});
  const stone = item("stone", "gear");
  const rules = [
    {flag: "#money", drag: "  ", equip: "money-equip.ogg", place: "money-place.ogg"},
    {flag: "#paper", drag: "paper-drag.ogg", place: "paper-place.ogg"},
    {flag: "", equip: "all-equip.ogg"}
  ];
  const defaults = {drag: "default-drag*.ogg", equip: "default-equip.ogg", place: "default-place.ogg"};
  assert.equal(soundPath(money, "drag", rules, defaults), "paper-drag.ogg");
  assert.equal(soundPath(money, "place", rules, defaults), "money-place.ogg");
  assert.equal(soundPath(money, "equip", rules, defaults), "money-equip.ogg");
  assert.equal(soundPath(stone, "equip", rules, defaults), "all-equip.ogg");
  for (const event of ["drag", "equip", "place"]) {
    assert.equal(soundPath(stone, event, [], defaults), defaults[event]);
    assert.equal(soundPath(stone, event, [], "general.ogg"), "general.ogg");
  }
  assert.equal(soundPath(stone, "equip", [], {drag: defaults.drag}), undefined);
});

test("equipping a stack by ID updates the original embedded item and preserves its quantity", async () => {
  const pack = bag();
  const coins = item("coins", MONEY, {system: {quantity: 4}, placement: cell("bag")});
  const items = new Map([[pack.id, pack], [coins.id, coins]]);
  items.contents = [...items.values()];
  const actor = {
    uuid: "Actor.picker",
    isOwner: true,
    type: "character",
    items,
    async updateEmbeddedDocuments(type, updates) {
      assert.equal(type, "Item");
      assert.deepEqual(updates.map(update => update._id), [coins.id]);
      assert.equal(Object.hasOwn(updates[0], "system.quantity"), false);
      coins.flags[ID].placement = updates[0][`flags.${ID}.placement`];
      return [coins];
    },
    async createEmbeddedDocuments() {
      assert.fail("The picker must never create a new item.");
    }
  };
  await equip(actor, coins.id, "main-hand");
  const state = buildState(items.contents, DEFAULT_SLOTS);
  assert.equal(state.occupants.get("main-hand"), coins);
  assert.equal(state.gridItems.get(pack.id).length, 0);
  assert.equal(coins.system.quantity, 4);
  await assert.rejects(equip(actor, "removed-item", "main-hand"), /cannot be added/);
});

test("a two-handed weapon defaults to both hands on equip and can change grip after equipping", async () => {
  const weapon = item("greatsword", "weapon");
  weapon.flags["swade-better-combat"] = {requiresTwoHands: true};
  const items = new Map([[weapon.id, weapon]]);
  items.contents = [weapon];
  const actor = {
    uuid: "Actor.grip", isOwner: true, type: "character", items,
    async updateEmbeddedDocuments(_type, [update]) {
      weapon.system.equipStatus = update["system.equipStatus"];
      weapon.flags[ID].placement = update[`flags.${ID}.placement`];
      return [weapon];
    }
  };
  const state = buildState(items.contents, DEFAULT_SLOTS);
  assert.equal(bestSlotPlacement(state, weapon, DEFAULT_SLOTS, false).twoHands, true);
  await equip(actor, weapon.id, "main-hand");
  assert.equal(weapon.system.equipStatus, 5);
  await grip(actor, weapon);
  assert.equal(weapon.system.equipStatus, 4);
  await equip(actor, weapon.id, "off-hand");
  assert.equal(weapon.system.equipStatus, 2);
});

test("the item menu can offer Split for stacks without offering it for containers", () => {
  assert.equal(canSplit(item("single", "gear", {system: {quantity: 1}})), false);
  assert.equal(canSplit(item("stack", "gear", {system: {quantity: 4}})), true);
  assert.equal(canSplit(item("container", CONTAINER, {system: {quantity: 4}})), false);
});

test("automatic equip prioritizes a matching flag, then type, then a wildcard", () => {
  const slots = [
    {id: "main-hand", label: "Main hand", types: ["*"]},
    {id: "gear", label: "Gear", types: ["gear"]},
    {id: "belt", label: "Belt", types: ["#belt"]}
  ];
  const belt = item("utility-belt", "gear", {config: {tags: ["belt"]}});
  const ordinary = item("ordinary", "gear");
  const sword = item("sword", "weapon");
  const state = buildState([belt, ordinary, sword], slots);
  assert.equal(bestSlotPlacement(state, belt, slots, false).slot, "belt");
  assert.equal(bestSlotPlacement(state, ordinary, slots, false).slot, "gear");
  assert.equal(bestSlotPlacement(state, sword, slots, false).slot, "main-hand");

  const occupied = item("occupied", "gear", {config: {tags: ["belt"]}, placement: slot("belt")});
  const withoutStorage = buildState([belt, occupied], slots);
  assert.equal(bestSlotPlacement(withoutStorage, belt, slots, false).slot, "belt");
});

test("container quantity caps count stack totals and enforce every matching type or flag rule", () => {
  for (const layout of ["grid", "list"]) {
    const pack = item("pack", CONTAINER, {config: {container: {layout, width: 5, height: 5, quantityLimit: 100,
      quantityRules: [{kind: "type", match: "consumable", limit: 20}, {kind: "flag", match: "#potion", limit: 10}]}},
      placement: slot("backpack")});
    const existing = item("existing", "consumable", {system: {quantity: 8}, config: {tags: ["potion"]}, placement: cell("pack")});
    const general = item("general", "gear", {system: {quantity: 80}, placement: cell("pack", 1)});
    const candidate = item("candidate", "consumable", {system: {quantity: 3}, config: {tags: ["potion"]}});
    let state = buildState([pack, existing, general], DEFAULT_SLOTS);
    assert.match(gridError(state, candidate, cell("pack", 2)), /at most 10/);
    candidate.system.quantity = 2;
    assert.equal(gridError(state, candidate, cell("pack", 2)), "");
    candidate.flags[ID].item.tags = [];
    candidate.system.quantity = 13;
    pack.flags[ID].item.container.quantityLimit = 0;
    state = buildState([pack, existing, general], DEFAULT_SLOTS);
    assert.match(gridError(state, candidate, cell("pack", 2)), /at most 20/);
    candidate.type = "gear";
    assert.equal(gridError(state, candidate, cell("pack", 2)), "");
    pack.flags[ID].item.container.quantityLimit = 100;
    state = buildState([pack, existing, general], DEFAULT_SLOTS);
    assert.match(gridError(state, candidate, cell("pack", 2)), /100 items in total/);
    assert.equal(gridError(state, existing, cell("pack", 3)), "");
  }
});

test("editing a stored stack cannot bypass its container quantity limit", () => {
  const pack = bag({quantityLimit: 10});
  const stack = item("stack", "gear", {system: {quantity: 8}, placement: cell("bag")});
  const items = new Map([pack, stack].map(item => [item.id, item]));
  items.contents = [...items.values()];
  stack.actor = {type: "character", items};
  const previousUI = globalThis.ui;
  const warnings = [];
  globalThis.ui = {notifications: {warn: message => warnings.push(message)}};
  try {
    assert.equal(checkQuantityUpdate(stack, {system: {quantity: 11}}), false);
    assert.match(warnings[0], /10 items in total/);
    assert.equal(checkQuantityUpdate(stack, {"system.quantity": 10}), undefined);
    assert.equal(checkQuantityUpdate(stack, {system: {quantity: 7}}), undefined);
  } finally {
    globalThis.ui = previousUI;
  }
});

test("quantity totals replace the indexed contribution when an existing item's quantity or flags change", () => {
  const pack = bag({quantityLimit: 10, quantityRules: [{kind: "flag", match: "#potion", limit: 4}]});
  const stack = item("stack", "gear", {config: {tags: ["potion"]}, system: {quantity: 4}, placement: cell("bag")});
  const other = item("other", "gear", {system: {quantity: 2}, placement: cell("bag", 1)});
  const state = buildState([pack, stack, other], DEFAULT_SLOTS);
  stack.system.quantity = 8;
  stack.flags[ID].item.tags = [];
  const totals = containerQuantities(state, pack.id, stack);
  assert.equal(totals.current, 10);
  assert.equal(totals.rules[0].current, 0);
  assert.equal(gridError(state, stack, cell("bag", 2)), "");
});

test("container filters and quantity caps both use Better Effects flags for document-backed candidates", () => {
  const previous = globalThis.game;
  const potion = item("potion", "gear");
  const pack = bag({flags: ["potion"], quantityRules: [{kind: "flag", match: "potion", limit: 1}]});
  const api = {getFlags: document => document === potion ? ["potion"] : [], normalizeFlag: name => name.toLowerCase()};
  globalThis.game = {modules: new Map([["swade-better-effects", {api}]])};
  try {
    const state = buildState([pack], DEFAULT_SLOTS);
    const candidate = {...potion, id: "candidate", flagSource: potion};
    assert.equal(gridError(state, candidate, cell(pack.id)), "");
    assert.match(gridError(state, {...candidate, system: {quantity: 2}}, cell(pack.id)), /at most 1 items matching potion/);
    assert.match(gridError(state, item("junk", "gear"), cell(pack.id)), /does not accept/);
    pack.flags[ID].item.container.flags = ["#potion"];
    assert.match(gridError(buildState([pack], DEFAULT_SLOTS), candidate, cell(pack.id)), /does not accept/);
  } finally {
    globalThis.game = previous;
  }
});

test("slot picker falls back to full validation when equipping could invalidate another placement", () => {
  const pack = bag();
  const first = item("first", "gear", {placement: cell("bag", 0)});
  const waiting = item("waiting", "gear", {placement: cell("bag", 0), config: {width: 2}});
  const second = item("second", "gear", {placement: cell("bag", 1)});
  const items = [pack, first, waiting, second];
  const state = buildState(items, DEFAULT_SLOTS);
  const hand = state.slots.get("main-hand");
  const target = slot(hand.id);
  // Moving first would let waiting reclaim its saved position and strand second.
  assert.equal(canEquipInSlot(state, items, DEFAULT_SLOTS, first, hand, target), false);
  assert.equal(canEquipInSlot(state, items, DEFAULT_SLOTS, second, hand, target), true);
});

test("multiple equipment IDs work for placement, automatic equip, and legacy worn gear", () => {
  const slots = [...DEFAULT_SLOTS,
    {id: "first", types: ["gear"]}, {id: "second", types: ["gear"]}, {id: "other", types: ["gear"]}];
  const gear = item("multi", "gear", {config: {slot: " first, second, first "}});
  assert.equal(fitsSlot(gear, slots.find(slot => slot.id === "first")), true);
  assert.equal(fitsSlot(gear, slots.find(slot => slot.id === "second")), true);
  assert.equal(fitsSlot(gear, slots.find(slot => slot.id === "other")), false);
  assert.equal(fitsSlot(gear, DEFAULT_SLOTS.find(slot => slot.id === "main-hand")), true);
  const blocked = item("blocker", "gear", {placement: slot("first")});
  const state = buildState([gear, blocked], slots);
  assert.equal(bestSlotPlacement(state, gear, slots, false).slot, "second");
  assert.equal(planMove([gear, blocked], slots, gear, slot("second")).get(gear.id).slot, "second");
  const legacy = item("legacy", "gear", {config: {slot: "missing, second"}, system: {equipStatus: 3}});
  assert.equal(buildState([legacy], slots).placements.get(legacy.id).slot, "second");
  const single = item("single", "gear", {config: {slot: "first"}, system: {equipStatus: 3}});
  assert.equal(buildState([single], slots).placements.get(single.id).slot, "first");
});

test("multiple attachment IDs match their local keys on active and stowed containers", () => {
  const pack = bag();
  pack.flags[ID].item.slots = [
    {id: "left-pouch", types: ["gear"]}, {id: "right-pouch", types: ["gear"]}, {id: "case", types: ["gear"]}
  ];
  const gear = item("pouch", "gear", {config: {slot: "left-pouch, right-pouch"}, placement: slot("bag:right-pouch")});
  const state = buildState([pack, gear], DEFAULT_SLOTS);
  assert.equal(state.occupants.get("bag:right-pouch"), gear);
  assert.equal(fitsSlot(gear, state.slots.get("bag:left-pouch")), true);
  assert.equal(fitsSlot(gear, state.slots.get("bag:case")), false);
  const stowed = buildState([pack, gear], DEFAULT_SLOTS, new Map([[pack.id, {kind: "loose"}]]));
  assert.equal(stowed.inactiveOccupants.get("bag:right-pouch"), gear);
});

test("dragging from an equipment slot uses the requested grid cells or rejects the drop", () => {
  const held = item("held", "gear", {placement: slot("main-hand")});
  const blocker = item("blocker", "gear", {placement: cell("bag")});
  const items = [held, blocker, bag()];
  const state = buildState(items, DEFAULT_SLOTS);
  const target = cell("bag", 2, 1);
  const occupied = cell("bag");
  assert.equal(gridDrop(state, held, target), target);
  assert.equal(gridDrop(state, held, occupied), occupied);
  assert.throws(() => planMove(items, DEFAULT_SLOTS, held, occupied, state), /occupied by blocker/);
  assert.equal(state.occupants.get("main-hand"), held);
});

test("container regions share cell edges and never share cells", () => {
  const sizes = [{width: 10, height: 10}, {width: 3, height: 3}, {width: 2, height: 2}];
  assert.deepEqual(packGrids(sizes, 15), [
    {...sizes[0], x: 0, y: 0}, {...sizes[1], x: 10, y: 0}, {...sizes[2], x: 13, y: 0}
  ]);
  assert.deepEqual(packGrids(sizes, 10), [
    {...sizes[0], x: 0, y: 0}, {...sizes[1], x: 0, y: 10}, {...sizes[2], x: 3, y: 10}
  ]);
});

test("equipping from Unplaced swaps the old occupant into Unplaced, including loaded containers", () => {
  const bow = item("bow", "weapon", {placement: slot("main-hand")});
  const sword = item("sword", "weapon");
  const pack = bag();
  const items = [bow, sword, pack];
  const changes = planMove(items, DEFAULT_SLOTS, sword, slot("main-hand"));
  assert.deepEqual(changes.get("bow"), {kind: "loose", rotated: false});
  const spare = item("spare", "gear");
  const load = item("load", "gear", {placement: cell("bag")});
  const all = [...items, spare, load];
  const swapped = planMove(all, DEFAULT_SLOTS, spare, slot("backpack"));
  const state = buildState(all, DEFAULT_SLOTS, swapped);
  assert.equal(swapped.get(pack.id).kind, "loose");
  assert.equal(state.rootGrids.has(pack.id), false);
  assert.equal(state.gridItems.get(pack.id)[0].item, load);
});

test("equipping from Other returns the replaced stack to Other without changing quantities", () => {
  const held = item("held", "weapon", {system: {quantity: 4, equipStatus: 4}, placement: slot("main-hand")});
  const stored = item("stored", "weapon", {system: {quantity: 6, equipStatus: 0}});
  const items = [held, stored];
  const changes = planMove(items, DEFAULT_SLOTS, stored, slot("main-hand"));
  const state = buildState(items, DEFAULT_SLOTS, changes);
  assert.equal(state.occupants.get("main-hand"), stored);
  assert.equal(state.stored.get(held.id), held);
  assert.equal(equipStatus(held, changes.get(held.id)), 0);
  assert.equal(stored.system.quantity, 6);
  assert.equal(held.system.quantity, 4);
  assert.equal(state.items.size, 2);
});

test("natural weapons preserve native locations while occupying neither grids nor hand slots", () => {
  for (const location of [0, 1, 2, 4, 5]) {
    const natural = item("claws", "weapon", {system: {equipStatus: location}, placement: cell("bag"), config: {width: 4, height: 4}});
    natural.flags[ID].naturalWeapon = true;
    const sword = item("sword", "weapon", {placement: slot("main-hand")});
    const shield = item("shield", "shield", {placement: slot("off-hand")});
    const items = [natural, sword, shield, bag()];
    const state = buildState(items, DEFAULT_SLOTS);
    assert.equal(state.naturalWeapons.get(natural.id), natural);
    assert.equal(state.placements.get(natural.id).kind, "natural");
    assert.equal(equipStatus(natural, state.placements.get(natural.id)), location);
    assert.equal(state.occupants.get("main-hand"), sword);
    assert.equal(state.occupants.get("off-hand"), shield);
    assert.equal(state.locks.size, 0);
    assert.equal(state.gridItems.get("bag").length, 0);
    assert.equal(state.stored.has(natural.id), false);
    assert.equal(fitsSlot(natural, DEFAULT_SLOTS.find(slot => slot.id === "main-hand")), false);
    const equipped = planMove(items, DEFAULT_SLOTS, natural, slot("off-hand", true));
    assert.deepEqual(equipped.get(natural.id), {kind: "natural", equipStatus: 5});
    assert.equal(equipped.size, 1);
    assert.throws(() => planMove(items, DEFAULT_SLOTS, natural, cell("bag")), /do not occupy/);
  }
});

test("HUD inventory hides Unplaced and natural weapons without hiding stored or equipped items", () => {
  const loose = item("loose", "gear");
  const stored = item("stored", "gear", {system: {equipStatus: 0}});
  const held = item("held", "weapon", {placement: slot("main-hand")});
  const packed = item("packed", "gear", {placement: cell("bag")});
  const natural = item("bite", "weapon", {system: {equipStatus: 5}});
  natural.flags[ID].naturalWeapon = true;
  const state = buildState([loose, stored, held, packed, natural, bag()], DEFAULT_SLOTS);
  assert.equal(isHudInventoryItem(state, loose), false);
  assert.equal(isHudInventoryItem(state, natural), false);
  for (const item of [stored, held, packed]) assert.equal(isHudInventoryItem(state, item), true);
});

test("only armor defaults to half equipped weight while explicit overrides apply to every type", () => {
  for (const type of ["armor", "gear", "weapon", "shield", "consumable", CONTAINER, MONEY]) {
    const gear = item("item", type, {system: {weight: 9}});
    assert.equal(equippedWeightOf(gear), type === "armor" ? 5 : 9);
    gear.system.weight = 0.5;
    assert.equal(equippedWeightOf(gear), type === "armor" ? 1 : 0.5);
    gear.flags[ID].equippedWeight = 0;
    assert.equal(equippedWeightOf(gear), 0);
    gear.flags[ID].equippedWeight = 2;
    assert.equal(equippedWeightOf(gear), 2);
  }
});

test("slot layout swaps occupied cells and supports compact group membership", () => {
  const head = {kind: "slot", key: "head", row: 1, column: 1};
  const rings = {kind: "group", key: "rings", row: 1, column: 2};
  const red = {kind: "slot", key: "red"};
  const blue = {kind: "slot", key: "blue"};
  const entries = [head, rings, red, blue];

  assert.deepEqual(firstSlotPosition(entries), {row: 1, column: 3});
  placeLayoutEntry(entries, rings, {row: 1, column: 1});
  assert.equal(head.column, 2);
  assert.equal(rings.column, 1);
  placeLayoutEntry(entries, red, {group: "rings"});
  placeLayoutEntry(entries, blue, {group: "rings", before: "red"});
  assert.equal(red.group, "rings");
  assert.equal(blue.groupOrder, 0);
  assert.equal(red.groupOrder, 1);
  placeLayoutEntry(entries, red, {row: 2, column: 1});
  assert.equal(red.group, null);
  assert.equal(red.row, 2);
});

test("custom slots claim doll cells beyond the default rows without overlapping older saved positions", () => {
  const shoulders = {kind: "slot", key: "shoulders", row: 2, column: 2};
  const feet = {kind: "slot", key: "feet", row: 6, column: 2};
  const spare = {kind: "slot", key: "spare", row: 2, column: 2};
  const ring = {kind: "slot", key: "ring", row: 1, column: 1, group: "rings"};
  const entries = [shoulders, feet, spare, ring];
  assert.deepEqual([...slotCells(entries).values()], [shoulders, feet]);
  placeLayoutEntry(entries, spare, {row: 6, column: 2});
  assert.equal(feet.row, null);
  assert.equal(feet.column, null);
  assert.deepEqual([...slotCells(entries).values()], [shoulders, spare]);
});

test("inventory search matches names, types, and tags without case or accent sensitivity", () => {
  const potion = item("Élixir", "consumable", {config: {customType: "POTION", tags: ["healing"]}});
  assert.equal(matchesInventoryQuery(potion, "  ELIXIR potion healing  "), true);
  assert.equal(matchesInventoryQuery(potion, "consumable"), true);
  assert.equal(matchesInventoryQuery(potion, "elixir ring"), false);
});

test("the painted belt permits both sheaths and refuses gear across the gaps", () => {
  const pattern = ["######", "#....#", "#.....", "#....."];
  const sword = item("sword", "weapon", {config: {width: 4, height: 1}});
  const dagger = item("dagger", "weapon", {config: {width: 2, height: 1}});
  const box = item("box", "gear", {config: {width: 2, height: 2}});
  const state = buildState([bag({pattern}), sword, dagger, box], DEFAULT_SLOTS);
  assert.equal([...shapeCells(state.grids.get("bag"))].length, 10);
  assert.equal(gridError(state, sword, cell("bag", 0, 0, true)), "");
  assert.equal(gridError(state, dagger, cell("bag", 5, 0, true)), "");
  assert.match(gridError(state, box, cell("bag", 1, 1)), /unpainted cell/);
  assert.deepEqual(gridDrop(state, sword, cell("bag", 0, 2)), cell("bag", 0, 0, true));
  assert.equal(gridDrop(state, box, cell("bag", 0, 0)), null);
});

test("other regions can occupy empty cells inside a patterned container's display bounds", () => {
  const shape = displayedShape(containerShape({pattern: ["######", "#....#", "#.....", "#....."]}));
  const box = {width: 2, height: 2};
  const locations = packGrids([shape, box], 10);
  assert.deepEqual(locations, [
    {x: 0, y: 0, width: 6, height: 4},
    {x: 1, y: 1, width: 2, height: 2}
  ]);
  const cells = new Set([...shapeCells(shape)].map(({x, y}) => cellKey(x, y)));
  for (const {x, y} of shapeCells(box)) assert.equal(cells.has(cellKey(x + 1, y + 1)), false);
});

test("painting and trimming preserve logical coordinates and legacy rectangles", () => {
  const stroke = [...traceCells({x: 2, y: 1}, {x: 5, y: 1})];
  const shape = serializeCells(new Set(stroke.map(({x, y}) => cellKey(x, y))));
  assert.deepEqual(shape, {width: 6, height: 2, pattern: ["......", "..####"]});
  assert.deepEqual(displayedShape(shape), {x: 2, y: 1, width: 4, height: 1, pattern: ["####"]});
  assert.deepEqual(containerShape({width: 8, height: 6}), {width: 8, height: 6, pattern: null});
  assert.throws(() => serializeCells(new Set()), /at least one cell/);
});

test("inventory copies and transfers preserve stacks and loaded containers", async t => {
  const saved = {foundry: globalThis.foundry, game: globalThis.game, fromUuidSync: globalThis.fromUuidSync};
  let sequence = 0;
  const mergeObject = (target, update) => {
    for (const [path, value] of Object.entries(update)) {
      const keys = path.split(".");
      let object = target;
      for (const key of keys.slice(0, -1)) object = object[key] ??= {};
      object[keys.at(-1)] = value;
    }
    return target;
  };
  const actor = type => {
    const items = new Map();
    Object.defineProperty(items, "contents", {get: () => [...items.values()]});
    return {uuid: "Actor." + ++sequence, type, isOwner: true, items, system: {},
      async createEmbeddedDocuments(_type, data, options) {
        const [created] = await foundry.documents.modifyBatch([{action: "create", parent: this, data, ...options}]);
        return created;
      },
      async deleteEmbeddedDocuments(_type, ids) {
        const [deleted] = await foundry.documents.modifyBatch([{action: "delete", parent: this, ids}]);
        return deleted;
      },
      async updateEmbeddedDocuments(_type, updates) {
        return updates.map(update => mergeObject(items.get(update._id), update));
      }};
  };
  const add = (owner, doc) => {
    doc.actor = owner;
    doc.toObject = () => ({_id: doc.id, name: doc.name, type: doc.type,
      system: structuredClone(doc.system), flags: structuredClone(doc.flags), _stats: structuredClone(doc._stats)});
    owner.items.set(doc.id, doc);
    return doc;
  };
  globalThis.game = {settings: {get: () => false}};
  globalThis.foundry = {
    utils: {randomID: () => "new" + ++sequence, mergeObject},
    documents: {async modifyBatch(operations) {
      // Emulate the batch's create/delete results, including remapped descendant IDs.
      return operations.map(op => {
        if (op.action === "create") return op.data.map(data => {
          const doc = add(op.parent, {...data, id: data._id});
          if (op.parent.type === "npc") {
            // SWADE's GearData pre-create automatically equips newly created NPC gear.
            doc.system.equipStatus = 3;
            doc.updateSource = updates => mergeObject(doc, updates);
            preserveTransferPlacement(doc, data, op);
          }
          return doc;
        });
        if (op.action === "delete") return op.ids.map(id => {
          const doc = op.parent.items.get(id);
          assert.ok(doc, "The source must still contain every transferred document.");
          op.parent.items.delete(id);
          return doc;
        });
        return op.updates.map(update => mergeObject(op.parent.items.get(update._id), update));
      });
    }}
  };
  try {
    await t.test("rotation saves all four orientations and retains a half turn when stored", async () => {
      const hero = actor("character");
      const pack = add(hero, bag({width: 3, height: 3}));
      const shaped = add(hero, item("shaped", "gear", {
        config: {width: 2, height: 3, footprint: ["##", "#.", "#."]}, placement: cell(pack.id)
      }));
      for (const turn of [true, 2, 3, false]) {
        await rotate(hero, shaped);
        assert.equal(shaped.flags[ID].placement.rotated, turn);
      }
      await move(hero, shaped, {kind: "stored", rotated: 2});
      await rotate(hero, shaped);
      assert.equal(shaped.flags[ID].placement.kind, "stored");
      assert.equal(shaped.flags[ID].placement.rotated, 3);
    });

    await t.test("transferring a loaded bag ignores stale grid links from native equipment changes", async () => {
      const source = actor("character"), target = actor("npc");
      const pack = add(source, bag());
      const weapon = add(source, item("equipped", "weapon", {
        system: {equipStatus: 4}, placement: {...cell(pack.id, 0, 0, 3), equipStatus: 1}
      }));
      const stored = add(source, item("stored", "gear", {
        system: {equipStatus: 0}, placement: {...cell(pack.id, 1), equipStatus: 1}
      }));
      const cargo = add(source, item("cargo", "gear", {placement: cell(pack.id, 2, 0, 2)}));
      assert.equal(rotation(buildState(source.items.contents, DEFAULT_SLOTS), weapon), 3);
      await move(target, pack, {kind: "loose"});
      assert.equal(source.items.get(weapon.id), weapon);
      assert.equal(source.items.get(stored.id), stored);
      assert.equal(source.items.has(cargo.id), false);
      const moved = target.items.contents.find(doc => doc.name === "cargo");
      assert.equal(moved.flags[ID].placement.rotated, 2);
      assert.equal(target.items.size, 2);
    });

    await t.test("a stack holding linked items must move as a whole", async () => {
      const source = actor("npc"), target = actor("character");
      const packageStack = add(source, item("pack", "gear", {
        system: {quantity: 3}, config: {container: {enabled: true, width: 1, height: 1}}
      }));
      const misfit = add(source, item("large", "gear", {config: {width: 2}, placement: cell(packageStack.id)}));
      assert.equal(canSplit(packageStack), false);
      await assert.rejects(move(target, packageStack, {kind: "loose"}, {quantity: 1}), /must be moved as a whole/);
      assert.equal(source.items.get(misfit.id), misfit);
      assert.equal(source.items.get(packageStack.id).system.quantity, 3);
      assert.equal(target.items.size, 0);
    });

    await t.test("Duplicate creates independent copies and preserves the original equipment and contents", async () => {
      const hero = actor("character");
      const pack = add(hero, bag({width: 2, height: 1}));
      const stack = add(hero, item("potion", "gear", {system: {quantity: 4}, placement: cell(pack.id)}));
      assert.deepEqual(await duplicateItem(hero, stack), cell(pack.id, 1));
      assert.deepEqual(await duplicateItem(hero, stack), {kind: "loose", rotated: false});
      assert.equal(stack.system.quantity, 4);
      assert.deepEqual(stack.flags[ID].placement, cell(pack.id));
      assert.deepEqual(hero.items.contents.filter(doc => doc.name === stack.name).map(doc => doc.system.quantity), [4, 4, 4]);

      const before = new Set(hero.items.keys());
      assert.deepEqual(await duplicateItem(hero, pack), {kind: "loose", rotated: false});
      const state = buildState(hero.items.contents, DEFAULT_SLOTS);
      const copiedPack = hero.items.contents.find(doc => doc.name === pack.name && !before.has(doc.id));
      assert.equal(state.occupants.get("backpack"), pack);
      assert.equal(state.gridItems.get(pack.id).length, 2);
      const copiedContents = state.gridItems.get(copiedPack.id);
      assert.equal(copiedContents.length, 2);
      assert.ok(copiedContents.every(({item}) => !before.has(item.id) && item.system.quantity === 4));

      const stored = add(hero, item("spare", "gear", {system: {equipStatus: 0}, placement: {kind: "stored"}}));
      assert.deepEqual(await duplicateItem(hero, stored), {kind: "stored", rotated: false});
      assert.equal(buildState(hero.items.contents, DEFAULT_SLOTS).stored.size, 2);
    });

    await t.test("Duplicate sends the copy to Unplaced if it would exceed the actor's Bulk limit", async () => {
      const hero = actor("character");
      const pack = add(hero, bag());
      const load = add(hero, item("heavy", "gear", {config: {bulk: {value: "6"}}, placement: cell(pack.id)}));
      const getSetting = game.settings.get;
      game.settings.get = (_module, key) => key === "bulkEnabled";
      try {
        assert.deepEqual(await duplicateItem(hero, load), {kind: "loose", rotated: false});
        const state = buildState(hero.items.contents, DEFAULT_SLOTS);
        assert.equal(state.gridItems.get(pack.id).length, 1);
        assert.equal(state.gridItems.get(pack.id)[0].item, load);
        assert.equal(hero.items.contents.filter(doc => doc.name === load.name).length, 2);
      } finally {
        game.settings.get = getSetting;
      }
    });

    for (const from of ["character", "npc"]) for (const to of ["character", "npc"]) {
      for (const layout of ["grid", "list", "native"]) {
        const source = actor(from), destination = actor(to);
        const stack = add(source, item("stack", "gear", {system: {quantity: 7}}));
        let target = {kind: "loose"};
        if (layout !== "native") {
          add(destination, item("pack", CONTAINER, {config: {container: {layout, width: 4, height: 4}}}));
          target = layout === "grid" ? cell("pack") : {kind: "grid", container: "pack"};
        }
        await move(destination, stack, target);
        assert.equal(source.items.size, 0);
        assert.equal([...destination.items.values()].find(doc => doc.name === "stack").system.quantity, 7);
      }
    }
    const source = actor("character"), destination = actor("character");
    const pack = add(source, item("pack", CONTAINER, {config: {container: {width: 4, height: 4}}}));
    add(source, item("contents", "gear", {placement: cell("pack"), system: {quantity: 5}}));
    await move(destination, pack, {kind: "loose"});
    assert.equal(source.items.size, 0);
    const movedPack = [...destination.items.values()].find(doc => doc.type === CONTAINER);
    const contents = [...destination.items.values()].find(doc => doc.name === "contents");
    assert.equal(contents.flags[ID].placement.container, movedPack.id);
    assert.equal(contents.system.quantity, 5);

    const legacyNpc = actor("npc"), recipient = actor("character");
    const loaded = add(legacyNpc, item("loaded", CONTAINER, {config: {container: {width: 4, height: 4},
      slots: [{id: "loop", types: ["gear"]}]}}));
    const inner = add(legacyNpc, item("inner", CONTAINER, {
      config: {container: {layout: "list"}}, placement: {...cell(loaded.id), equipStatus: 1}, system: {equipStatus: 3}
    }));
    add(legacyNpc, item("deep", "weapon", {placement: cell(inner.id), system: {quantity: 9}}));
    add(legacyNpc, item("attachment", "gear", {placement: slot("loaded:loop")}));
    await move(recipient, loaded, {kind: "loose"});
    assert.equal(legacyNpc.items.size, 0);
    assert.equal(recipient.items.size, 4);
    let hierarchy = buildState(recipient.items.contents, DEFAULT_SLOTS);
    const root = [...recipient.items.values()].find(doc => doc.name === "loaded");
    const nested = [...recipient.items.values()].find(doc => doc.name === "inner");
    assert.equal(hierarchy.gridItems.get(root.id)[0].item, nested);
    assert.equal(hierarchy.gridItems.get(nested.id)[0].item.system.quantity, 9);
    assert.equal(hierarchy.attachedItems.get(root.id)[0].name, "attachment");
    const receiverNpc = actor("npc");
    const outer = add(receiverNpc, item("outer", CONTAINER, {config: {container: {width: 4, height: 4}}}));
    await move(receiverNpc, root, cell(outer.id, 1, 1));
    assert.equal(recipient.items.size, 0);
    hierarchy = buildState(receiverNpc.items.contents, DEFAULT_SLOTS);
    const received = [...receiverNpc.items.values()].find(doc => doc.name === "loaded");
    const receivedNested = [...receiverNpc.items.values()].find(doc => doc.name === "inner");
    assert.equal(hierarchy.gridItems.get(outer.id)[0].item, received);
    assert.equal(hierarchy.gridItems.get(received.id)[0].item, receivedNested);
    assert.equal(hierarchy.gridItems.get(receivedNested.id)[0].item.system.quantity, 9);
    assert.equal(hierarchy.attachedItems.get(received.id)[0].name, "attachment");

    await t.test("partial cross-actor creates and deletes leave the original loaded container intact", async () => {
      const source = actor("npc"), destination = actor("character");
      const pack = add(source, item("pack", CONTAINER));
      add(source, item("cargo", "gear", {placement: cell(pack.id)}));
      const create = destination.createEmbeddedDocuments;
      destination.createEmbeddedDocuments = (type, data, options) => create.call(destination, type, data.slice(0, 1), options);
      await assert.rejects(move(destination, pack, {kind: "loose"}), /did not confirm/);
      assert.equal(source.items.size, 2);
      assert.equal(destination.items.size, 0);

      destination.createEmbeddedDocuments = create;
      const remove = source.deleteEmbeddedDocuments;
      source.deleteEmbeddedDocuments = (type, ids) => remove.call(source, type, ids.slice(0, 1));
      await assert.rejects(move(destination, pack, {kind: "loose"}), /did not confirm/);
      assert.equal(destination.items.size, 0);
      const restored = buildState(source.items.contents, DEFAULT_SLOTS);
      assert.equal(restored.gridItems.get(pack.id)[0].item.id, "cargo");
    });

    await t.test("a rejected stow rolls back the other half of an equipment change", async () => {
      const hero = actor("character");
      const pack = add(hero, bag());
      const sword = add(hero, item("sword", "weapon", {system: {equipStatus: 4}, placement: slot("main-hand")}));
      const dagger = add(hero, item("dagger", "weapon", {system: {equipStatus: 2}, placement: slot("off-hand")}));
      const save = hero.updateEmbeddedDocuments;
      let calls = 0;
      hero.updateEmbeddedDocuments = (type, updates) => save.call(hero, type, ++calls === 1
        ? updates.filter(update => update._id !== dagger.id) : updates);
      await assert.rejects(move(hero, sword, slot("main-hand", true)), /could not be saved/);
      const after = buildState(hero.items.contents, DEFAULT_SLOTS);
      assert.equal(sword.system.equipStatus, 4);
      assert.equal(dagger.system.equipStatus, 2);
      assert.equal(after.occupants.get("main-hand"), sword);
      assert.equal(after.occupants.get("off-hand"), dagger);
      assert.equal(after.gridItems.get(pack.id).length, 0);
    });

    await t.test("unrelated transfers can finish while another inventory waits for a save", async () => {
      const first = actor("character"), second = actor("character");
      const third = actor("character"), fourth = actor("character");
      const held = add(first, item("slow", "gear"));
      const ready = add(third, item("fast", "gear"));
      let release;
      const delay = new Promise(resolve => { release = resolve; });
      const create = second.createEmbeddedDocuments;
      second.createEmbeddedDocuments = async (...args) => {
        await delay;
        return create.apply(second, args);
      };
      const slow = move(second, held, {kind: "loose"});
      const fast = move(fourth, ready, {kind: "loose"});
      try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(fourth.items.size, 1);
        assert.equal(second.items.size, 0);
      } finally {
        release();
        await Promise.all([fast, slow]);
      }
    });

    const swapSource = actor("character"), swapTarget = actor("npc");
    add(swapSource, item("grid", CONTAINER, {config: {container: {width: 1, height: 1, quantityLimit: 4}}}));
    add(swapTarget, item("list", CONTAINER, {config: {container: {layout: "list", quantityLimit: 4}}}));
    const swapPack = add(swapSource, item("swap-pack", CONTAINER, {placement: cell("grid")}));
    add(swapSource, item("inside", "gear", {placement: cell(swapPack.id), system: {quantity: 3}}));
    const swapStack = add(swapTarget, item("swap-stack", "gear", {placement: cell("list"), system: {quantity: 4}}));
    const serializePack = swapPack.toObject;
    swapPack.toObject = () => { throw new Error("The hover preview should not serialize the Item document."); };
    assert.equal(previewSwap(swapTarget, swapPack, swapStack).container, "list");
    assert.deepEqual(swapPack.flags[ID].placement, cell("grid"));
    swapPack.toObject = serializePack;
    const originalBatch = foundry.documents.modifyBatch;
    foundry.documents.modifyBatch = async operations => {
      const result = await originalBatch(operations);
      if (operations[0].action === "create" && operations.length === 2) swapPack._stats = {modifiedTime: 123};
      return result;
    };
    await assert.rejects(trySwap(swapTarget, swapPack, swapStack), /changed while the swap/);
    assert.equal(swapSource.items.get(swapPack.id), swapPack);
    assert.equal(swapTarget.items.get(swapStack.id), swapStack);
    assert.equal(swapTarget.items.size, 2);
    foundry.documents.modifyBatch = operations => originalBatch(operations[0].action === "create" && operations.length === 2
      ? operations.slice(0, 1) : operations);
    await assert.rejects(trySwap(swapTarget, swapPack, swapStack), /could not be copied/);
    assert.equal(swapSource.items.get(swapPack.id), swapPack);
    assert.equal(swapTarget.items.get(swapStack.id), swapStack);
    assert.equal(swapTarget.items.size, 2);
    foundry.documents.modifyBatch = operations => originalBatch(operations[0].action === "delete" && operations.length === 2
      ? operations.slice(0, 1) : operations);
    await assert.rejects(trySwap(swapTarget, swapPack, swapStack), /could not be removed/);
    const restoredStack = swapTarget.items.get(swapStack.id);
    assert.equal(restoredStack.system.quantity, 4);
    assert.equal(swapSource.items.size, 3);
    assert.equal(swapTarget.items.size, 2);
    const swapRequests = [];
    foundry.documents.modifyBatch = operations => {
      swapRequests.push(operations);
      return originalBatch(operations);
    };
    assert.equal((await trySwap(swapTarget, swapPack, restoredStack)).container, "list");
    assert.equal(swapRequests.length, 2);
    assert.ok(swapRequests[0].every(request => request.action === "create" && request.render === false && request.sgiSwapStaging));
    assert.ok(swapRequests[1].every(request => request.action === "delete" && request.render !== false));
    foundry.documents.modifyBatch = originalBatch;
    assert.equal(swapSource.items.size, 2);
    assert.equal(swapTarget.items.size, 3);
    const swappedStack = buildState(swapSource.items.contents, DEFAULT_SLOTS).gridItems.get("grid")[0].item;
    assert.equal(swappedStack.name, swapStack.name);
    assert.equal(swappedStack.system.quantity, 4);
    const swappedState = buildState(swapTarget.items.contents, DEFAULT_SLOTS);
    const swappedPack = swappedState.gridItems.get("list")[0].item;
    assert.equal(swappedPack.name, swapPack.name);
    assert.equal(swappedState.gridItems.get(swappedPack.id)[0].item.system.quantity, 3);

    const blockedSource = actor("npc"), blockedTarget = actor("character");
    const stack = add(blockedSource, item("stack", "gear"));
    await assert.rejects(move(blockedTarget, stack, cell("missing")), /available container/);
    assert.equal(blockedSource.items.size, 1);
    assert.equal(blockedTarget.items.size, 0);
    const attempts = await Promise.allSettled([
      move(blockedTarget, stack, {kind: "loose"}), move(actor("npc"), stack, {kind: "loose"})
    ]);
    assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(blockedTarget.items.size, 1);

    const nativeSource = actor("character"), nativeTarget = actor("npc");
    const nativeItem = add(nativeSource, item("native", "weapon", {system: {quantity: 4}}));
    globalThis.fromUuidSync = () => nativeItem;
    assert.equal(transferActorDrop(nativeTarget, {}, {type: "Item", uuid: "Actor.source.Item.native", sgiRotation: 3}), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nativeSource.items.size, 0);
    assert.equal(nativeTarget.items.size, 1);
    assert.equal(nativeTarget.items.contents[0].flags[ID].placement.rotated, 3);
    assert.equal(transferActorDrop(nativeTarget, {}, {type: "Item", uuid: "Actor.source.Item.native", sgiPlacement: true}), undefined);
    assert.equal(transferActorDrop(nativeTarget, {}, {type: "Item", uuid: "Compendium.items.Item.native"}), undefined);
  } finally {
    Object.assign(globalThis, saved);
  }
});
