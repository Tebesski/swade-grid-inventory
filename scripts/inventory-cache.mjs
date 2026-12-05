// Share a snapshot between encumbrance getters, sheets and tooltips. Its lifetime
// is bounded by Foundry document preparation, not time or document identity.
const snapshots = new WeakMap();
const tracked = new WeakSet();
const installed = new WeakSet();

export function invalidateInventory(actor) {
  if (actor) snapshots.delete(actor);
}

export function cachedInventory(actor, slots, create) {
  // Plain objects and unprepared documents keep the uncached behavior.
  if (!tracked.has(actor)) return create();
  const setting = globalThis.game?.settings;
  const mode = [setting?.get("swade-grid-inventory", "bulkEnabled"),
    setting?.get("swade-grid-inventory", "equippedWeight"), setting?.get("swade", "weightUnit")].join(":");
  const previous = snapshots.get(actor);
  if (previous?.mode === mode && previous.slots === slots) return previous.state;
  const state = create();
  snapshots.set(actor, {mode, slots, state});
  return state;
}

export function installInventoryCaching(actorPrototype, itemPrototype) {
  for (const [prototype, actorDocument] of [[actorPrototype, true], [itemPrototype, false]]) {
    if (!prototype || installed.has(prototype) || typeof prototype.prepareData !== "function") continue;
    installed.add(prototype);
    const original = prototype.prepareData;
    prototype.prepareData = function (...args) {
      const actor = actorDocument ? this : this.actor;
      if (actor) tracked.add(actor);
      invalidateInventory(actor);
      try { return original.apply(this, args); }
      finally { invalidateInventory(actor); }
    };
  }
}
