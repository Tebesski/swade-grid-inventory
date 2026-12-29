import {t as sbsI18n} from "./i18n.mjs";
import {containerShape, gridSize} from "./container-shape.mjs";
import {fittingRotations, itemShape, turnItem} from "./item-shape.mjs";
import {bulkCapacity, bulkContainerError, bulkEnabled, bulkLeafStorageError} from "./bulk.mjs";

export {gridSize};
export const ID = "swade-grid-inventory";
export const PAPER_DOLL_DEFAULT = "defaultPaperDoll";
export const MONEY = "swade-better-money.money";
export const CONTAINER = `${ID}.container`;
export const LOOT = `${ID}.loot`;
export const LOOT_ROOT = "loot-inventory";
const storageTypes = new Set();
const storageRules = new Map();
const plannedInventories = new WeakMap();

export const plannedInventory = changes => plannedInventories.get(changes);

export function registerStorageType(type, when) {
  if (!when) storageTypes.add(type);
  else {
    if (!storageRules.has(type)) storageRules.set(type, new Set());
    storageRules.get(type).add(when);
  }
}
export const ARMOR = ["head", "torso", "arms", "legs"];
export const HANDS = ["main-hand", "off-hand"];
export const EVENTS = ["drag", "equip", "place"];
export const BUILTIN_TYPES = ["weapon", "armor", "shield", "gear", "consumable", "swade-better-combat.ammunition", "swade-better-combat.attachment"];
export const EQUIP = {stored: 0, carried: 1, offHand: 2, worn: 3, mainHand: 4, twoHands: 5};

export const DEFAULT_SLOTS = [
  {id: "head", get label() { return sbsI18n("swade-grid-inventory.UI.Head_9bb0aacc6d"); }, icon: "helmet-safety", types: ["armor"], column: 2, row: 1},
  {id: "mask", get label() { return sbsI18n("swade-grid-inventory.UI.Mask_e368929abd"); }, icon: "mask", types: ["gear", "armor", "mask"], column: 3, row: 1},
  {id: "arms", get label() { return sbsI18n("swade-grid-inventory.UI.Arms_f831a06b4f"); }, icon: "mitten", types: ["armor"], column: 1, row: 2},
  {id: "torso", get label() { return sbsI18n("swade-grid-inventory.UI.Torso_5dcecdc811"); }, icon: "shirt", types: ["armor"], column: 2, row: 2},
  {id: "backpack", get label() { return sbsI18n("swade-grid-inventory.UI.Backpack_5118f76d90"); }, icon: "bag-shopping", types: ["gear", "backpack"], column: 3, row: 2},
  {id: "main-hand", get label() { return sbsI18n("swade-grid-inventory.UI.Mainhand_bd73f463f8"); }, icon: "hand", types: ["*"], column: 1, row: 3},
  {id: "belt", get label() { return sbsI18n("swade-grid-inventory.UI.Belt_eeebd533eb"); }, icon: "grip-lines", types: ["gear", "belt"], column: 2, row: 3},
  {id: "off-hand", get label() { return sbsI18n("swade-grid-inventory.UI.Offhand_5d154d9c57"); }, icon: "hand-paper", types: ["*"], column: 3, row: 3},
  {id: "legs", get label() { return sbsI18n("swade-grid-inventory.UI.Legs_38557594d0"); }, icon: "shoe-prints", types: ["armor"], column: 2, row: 4},
  {id: "pouches", get label() { return sbsI18n("swade-grid-inventory.UI.Pouches_786babd7e8"); }, icon: "sack-dollar", types: ["gear", "pouch"], column: 3, row: 4}
];

export function splitList(value) {
  return [...new Set(String(value ?? "").split(",").map(part => part.trim()).filter(Boolean))];
}

export function settings(item) {
  return item.flags?.[ID]?.item ?? {};
}

export function isNaturalWeapon(item) {
  return item?.type === "weapon" && !!item.flags?.[ID]?.naturalWeapon;
}

export function isHudInventoryItem(state, item) {
  return !isNaturalWeapon(item) && (state.placements.has(item.id) || state.stored.has(item.id));
}

export function isGear(item) {
  return BUILTIN_TYPES.includes(item.type) || item.type === MONEY || item.type === CONTAINER || item.isPhysicalItem
    || Boolean(settings(item).customType);
}

export function hasInventory(actor) {
  return actor?.type === "character" || actor?.type === LOOT || isPartyStorage(actor);
}

export function isPartyStorage(actor) {
  return storageTypes.has(actor?.type) || [...storageRules.get(actor?.type) ?? []].some(when => when(actor))
    || (actor?.type === "group" && !!actor.flags?.["swade-better-setting"]?.partyStorage);
}

export function dimensions(item, rotated = false) {
  const {width, height} = itemShape(settings(item), rotated);
  return [width, height];
}

export function typesOf(item) {
  const aliases = item.type === CONTAINER ? ["container", "gear"] : item.type === MONEY ? ["money"] : [];
  return [item.type, ...aliases, settings(item).customType]
    .filter(Boolean).map(type => type.toLowerCase());
}

export function matchesInventoryQuery(item, query) {
  const terms = inventorySearchTerms(query);
  if (!terms.length) return true;
  const text = inventorySearchText(item);
  return terms.every(term => text.includes(term));
}

const normalizeSearch = value => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
export const inventorySearchText = item => normalizeSearch([item.name, ...typesOf(item), ...(settings(item).tags ?? [])].join(" "));
export const inventorySearchTerms = query => query.trim() ? normalizeSearch(query.trim()).split(/\s+/) : [];

export function matchesFlag(item, selector) {
  if (selector.startsWith("#")) return settings(item).tags?.includes(selector.slice(1).toLowerCase()) ?? false;
  const [path, ...remainder] = selector.trim().split("=");
  const expected = remainder.join("=").trim();
  const keys = path.trim().replace(/^flags\./, "").split(".");
  const value = keys.reduce((object, key) => object != null && Object.hasOwn(object, key)
    ? object[key] : undefined, item.flags);
  if (!remainder.length) return value !== undefined && value !== null && value !== false && value !== "";
  if (Array.isArray(value)) return value.some(entry => String(entry).toLowerCase() === expected.toLowerCase());
  return value != null && String(value).toLowerCase() === expected.toLowerCase();
}

export function matchesInventoryFlags(item, selectors) {
  let flags;
  return selectors.some(selector => {
    if (matchesFlag(item, selector)) return true;
    if (selector.startsWith("#") || /[.=]/.test(selector)) return false;
    const effects = globalThis.game?.modules?.get("swade-better-effects")?.api;
    if (!effects?.getFlags || !effects.normalizeFlag) return false;
    flags ??= effects.getFlags(item.flagSource ?? item) ?? [];
    return flags.includes(effects.normalizeFlag(selector));
  });
}

export function matchesType(item, types = []) {
  if (types.includes("*")) return true;
  const itemTypes = typesOf(item);
  return types.some(type => itemTypes.includes(type.toLowerCase()));
}

export function fitsSlot(item, slot) {
  if (isNaturalWeapon(item)) return false;
    if (slot.containerOnly && item.type !== CONTAINER && !settings(item).container?.enabled) return false;
  const preferred = splitList(settings(item).slot);
  return slotMatch(item, slot) > 0
    && (slot.storageContainer || !preferred.length || preferred.some(id => id === slot.id || id === slot.key) || HANDS.includes(slot.id))
    && (!ARMOR.includes(slot.id) || item.type !== "armor" || !!item.system?.locations?.[slot.id]);
}

function slotMatch(item, slot) {
  const types = typesOf(item);
  const {customType, tags = []} = settings(item);
  let best = slot.types?.length ? 0 : 1;
  for (const selector of slot.types ?? []) {
    const type = selector.toLowerCase();
    if (type === "*") best = Math.max(best, 1);
    else if (type === customType?.toLowerCase() || tags.includes(type)
      || ((type.startsWith("#") || selector.includes(".")) && matchesFlag(item, selector))) return 3;
    else if (types.includes(type)) best = Math.max(best, 2);
  }
  return best;
}

export function equipmentPlacement(item, slot, rotated, origin) {
  const placement = {kind: "slot", slot, rotated};
  if (!HANDS.includes(slot)) return placement;
  if (origin?.kind === "slot" && HANDS.includes(origin.slot)) {
    return {...placement, twoHands: !!origin.twoHands};
  }
  const combat = globalThis.game?.modules?.get("swade-better-combat")?.api;
  const source = item.flagSource ?? item;
  const required = item.type === "weapon" && (combat?.requiresTwoHands?.(source)
    ?? (source.flags?.["swade-better-combat"]?.requiresTwoHands === true));
  return {...placement, twoHands: required};
}

export function bestSlotPlacement(state, item, slots, rotated) {
  const preferred = splitList(settings(item).slot);
  const candidates = [...state.slots.values()].filter(slot => !slotBlocker(state, slot, item) && fitsSlot(item, slot));
  const rank = slot => preferred.some(id => id === slot.id || id === slot.key) ? 4 : slotMatch(item, slot);
  const standard = slot => (item.type === "armor" && slot.id === "torso") || (item.type === "shield" && slot.id === "off-hand");
  const unrestricted = slot => !slot.types?.length || slot.types.includes("*");
  candidates.sort((a, b) => rank(b) - rank(a) || Number(unrestricted(a)) - Number(unrestricted(b))
    || Number(state.occupants.has(a.id)) - Number(state.occupants.has(b.id))
    || Math.max(1, a.types?.length ?? 0) - Math.max(1, b.types?.length ?? 0) || Number(standard(b)) - Number(standard(a)));
  const items = [...state.items.values()];
  for (const slot of candidates) {
    const target = equipmentPlacement(item, slot.id, rotated, state.placements.get(item.id));
    try {
      planMove(items, slots, item, target, state);
      return target;
    } catch {
      // A matching slot can be unavailable if its current item cannot be stowed.
    }
  }
  return null;
}

function coveredSlots(item, placement, slots) {
  if (HANDS.includes(placement.slot)) {
    return placement.twoHands ? HANDS.filter(hand => hand !== placement.slot && slots.has(hand)) : [];
  }
  if (item.type !== "armor") return [];
  return ARMOR.filter(part => part !== placement.slot && slots.has(part) && item.system?.locations?.[part]);
}

function wornArmor(item, slot) {
  return item?.type === "armor" && !slot.parent && !slot.storageContainer && !HANDS.includes(slot.id);
}

export function canLayerArmor(slot, item, other) {
  return !!slot && wornArmor(item, slot) && wornArmor(other, slot);
}

export function slotItems(state, id) {
  if (state.armorLayers.has(id)) return state.armorLayers.get(id);
  const item = slotOccupant(state, id);
  return item ? [item] : [];
}

export function isActiveSlotItem(state, slotId, itemId) {
  return state.occupants.get(slotId)?.id === itemId || state.armorLayers.get(slotId)?.some(item => item.id === itemId) === true;
}

function slotBlocker(state, slot, item) {
  const lock = state.locks.get(slot.id);
  return lock && lock.id !== item.id && !canLayerArmor(slot, item, lock) ? lock : undefined;
}

function armorOverlap(state, item, slot) {
  if (!wornArmor(item, slot) || item.system?.isNaturalArmor) return undefined;
  return ARMOR.find(part => item.system?.locations?.[part]
    && (state.armorCoverage.get(part) ?? []).filter(layer => layer.id !== item.id && !layer.system?.isNaturalArmor).length >= 2);
}

export function weightOf(item) {
  return (Number(item.system?.weight) || 0) * Number(item.system?.quantity ?? 1);
}

export function defaultEquippedWeightOf(item, weight = item.system?.weight) {
  const value = Number(weight) || 0;
  return item.type === "armor" ? Math.ceil(value / 2) : value;
}

export function equippedWeightOf(item) {
  return item.flags?.[ID]?.equippedWeight ?? defaultEquippedWeightOf(item);
}

function storageFor(item, bulk) {
  const data = settings(item).container ?? {};
  const portable = item.type === CONTAINER;
  return portable || data.enabled ? {
    item, ...containerShape(data),
    list: portable && data.layout === "list",
    factor: portable ? Math.min(1, Math.max(0, Number(data.factor ?? 1) || 0)) : 1,
    limit: bulk ? bulkCapacity(data) : Math.max(0, Number(data.limit) || 0),
    quantityLimit: Math.max(0, Number(data.quantityLimit) || 0),
    quantityRules: data.quantityRules ?? [],
    color: /^#[0-9a-f]{6}$/i.test(data.color) ? data.color : "#58a79c",
    types: data.types ?? [], flags: data.flags ?? []
  } : null;
}

export function inventoryParent(state, id) {
  const placement = state.placements.get(id);
  if (placement?.kind === "grid") return {id: placement.container, grid: true};
  if (placement?.kind === "combat-mount") return {id: placement.parent, grid: false};
  const parent = state.attachmentSlots.get(placement?.slot)?.parent;
  return parent && {id: parent.id, grid: false};
}

export function slotOccupant(state, id) {
  return state.occupants.get(id) ?? state.inactiveOccupants.get(id);
}

function contains(state, item, descendant) {
  for (let id = descendant; id; id = inventoryParent(state, id)?.id) {
    if (id === item.id) return true;
  }
  return false;
}

export function contentsWeight(state, id) {
  const grid = state.grids.get(id);
  if (!grid) return 0;
  if (grid.indexedWeight !== undefined) return grid.indexedWeight;
  const total = state.gridItems.get(id).reduce((sum, {item}) => sum + loadedWeight(state, item), 0);
  if (!state.building) grid.indexedWeight = total;
  return total;
}

export function loadedWeight(state, item) {
  const factor = state.grids.get(item.id)?.factor ?? 1;
  const attachments = (state.attachedItems.get(item.id) ?? []).reduce((total, child) => total + loadedWeight(state, child), 0);
  return weightOf(item) + attachments + factor * contentsWeight(state, item.id);
}

export function weightContainerError(before, after, checkLimitChanges = false) {
  if (!after.hasWeightLimits) return "";
  for (const grid of after.grids.values()) {
    if (!grid.limit) continue;
    const id = grid.item.id;
    const next = contentsWeight(after, id);
    if (next <= grid.limit + 1e-8) continue;
    const oldLimit = before.grids.get(id)?.limit;
    if (next > contentsWeight(before, id) + 1e-8 || (checkLimitChanges && (!oldLimit || grid.limit < oldLimit))) {
      return `${grid.item.name} would exceed its weight limit.`;
    }
  }
  return "";
}

const NO_SLOTS = Object.freeze([]);

export function storageProfile(actor) {
  const module = actor?.type === "vehicle" ? "swade-better-vehicles" : "swade-better-mounts";
  return actor?.flags?.[module] ?? actor?.flags?.["swade-better-mounts-and-vehicles"];
}

export function baseSlots(actor) {
  if (actor?.type === LOOT) return NO_SLOTS;
  const profile = storageProfile(actor);
  if (profile?.grid) {
    return profile.containerSlots
      ?? actor.flags?.[ID]?.slots?.filter(slot => slot.id.startsWith("bmv-container-")) ?? NO_SLOTS;
  }
  return isPartyStorage(actor) ? NO_SLOTS : paperDollConfiguration(actor).slots;
}

export function paperDollConfiguration(actor) {
  const local = actor?.flags?.[ID];
  const defaults = !actor || actor.type === "character" ? globalThis.game?.settings?.get(ID, PAPER_DOLL_DEFAULT) : null;
  return {
    slots: local?.slots ?? defaults?.slots ?? DEFAULT_SLOTS,
    slotGroups: local?.slotGroups ?? (local?.slots ? [] : defaults?.slotGroups ?? []),
    paperDoll: local?.paperDoll ?? defaults?.paperDoll
  };
}

function legacyPlacement(item, slots) {
  const state = item.system?.equipStatus;
  if (state === EQUIP.offHand) return {kind: "slot", slot: "off-hand"};
  if (state >= EQUIP.mainHand) return {kind: "slot", slot: "main-hand", twoHands: state === EQUIP.twoHands};
  if (state !== EQUIP.worn) return null;
  const preferred = splitList(settings(item).slot);
  if (preferred.length) {
    const slot = [...slots.values()].find(slot => preferred.some(id => id === slot.id || id === slot.key) && fitsSlot(item, slot));
    if (slot) return {kind: "slot", slot: slot.id};
  }
  if (item.type === "shield") return {kind: "slot", slot: "off-hand"};
  if (item.type === "armor") {
    const slot = ["torso", "head", "arms", "legs"].find(id => slots.has(id) && item.system.locations?.[id]);
    if (slot) return {kind: "slot", slot};
  }
  return null;
}

export function readPlacement(item, slots) {
  const host = globalThis.game?.modules?.get("swade-better-combat")?.api?.mountParent?.(item);
  if (host) return {kind: "combat-mount", parent: host.id};
  if (isNaturalWeapon(item)) return {kind: "natural", equipStatus: item.system?.equipStatus};
  const saved = item.flags?.[ID]?.placement;
  if (item.system?.equipStatus === EQUIP.stored) return {kind: "stored", rotated: turnItem(saved?.rotated)};
  if (saved && (saved.equipStatus == null || saved.equipStatus === item.system?.equipStatus)) return saved;
  return legacyPlacement(item, slots);
}

export function lootStorage(actor, config = actor?.flags?.[ID]?.loot?.grid) {
  if (actor?.type !== LOOT) return undefined;
  return {
    item: {id: LOOT_ROOT, name: actor.name}, ...containerShape(config ?? {}),
    list: !config?.enabled, factor: 1, limit: 0, quantityLimit: 0, quantityRules: [],
    color: "#58a79c", types: [], flags: []
  };
}

export function buildState(items, slotDefinitions, overrides = new Map(), capacityOnly = false, rootStorage) {
  const slots = new Map(slotDefinitions.map(slot => [slot.id, slot]));
  const state = {
    slots, items: new Map(items.filter(isGear).map(item => [item.id, item])), placements: new Map(),
    occupants: new Map(), locks: new Map(), grids: new Map(), rootGrids: new Map(), gridItems: new Map(), stored: new Map(),
    armorLayers: new Map(), armorCoverage: new Map(), rootStorage,
    attachmentSlots: new Map(), attachedItems: new Map(), inactiveOccupants: new Map(), naturalWeapons: new Map(),
    hasWeightLimits: false, hasRejectedPlacements: false, bulk: bulkEnabled(), building: true, capacityOnly
  };
  if (rootStorage) {
    const root = {...rootStorage};
    state.grids.set(root.item.id, root);
    state.rootGrids.set(root.item.id, root);
  }
  const explicit = [], inferred = [];
  const combat = globalThis.game?.modules?.get("swade-better-combat")?.api;
  for (const item of state.items.values()) {
    const storage = storageFor(item, state.bulk);
    if (storage) {
      state.grids.set(item.id, storage);
      state.hasWeightLimits ||= storage.limit > 0;
    }
    const attachments = (settings(item).slots ?? []).map(attachment => {
      const id = `${item.id}:${attachment.id}`;
      const definition = {...attachment, id, key: attachment.id, parent: item};
      state.attachmentSlots.set(id, definition);
      return definition;
    });
    const supported = item.type === "weapon" || item.type === "swade-better-combat.attachment";
    const parent = supported && combat?.mountParent && state.items.get(item.flags?.["swade-better-combat"]?.mountedTo);
    const placement = overrides.has(item.id) ? overrides.get(item.id)
      : ["weapon", "armor", "shield"].includes(parent?.type) && parent !== item && !parent.flags?.["swade-better-combat"]?.mountedTo
        ? {kind: "combat-mount", parent: parent.id} : readPlacement(item, slots);
    if (placement?.kind === "combat-mount" && state.items.has(placement.parent)) {
      state.placements.set(item.id, placement);
      rememberAttachment(item, {parent: state.items.get(placement.parent)});
    } else if (isNaturalWeapon(item)) {
      state.naturalWeapons.set(item.id, item);
      state.placements.set(item.id, placement);
    } else if (placement?.kind === "stored") state.stored.set(item.id, item);
    else if (placement) {
      const entries = overrides.has(item.id) || item.flags?.[ID]?.placement ? explicit : inferred;
      entries.push({item, placement, attachments});
    }
  }
  if (!state.bulk && state.hasWeightLimits) {
    for (const grid of state.grids.values()) grid.indexedWeight = 0;
  }
  // Explicit placements take precedence over equipment inferred from a legacy sheet.
  const pending = explicit.concat(inferred);
  const waiting = pending.filter(({placement}) => placement.kind === "slot");
  let equipped;
  do {
    equipped = 0;
    for (const {item, placement, attachments} of waiting) {
      const slot = slots.get(placement.slot);
      if (!slot || state.placements.has(item.id) || !fitsSlot(item, slot)) continue;
      const occupant = state.occupants.get(slot.id);
      if (slotBlocker(state, slot, item) || armorOverlap(state, item, slot)) continue;
      if (occupant && (!canLayerArmor(slot, item, occupant) || state.armorLayers.has(slot.id))) continue;
      const covered = coveredSlots(item, placement, slots);
      if (covered.some(id => slotBlocker(state, slots.get(id), item)
        || (state.occupants.has(id) && !canLayerArmor(slots.get(id), item, state.occupants.get(id))))) continue;
      state.placements.set(item.id, placement);
      rememberAttachment(item, slot);
      if (occupant) state.armorLayers.set(slot.id, [occupant, item]);
      else state.occupants.set(slot.id, item);
      for (const id of covered) if (!state.locks.has(id)) state.locks.set(id, item);
      if (wornArmor(item, slot)) {
        for (const part of ARMOR) {
          if (!item.system?.locations?.[part]) continue;
          if (!state.armorCoverage.has(part)) state.armorCoverage.set(part, []);
          state.armorCoverage.get(part).push(item);
        }
      }
      if (state.grids.has(item.id)) state.rootGrids.set(item.id, state.grids.get(item.id));
      for (const attachment of attachments) slots.set(attachment.id, attachment);
      equipped++;
    }
  } while (equipped);
  for (const {item, placement} of waiting) {
    const slot = state.attachmentSlots.get(placement.slot);
    if (!slot || slots.has(slot.id) || state.inactiveOccupants.has(slot.id) || !fitsSlot(item, slot)) continue;
    if (contains(state, item, slot.parent.id)) continue;
    state.inactiveOccupants.set(slot.id, item);
    state.placements.set(item.id, placement);
    rememberAttachment(item, slot);
  }
  state.gridItems = new Map([...state.grids.keys()].map(id => [id, []]));
  for (const {item, placement} of pending) {
    if (placement.kind !== "grid" || gridError(state, item, placement)) continue;
    placeGridEntry(state, item, placement);
  }
  state.hasRejectedPlacements = pending.some(({item, placement}) =>
    (placement.kind === "slot" || placement.kind === "grid") && !state.placements.has(item.id));
  state.building = false;
  if (state.bulk) state.equipStatuses = new Map([...state.items.values()].map(item => {
    const placement = state.placements.get(item.id) ?? overrides.get(item.id);
    const status = overrides.has(item.id) && placement
      ? equipStatus(item, {...placement, inactive: placement.kind === "slot" && !isActiveSlotItem(state, placement.slot, item.id)})
      : item.system?.equipStatus;
    return [item.id, status];
  }));
  return state;

  function rememberAttachment(item, slot) {
    if (!slot.parent) return;
    if (!state.attachedItems.has(slot.parent.id)) state.attachedItems.set(slot.parent.id, []);
    state.attachedItems.get(slot.parent.id).push(item);
  }
}

function placeGridEntry(state, item, placement) {
  const grid = state.grids.get(placement.container);
  const entries = state.gridItems.get(placement.container);
  state.placements.set(item.id, placement);
  entries.push({item, placement});
  if (grid.quantityLimit || grid.quantityRules.length) recordQuantity(grid, item);
  if (!grid.list && !state.capacityOnly) occupyCells(grid, item, placement, entries.length);
  if (!state.bulk && state.hasWeightLimits) {
    let added = loadedWeight(state, item);
    for (let link = {id: grid.item.id, grid: true}; link && added; link = inventoryParent(state, link.id)) {
      if (!link.grid) continue;
      const parent = state.grids.get(link.id);
      parent.indexedWeight += added;
      added *= parent.factor;
    }
  }
}

export function gridError(state, item, placement) {
  const error = storageError(state, item, placement.container);
  if (error) return error;
  const grid = state.grids.get(placement.container);
  return grid.list || state.capacityOnly ? "" : cellError(state.gridItems.get(placement.container), grid, item, placement);
}

export function storageError(state, item, container) {
  if (isNaturalWeapon(item)) return "Natural weapons are managed in Other and do not occupy container space.";
  const grid = state.grids.get(container);
  if (!grid) return sbsI18n("swade-grid-inventory.UI.Chooseanavailablecontainer_a6b07f377b");
  if (contains(state, item, container)) return sbsI18n("swade-grid-inventory.UI.Acontainercannotgoinsideitself_1a84554bfb");
  if (grid.types.length || grid.flags.length) {
    const allowed = matchesType(item, grid.types) || matchesInventoryFlags(item, grid.flags);
    if (!allowed) return `${grid.item.name} does not accept this item.`;
  }
  const quantityError = containerQuantityError(state, item, container);
  if (quantityError) return quantityError;
  // Keep saved placements accessible even when weights or capacity settings
  // changed. A move is checked against the complete before and after loads.
  if (!state.hasWeightLimits || state.building) return "";
  if (state.items.get(item.id) === item && state.placements.get(item.id)?.container === container) return "";
  if (state.bulk) {
    if (!state.grids.has(item.id) && !state.attachedItems.has(item.id)
      && item.type !== CONTAINER && !settings(item).container?.enabled && !settings(item).slots?.length
      && onlyGridParents(item.id) && onlyGridParents(container)) {
      return bulkLeafStorageError(state, item, grid);
    }
    const cache = state.bulkStorageErrors ??= new WeakMap();
    const cached = cache.get(item) ?? new Map();
    cache.set(item, cached);
    if (cached.has(container)) return cached.get(container);
    const items = [...state.items.values()].filter(entry => entry.id !== item.id);
    items.push(item);
    const overrides = new Map(state.placements);
    for (const entry of items) {
      // The capacity probe ignores coordinates. Keep rejected placements
      // unplaced so overlapping items cannot silently count against capacity.
      if (!overrides.has(entry.id)) overrides.set(entry.id, state.stored.has(entry.id) ? {kind: "stored"} : null);
    }
    overrides.set(item.id, {kind: "grid", container});
    const next = buildState(items, [...state.slots.values()].filter(slot => !slot.parent), overrides, true, state.rootStorage);
    next.equipStatuses = new Map(state.equipStatuses);
    next.equipStatuses.set(item.id, EQUIP.carried);
    const error = bulkContainerError(state, next);
    cached.set(container, error);
    return error;
  }
  const mass = loadedWeight(state, item);
  const changes = new Map();
  addWeight({id: container, grid: true}, mass);
  const previous = state.items.get(item.id);
  if (previous) addWeight(inventoryParent(state, item.id), previous === item ? -mass : -loadedWeight(state, previous));
  for (const [affected, change] of changes) {
    if (change > 0 && affected.limit && contentsWeight(state, affected.item.id) + change > affected.limit + 1e-8) {
      return `${affected.item.name} would exceed its weight limit.`;
    }
  }
  return "";

  function addWeight(first, change) {
    for (let link = first; link && change; link = inventoryParent(state, link.id)) {
      if (!link.grid) continue;
      const parent = state.grids.get(link.id);
      changes.set(parent, (changes.get(parent) ?? 0) + change);
      change *= parent.factor;
    }
  }

  function onlyGridParents(id) {
    for (let link = inventoryParent(state, id); link; link = inventoryParent(state, link.id)) {
      if (!link.grid) return false;
    }
    return true;
  }
}

function quantityOf(item) {
  return Math.max(0, Number(item.system?.quantity ?? 1) || 0);
}

function quantityTotals(grid) {
  return grid.quantities ??= {
    current: 0,
    entries: new Map(),
    rules: grid.quantityRules.filter(rule => rule.limit > 0)
      .map(rule => ({rule, selectors: splitList(rule.match), current: 0}))
  };
}

function matchesQuantityRule(item, {rule, selectors}) {
  return rule.kind === "flag" ? matchesInventoryFlags(item, selectors) : matchesType(item, selectors);
}

function recordQuantity(grid, item) {
  const totals = quantityTotals(grid);
  const quantity = quantityOf(item);
  totals.current += quantity;
  let rules;
  for (const entry of totals.rules) {
    if (!matchesQuantityRule(item, entry)) continue;
    entry.current += quantity;
    (rules ??= new Set()).add(entry);
  }
  totals.entries.set(item.id, {quantity, rules});
}

export function containerQuantities(state, container, item) {
  const grid = state.grids.get(container);
  if (!grid) return null;
  if (!grid.quantityLimit && !grid.quantityRules.length) {
    const entries = state.gridItems.get(container);
    const current = entries.reduce((sum, entry) => entry.item.id === item?.id ? sum : sum + quantityOf(entry.item), 0);
    return {current: current + (item ? quantityOf(item) : 0), limit: 0, rules: []};
  }
  const totals = quantityTotals(grid);
  const previous = totals.entries.get(item?.id);
  const added = item ? quantityOf(item) : 0;
  return {
    current: totals.current - (previous?.quantity ?? 0) + added,
    limit: grid.quantityLimit,
    rules: totals.rules.map(entry => {
      let current = entry.current;
      if (previous?.rules?.has(entry)) current -= previous.quantity;
      if (added && matchesQuantityRule(item, entry)) current += added;
      return {...entry.rule, current};
    })
  };
}

export function containerQuantityError(state, item, container) {
  const grid = state.grids.get(container);
  if (!grid || (!grid.quantityLimit && !grid.quantityRules.length)) return "";
  const quantities = containerQuantities(state, container, item);
  const name = grid.item.name;
  if (quantities.limit && quantities.current > quantities.limit) {
    return `${name} allows at most ${quantities.limit} items in total.`;
  }
  for (const rule of quantities.rules) {
    if (rule.current > rule.limit) return `${name} allows at most ${rule.limit} items matching ${rule.match}.`;
  }
  return "";
}

function occupyCells(grid, item, {x, y, rotated}, index) {
  // The 1-based index preserves insertion order and reserves zero for empty cells.
  const cells = grid.cells ??= new Uint16Array(grid.width * grid.height);
  const {width, height, runs} = itemShape(settings(item), rotated);
  if (runs) {
    for (const run of runs) {
      const start = (y + run.y) * grid.width + x + run.x;
      cells.fill(index, start, start + run.length);
    }
    return;
  }
  for (let row = y; row < y + height; row++) {
    const start = row * grid.width + x;
    cells.fill(index, start, start + width);
  }
}

function cellError(entries, grid, item, {x, y, rotated}, replacedId) {
  const {width, height, runs} = itemShape(settings(item), rotated);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x + width > grid.width || y + height > grid.height) {
    return `This item extends beyond ${grid.item.name}.`;
  }
  if (grid.pattern) {
    for (let i = 0; i < (runs?.length ?? height); i++) {
      const run = runs?.[i];
      const left = x + (run?.x ?? 0);
      if (grid.pattern[y + (run?.y ?? i)].slice(left, left + (run?.length ?? width)).includes(".")) {
        return `This item crosses an unpainted cell in ${grid.item.name}.`;
      }
    }
  }
  if (grid.cells) {
    let first = Infinity;
    for (let i = 0; i < (runs?.length ?? height); i++) {
      const run = runs?.[i];
      const start = (y + (run?.y ?? i)) * grid.width + x + (run?.x ?? 0);
      for (let at = start; at < start + (run?.length ?? width); at++) {
        const index = grid.cells[at];
        if (index && index < first) {
          const id = entries[index - 1].item.id;
          if (id !== item.id && id !== replacedId) first = index;
        }
      }
    }
    if (first !== Infinity) return `That space is occupied by ${entries[first - 1].item.name}.`;
  }
  return "";
}

export function listDrop(state, item, container, rotated) {
  const origin = state.placements.get(item.id);
  return {...(origin?.container === container ? origin : {}), kind: "grid", container, rotated};
}

export function findSpace(state, item, rotated = false, onlyContainer, near) {
  let nearest = null;
  let distance = Infinity;
  let originDistance = Infinity;
  const config = settings(item);
  const initial = itemShape(config, rotated);
  const rotations = fittingRotations(initial, rotated);
  const grids = onlyContainer ? [state.grids.get(onlyContainer)].filter(Boolean) : state.rootGrids.values();
  for (const grid of grids) {
    const container = grid.item.id;
    if (storageError(state, item, container)) continue;
    if (grid.list) return listDrop(state, item, container, rotated);
    const entries = state.gridItems.get(container);
    for (const turn of rotations) {
      const shape = turn === rotated ? initial : itemShape(config, turn);
      const {width, height} = shape;
      for (let y = 0; y + height <= grid.height; y++) {
        for (let x = 0; x + width <= grid.width; x++) {
          const steps = near ? Math.max(0, x - near.x, near.x - x - width + 1)
            + Math.max(0, y - near.y, near.y - y - height + 1) : 0;
          const originSteps = near ? Math.abs(x - near.x) + Math.abs(y - near.y) : 0;
          if (!(steps < distance || (steps === distance && originSteps < originDistance))) continue;
          if (!spaceIsClear(grid, entries, item.id, x, y, shape)) continue;
          const placement = {kind: "grid", container, x, y, rotated: turn};
          if (!originSteps) return placement;
          distance = steps;
          originDistance = originSteps;
          nearest = placement;
        }
      }
    }
  }
  return nearest;
}

function spaceIsClear(grid, entries, itemId, x, y, {width, height, runs}) {
  for (let i = 0; i < (runs?.length ?? height); i++) {
    const run = runs?.[i];
    const row = y + (run?.y ?? i);
    const pattern = grid.pattern?.[row];
    const offset = row * grid.width;
    const left = x + (run?.x ?? 0);
    for (let column = left; column < left + (run?.length ?? width); column++) {
      if (pattern?.[column] === ".") return false;
      const index = grid.cells?.[offset + column];
      if (index && entries[index - 1].item.id !== itemId) return false;
    }
  }
  return true;
}

export function fitListContents(items, slots, original, container) {
  const area = item => {
    const [width, height] = dimensions(item);
    return width * height;
  };
  const contents = [...original.gridItems.get(container)].sort((a, b) => area(b.item) - area(a.item));
  const changes = new Map();
  const next = buildState(items, slots);
  if (!fit(changes, next, contents.filter(({item}) => !next.placements.has(item.id)))) return changes;

  const rearranged = new Map(contents.map(({item}) => [item.id, {kind: "loose"}]));
  const blocked = fit(rearranged, buildState(items, slots, rearranged), contents);
  if (blocked) {
    throw new Error(sbsI18n("swade-grid-inventory.UI.doesnotfitthegridChange_875a471292", {p0: (blocked.name)}));
  }
  return rearranged;

  function fit(placements, state, entries) {
    for (const {item, placement} of entries) {
      const target = findSpace(state, item, placement.rotated, container);
      if (!target) return item;
      placements.set(item.id, target);
      // This state belongs to the current packing attempt. Update its indexes
      // in place instead of reconstructing every slot and container per item.
      placeGridEntry(state, item, target);
      if (state.bulk) {
        state.equipStatuses.set(item.id, EQUIP.carried);
        state.bulkTotals = undefined;
        state.bulkStorageErrors = undefined;
      }
    }
  }
}

export function fitLootGrid(items, previous, root) {
  const changes = new Map();
  // A rejected position is already Unplaced. Clear its saved coordinates so a
  // larger grid, or switching to a list, cannot silently make it lootable.
  for (const item of previous.items.values()) {
    const saved = readPlacement(item, previous.slots);
    if (saved?.container === LOOT_ROOT && previous.placements.get(item.id)?.container !== LOOT_ROOT) {
      changes.set(item.id, {kind: "loose", rotated: turnItem(saved.rotated)});
    }
  }
  if (root.list) return changes;

  const next = buildState(items, [], changes, false, root);
  const existing = previous.gridItems.get(LOOT_ROOT).filter(({item}) => !next.placements.has(item.id));
  const fromList = previous.rootStorage.list;
  if (fromList) existing.sort((a, b) => footprintArea(b.item) - footprintArea(a.item));
  for (const {item, placement} of existing) {
    const rotated = turnItem(placement.rotated);
    const target = fromList ? findSpace(next, item, rotated, LOOT_ROOT) : null;
    changes.set(item.id, target ?? {kind: "loose", rotated});
    if (target) placeGridEntry(next, item, target);
  }
  return changes;

  function footprintArea(item) {
    const [width, height] = dimensions(item);
    return width * height;
  }
}

export function usesExactGridDrop(state, item) {
  const origin = state.placements.get(item.id);
  return origin?.kind === "slot" || (origin?.kind === "grid" && !state.grids.get(origin.container)?.list);
}

export function gridDrop(state, item, target) {
  if (usesExactGridDrop(state, item)) return target;
  const grid = state.grids.get(target.container);
  if (grid?.pattern && !gridError(state, item, target)) return target;
  return findSpace(state, item, target.rotated, target.container, grid?.pattern ? target : undefined);
}

export function swapPlacements(state, slots, item, other, rotated) {
  const origin = state.placements.get(item.id);
  const destination = state.placements.get(other.id);
  if (destination?.kind === "slot" && canLayerArmor(state.slots.get(destination.slot), item, other)) return null;
  if (![origin, destination].every(placement => placement?.kind === "grid" || placement?.kind === "slot")) return null;
  const targets = replacementPlacements(item, origin, destination, rotated)
    .filter(placement => replacementFits(state, item, other, placement));
  if (!targets.length) return null;
  const returns = replacementPlacements(other, destination, origin)
    .filter(placement => replacementFits(state, other, item, placement));
  if (!returns.length) return null;
  const items = [...state.items.values()];
  for (const target of targets) {
    for (const back of returns) {
      const changes = new Map([[item.id, target], [other.id, back]]);
      const next = validateExchange(state, slots, items, changes);
      if (next) return {changes, next};
    }
  }
  return null;
}

// Test capacity-independent constraints before rebuilding the actor for each
// possible rotation. Full validation still checks both replacements together.
export function replacementFits(state, item, replaced, placement) {
  if (placement.kind === "loose" || placement.kind === "stored") return true;
  if (placement.kind === "slot") {
    const slot = state.slots.get(placement.slot) ?? state.attachmentSlots.get(placement.slot);
    return !!slot && fitsSlot(item, slot);
  }
  const grid = state.grids.get(placement.container);
  return !!grid && (grid.list || !cellError(state.gridItems.get(placement.container), grid, item, placement, replaced?.id));
}

export function replacementPlacements(item, origin, destination, rotated = origin.rotated) {
  if (destination.kind === "slot") return [equipmentPlacement(item, destination.slot, rotated, origin)];
  return fittingRotations(itemShape(settings(item)), rotated).map(turn => ({...destination, rotated: turn}));
}

export function canRepositionInGrid(state, item, target, {betweenGrids = false} = {}) {
  const origin = state.placements.get(item.id);
  // Crossing sections can change capacity or discounted Bulk, which needs the full plan.
  if (state.hasRejectedPlacements || state.items.get(item.id) !== item || target.kind !== "grid"
    || origin?.kind !== "grid" || (origin.container !== target.container
      && (!betweenGrids || state.bulk || state.hasWeightLimits))
    || equipStatus(item, target) !== item.system?.equipStatus) return false;
  // Full planning also reconciles legacy equipment states on attachment slots.
  for (const [id] of state.attachmentSlots) {
    const attached = slotOccupant(state, id);
    if (!attached) continue;
    const placement = state.placements.get(attached.id);
    const inactive = !state.occupants.has(id);
    if (equipStatus(attached, {...placement, inactive}) !== attached.system?.equipStatus) return false;
  }
  return true;
}

export function repositionGridPair(state, first, second, rotated) {
  // Undefined delegates to general exchange planning. Null means this grid
  // was checked and neither item can use the other's position.
  const from = state.placements.get(first.id);
  const to = state.placements.get(second.id);
  if (!from || !to || !canRepositionInGrid(state, first, to) || !canRepositionInGrid(state, second, from)) return undefined;
  const grid = state.grids.get(from.container);
  if (grid.list) return undefined;
  if (storageError(state, first, from.container) || storageError(state, second, from.container)) return null;

  // Only the two footprints change. Probe the grid's small occupancy array
  // without rebuilding slots, container trees, weight or Bulk for the actor.
  const entries = state.gridItems.get(from.container);
  const trial = {...grid, cells: grid.cells.slice()};
  const firstIndex = entries.findIndex(({item}) => item.id === first.id) + 1;
  occupyCells(trial, first, from, 0);
  occupyCells(trial, second, to, 0);
  for (const target of replacementPlacements(first, from, to, rotated)) {
    if (cellError(entries, trial, first, target)) continue;
    occupyCells(trial, first, target, firstIndex);
    const back = replacementPlacements(second, to, from).find(placement => !cellError(entries, trial, second, placement));
    if (back) return new Map([[first.id, target], [second.id, back]]);
    occupyCells(trial, first, target, 0);
  }
  return null;
}

// Evaluate both replacements together, with both original footprints vacated.
export function validateExchange(before, slots, items, changes) {
  const next = buildState(items, slots, changes, false, before.rootStorage);
  for (const [id, placement] of changes) {
    if (placement.kind === "loose" && !next.placements.has(id) && !next.stored.has(id)) continue;
    if (placement.kind === "stored" && next.stored.has(id)) continue;
    if (next.placements.get(id) !== placement) return null;
    if (placement.kind === "slot" && before.slots.has(placement.slot)
      && !isActiveSlotItem(next, placement.slot, id)) return null;
  }
  for (const [id] of before.placements) {
    if (next.items.has(id) && !next.placements.has(id)) return null;
  }
  if (before.bulk ? bulkContainerError(before, next) : weightContainerError(before, next)) return null;
  for (const [id, placement] of next.placements) {
    if (placement.kind !== "slot" || !next.attachmentSlots.has(placement.slot)) continue;
    const adjusted = {...placement, inactive: next.occupants.get(placement.slot)?.id !== id};
    const attached = next.items.get(id);
    if (changes.has(id) || equipStatus(attached, adjusted) !== attached.system?.equipStatus) changes.set(id, adjusted);
  }
  return next;
}

export function canEquipInSlot(state, items, slots, item, slot, target) {
  if (!fitsSlot(item, slot) || slotBlocker(state, slot, item)) return false;
  // Standalone slots do not affect other equipment unless an item grants slots
  // or covers additional body parts. Simulate the full move in those cases.
  const origin = state.placements.get(item.id);
  const occupant = state.occupants.get(slot.id);
  if (!state.hasRejectedPlacements && !slot.parent
    && origin?.kind !== "slot" && !settings(item).slots?.length
    && !target.twoHands && !coveredSlots(item, target, state.slots).length) {
    if (!occupant && !wornArmor(item, slot)) return true;
    if (wornArmor(item, slot)) return testMove();
    const held = state.placements.get(occupant.id);
    if (!state.grids.has(occupant.id) && !state.grids.has(item.id) && !settings(occupant).slots?.length
      && !held.twoHands && !coveredSlots(occupant, held, state.slots).length) {
      if (!origin) return true;
      const grid = state.rootGrids.get(origin.container);
      if (origin.kind === "grid" && grid && !grid.flags.length && !grid.quantityRules.length) {
        // Check the displaced item against the candidate's vacated footprint.
        // Reusing the candidate ID substitutes its occupancy, quantity and load.
        const displaced = {id: item.id, name: occupant.name, type: occupant.type, system: occupant.system, flags: occupant.flags};
        if (replacementPlacements(displaced, held, origin).some(placement => !gridError(state, displaced, placement))) return true;
      }
    }
  }
  return testMove();

  function testMove() {
    try {
      planMove(items, slots, item, target, state);
      return true;
    } catch {
      return false;
    }
  }
}

export function planMove(items, slots, item, target, original = buildState(items, slots)) {
  if (isNaturalWeapon(item)) {
    if (target.kind === "grid") throw new Error("Natural weapons do not occupy container space.");
    target = {kind: "natural", equipStatus: equipStatus(item, target)};
  }
  const changes = new Map([[item.id, target]]);
  const withItem = items.some(entry => entry.id === item.id) ? items : [...items, item];
  if (target.kind === "grid") {
    const error = gridError(original, item, target);
    if (error) throw new Error(error);
  }
  if (target.kind === "slot") {
    const active = original.slots.get(target.slot);
    const slot = active ?? original.attachmentSlots.get(target.slot);
    if (!slot || !fitsSlot(item, slot)) throw new Error(sbsI18n("swade-grid-inventory.UI.Thisitemdoesnotfit_bac1923c38", {p0: (slot?.label ?? "that slot")}));
    if (slot.parent && contains(original, item, slot.parent.id)) throw new Error(sbsI18n("swade-grid-inventory.UI.Anitemcannotoccupyitsown_5c076d1f65"));
    const lock = slotBlocker(original, slot, item);
    if (lock) throw new Error(sbsI18n("swade-grid-inventory.UI.isblockedby_5db6ac021a", {p0: (slot.label), p1: (lock.name)}));
    const other = slotOccupant(original, slot.id);
    const layering = canLayerArmor(slot, item, other);
    const overlap = active && armorOverlap(original, item, slot);
    if (overlap || (layering && slotItems(original, slot.id).filter(layer => layer.id !== item.id).length >= 2)) {
      throw new Error(sbsI18n("swade-grid-inventory.Armor.LayerLimit", {location: original.slots.get(overlap)?.label ?? slot.label}));
    }
    const replaced = other && other.id !== item.id && !layering;
    if (replaced) {
      const origin = original.placements.get(item.id);
      const listOrigin = original.stored.has(item.id) ? "stored" : !origin || origin.kind === "loose" ? "loose" : null;
      changes.set(other.id, active && listOrigin
        ? {kind: listOrigin, rotated: turnItem(original.placements.get(other.id)?.rotated)}
        : {kind: "loose"});
      for (const layer of original.armorLayers.get(slot.id) ?? []) {
        if (layer.id !== other.id) changes.set(layer.id, {kind: "loose"});
      }
    }
    if (target.twoHands && (!HANDS.includes(slot.id) || !HANDS.every(id => original.slots.has(id)))) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Twohandedgriprequiresbothhand_9ebbbf52a4"));
    }
    const covered = active ? coveredSlots(item, target, original.slots) : [];
    for (const id of covered) {
      const coveredSlot = original.slots.get(id);
      const blocking = slotBlocker(original, coveredSlot, item);
      if (blocking) throw new Error(sbsI18n("swade-grid-inventory.UI.alreadycovers_42317d9b76", {p0: (blocking.name), p1: (coveredSlot.label)}));
      for (const displaced of slotItems(original, id)) {
        if (displaced.id !== item.id && !canLayerArmor(coveredSlot, item, displaced)) changes.set(displaced.id, {kind: "loose"});
      }
    }
    for (const [id, placement] of changes) {
      if (placement.kind !== "loose") continue;
      if (id === other?.id && active && (!original.placements.has(item.id) || original.placements.get(item.id)?.kind === "loose")) continue;
      const displaced = original.items.get(id);
      const pending = buildState(withItem, slots, changes, false, original.rootStorage);
      const rotated = turnItem(original.placements.get(id)?.rotated);
      let space;
      if (!active) {
        if (pending.grids.has(slot.parent.id)) space = findSpace(pending, displaced, rotated, slot.parent.id);
        for (let parent = inventoryParent(pending, slot.parent.id); parent && !space; parent = inventoryParent(pending, parent.id)) {
          if (parent.grid) space = findSpace(pending, displaced, rotated, parent.id);
        }
      }
      space ??= findSpace(pending, displaced, rotated);
      if (!space) throw new Error(sbsI18n("swade-grid-inventory.UI.Nospacetostow_04d21f751c", {p0: (displaced.name)}));
      changes.set(id, space);
    }
  }
  const next = buildState(withItem, slots, changes, false, original.rootStorage);
  const capacityError = original.bulk ? bulkContainerError(original, next) : weightContainerError(original, next);
  if (capacityError) throw new Error(capacityError);
  if (["grid", "slot"].includes(target.kind) && next.placements.get(item.id) !== target) {
    throw new Error(sbsI18n("swade-grid-inventory.UI.Thismovewouldinvalidateanequipment_90ffd47b72"));
  }
  for (const id of original.placements.keys()) {
    if (!next.placements.has(id) && !next.stored.has(id) && !["loose", "stored"].includes(changes.get(id)?.kind) && id !== item.id) {
      throw new Error(sbsI18n("swade-grid-inventory.UI.Moveoutofitsslotor_f4ae219845", {p0: (original.items.get(id).name)}));
    }
  }
  for (const [id, placement] of next.placements) {
    if (placement.kind !== "slot" || !next.attachmentSlots.has(placement.slot)) continue;
    const attached = next.items.get(id);
    const inactive = next.occupants.get(placement.slot)?.id !== id;
    const equipped = {...placement, inactive};
    if (changes.has(id) || equipStatus(attached, equipped) !== attached.system?.equipStatus) changes.set(id, equipped);
  }
  plannedInventories.set(changes, next);
  return changes;
}

export function equipStatus(item, placement) {
  if (typeof item.system?.equipStatus !== "number") return undefined;
  if (placement.kind === "natural") return placement.equipStatus ?? item.system.equipStatus;
  if (placement.kind === "stored") return EQUIP.stored;
  if (placement.kind !== "slot" || placement.inactive) return EQUIP.carried;
  if (placement.twoHands && ["weapon", "shield"].includes(item.type)) return EQUIP.twoHands;
  if (item.type === "weapon" || item.type === "shield" && HANDS.includes(placement.slot)) {
    if (placement.slot === "main-hand") return EQUIP.mainHand;
    if (placement.slot === "off-hand") return EQUIP.offHand;
    return EQUIP.carried;
  }
  if (item.type === "armor" && HANDS.includes(placement.slot)) return EQUIP.carried;
  if (item.type === "armor" || item.type === "shield" || item.system.equippable) return EQUIP.worn;
  return EQUIP.carried;
}
