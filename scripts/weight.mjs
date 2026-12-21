import {t as sbsI18n} from "./i18n.mjs";
import {BUILTIN_TYPES, EQUIP, ID, defaultEquippedWeightOf, equippedWeightOf, inventoryParent, isActiveSlotItem, settings, weightOf} from "./model.mjs";
import {inventory, warn} from "./actions.mjs";
import {node} from "./view.mjs";
import {capitalizeLightBulk, bulkEnabled, bulkLimits, bulkTotals, bulkValue, parseBulk, wholeBulk} from "./bulk.mjs";
import {installInventoryCaching} from "./inventory-cache.mjs";

const SETTING = "equippedWeight";

export function registerWeight() {
  game.settings.register(ID, "bulkEnabled", {
    name: sbsI18n("swade-grid-inventory.Bulk.Enable"),
    hint: sbsI18n("swade-grid-inventory.Bulk.EnableHint"),
    scope: "world", config: true, type: Boolean, default: false,
    onChange: refreshWeight
  });
  game.settings.register(ID, SETTING, {
    name: sbsI18n("swade-grid-inventory.UI.Useweightwhenequipped_9b1f3dadc1"),
    hint: sbsI18n("swade-grid-inventory.UI.Applyeachequippeditemsalternate_b686372dd4"),
    scope: "world", config: true, type: Boolean, default: true,
    onChange: refreshWeight
  });
}

export function getBulkLoad(actor) {
  if (actor?.type !== "character" || !bulkEnabled()) return null;
  const {encumbered, maximum} = bulkLimits(actor);
  return {value: wholeBulk(bulkTotals(inventory(actor)).carried), max: encumbered, maximum};
}

export function installWeight() {
  installInventoryCaching(CONFIG.Actor.documentClass.prototype, CONFIG.Item.documentClass?.prototype);
  const character = CONFIG.Actor.dataModels.character.prototype;
  const original = Object.getOwnPropertyDescriptor(character, "encumbered")?.get;
  const parent = Object.getPrototypeOf(character);
  if (original || "encumbered" in parent) Object.defineProperty(character, "encumbered", {
    configurable: true,
    get() {
      if (!bulkEnabled()) return original ? original.call(this) : Reflect.get(parent, "encumbered", this);
      const effect = game.modules.get("swade-better-setting")?.api?.encumbranceFromEffect?.(this.parent);
      if (effect !== undefined) return effect;
      const applyEncumbrance = game.settings.get("swade", "applyEncumbrance");
      if (applyEncumbrance && this.details.encumbrance.isEncumbered) return true;
      if (!applyEncumbrance) return false;
      const {value, max} = getBulkLoad(this.parent);
      return value > max;
    }
  });
  const prototype = CONFIG.Actor.documentClass.prototype;
  const calcInventoryWeight = prototype.calcInventoryWeight;
  const physicalModels = BUILTIN_TYPES.map(type => CONFIG.Item.dataModels[type]).filter(Boolean);
  prototype.calcInventoryWeight = function (...args) {
    let total = calcInventoryWeight.apply(this, args);
    if (this.type !== "character") return total;
    const adjustEquipped = game.settings.get(ID, SETTING);
    const inventoryState = inventory(this);
    for (const item of this.items) {
      const state = item.system?.equipStatus;
      if (state === EQUIP.stored || !physicalModels.some(model => item.system instanceof model)) continue;
      const placement = inventoryState.placements.get(item.id);
      const equipped = placement?.kind === "slot" ? isActiveSlotItem(inventoryState, placement.slot, item.id)
        && (item.type !== "armor" || state === EQUIP.worn && !["main-hand", "off-hand"].includes(placement.slot) && !inventoryState.attachmentSlots.has(placement.slot))
        : item.type !== "armor" && state >= EQUIP.offHand;
      const base = weightOf(item);
      const host = placement?.kind === "combat-mount" && inventoryState.items.get(placement.parent);
      const wornAt = host && inventoryState.placements.get(host.id)?.slot;
      const weightless = adjustEquipped && wornAt && host.system.equipStatus === EQUIP.worn
        && isActiveSlotItem(inventoryState, wornAt, host.id) && settings(host).weightlessMounted;
      const weight = weightless ? 0 : adjustEquipped && equipped ? equippedWeightOf(item) * Number(item.system.quantity) : base;
      let factor = 1;
      for (let parent = inventoryParent(inventoryState, item.id); parent && factor; parent = inventoryParent(inventoryState, parent.id)) {
        if (inventoryState.stored.has(parent.id)) factor = 0;
        else if (parent.grid) factor *= inventoryState.grids.get(parent.id).factor;
      }
      total += weight * factor - base;
    }
    return total;
  };
}

function refreshWeight() {
  if (!game.ready) return;
  const tokens = globalThis.canvas?.scene?.tokens.map(token => token.actor).filter(Boolean) ?? [];
  for (const actor of new Set([...game.actors, ...tokens])) {
    if (actor.type !== "character") continue;
    actor.reset();
    actor.render(false);
    Hooks.callAll("swadeGridInventoryCarrySettingsChanged", actor);
  }
  for (const app of foundry.applications.instances.values()) {
    if (app.rendered && app.document?.documentName === "Item") void app.render();
  }
}

export function renderEquippedWeight(app, root) {
  const header = root.querySelector(".sgi-bulk-header-row");
  if (header) {
    for (const {element, anchor} of header.sgiRestore ?? []) anchor.replaceWith(element);
    header.remove();
  }
  for (const group of root.querySelectorAll(".sgi-bulk-hidden-weight")) group.classList.remove("sgi-bulk-hidden-weight");
  const previous = root.querySelector(".sgi-weight-inputs");
  if (previous) previous.replaceWith(previous.firstElementChild);
  root.querySelector(".sgi-bulk-properties")?.remove();
  if (bulkEnabled()) {
    renderBulkProperties(app, root);
    return;
  }
  if (!game.settings.get(ID, SETTING)) return;
  const item = app.document;
  if (!item?.isPhysicalItem || (item.actor && item.actor.type !== "character")) return;
  const weight = root.querySelector('[name="system.weight"]');
  const group = weight?.closest(".form-group, label");
  if (!group) return;
  const doc = root.ownerDocument;
  const fields = node(doc, "span", "sgi-weight-inputs");
  const input = node(doc, "input");
  input.type = "number";
  input.setAttribute("aria-label", sbsI18n("swade-grid-inventory.UI.Weightwhenequipped_21629c5211"));
  input.min = "0";
  input.step = "any";
  input.disabled = !app.isEditable || !item.isOwner || weight.disabled;
  const armor = item.type === "armor";
  input.dataset.tooltipText = armor
    ? sbsI18n("swade-grid-inventory.UI.LeaveblankforhalfofWeight_e1cb2cefc2")
    : sbsI18n("swade-grid-inventory.UI.EquippedWeightDefaultsToWeight");
  const info = node(doc, "i", "fa-solid fa-circle-info");
  info.dataset.tooltipText = sbsI18n("swade-grid-inventory.UI.Whenequipped_0a55e11457");
  info.setAttribute("aria-label", sbsI18n("swade-grid-inventory.UI.Whenequipped_0a55e11457"));
  info.tabIndex = 0;
  weight.before(fields);
  fields.append(weight, input, info);
  const updateDefault = () => {
    const fallback = defaultEquippedWeightOf(item, weight.value);
    input.placeholder = String(fallback);
    input.value = item.getFlag(ID, SETTING) ?? (armor ? "" : fallback);
  };
  updateDefault();
  fields.addEventListener("input", event => { if (event.target === weight) updateDefault(); });
  input.addEventListener("change", event => {
    event.stopPropagation();
    if (!input.reportValidity()) return;
    const update = input.value === "" ? item.unsetFlag(ID, SETTING) : item.setFlag(ID, SETTING, input.valueAsNumber);
    void update.then(updateDefault).catch(error => {
      updateDefault();
      warn(error);
    });
  });
}

function renderBulkProperties(app, root) {
  const item = app.document;
  if (!item?.isPhysicalItem || root.querySelector("[data-better-combat-ammo-bulk]")) return;
  const weight = root.querySelector('[name="system.weight"]');
  const group = weight?.closest(".form-group, label");
  if (!group) return;
  const doc = root.ownerDocument;
  const block = node(doc, "div", "sgi-bulk-properties form-group");
  block.append(node(doc, "label", "", sbsI18n("swade-grid-inventory.Bulk.Label")));
  const fields = node(doc, "div", "form-fields sgi-bulk-inputs");
  const config = settingsForBulk(item);
  for (const [key, alternate] of [["value", false], ["equipped", true]]) {
    if (alternate && !game.settings.get(ID, SETTING)) continue;
    const input = node(doc, "input");
    input.type = "text";
    input.value = capitalizeLightBulk(config[key]) ?? "";
    input.placeholder = bulkInputValue(bulkValue(item, alternate));
    input.disabled = !app.isEditable || !item.isOwner;
    input.setAttribute("aria-label", sbsI18n(alternate ? "swade-grid-inventory.Bulk.Equipped" : "swade-grid-inventory.Bulk.Label"));
    input.dataset.tooltipText = sbsI18n("swade-grid-inventory.Bulk.InputHint");
    input.addEventListener("change", event => {
      event.stopPropagation();
      const value = parseBulk(input.value);
      if (Number.isNaN(value)) { input.setCustomValidity(sbsI18n("swade-grid-inventory.Bulk.Invalid")); input.reportValidity(); return; }
      input.setCustomValidity("");
      void item.setFlag(ID, "item.bulk", {...settingsForBulk(item), [key]: capitalizeLightBulk(input.value.trim())}).catch(warn);
    });
    input.addEventListener("input", () => {
      const text = capitalizeLightBulk(input.value);
      if (text !== input.value) input.value = text;
      input.setCustomValidity("");
    });
    fields.append(input);
    if (alternate) {
      const info = node(doc, "i", "fa-solid fa-circle-info");
      info.dataset.tooltipText = sbsI18n("swade-grid-inventory.UI.Whenequipped_0a55e11457");
      fields.append(info);
    }
  }
  block.append(fields);
  group.classList.add("sgi-bulk-hidden-weight");
  const quantity = root.querySelector('[name="system.quantity"]')?.closest(".item-detail.quantity");
  if (quantity) {
    const parent = quantity.parentElement;
    const row = node(doc, "div", "sgi-bulk-header-row");
    row.style.gridColumn = parent.querySelector(":scope > .inline-delete") ? "3 / 11" : "3 / 13";
    row.sgiRestore = [];
    quantity.before(row);
    row.append(block);
    for (const element of [...parent.children].filter(element => element.matches(".item-detail.quantity, .item-detail.price, .item-detail.category"))) {
      const anchor = doc.createComment("sgi-header-field");
      element.before(anchor);
      row.sgiRestore.push({element, anchor});
      row.append(element);
    }
  } else group.after(block);
}

const settingsForBulk = item => item.flags?.[ID]?.item?.bulk ?? {};
const bulkInputValue = value => value === 0 ? "—" : value === 0.1 ? "L" : String(value);
