import {t} from "./i18n.mjs";
import {isActiveSlotItem} from "./model.mjs";

const ID = "swade-grid-inventory";
const EPSILON = 1e-8;
const data = item => item.flags?.[ID]?.item ?? {};
const nonnegative = value => Math.max(0, Number(value) || 0);
const weightUnit = () => globalThis.game?.settings?.get("swade", "weightUnit") ?? "imperial";
const useEquippedWeight = () => globalThis.game?.settings?.get(ID, "equippedWeight") !== false;

export function bulkEnabled() {
  return globalThis.game?.settings?.get(ID, "bulkEnabled") === true;
}

export function capitalizeLightBulk(value) {
  return typeof value === "string" && value.trim() === "l" ? value.replace("l", "L") : value;
}

export function parseBulk(value) {
  if (value == null || String(value).trim() === "") return undefined;
  const text = String(value).trim().toUpperCase();
  if (["—", "-", "0"].includes(text)) return 0;
  if (text === "L") return 0.1;
  const number = Number(text);
  return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
}

export function weightToBulk(value, unit = weightUnit()) {
  const pounds = nonnegative(value) * (unit === "metric" ? 2.20462262185 : 1);
  if (pounds < 0.1 - EPSILON) return 0;
  if (pounds < 5 - EPSILON) return 0.1;
  return Math.ceil(pounds / 10 - EPSILON);
}

export function bulkValue(item, equipped = false) {
  return itemBulk(item, equipped && useEquippedWeight());
}

function itemBulk(item, equipped, unit) {
  if (item.type === "weapon" && item.flags?.[ID]?.naturalWeapon) return 0;
  const config = data(item).bulk ?? {};
  const base = parseBulk(config.value);
  const normal = Number.isFinite(base) ? base : weightToBulk(item.system?.weight, unit);
  if (!equipped) return normal;
  const alternate = parseBulk(config.equipped);
  if (Number.isFinite(alternate)) return alternate;
  const weight = item.flags?.[ID]?.equippedWeight;
  if (weight != null) return weightToBulk(weight, unit);
  if (Number.isFinite(base)) return item.type === "armor"
    ? normal === 0.1 ? 0.1 : Math.ceil(normal / 2) : normal;
  return item.type === "armor" ? weightToBulk(Math.ceil(nonnegative(item.system?.weight) / 2), unit) : normal;
}

export function bulkCapacity(container) {
  return container.bulkLimit == null || container.bulkLimit === ""
    ? weightToBulk(container.limit) : nonnegative(container.bulkLimit);
}

export function bulkReductionMode(container) {
  return container.bulkReduction ?? ((container.bulkFactor ?? container.factor ?? 1) < 1 ? "percent" : "none");
}

export function parentId(state, id) {
  const placement = state.placements.get(id);
  return placement?.kind === "grid" ? placement.container
    : placement?.kind === "combat-mount" ? placement.parent
    : state.attachmentSlots.get(placement?.slot)?.parent.id;
}

function directlyEquipped(state, item) {
  const placement = state.placements.get(item.id);
  return placement?.kind === "slot" && !state.attachmentSlots.has(placement.slot)
    && isActiveSlotItem(state, placement.slot, item.id);
}

function ownBulk(item, equipped, unit) {
  return itemBulk(item, equipped, unit) * nonnegative(item.system?.quantity ?? 1)
    / Math.max(1, nonnegative(data(item).bulk?.per ?? 1));
}

function discountedContents(state, item, value) {
  const container = data(item).container ?? {};
  if (!container.bulkWhileNested && !directlyEquipped(state, item)) return value;
  const mode = bulkReductionMode(container);
  if (mode === "flat") return Math.max(0, value - nonnegative(container.bulkIgnored));
  if (mode === "percent") return value * Math.min(1, nonnegative(container.bulkFactor ?? container.factor ?? 1));
  return value;
}

// A plain item changes only the old and new container ancestry. Apply both
// deltas before checking capacity so a shared ancestor sees the net change.
export function bulkLeafStorageError(state, item, grid) {
  const origin = state.placements.get(item.id);
  const amount = ownBulk(item, false, weightUnit());
  const totals = bulkTotals(state);
  const previous = origin?.kind === "grid" ? totals.loaded.get(item.id) : 0;
  if (origin?.container === grid.item.id && Math.abs(amount - previous) <= EPSILON) return "";
  const deltas = new Map();
  if (previous) propagate(origin.container, -previous);
  if (amount) propagate(grid.item.id, amount);
  for (const [id, delta] of deltas) {
    const container = state.grids.get(id);
    if (delta > EPSILON && container.limit && totals.contents.get(id) + delta > container.limit + EPSILON) {
      return t("swade-grid-inventory.Bulk.ContainerExceeded", {name: container.item.name});
    }
  }
  return "";

  function propagate(id, delta) {
    for (; id && Math.abs(delta) > EPSILON; id = parentId(state, id)) {
      const parent = state.items.get(id);
      if (!parent) break;
      const before = totals.contents.get(id) + (deltas.get(id) ?? 0);
      deltas.set(id, (deltas.get(id) ?? 0) + delta);
      delta = discountedContents(state, parent, before + delta) - discountedContents(state, parent, before);
    }
  }
}

// Totals belong to one immutable, completed inventory snapshot. Never round at
// stack or container boundaries: splitting stacks and nesting bags must not erase L.
export function bulkTotals(state) {
  if (state.bulkTotals) return state.bulkTotals;
  const unit = weightUnit(), equippedWeight = useEquippedWeight();
  const loaded = new Map(), contents = new Map(), visiting = new Set();
  function visit(item) {
    if (loaded.has(item.id)) return loaded.get(item.id);
    if (visiting.has(item.id)) return 0;
    visiting.add(item.id);
    const slot = state.placements.get(item.id)?.slot;
    const equipped = isActiveSlotItem(state, slot, item.id) && (item.type !== "armor"
      || state.equipStatuses.get(item.id) === 3
        && !["main-hand", "off-hand"].includes(slot) && !state.attachmentSlots.has(slot));
    let own = ownBulk(item, equipped && equippedWeight, unit);
    const inside = (state.gridItems.get(item.id) ?? []).reduce((sum, entry) => sum + visit(entry.item), 0);
    const attached = state.attachedItems.get(item.id) ?? [];
    if (attached.length) {
      const calculation = {item, attached, state, value:own};
      globalThis.Hooks?.callAll?.("swadeGridInventoryAdjustMountedBulk", calculation);
      if (Number.isFinite(calculation.value)) own = Math.max(0,calculation.value);
    }
    const attachments = attached.reduce((sum, child) => sum + visit(child), 0);
    contents.set(item.id, inside);
    visiting.delete(item.id);
    const ignoreMounted = equipped && equippedWeight && data(item).weightlessMounted;
    const total = own + (ignoreMounted ? 0 : attachments) + discountedContents(state, item, inside);
    loaded.set(item.id, total);
    return total;
  }
  for (const item of state.items.values()) visit(item);
  let carried = 0;
  for (const item of state.items.values()) {
    const placement = state.placements.get(item.id);
    if (!parentId(state, item.id) && directlyEquipped(state, item) && placement?.kind !== "natural") carried += loaded.get(item.id);
  }
  return state.bulkTotals = {loaded, contents, carried};
}

export const wholeBulk = value => Math.floor(nonnegative(value) + EPSILON);
export function formatBulk(value, summary = false) {
  const whole = wholeBulk(value);
  const light = Math.floor((nonnegative(value) - whole) * 10 + EPSILON);
  if (summary) return `${whole}, ${light}L`;
  return whole ? `${whole}${light ? `, ${light}L` : ""}` : light ? `${light}L` : "—";
}

export function bulkLimits(actor) {
  const strength = actor.system?.attributes?.strength ?? {};
  const die = strength.die ?? {sides: 4};
  const points = Math.max(0, (Number(die.sides) - 4) / 2)
    + Math.max(0, Number(die.modifier) || 0) + Math.max(0, Number(strength.encumbranceSteps) || 0);
  const config = actor.flags?.[ID]?.bulkCapacity ?? {};
  const adjustment = Number(config.adjustment) || 0;
  const encumbered = Math.max(0, config.encumbered == null ? 5 + points + adjustment : Number(config.encumbered));
  const maximum = Math.max(encumbered, config.maximum == null ? 10 + points + adjustment : Number(config.maximum));
  const factor = globalThis.game?.modules?.get("swade-better-combat")?.api?.chassisCarryMultiplier?.(actor) ?? 1;
  return factor === 1 ? {encumbered, maximum}
    : {encumbered: Math.floor(encumbered * factor), maximum: Math.floor(maximum * factor)};
}

export function bulkMaximumError(actor, before, after, gm = globalThis.game?.user?.isGM) {
  if (!bulkEnabled() || actor.type !== "character" || gm) return "";
  const previous = bulkTotals(before).carried, next = bulkTotals(after).carried;
  return next > previous + EPSILON && wholeBulk(next) > bulkLimits(actor).maximum
    ? t("swade-grid-inventory.Bulk.MaximumExceeded", {name: actor.name, maximum: bulkLimits(actor).maximum}) : "";
}

export function bulkContainerError(before, after) {
  for (const grid of after.grids.values()) {
    if (!grid.limit) continue;
    const next = bulkTotals(after).contents.get(grid.item.id) ?? 0;
    const previous = bulkTotals(before).contents.get(grid.item.id) ?? 0;
    if (next > grid.limit + EPSILON && next > previous + EPSILON) {
      return t("swade-grid-inventory.Bulk.ContainerExceeded", {name: grid.item.name});
    }
  }
  return "";
}
