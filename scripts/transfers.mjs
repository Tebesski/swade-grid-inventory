import {ID, isGear, hasInventory} from "./model.mjs";
import {belongsTo, move, rotation, warn} from "./actions.mjs";
import {dropLootItem} from "./loot-drag.mjs";

export function preserveTransferPlacement(item, data, options) {
  if (!options.sgiTransfer) return;
  const placement = item.flags?.[ID]?.placement;
  if (typeof placement?.equipStatus === "number") {
    item.updateSource({"system.equipStatus": placement.equipStatus});
  }
}

// Custom grids handle their own placement. This hook handles standard SWADE sheets.
export function transferActorDrop(actor, app, data) {
  if (data.type === "Item" && data.sgiLoot) {
    const point = data.sgiDropPoint;
    const hit = point && app.element?.ownerDocument?.elementFromPoint(point.x, point.y);
    const other = app.element?.contains(hit) ? hit.closest("[data-item-id]")?.dataset.itemId : undefined;
    void dropLootItem(data.sgiLoot, actor, other ? {other} : {kind: "loose"}, data.sgiRotation).catch(warn);
    return false;
  }
  if (data.sgiPlacement || data.type !== "Item" || !data.uuid || data.uuid.startsWith("Compendium.")) return;
  if (!hasInventory(actor) && actor.type !== "npc") return;
  const item = fromUuidSync(data.uuid);
  if (!item?.actor || belongsTo(actor, item) || !isGear(item)) return;
  void move(actor, item, {kind: "loose", rotated: data.sgiRotation ?? rotation(null, item)}).catch(warn);
  return false;
}
