import {t as sbsI18n} from "./i18n.mjs";
import {setArtworkFill} from "./artwork-fit.mjs";
import {
  HANDS, baseSlots, canEquipInSlot, canLayerArmor, dimensions, equipmentPlacement, findSpace, gridDrop, gridError, isGear, listDrop,
  isNaturalWeapon, settings, slotItems, storageError
} from "./model.mjs";
import {belongsTo, canSplit, duplicateItem, equip, grip, move, previewSwap, remove, retrieve, rotate, rotation, splitStack, store, stow, toggleEquip, trySwap, warn} from "./actions.mjs";
import {editItem} from "./config.mjs";
import {DROP_TARGETS, activePickup, cellAt, installPickup} from "./drag.mjs";
import {playSound, preloadItemSounds} from "./sounds.mjs";
import {openSlotPicker} from "./slot-picker.mjs";
import {itemActions, promptUseCharge, rechargeItem, useAction, useCharge} from "./item-use.mjs";
import {gridItemArtwork, node} from "./view.mjs";
import {cellKey} from "./container-shape.mjs";
import {clipItemShape, itemShape, renderItemRotation} from "./item-shape.mjs";
import {footprintOutlineMasks, shapeTierFrame} from "./footprint-tier.mjs";

const inventoryViews = new WeakMap();

function gridTarget(surface, point, item, rotated, offset = {x: 0, y: 0}) {
  const [width, height] = dimensions(item, rotated);
  return {kind: "grid", container: surface.dataset.sgiGrid, rotated,
    x: point.x - Math.min(offset.x, width - 1), y: point.y - Math.min(offset.y, height - 1)};
}

function dropSurface(target, ownId) {
  const surface = target.closest(DROP_TARGETS);
  if (surface?.dataset.sgiStowIn && surface.dataset.sgiStowIn === ownId) return surface.parentElement.closest(DROP_TARGETS);
  return surface;
}

function menuEntry(label, icon, action) {
  return {label, icon, onClick: () => Promise.resolve().then(action).catch(warn)};
}

function makeMenu(layout, selector, entries, {eventName, relative, cssClass}) {
  const doc = layout.ownerDocument;
  const ContextMenu = foundry.applications.ux.ContextMenu.implementation;
  const closeOnRight = event => {
    if (ui.context !== menu || !menu.element?.isConnected) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void menu.close({animate: false});
  };
  const menu = new ContextMenu(layout, selector, [], {
    eventName, fixed: true, relative, jQuery: false,
    classes: ["sgi-menu", cssClass, "sbs-standard-swade-sheet"],
    onOpen: target => {
      game.tooltip.deactivate();
      menu.menuItems = entries(target);
      doc.addEventListener("contextmenu", closeOnRight, true);
    },
    onClose: () => doc.removeEventListener("contextmenu", closeOnRight, true)
  });
  return menu;
}

function slotChoices(slot, actor, state) {
  const occupied = new Set(slotItems(state, slot.id).map(item => item.id));
  const items = [...state.items.values()];
  const definitions = baseSlots(actor);
  const choices = [];
  for (const item of items) {
    if (occupied.has(item.id)) continue;
    const placement = equipmentPlacement(item, slot.id, rotation(state, item), state.placements.get(item.id));
    if (canEquipInSlot(state, items, definitions, item, slot, placement)) choices.push(item);
  }
  return choices.sort((a, b) => a.name.localeCompare(b.name));
}

function itemChoices(item, actor, state, partyStorage, {removeItem, place}) {
  if (!item) return [];
  const entries = [];
  const placement = state.placements.get(item.id);
  const act = (label, icon, action) => entries.push(menuEntry(label, `fa-solid fa-${icon}`, action));
  act(sbsI18n("swade-grid-inventory.UI.Openitem_85f9cb4f3f"), "file-lines", () => item.sheet?.render({force: true}));
  if (item.system.charges?.hasCharges) {
    act(sbsI18n("swade-grid-inventory.UI.UseItem_2aca6670b3"), "flask", () => useCharge(actor, item));
    act(sbsI18n("swade-grid-inventory.UI.RechargeItem_d6cf6dac36"), "rotate-right", () => rechargeItem(actor, item));
  }
  else if (item.type === "consumable") act(sbsI18n("swade-grid-inventory.UI.Useconsumable_d1d4fb6983"), "flask", () => item.consume());
  if (itemActions(item).length) act(sbsI18n("swade-grid-inventory.UI.UseAction_8f8e0575e8"), "bolt", () => useAction(actor, item));
  act(sbsI18n("swade-grid-inventory.UI.Inventorysettings_13c28b0dbd"), "sliders", () => editItem(item));
  if (!isNaturalWeapon(item)) act(sbsI18n("swade-grid-inventory.UI.Rotateitem_d00a90f9b2"), "rotate-right", () => rotate(actor, item));
  if (canSplit(item)) act("Split", "code-branch", () => splitStack(actor, item));
  act(game.i18n.localize("SIDEBAR.Duplicate"), "copy", () => duplicateItem(actor, item));
  if (!partyStorage && !isNaturalWeapon(item) && state.stored.has(item.id)) {
    act(sbsI18n("swade-grid-inventory.UI.Retrieveitem_43b2c502ab"), "box-open", () =>
      place(item, onPlanned => retrieve(actor, item, undefined, onPlanned)));
  } else if (!partyStorage && !isNaturalWeapon(item)) {
    act(sbsI18n("swade-grid-inventory.UI.Storeitem_66c4f37ff3"), "box-archive", () => store(actor, item));
    if (placement?.kind !== "grid") act(sbsI18n("swade-grid-inventory.UI.Stowinfirstavailablespace_d765d2caf1"), "boxes-stacked", () =>
      place(item, onPlanned => stow(actor, item, undefined, onPlanned)));
  }
  if (placement?.kind === "slot" && HANDS.includes(placement.slot)) {
    act(placement.twoHands ? sbsI18n("swade-grid-inventory.UI.Useonehand_f00f32b30d") : sbsI18n("swade-grid-inventory.UI.Usetwohands_beeba74b09"), "hands", () =>
      place(item, onPlanned => grip(actor, item, onPlanned)));
  }
  const combat = game.modules.get("swade-better-combat")?.api;
  if (combat?.canUnloadMagazine?.(item))
    act("Unload", "eject", () => combat.unloadMagazineShots(item));
  if (combat?.canManageAmmo?.(item)) {
    act("Manage ammunition", "right-to-bracket", () => combat.openReload(item));
  } else if (item.type === "weapon" && item.system.shots && game.settings.get("swade", "ammoManagement")) {
    act(game.i18n.localize("SWADE.Reload"), "right-to-bracket", () => item.reload());
    const reload = CONFIG.SWADE.CONST.RELOAD_TYPE;
    if (item.getFlag("swade", "loadedAmmo") && item.usesAmmoFromInventory
      && [reload.MAGAZINE, reload.BATTERY].includes(item.system.reloadType)) {
      act(game.i18n.localize("SWADE.RemoveAmmo"), "right-from-bracket", () => item.removeAmmo());
    }
  }
  if (combat?.canManageAttachments?.(item)) {
    act(sbsI18n("swade-grid-inventory.UI.Attachments"), "wrench", () => combat.openAttachments(item));
  }
  act(sbsI18n("swade-grid-inventory.UI.Showinchat_dbda69f506"), "comment", () => item.show());
  act(sbsI18n("swade-grid-inventory.UI.Removeitem_5a89edf286"), "trash", () => removeItem(item));
  return entries;
}

function fallbackError(state, item, container) {
  return storageError(state, item, container) || `No space for ${item.name} in ${state.grids.get(container).item.name}.`;
}

function placementPreview(layout, item, target, state) {
  const slot = target.kind === "slot";
  const grid = target.kind === "grid";
  if (!slot && !grid) return;
  const id = CSS.escape(slot ? target.slot : target.container);
  const surface = layout.querySelector(slot ? `[data-sgi-slot="${id}"] .sgi-slot-surface` : `[data-sgi-grid="${id}"]`);
  if (!surface || surface.closest("[hidden]")) return;
  if (slot && canLayerArmor(state.slots.get(target.slot), item, slotItems(state, target.slot)[0])) return;
  const doc = layout.ownerDocument;
  const preview = node(doc, "span", slot ? "sgi-item sgi-item-slot sgi-slot-landing" : "sgi-item sgi-item-grid sgi-grid-landing");
  preview.setAttribute("aria-hidden", "true");
  renderItemRotation(preview, target.rotated);
  const art = node(doc, "img", "sgi-item-art");
  art.alt = "";
  art.src = item.img || "icons/svg/item-bag.svg";
  if (grid) setArtworkFill(art, !!settings(item).fillImage);
  preview.append(art);
  if (item.system?.quantity > 1) preview.append(node(doc, "span", "sgi-qty", `×${item.system.quantity}`));
  if (target.twoHands) preview.append(node(doc, "i", "sgi-item-mark fa-solid fa-hands"));
  game.modules.get("swade-better-money")?.api?.styleItemTier?.(item, {icon: preview});
  if (grid) {
    const shape = itemShape(settings(item), target.rotated);
    const {width, height} = shape;
    if (shape.runs) {
      clipItemShape(preview, shape, "--sgi-footprint-clip");
      preview.classList.add("sgi-shape-art");
      shapeTierFrame(preview, shape);
      preview.prepend(gridItemArtwork(art, shape, state, target, item));
    }
    const row = target.y - Number(surface.dataset.sgiGridTop) + 1;
    const column = target.x - Number(surface.dataset.sgiGridLeft) + 1;
    preview.style.gridArea = `${row} / ${column} / span ${height} / span ${width}`;
  }
  surface.append(preview);
  return preview;
}

function previewChanges(doc, changes) {
  const cleaners = [];
  for (const view of inventoryViews.get(doc) ?? []) {
    if (!view.layout.isConnected) continue;
    const moving = new Set();
    const landings = [];
    for (const change of changes) {
      if (change.item.actor?.uuid === view.actor.uuid) {
        for (const tile of view.layout.querySelectorAll(`[data-sgi-item="${CSS.escape(change.item.id)}"]`)) {
          const element = change.target ? tile : tile.closest("li") ?? tile;
          element.classList.add(change.target ? "sgi-moving" : "sgi-removing");
          moving.add(element);
        }
      }
      if (change.actor?.uuid === view.actor.uuid && change.target) {
        const preview = placementPreview(view.layout, change.item, change.target, view.state);
        if (preview) landings.push(preview);
      }
    }
    if (!moving.size && !landings.length) continue;
    const clear = () => {
      view.pending.delete(clear);
      for (const element of moving) element.classList.remove("sgi-moving", "sgi-removing");
      for (const landing of landings) landing.remove();
    };
    view.pending.add(clear);
    cleaners.push(clear);
  }
  return () => { for (const clear of cleaners) clear(); };
}

export function bindInventory(layout, app, actor, state, editable, {partyStorage = false, dropRoot = layout} = {}) {
  const getTile = event => event.target.closest("[data-sgi-item]");
  const getItem = tile => tile && !tile.closest(".sgi-moving, .sgi-removing") ? actor.items.get(tile.dataset.sgiItem) : undefined;
  const open = item => item.sheet?.render({force: true});
  const pending = new Set();
  async function place(item, action, source = layout.querySelector(`[data-sgi-item="${CSS.escape(item.id)}"]`)) {
    if (source?.classList.contains("sgi-moving")) return;
    let clear;
    let previewed = false;
    const cue = target => {
      if (target?.kind === "slot") void playSound(item, "equip");
      if (target?.kind === "grid") void playSound(item, "place");
    };
    try {
      const target = await action((target, changes) => {
        clear = previewChanges(layout.ownerDocument, changes ?? [{item, actor, target}]);
        previewed = true;
        cue(target);
      });
      if (!previewed) cue(target);
      return target;
    } catch (error) {
      clear?.();
      throw error;
    }
  }
  let picker;
  const stopItemClick = event => {
    event.preventDefault();
    event.stopPropagation();
    if (ui.context?.element && ui.context.target?.closest(".sgi-layout") === layout) void ui.context.close({animate: false});
    picker?.close();
    game.tooltip.deactivate();
  };
  layout.addEventListener("dblclick", event => {
    const item = getItem(getTile(event));
    if (!item || event.button !== 0 || event.shiftKey) return;
    stopItemClick(event);
    const combat = game.modules.get("swade-better-combat")?.api;
    if (editable && !combat?.isAmmunitionSupply?.(item) && item.system.charges?.hasCharges) {
      void promptUseCharge(actor, item).catch(warn);
    } else void open(item);
  });
  layout.addEventListener("click", event => {
    const item = getItem(getTile(event));
    if (!item || event.button !== 0) return;
    if (event.shiftKey && event.detail > 0) {
      stopItemClick(event);
      if (!editable || partyStorage || event.detail > 1) return;
      void place(item, onPlanned => toggleEquip(actor, item, onPlanned), getTile(event)).catch(warn);
    } else if (event.detail === 0) void open(item);
  });
  if (!editable) return;
  const doc = layout.ownerDocument;
  let views = inventoryViews.get(doc);
  if (!views) inventoryViews.set(doc, views = new Set());
  const view = {layout, actor, state, pending};
  views.add(view);
  async function removeItem(item) {
    let clear;
    try {
      await remove(actor, item, current => { clear = previewChanges(doc, [{item: current}]); });
    } catch (error) {
      clear?.();
      throw error;
    }
  }
  const drops = new AbortController();
  const preloadTile = event => {
    const tile = getTile(event);
    if (!tile || (event.relatedTarget?.nodeType && tile.contains(event.relatedTarget))
      || doc.documentElement.classList.contains("sgi-pointer-grab")) return;
    const item = getItem(tile);
    if (item) preloadItemSounds(item);
  };
  for (const event of ["pointerover", "focusin"]) layout.addEventListener(event, preloadTile, {signal: drops.signal});
  const itemMenu = makeMenu(layout, "[data-sgi-item]", target => itemChoices(getItem(target), actor, state, partyStorage, {removeItem, place}), {
    eventName: "contextmenu", relative: "cursor", cssClass: "sgi-item-menu"
  });
  layout.addEventListener("click", event => {
    const target = event.target.closest("[data-sgi-slot-picker]");
    if (!target || event.detail > 1) return;
    const element = target.closest("[data-sgi-slot]");
    const anchor = element.querySelector(".sgi-slot-surface");
    const trigger = element.querySelector("button[data-sgi-slot-picker]");
    const close = picker?.anchor === anchor && picker.panel.isConnected;
    picker?.close();
    if (close) return;
    const id = target.dataset.sgiSlotPicker;
    const slot = state.slots.get(id) ?? state.attachmentSlots.get(id);
    picker = openSlotPicker(anchor, slot.label, slotChoices(slot, actor, state),
      item => place(item, onPlanned => equip(actor, item.id, slot.id, onPlanned)), trigger);
  });
  layout.addEventListener("keydown", event => {
    const item = getItem(getTile(event));
    if (!item || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
    const action = event.key === "Delete" ? () => removeItem(item) : event.key.toLowerCase() === "r" ? () => rotate(actor, item) : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    void action().catch(warn);
  });
  const cancelPickup = installPickup(layout, getItem, state, actor);

  let highlighted;
  let preview;
  let previewShape;
  let panePreview = new Set();
  const patternCells = new WeakMap();
  let cachedFit;
  let lastGridHover;
  const swapsByPickup = new WeakMap();
  function clear() {
    highlighted?.classList.remove("sgi-drop-active", "sgi-drop-invalid");
    highlighted = null;
    preview?.remove();
    preview = null;
    previewShape = null;
    for (const cell of panePreview) cell.classList.remove("sgi-pattern-preview");
    panePreview.clear();
    cachedFit = null;
    lastGridHover = null;
  }
  function highlight(surface, item) {
    if (surface === highlighted) return;
    clear();
    highlighted = surface;
    if (item && surface.classList.contains("sgi-shaped-item") && !surface.style.getPropertyValue("--sgi-item-outline")) {
      const shape = itemShape(settings(item), rotation(state, item));
      surface.style.setProperty("--sgi-item-outline", footprintOutlineMasks(shape).thick);
    }
    surface.classList.add("sgi-drop-active");
  }
  function hoverFit(item, rotated, position, fit) {
    if (!cachedFit || cachedFit.item !== item || cachedFit.rotated !== rotated || cachedFit.position !== position) {
      cachedFit = {item, rotated, position, target: fit()};
    }
    return cachedFit.target;
  }
  function exactGridDrop(pickup, current, item, container) {
    return pickup?.exactGridDrop || (current.rootStorage?.item.id === container
      && pickup?.actor.uuid === actor.uuid && !current.placements.has(item.id));
  }
  dropRoot.addEventListener("dragover", event => {
    const pickup = activePickup(event);
    const tile = getTile(event);
    const other = getItem(tile);
    const combat = game.modules.get("swade-better-combat")?.api;
    if (pickup && other && hoverFit(pickup.item, false, tile, () =>
      combat?.isMagazineShotDrop?.(other, pickup.item) || combat?.isAmmunitionDrop?.(other, pickup.item)
      || combat?.canDropAttachment?.(other, pickup.item))) {
      event.preventDefault();
      event.stopPropagation();
      highlight(tile, other);
      return;
    }
    let swap;
    if (pickup && other && pickup.item !== other) {
      let previews = swapsByPickup.get(pickup);
      if (!previews) swapsByPickup.set(pickup, previews = new Map());
      const key = `${other.id}:${pickup.rotated}`;
      if (!previews.has(key)) previews.set(key, previewSwap(actor, pickup.item, other, pickup.rotated));
      swap = previews.get(key);
    }
    const surface = swap ? tile : dropSurface(event.target, pickup?.actor.uuid === actor.uuid ? pickup.item.id : undefined);
    if (!surface || !event.dataTransfer?.types.includes("text/plain")) {
      clear();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const point = pickup && surface.dataset.sgiGrid ? cellAt(event, surface, pickup) : null;
    highlight(surface, surface === tile ? other : undefined);
    if (!pickup || swap) return;
    const {rotated, offset} = pickup;
    // Embedded item IDs can be identical on two actors. The hover candidate
    // must not be allowed to pass through an unrelated destination item.
    const duplicateId = pickup.actor.uuid !== actor.uuid && state.items.has(pickup.item.id);
    const item = duplicateId ? externalPreview(pickup) : pickup.item;
    const nested = surface.dataset.sgiStowIn;
    if (nested) {
      const fit = hoverFit(item, rotated, nested, () => findSpace(state, item, rotated, nested));
      surface.classList.toggle("sgi-drop-invalid", !fit);
      return;
    }
    const list = surface.dataset.sgiContainerList;
    if (list) {
      const error = hoverFit(item, rotated, list, () => gridError(state, item, listDrop(state, item, list, rotated)));
      surface.classList.toggle("sgi-drop-invalid", !!error);
      return;
    }
    if (!point) return;
    const atPointer = gridTarget(surface, point, item, rotated, offset);
    if (lastGridHover?.item === item && lastGridHover.rotated === rotated
      && lastGridHover.x === atPointer.x && lastGridHover.y === atPointer.y) return;
    lastGridHover = {item, rotated, x: atPointer.x, y: atPointer.y};
    const grid = state.grids.get(atPointer.container);
    let placement = atPointer;
    if (!exactGridDrop(pickup, state, item, atPointer.container)) {
      const position = grid.pattern ? `${atPointer.x}:${atPointer.y}` : "";
      placement = hoverFit(item, rotated, position, () => gridDrop(state, item, atPointer));
    }
    const error = !placement || gridError(state, item, placement);
    const target = placement ?? atPointer;
    surface.classList.toggle("sgi-drop-invalid", !!error);
    const shape = itemShape(settings(item), target.rotated);
    const {width, height} = shape;
    if (surface.classList.contains("sgi-pattern-grid")) {
      let cells = patternCells.get(surface);
      if (!cells) {
        cells = new Map();
        for (const cell of surface.querySelectorAll(".sgi-pattern-cell")) {
          cells.set(cellKey(Number(cell.dataset.sgiCellX), Number(cell.dataset.sgiCellY)), cell);
        }
        patternCells.set(surface, cells);
      }
      const next = new Set();
      for (let i = 0; i < (shape.runs?.length ?? height); i++) {
        const run = shape.runs?.[i];
        const y = target.y + (run?.y ?? i);
        if (y < 0 || y >= grid.height) continue;
        const left = target.x + (run?.x ?? 0);
        const right = Math.min(left + (run?.length ?? width), grid.width);
        for (let x = Math.max(0, left); x < right; x++) {
          const cell = cells.get(cellKey(x, y));
          if (!cell) continue;
          if (!panePreview.has(cell)) cell.classList.add("sgi-pattern-preview");
          next.add(cell);
        }
      }
      for (const cell of panePreview) {
        if (!next.has(cell)) cell.classList.remove("sgi-pattern-preview");
      }
      panePreview = next;
      return;
    }
    if (!preview?.isConnected) {
      preview = node(layout.ownerDocument, "span", "sgi-placement-preview");
      surface.append(preview);
      previewShape = null;
    }
    preview.style.setProperty("--sgi-preview-x", target.x - Number(surface.dataset.sgiGridLeft));
    preview.style.setProperty("--sgi-preview-y", target.y - Number(surface.dataset.sgiGridTop));
    if (previewShape?.width !== width || previewShape.height !== height || previewShape.runs !== shape.runs) {
      previewShape = shape;
      preview.style.setProperty("--sgi-preview-width", width);
      preview.style.setProperty("--sgi-preview-height", height);
      clipItemShape(preview, shape);
      if (shape.runs) preview.style.setProperty("--sgi-preview-outline", footprintOutlineMasks(shape).thick);
      else preview.style.removeProperty("--sgi-preview-outline");
      preview.classList.toggle("sgi-shaped-preview", !!shape.runs);
    }
  }, {signal: drops.signal});

  function externalPreview(pickup) {
    if (!pickup.externalPreview) {
      const {item} = pickup;
      pickup.externalPreview = {id: foundry.utils.randomID(), name: item.name, type: item.type, isPhysicalItem: item.isPhysicalItem,
        system: item.system, flags: item.flags, flagSource: item};
    }
    return pickup.externalPreview;
  }
  dropRoot.addEventListener("dragleave", event => {
    if (!highlighted?.contains(event.relatedTarget)) clear();
  }, {signal: drops.signal});
  function handleDrop(event) {
    clear();
    if (!event.target.closest(DROP_TARGETS)) return;
    const pickup = activePickup(event);
    const data = pickup ? null : foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    if (!pickup && data.type !== "Item") return;
    event.preventDefault();
    event.stopPropagation();
    if (!pickup && Hooks.call("dropActorSheetData", actor, app, {...data, sgiPlacement: true}) === false) return;
    void (async () => {
      const ownedPickup = pickup && (pickup.layout === layout || pickup.actor === actor || pickup.actor.uuid === actor.uuid);
      const item = ownedPickup ? actor.items.get(pickup.item.id)
        : pickup?.item ?? await CONFIG.Item.documentClass.fromDropData(data);
      if (!item || !isGear(item)) throw new Error(sbsI18n("swade-grid-inventory.UI.Onlyinventoryitemscanbedropped_2c261744f0"));
      const local = Boolean(ownedPickup || belongsTo(actor, item));
      const listed = event.target.closest("[data-sgi-list-location]");
      const exchange = getItem(getTile(event));
      const combat = game.modules.get("swade-better-combat")?.api;
      if (exchange && combat?.isMagazineShotDrop?.(exchange, item)) {
        await combat.promptMagazineShotDrop(exchange, item);
        return;
      }
      if (exchange && combat?.isAmmunitionDrop?.(exchange, item)) {
        await combat.promptAmmunitionDrop(exchange, item);
        return;
      }
      if (exchange && combat?.canDropAttachment?.(exchange, item)) {
        await combat.promptInstallAttachment(exchange, item);
        return;
      }
      if (local && listed && exchange && exchange.id !== item.id && !isNaturalWeapon(exchange)
        && state.placements.get(item.id)?.kind === "slot") {
        const origin = state.placements.get(item.id);
        if (!canLayerArmor(state.slots.get(origin.slot), item, exchange)) {
          await place(exchange, onPlanned => move(actor, exchange, current => equipmentPlacement(exchange,
            origin.slot, rotation(current, exchange), current.placements.get(exchange.id)), {onPlanned}), pickup?.tile);
          return;
        }
      }
      if (exchange && !listed) {
        const swapped = await place(item, onPlanned => trySwap(actor, item, exchange, pickup?.rotated, onPlanned), pickup?.tile);
        if (swapped) return;
      }
      const surface = dropSurface(event.target, local ? item.id : undefined);
      if (!surface) return;
      const point = surface.dataset.sgiGrid ? cellAt(event, surface) : null;
      if (surface.hasAttribute("data-sgi-retrieve")) {
        if (local && state.placements.has(item.id)) return;
        const action = local && !state.stored.has(item.id) ? stow : retrieve;
        await place(item, onPlanned => action(actor, item, pickup?.rotated, onPlanned), local ? pickup?.tile : null);
        return;
      }
      if (local && surface.hasAttribute("data-sgi-intake") && !state.stored.has(item.id) && !state.placements.has(item.id)) return;
      const destination = (current, candidate) => {
        const rotated = pickup?.rotated ?? rotation(current, candidate);
        const slot = surface.dataset.sgiSlot;
        if (slot) return equipmentPlacement(candidate, slot, rotated, local ? current.placements.get(candidate.id) : undefined);
        const list = surface.dataset.sgiContainerList;
        if (list) return listDrop(current, candidate, list, rotated);
        const nested = surface.dataset.sgiStowIn;
        if (nested) {
          const fit = findSpace(current, candidate, rotated, nested);
          if (!fit) throw new Error(fallbackError(current, candidate, nested));
          return fit;
        }
        if (point) {
          const requested = gridTarget(surface, point, candidate, rotated, pickup?.offset);
          const fitted = exactGridDrop(pickup, current, candidate, requested) ? requested : gridDrop(current, candidate, requested);
          if (!fitted) throw new Error(fallbackError(current, candidate, requested.container));
          return fitted;
        }
        return {kind: surface.hasAttribute("data-sgi-store") ? "stored" : "loose", rotated};
      };
      await place(item, onPlanned => move(actor, item, destination, {owned: local, onPlanned}), local ? pickup?.tile : null);
    })().catch(error => {
      if (pickup) void playSound(pickup.item, "place");
      warn(error);
    });
  }
  dropRoot.addEventListener("drop", handleDrop, {signal: drops.signal});
  dropRoot.addEventListener("sgi-inventory-drop", handleDrop, {signal: drops.signal});

  return () => {
    views.delete(view);
    drops.abort();
    cancelPickup();
    clear();
    for (const release of pending) release();
    picker?.close();
    if (ui.context === itemMenu && itemMenu.element) void itemMenu.close({animate: false});
  };
}
