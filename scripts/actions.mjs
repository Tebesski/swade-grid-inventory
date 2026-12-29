import {t as sbsI18n, a as sbsI18nAttribute} from "./i18n.mjs";
import {
  CONTAINER, HANDS, ID, LOOT, baseSlots, bestSlotPlacement, buildState, canRepositionInGrid, equipmentPlacement, equipStatus,
  findSpace, fitListContents, fitLootGrid, fitsSlot, gridError, isGear, planMove,
  containerQuantityError, hasInventory, inventoryParent, isNaturalWeapon, isPartyStorage, lootStorage, plannedInventory, readPlacement,
  replacementFits, replacementPlacements, repositionGridPair, settings, storageError, swapPlacements, validateExchange, weightContainerError
} from "./model.mjs";
import {playSound} from "./sounds.mjs";
import {bulkContainerError, bulkEnabled, bulkMaximumError} from "./bulk.mjs";
import {cachedInventory} from "./inventory-cache.mjs";
import {turnItem} from "./item-shape.mjs";

const queues = new Map();
const transferChildren = new WeakMap();
const placementPath = `flags.${ID}.placement`;

export function warn(error) {
  const message = error.message ?? String(error);
  if (message.startsWith("This item extends beyond ")) return;
  ui.notifications.warn(message);
}

export function serialize(actor, action) {
  return enqueueActor(actor, () => {
    if (!actor.isOwner || (!hasInventory(actor) && actor.type !== "npc")) throw new Error(sbsI18n("swade-grid-inventory.UI.Youcannoteditthisinventory_42194cd608"));
    return action();
  });
}

function enqueueActor(actor, action) {
  const previous = queues.get(actor.uuid) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  queues.set(actor.uuid, current);
  return current.finally(() => {
    if (queues.get(actor.uuid) === current) queues.delete(actor.uuid);
  });
}

function serializeInventories(actor, origin, action) {
  if (!origin || actor.uuid === origin.uuid) return serialize(actor, action);
  if (actor.uuid.localeCompare(origin.uuid) < 0) return serialize(actor, () => enqueueActor(origin, action));
  return enqueueActor(origin, () => serialize(actor, action));
}

export function inventory(actor) {
  const slots = baseSlots(actor);
  return cachedInventory(actor, slots, () => buildState(actor.items.contents, slots, new Map(), false, lootStorage(actor)));
}

export function saveLootConfiguration(actor, changes, appearance, portrait, templateSections) {
  return serialize(actor, async () => {
    const path = `flags.${ID}.loot`;
    const previousGrid = actor.flags?.[ID]?.loot?.grid;
    const placements = changes.grid && !foundry.utils.equals(previousGrid, changes.grid)
      ? fitLootGrid(actor.items.contents, inventory(actor), lootStorage(actor, changes.grid)) : new Map();
    const originals = [...placements.keys()].map(id => restorePlacement(actor.items.get(id)));
    const updates = [...placements].map(([id, placement]) => ({_id: id, ...placementUpdate(actor.items.get(id), placement)}));
    await savePlacements(actor, updates);
    try {
      const sections = Object.keys(changes);
      const loot = foundry.utils.mergeObject(actor.flags?.[ID]?.loot ?? {}, changes, {inplace: false});
      const data = Object.fromEntries(sections.map(section => [`${path}.${section}`, loot[section]]));
      if (templateSections) data[`flags.${ID}.lootTemplateSections`] = templateSections;
      if (portrait) data.img = portrait;
      if (appearance && !actor.isToken) data.prototypeToken = appearance;
      if (Object.keys(data).length) await actor.update(data);
      if (sections.some(section => !foundry.utils.equals(actor.flags?.[ID]?.loot?.[section], loot[section]))
        || (templateSections && !foundry.utils.equals(actor.flags?.[ID]?.lootTemplateSections, templateSections))) {
        throw new Error(sbsI18n("swade-grid-inventory.Loot.SaveFailed"));
      }
    } catch (error) {
      if (originals.length) await actor.updateEmbeddedDocuments("Item", originals, {sgiBulkValidated: true});
      throw error;
    }
    if (!appearance || actor.pack) return;
    if (actor.isToken) {
      await actor.token.update(appearance);
      return;
    }
    for (const scene of game.scenes) {
      const tokens = scene.tokens.filter(token => token.actorLink && token.actorId === actor.id)
        .map(token => ({_id: token.id, ...appearance}));
      if (tokens.length) await scene.updateEmbeddedDocuments("Token", tokens);
    }
  });
}

export function placeNewLootItem(item, _data, options) {
  const actor = item.actor;
  if (actor?.type !== LOOT || options.sgiTransfer || item.flags?.[ID]?.placement || !isGear(item) || !lootStorage(actor).list) return;
  const placement = findSpace(inventory(actor), item);
  if (placement) item.updateSource(placementUpdate(item, placement));
}

export function checkQuantityUpdate(item, changes) {
  const quantity = changes.system?.quantity ?? changes["system.quantity"];
  if (quantity == null || Number(quantity) <= Number(item.system.quantity)) return;
  const actor = item.actor;
  if (!hasInventory(actor) && actor?.type !== "npc") return;
  const state = inventory(actor);
  if (bulkEnabled()) {
    const edited = item.clone(changes, {keepId: true});
    const next = buildState(actor.items.contents.map(entry => entry.id === item.id ? edited : entry), baseSlots(actor), new Map(), false, state.rootStorage);
    const error = bulkContainerError(state, next) || bulkMaximumError(actor, state, next);
    if (error) { warn(error); return false; }
  }
  const parent = state.placements.get(item.id);
  if (parent?.kind !== "grid") return;
  const edited = candidateData(item, item.id, {...item.system, weight: item.system.weight, quantity});
  const error = state.bulk ? containerQuantityError(state, edited, parent.container)
    : storageError(state, edited, parent.container);
  if (error) {
    warn(error);
    return false;
  }
}

export function checkBulkPlacementUpdate(item, changes, options = {}) {
  if (options.sgiBulkValidated || item.actor?.type !== "character") return;
  const moved = changes.system?.equipStatus != null || changes["system.equipStatus"] != null
    || changes[`flags.${ID}.placement`] != null || changes.flags?.[ID]?.placement != null;
  if (!moved || !bulkEnabled()) return;
  const actor = item.actor;
  const nextItem = item.clone(changes, {keepId: true});
  const before = inventory(actor);
  const after = buildState(actor.items.contents.map(entry => entry.id === item.id ? nextItem : entry), baseSlots(actor));
  const error = bulkContainerError(before, after) || bulkMaximumError(actor, before, after);
  if (error) { warn(error); return false; }
}

function placementUpdate(item, target) {
  const status = equipStatus(item, target);
  const placement = {kind: target.kind, slot: target.slot ?? null, twoHands: !!target.twoHands,
    container: target.container ?? null, x: target.x ?? null, y: target.y ?? null, rotated: turnItem(target.rotated),
    equipStatus: status ?? null};
  const update = {[placementPath]: placement};
  if (status !== undefined && status !== item.system.equipStatus) update["system.equipStatus"] = status;
  return update;
}

function restorePlacement(item) {
  const saved = item.flags?.[ID]?.placement;
  return {_id: item.id, ...(saved === undefined ? {[`flags.${ID}.-=placement`]: null} : {[placementPath]: saved}),
    ...(item.system.equipStatus === undefined ? {} : {"system.equipStatus": item.system.equipStatus})};
}

export function prepareStorageItems(actor, rootId, documents) {
  const slots = baseSlots(actor);
  const items = [...actor.items.contents];
  let state = buildState(items, slots);
  return documents.map(data => {
    const candidate = {id: foundry.utils.randomID(), ...data};
    const fit = findSpace(state, candidate, false, rootId);
    if (!fit) throw new Error(sbsI18n("swade-grid-inventory.UI.Thereisnoroomforin_45e564f3eb", {p0: (data.name)}));
    const placed = foundry.utils.mergeObject(data, placementUpdate(candidate, fit), {inplace: false});
    items.push({...placed, id: candidate.id});
    state = buildState(items, slots);
    return placed;
  });
}

export function prepareCarriedItems(actor, documents, {quantities = new Map()} = {}) {
  if (!hasInventory(actor)) return documents;
  const slots = baseSlots(actor);
  const items = actor.items.contents.filter(item => quantities.get(item.id) !== 0)
    .map(item => quantities.has(item.id) ? item.clone({"system.quantity": quantities.get(item.id)}, {keepId: true}) : item);
  let state = buildState(items, slots);
  return documents.map(data => {
    const carried = {...data, system: {...data.system, equipStatus: CONFIG.SWADE.CONST.EQUIP_STATE.CARRIED}};
    const candidate = {...carried, id: foundry.utils.randomID()};
    const isCarriedGrid = id => {
      let current = id;
      const seen = new Set();
      while (current && !seen.has(current)) {
        if (state.rootGrids.has(current)) return true;
        seen.add(current);
        current = inventoryParent(state, current)?.id;
      }
      return false;
    };
    for (const id of state.grids.keys()) {
      if (!isCarriedGrid(id)) continue;
      const fit = findSpace(state, candidate, false, id);
      if (!fit) continue;
      const placed = foundry.utils.mergeObject(carried, placementUpdate(candidate, fit), {inplace: false});
      const next = buildState([...items, {...placed, id: candidate.id}], slots);
      if (!next.placements.has(candidate.id)) continue;
      const capacityError = state.bulk ? bulkContainerError(state, next) || bulkMaximumError(actor, state, next)
        : weightContainerError(state, next);
      if (capacityError) continue;
      items.push({...placed, id: candidate.id});
      state = next;
      return placed;
    }
    const unplaced = foundry.utils.deepClone(carried);
    if (unplaced.flags?.[ID]) delete unplaced.flags[ID].placement;
    return unplaced;
  });
}

export function rotation(state, item) {
  const placement = state?.placements.get(item.id) ?? (state && readPlacement(item, state.slots));
  return turnItem(placement?.rotated ?? item.flags?.[ID]?.placement?.rotated);
}

export function belongsTo(actor, item) {
  return item.parent === actor || item.actor === actor || item.parent?.uuid === actor.uuid
    || actor.items.get(item.id) === item;
}

function candidateData(item, id, system = item.system) {
  return {id, type: item.type, isPhysicalItem: item.isPhysicalItem, name: item.name, system, flags: item.flags, flagSource: item};
}

function childrenToCopy(source) {
  if (transferChildren.has(source)) return transferChildren.get(source);
  const children = new Map();
  for (const child of source.items.values()) {
    if (source.stored.has(child.id)) continue;
    const placement = source.placements.get(child.id) ?? readPlacement(child, source.slots) ?? child.flags?.[ID]?.placement;
    const parent = placement?.kind === "grid" ? placement.container
      : placement?.kind === "combat-mount" ? placement.parent
        : placement?.kind === "slot" ? source.attachmentSlots.get(placement.slot)?.parent.id : null;
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({item: child, placement});
  }
  transferChildren.set(source, children);
  return children;
}

export function hasInventoryContents(item) {
  return !!item.actor && childrenToCopy(inventory(item.actor)).has(item.id);
}

function copyItems(item, quantity, {preview = false} = {}) {
  const source = item.actor ? inventory(item.actor) : null;
  const children = source && childrenToCopy(source);
  if (quantity !== undefined && children?.has(item.id)) throw new Error("A loaded container must be moved as a whole.");
  const copied = new Set();
  const documents = [];
  const candidates = [];
  const sourceIds = [];
  copy(item, {kind: "loose", rotated: rotation(source, item)});
  return {documents, candidates, sourceIds};

  function copy(original, placement) {
    if (copied.has(original.id)) throw new Error("This container has a circular storage link.");
    copied.add(original.id);
    const data = preview ? previewItemData(original) : original.toObject();
    if (original === item && quantity !== undefined) data.system.quantity = quantity;
    data._id = foundry.utils.randomID();
    data.folder = null;
    const candidate = candidateData(original, data._id, data.system);
    if (placement.kind === "combat-mount") {
      data.flags["swade-better-combat"].mountedTo = placement.parent;
      if (data.flags[ID]) delete data.flags[ID].placement;
    } else {
      if (data.flags?.["swade-better-combat"]) delete data.flags["swade-better-combat"].mountedTo;
      foundry.utils.mergeObject(data, placementUpdate(candidate, placement));
    }
    candidate.flags = data.flags;
    documents.push(data);
    candidates.push(candidate);
    sourceIds.push(original.id);
    for (const child of children?.get(original.id) ?? []) {
      const placement = child.placement;
      if (placement.kind === "grid") copy(child.item, {...placement, container: data._id});
      else if (placement.kind === "combat-mount") copy(child.item, {...placement, parent: data._id});
      else {
        const {key} = source.attachmentSlots.get(placement.slot);
        copy(child.item, {...placement, inactive: true, slot: `${data._id}:${key}`});
      }
    }
  }
}

function previewItemData(item) {
  // Hover validation only reads inventory fields. Copy the parts of the flags
  // that placement planning writes, leaving descriptions and effects untouched.
  const flags = {...item.flags};
  if (flags[ID]) {
    flags[ID] = {...flags[ID]};
    if (flags[ID].placement) flags[ID].placement = {...flags[ID].placement};
  }
  if (flags["swade-better-combat"]) flags["swade-better-combat"] = {...flags["swade-better-combat"]};
  return {flags, system: {...(item._source?.system ?? item.system)}};
}

function preservesContents(next, imported) {
  return imported.candidates.slice(1).every(child => {
    const actual = next.placements.get(child.id);
    const host = child.flags?.["swade-better-combat"]?.mountedTo;
    if (host) return actual?.kind === "combat-mount" && actual.parent === host;
    const expected = child.flags[ID].placement;
    return actual && actual.kind === expected.kind && actual.container === expected.container && actual.slot === expected.slot;
  });
}

function exchangeInto(actor, before, outgoing, incoming, placements, gmOverride) {
  const leaving = new Set(outgoing.sourceIds);
  const items = [...actor.items.contents.filter(item => !leaving.has(item.id)), ...incoming.candidates];
  const item = incoming.candidates[0];
  for (const target of placements) {
    const next = validateExchange(before, baseSlots(actor), items, new Map([[item.id, target]]));
    if (!next || !preservesContents(next, incoming) || bulkMaximumError(actor, before, next, gmOverride)) continue;
    return target;
  }
  return null;
}

function planSwap(actor, item, other, rotated, {loot = false, gmOverride, preview = false} = {}) {
  const origin = item?.actor;
  if (!origin?.isOwner || !actor.isOwner || item.pack || origin.system.locked || actor.system.locked) return null;
  if (origin.items.get(item.id) !== item || actor.items.get(other.id) !== other || item === other) return null;
  if ([item, other].some(entry => entry.flags?.["swade-better-setting"]?.partyStorageRoot)) return null;
  const destination = inventory(actor);
  if (belongsTo(actor, item)) {
    const quick = repositionGridPair(destination, item, other, rotated);
    if (quick !== undefined) return quick && {target: quick.get(item.id), back: quick.get(other.id), changes: quick, destination};
    const plan = swapPlacements(destination, baseSlots(actor), item, other, rotated);
    if (!plan || bulkMaximumError(actor, destination, plan.next, gmOverride)) return null;
    return {target: plan.changes.get(item.id), back: plan.changes.get(other.id), changes: plan.changes, destination};
  }
  const source = inventory(origin);
  const position = (state, entry) => state.placements.get(entry.id) ?? (loot && {
    kind: state.stored.has(entry.id) ? "stored" : "loose", rotated: rotation(state, entry)
  });
  const from = position(source, item);
  const to = position(destination, other);
  const eligible = loot ? ["grid", "slot", "loose", "stored"] : ["grid"];
  if (!eligible.includes(from?.kind) || !eligible.includes(to?.kind)) return null;
  const targets = replacementPlacements(item, from, to, rotated)
    .filter(placement => replacementFits(destination, item, other, placement));
  if (!targets.length) return null;
  const returns = replacementPlacements(other, to, from)
    .filter(placement => replacementFits(source, other, item, placement));
  if (!returns.length) return null;
  const incoming = copyItems(item, undefined, {preview});
  const outgoing = copyItems(other, undefined, {preview});
  const target = exchangeInto(actor, destination, outgoing, incoming, targets, gmOverride);
  if (!target) return null;
  const back = exchangeInto(origin, source, incoming, outgoing, returns, gmOverride);
  return back && {target, back, incoming, outgoing};
}

export function previewSwap(actor, item, other, rotated) {
  try {
    return planSwap(actor, item, other, rotated, {preview: true})?.target;
  } catch {
    // A malformed container can fail to copy. Let the drop report the error.
    return undefined;
  }
}

export function trySwap(actor, item, other, rotated, onPlanned, options) {
  const origin = item.actor;
  if (!origin || item.pack) return null;
  const run = async () => {
    const plan = planSwap(actor, item, other, rotated, options);
    if (!plan) return null;
    onPlanned?.(plan.target, [
      {item, actor, target: plan.target, destinationId: plan.incoming?.candidates[0].id ?? item.id},
      {item: other, actor: origin, target: plan.back, destinationId: plan.outgoing?.candidates[0].id ?? other.id}
    ]);
    if (plan.changes) {
      const updates = [...plan.changes].map(([id, placement]) => ({_id: id, ...placementUpdate(plan.destination.items.get(id), placement)}));
      await savePlacements(actor, updates);
    }
    else await exchangeDocuments(actor, origin, plan);
    void playSound(other, plan.back.kind === "slot" ? "equip" : "place");
    return plan.target;
  };
  return serializeInventories(actor, origin, run);
}

async function savePlacements(actor, updates) {
  if (!updates.length) return;
  const restore = updates.length > 1 ? updates.map(({_id}) => restorePlacement(actor.items.get(_id))) : [];
  const options = {sgiBulkValidated: true};
  try {
    const updated = await actor.updateEmbeddedDocuments("Item", updates, options);
    if (updated.length !== updates.length) throw new Error(sbsI18n("swade-grid-inventory.UI.Theinventorymovecouldnotbe_e0db48c6c7"));
  } catch (error) {
    if (restore.length) await actor.updateEmbeddedDocuments("Item", restore, options);
    throw error;
  }
}

async function exchangeDocuments(actor, origin, {incoming, outgoing, target, back}) {
  const sides = [
    {actor, arriving: incoming, leaving: outgoing, target},
    {actor: origin, arriving: outgoing, leaving: incoming, target: back}
  ];
  for (const side of sides) {
    const {arriving, leaving} = side;
    const sort = side.actor.items.get(leaving.sourceIds[0]).sort;
    if (Number.isFinite(sort)) arriving.documents[0].sort = sort;
    foundry.utils.mergeObject(arriving.documents[0], placementUpdate(arriving.candidates[0], side.target));
    side.originals = leaving.sourceIds.map(id => side.actor.items.get(id).toObject());
  }
  let removing = false;
  try {
    // Confirm both copies before deleting either original. Foundry batches can
    // report partial results when another module vetoes a document operation.
    await foundry.documents.modifyBatch(sides.map(({actor: parent, arriving}) => ({
      action: "create", documentName: "Item", parent, data: arriving.documents, keepId: true, sgiTransfer: true,
      // Both actors will render when the confirmed originals are removed.
      render: false, sgiSwapStaging: true
    })));
    if (sides.some(side => side.arriving.candidates.some(item => !side.actor.items.get(item.id)))) {
      throw new Error("Both items could not be copied for the swap.");
    }
    if (sides.some(side => side.originals.some(data => {
      const source = side.actor.items.get(data._id);
      return !source || source._stats?.modifiedTime !== data._stats?.modifiedTime;
    }))) throw new Error("An item changed while the swap was in progress.");
    removing = true;
    await foundry.documents.modifyBatch(sides.map(({actor: parent, leaving}) => ({
      action: "delete", documentName: "Item", parent, ids: [...leaving.sourceIds]
    })));
    if (sides.some(side => side.leaving.sourceIds.some(id => side.actor.items.get(id)))) {
      throw new Error("Both originals could not be removed for the swap.");
    }
  } catch (error) {
    if (removing) for (const side of sides) {
      const missing = side.originals.filter(data => !side.actor.items.get(data._id));
      if (missing.length) await side.actor.createEmbeddedDocuments("Item", missing, {keepId: true, sgiTransfer: true});
    }
    // Keep copies available if Foundry could not restore a deleted original.
    if (!removing || sides.every(side => side.originals.every(data => side.actor.items.get(data._id)))) {
      for (const side of sides) {
        const copies = side.arriving.candidates.map(item => item.id).filter(id => side.actor.items.get(id));
        if (copies.length) await side.actor.deleteEmbeddedDocuments("Item", copies);
      }
    }
    throw error;
  }
}

export function move(actor, source, destination, {owned = belongsTo(actor, source), onPlanned, quantity, gmOverride = globalThis.game?.user?.isGM} = {}) {
  return moveItem(actor, source, destination, {owned, onPlanned, quantity, gmOverride});
}

function moveItem(actor, source, destination, {owned, onPlanned, quantity, gmOverride = globalThis.game?.user?.isGM, duplicate = false}) {
  const from = !owned && !duplicate && !source.pack ? source.actor : null;
  return serializeInventories(actor, from, async () => {
    const slots = baseSlots(actor);
    const local = owned;
    const item = local || duplicate ? actor.items.get(source.id) : source;
    if (!item || !isGear(item)) throw new Error(sbsI18n("swade-grid-inventory.UI.Thisitemcannotbeaddedto_152c9510cf"));
    if (item.flags?.["swade-better-setting"]?.partyStorageRoot) throw new Error(sbsI18n("swade-grid-inventory.UI.UseUpgradestomanagethisstorage_addfcd18f4"));
    const origin = item.actor;
    const transfer = !local && !duplicate && origin && !item.pack;
    if (transfer && (!origin.isOwner || origin.system.locked)) throw new Error(sbsI18n("swade-grid-inventory.UI.Youneedaccesstobothinventories_e89b103394"));
    if (transfer && origin.items.get(item.id) !== item) throw new Error("This item has already been moved or removed.");
    const available = Number(item.system.quantity ?? 1);
    if (quantity !== undefined && (!transfer || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > available)) {
      throw new Error("The stack changed. Choose an available quantity.");
    }
    const partial = transfer && quantity !== undefined && quantity < available;
    if (isPartyStorage(actor) && actor.system.locked) throw new Error(sbsI18n("swade-grid-inventory.UI.Thisinventoryislocked_04e4e97a5c"));
    // A compendium or world item can share an ID with an existing embedded document.
    const imported = local ? null : copyItems(item, partial ? quantity : undefined);
    const candidate = imported?.candidates[0] ?? item;
    const items = local ? actor.items.contents : [...actor.items.contents, ...imported.candidates];
    const state = local ? inventory(actor) : buildState(items, slots, new Map(), false, lootStorage(actor));
    const requested = typeof destination === "function" ? destination(state, candidate) : destination;
    let changes, final;
    if (local && canRepositionInGrid(state, item, requested, {betweenGrids: true})) {
      const error = gridError(state, item, requested);
      if (error) throw new Error(error);
      changes = new Map([[item.id, requested]]);
    } else {
      changes = planMove(items, slots, candidate, requested, state);
      final = plannedInventory(changes);
    }
    if (final && state.bulk && actor.type === "character" && !gmOverride) {
      const error = bulkMaximumError(actor, state, final, gmOverride);
      if (error) {
        if (!duplicate) throw new Error(error);
        changes = planMove(items, slots, candidate, {kind: "loose", rotated: requested.rotated}, state);
        final = plannedInventory(changes);
      }
    }
    if (imported && !preservesContents(final, imported)) {
      if (duplicate) throw new Error(sbsI18n("swade-grid-inventory.UI.Couldnotadd_d62fe8dae6", {p0: item.name}));
      throw new Error(`The contents of ${item.name} could not be preserved. The transfer was cancelled.`);
    }
    const target = changes.get(candidate.id);
    const importedItems = new Map(imported?.candidates.map((entry, index) => [entry.id, imported.documents[index]]));
    const updates = [];
    for (const [id, placement] of changes) {
      const changedItem = state.items.get(id);
      const update = placementUpdate(changedItem, placement);
      if (importedItems.has(id)) foundry.utils.mergeObject(importedItems.get(id), update);
      else if (!duplicate) {
        const saved = changedItem.flags?.[ID]?.placement;
        if (!saved || "system.equipStatus" in update
          || Object.entries(update[placementPath]).some(([key, value]) => saved[key] !== value)) {
          updates.push({_id: id, ...update});
        }
      }
    }
    if (local && !updates.length) return target;
    if (onPlanned) {
      const landing = [...changes].map(([id, placement]) => ({
        item: id === candidate.id ? item : state.items.get(id), actor, target: placement, destinationId: id
      }));
      onPlanned(target, landing);
    }

    if (local) {
      await savePlacements(actor, updates);
    } else if (transfer) {
      await transferItems(actor, origin, imported, updates, partial ? {item, available, remaining: available - quantity} : null);
    } else {
      const {documents} = imported;
      try {
        const created = await actor.createEmbeddedDocuments("Item", documents, {keepId: true, sgiTransfer: true});
        if (created.length !== documents.length) throw new Error(sbsI18n("swade-grid-inventory.UI.Couldnotadd_d62fe8dae6", {p0: (item.name)}));
        await savePlacements(actor, updates);
      } catch (error) {
        const ids = documents.map(data => data._id).filter(id => actor.items.has(id));
        if (ids.length) await actor.deleteEmbeddedDocuments("Item", ids);
        throw error;
      }
    }
    for (const [id, placement] of changes) {
      if (id !== candidate.id && placement.kind === "grid") void playSound(state.items.get(id), "place");
    }
    return target;
  });
}

async function transferItems(actor, origin, {documents, sourceIds}, updates, stack) {
  const originals = stack ? [] : sourceIds.map(id => origin.items.get(id).toObject());
  const restore = updates.map(({_id}) => restorePlacement(actor.items.get(_id)));
  const failed = () => new Error(sbsI18n("swade-grid-inventory.UI.Foundrydidnotconfirmthefull_565fa15cf5"));
  let appliedUpdates = false;
  let removing = false;
  try {
    await actor.createEmbeddedDocuments("Item", documents, {keepId: true, sgiTransfer: true});
    if (documents.some(data => !actor.items.get(data._id))) throw failed();
    if (updates.length) {
      appliedUpdates = true;
      const updated = await actor.updateEmbeddedDocuments("Item", updates, {sgiBulkValidated: true});
      if (updated.length !== updates.length) throw failed();
    }
    if (stack) {
      const current = origin.items.get(stack.item.id);
      if (current?.system.quantity !== stack.available) throw failed();
      await origin.updateEmbeddedDocuments("Item", [{_id: current.id, "system.quantity": stack.remaining}]);
      if (origin.items.get(current.id)?.system.quantity !== stack.remaining) throw failed();
    } else {
      if (originals.some(data => {
        const source = origin.items.get(data._id);
        return !source || source._stats?.modifiedTime !== data._stats?.modifiedTime;
      })) throw failed();
      removing = true;
      await origin.deleteEmbeddedDocuments("Item", sourceIds);
      if (sourceIds.some(id => origin.items.get(id))) throw failed();
    }
  } catch (error) {
    if (stack) {
      // A rejected or superseded quantity write leaves the source stack intact.
      // Only keep the destination copy if the source really lost the transferred quantity.
      if (origin.items.get(stack.item.id)?.system.quantity === stack.remaining) throw error;
    } else if (removing) {
      const missing = originals.filter(data => !origin.items.get(data._id));
      if (missing.length) await origin.createEmbeddedDocuments("Item", missing, {keepId: true, sgiTransfer: true});
      if (originals.some(data => !origin.items.get(data._id))) throw error;
    }
    const copies = documents.map(data => data._id).filter(id => actor.items.get(id));
    if (copies.length) await actor.deleteEmbeddedDocuments("Item", copies);
    if (appliedUpdates) await actor.updateEmbeddedDocuments("Item", restore, {sgiBulkValidated: true});
    throw error;
  }
}

export function equip(actor, itemId, slot, onPlanned) {
  return move(actor, {id: itemId}, (state, current) =>
    equipmentPlacement(current, slot, rotation(state, current), state.placements.get(current.id)), {owned: true, onPlanned});
}

export function toggleEquip(actor, item, onPlanned) {
  return move(actor, item, (state, current) => {
    if (isNaturalWeapon(current)) return {kind: "natural", equipStatus: current.system.equipStatus >= 2 ? 1 : 4};
    const rotated = rotation(state, current);
    if (state.placements.get(current.id)?.kind === "slot") {
      return findSpace(state, current, rotated) ?? {kind: "loose", rotated};
    }
    const target = bestSlotPlacement(state, current, baseSlots(actor), rotated);
    if (!target) throw new Error(sbsI18n("swade-grid-inventory.UI.Noeligibleequipmentslotisavailable_754d4cdec0", {p0: (current.name)}));
    return target;
  }, {onPlanned});
}

export function stow(actor, item, preferredRotation, onPlanned) {
  return move(actor, item, (state, current) => {
    const fit = findSpace(state, current, preferredRotation ?? rotation(state, current));
    if (!fit) throw new Error(sbsI18n("swade-grid-inventory.UI.Nospacetostow_04d21f751c", {p0: (current.name)}));
    return fit;
  }, {onPlanned});
}

export function rotate(actor, item) {
  return move(actor, item, (state, current) => ({
    ...(state.placements.get(current.id) ?? {kind: state.stored.has(current.id) ? "stored" : "loose"}),
    rotated: turnItem(rotation(state, current), 1)
  }));
}

export function store(actor, item) {
  return move(actor, item, (state, current) => ({kind: "stored", rotated: rotation(state, current)}));
}

export async function storeHeldItems(actor) {
  const slots = inventory(actor).slots;
  const held = actor.items.filter(item => {
    if (!isGear(item) || isNaturalWeapon(item)) return false;
    const placement = readPlacement(item, slots);
    return placement?.kind === "slot" && HANDS.includes(placement.slot);
  });
  const dropped = [];
  for (const item of held) {
    try {
      if ((await store(actor, item))?.kind === "stored") dropped.push(item.name);
    } catch (error) { warn(error); }
  }
  return dropped;
}

export function retrieve(actor, item, preferredRotation, onPlanned) {
  return move(actor, item, (state, current) => {
    const rotated = preferredRotation ?? rotation(state, current);
    return findSpace(state, current, rotated) ?? {kind: "loose", rotated};
  }, {onPlanned});
}

export function grip(actor, item, onPlanned) {
  return move(actor, item, (state, current) => {
    const placement = state.placements.get(current.id);
    if (placement?.kind !== "slot") throw new Error(sbsI18n("swade-grid-inventory.UI.Puttheiteminahand_4c4a28e49f"));
    return {...placement, twoHands: !placement.twoHands};
  }, {onPlanned});
}

export function canSplit(item) {
  const quantity = item.system?.quantity;
  return item.type !== CONTAINER && Number.isSafeInteger(quantity) && quantity > 1 && !hasInventoryContents(item);
}

export async function duplicateItem(actor, item) {
  const target = await moveItem(actor, item, (state, copy) => {
    const original = state.items.get(item.id);
    const rotated = rotation(state, original);
    const parent = inventoryParent(state, item.id);
    const fit = parent && findSpace(state, copy, rotated, parent.id);
    if (fit) return fit;
    if (isPartyStorage(actor)) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Nospaceforinthiscontainer_665a2356f0", {p0: original.name}));
    }
    return {kind: state.stored.has(item.id) ? "stored" : "loose", rotated};
  }, {owned: false, duplicate: true});
  if (target.kind === "grid") void playSound(item, "place");
  return target;
}

function chooseSplitAmount(item) {
  const quantity = item.system.quantity;
  if (quantity <= 3) return 1;
  const max = quantity - 1;
  const start = Math.floor(quantity / 2);
  return foundry.applications.api.DialogV2.prompt({
    classes: ["sbs-standard-swade-sheet"],
    window: {title: sbsI18n("swade-grid-inventory.UI.Split_3d23800e88", {p0: (item.name)})},
    content: `<div class="form-group">
      <label>${sbsI18n("swade-grid-inventory.UI.Quantitytosplit_ce30323312")}</label>
      <div class="form-fields">
        <input type="range" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Quantityslider_1f013a7ce3")}" min="1" max="${max}" step="1" value="${start}">
        <input type="number" name="amount" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Quantitytosplit_ce30323312")}" min="1" max="${max}" step="1" value="${start}" required>
      </div>
    </div>`,
    render: (_event, dialog) => {
      const slider = dialog.element.querySelector('input[type="range"]');
      const amount = dialog.element.querySelector('[name="amount"]');
      slider.addEventListener("input", () => { amount.value = slider.value; });
      amount.addEventListener("input", () => { if (amount.validity.valid) slider.value = amount.value; });
    },
    ok: {label: sbsI18n("swade-grid-inventory.UI.Split_32afaa7843"), callback: (_event, button) => button.form.elements.amount.valueAsNumber}
  });
}

export async function splitStack(actor, source) {
  const item = actor.items.get(source.id);
  if (!item || !canSplit(item)) return;
  const amount = await chooseSplitAmount(item);
  if (amount == null) return;
  return serialize(actor, async () => {
    const original = actor.items.get(item.id);
    const quantity = original?.system.quantity;
    if (!original || !canSplit(original) || !Number.isInteger(amount) || amount < 1 || amount >= quantity) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.ThestackchangedChooseasmaller_3406a084e7"));
    }
    const state = inventory(actor);
    const origin = state.placements.get(original.id);
    const rotated = rotation(state, original);
    let target = {kind: state.stored.has(original.id) ? "stored" : "loose", rotated};
    const data = original.toObject();
    data._id = foundry.utils.randomID();
    const remaining = candidateData(original, original.id, {...data.system, quantity: quantity - amount});
    data.system.quantity = amount;
    const copy = candidateData(original, data._id, data.system);
    if (origin?.kind === "grid") {
      const items = actor.items.contents.map(other => other.id === original.id ? remaining : other);
      const reduced = buildState(items, baseSlots(actor), new Map(), false, state.rootStorage);
      target = findSpace(reduced, copy, rotated, origin.container) ?? target;
    }
    foundry.utils.setProperty(data, placementPath, placementUpdate(copy, target)[placementPath]);
    const status = equipStatus(copy, target);
    if (status !== undefined) data.system.equipStatus = status;
    await original.update({"system.quantity": quantity - amount});
    if (actor.items.get(original.id)?.system.quantity !== quantity - amount) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Theoriginalstackcouldnotbe_242659f654"));
    }
    let created;
    try {
      [created] = await actor.createEmbeddedDocuments("Item", [data], {keepId: true, sgiTransfer: true});
      if (!created) throw new Error(sbsI18n("swade-grid-inventory.UI.Thesplitstackcouldnotbe_99485e2efb"));
    } catch (error) {
      const current = actor.items.get(original.id);
      if (current?.system.quantity === quantity - amount) await current.update({"system.quantity": quantity});
      throw error;
    }
    if (target.kind === "grid") void playSound(created, "place");
    else if (origin?.kind === "grid") ui.notifications.info(sbsI18n("swade-grid-inventory.UI.wassplitintoUnplaced_bd7e25e0a2", {p0: (created.name)}));
    return created;
  });
}

export async function remove(actor, item, onPlanned) {
  const yes = await foundry.applications.api.DialogV2.confirm({
    classes: ["sbs-standard-swade-sheet"],
    window: {title: sbsI18n("swade-grid-inventory.UI.Remove_95fe37ef03", {p0: (item.name)})},
    content: `<p>${sbsI18n("swade-grid-inventory.UI.Deletethisitemfromtheinventory_e7e5a47a2c")}</p>`
  });
  if (!yes) return;
  await serialize(actor, async () => {
    const current = actor.items.get(item.id);
    if (!current) return;
    const state = inventory(actor);
    const contents = childrenToCopy(state).get(current.id)?.some(({placement}) => placement.kind !== "combat-mount");
    if (contents) throw new Error(sbsI18n("swade-grid-inventory.UI.Emptybeforeremovingit_cda415fbac", {p0: (current.name)}));
    onPlanned?.(current);
    await current.delete();
    if (actor.items.get(item.id)) throw new Error(sbsI18n("swade-grid-inventory.UI.ItemDeletionFailed"));
  });
}

export function checkConfiguration(actor, slots, edited, {relocateAttachments = false} = {}) {
  const original = inventory(actor);
  const items = actor.items.contents.map(item => item.id === edited?.id ? edited : item);
  const changes = original.grids.get(edited?.id)?.list && settings(edited).container?.layout !== "list"
    ? fitListContents(items, slots, original, edited.id) : new Map();
  let next = buildState(items, slots, changes, false, original.rootStorage);
  if (relocateAttachments && edited) {
    for (const [id, placement] of original.placements) {
      if (placement.kind !== "slot" || next.placements.has(id)
        || original.attachmentSlots.get(placement.slot)?.parent.id !== edited.id) continue;
      const child = original.items.get(id);
      const slot = next.attachmentSlots.get(placement.slot);
      if (slot && fitsSlot(child, slot)) continue;
      const rotated = rotation(original, child);
      const destination = findSpace(next, child, rotated, edited.id) ?? findSpace(next, child, rotated);
      changes.set(id, destination ?? {kind: "loose", rotated});
      const planned = buildState(items, slots, changes, false, original.rootStorage);
      if (destination && bulkMaximumError(actor, original, planned)) {
        changes.set(id, {kind: "loose", rotated});
        next = buildState(items, slots, changes, false, original.rootStorage);
      } else next = planned;
    }
  }
  const capacityError = original.bulk ? bulkContainerError(original, next) : weightContainerError(original, next, true);
  if (capacityError) throw new Error(capacityError);
  for (const id of original.placements.keys()) {
    if (!next.placements.has(id) && changes.get(id)?.kind !== "loose") {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Movebeforechangingthisconfiguration_0a50825d5c", {p0: (original.items.get(id).name)}));
    }
    if (original.placements.get(id).twoHands && !HANDS.every(hand => next.slots.has(hand))) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Releasethetwohandedgripbefore_b9b616ed70"));
    }
  }
  return [...changes].map(([id, placement]) => ({_id: id, ...placementUpdate(original.items.get(id), placement)}));
}

export async function saveItemConfiguration(actor, item, config, updates) {
  const {deepClone, diffObject, equals, getProperty} = foundry.utils;
  const saveError = () => new Error(sbsI18n("swade-grid-inventory.UI.ItemConfigurationSaveFailed"));
  if (!updates.length) {
    await item.setFlag(ID, "item", config);
    if (!equals(settings(item), config)) throw saveError();
    return;
  }

  const path = `flags.${ID}.item`;
  const previous = deepClone(settings(item));
  const previousPlacements = updates.map(({_id}) => restorePlacement(actor.items.get(_id)));
  const options = {sgiBulkValidated: true};
  try {
    await actor.updateEmbeddedDocuments("Item", [{_id: item.id, [path]: config}, ...updates], options);
    const allPlaced = updates.every(({_id, [placementPath]: expected, ...change}) => {
      const document = actor.items.get(_id);
      const saved = getProperty(document, placementPath);
      return saved && Object.entries(expected).every(([key, value]) => equals(saved[key], value))
        && Object.entries(change).every(([key, value]) => equals(getProperty(document, key), value));
    });
    if (!equals(settings(item), config) || !allPlaced) throw saveError();
  } catch (error) {
    const restore = diffObject(settings(item), previous, {bidirectional: true});
    await actor.updateEmbeddedDocuments("Item", [{_id: item.id, [path]: restore}, ...previousPlacements], options);
    throw error;
  }
}
