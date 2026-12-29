import {findSpace, isGear} from "./model.mjs";
import {move, rotation, warn} from "./actions.mjs";
import {isLootToken} from "./loot-model.mjs";
import {lootRequest} from "./loot-service.mjs";
import {playerLooter} from "./loot-ui.mjs";
import {dropLootItem} from "./loot-drag.mjs";

export function installTokenDrops() {
  document.addEventListener("drop", event => {
    const view = canvas.app?.view;
    if (!canvas.ready || event.target !== view) return;
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
    if (data.type !== "Item") return;
    const point = canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
    if (dropItemOnToken(canvas, {...data, ...point}) !== false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, {capture: true});
}

export async function handleTokenGearDrop(token, item, {sgiRotation} = {}) {
  if (!isGear(item)) return false;
  if (!token.actor.isOwner && isLootToken(token.document)) {
    const looter = playerLooter(token.document);
    if (!looter) throw new Error("Move your character next to the loot token.");
    await lootRequest("deposit", token.document, looter, item.uuid, {rotation: sgiRotation});
  } else {
    if (!token.actor.isOwner) throw new Error("You cannot change this token's inventory.");
    // Dropping on the same actor is already satisfied and must not move its equipment.
    if (item.actor?.uuid !== token.actor.uuid) {
      await move(token.actor, item, (state, candidate) => {
        const rotated = sgiRotation ?? rotation(state, candidate);
        return findSpace(state, candidate, rotated) ?? {kind: "loose", rotated};
      });
    }
  }
  return true;
}

export function dropItemOnToken(canvas, data) {
  if (data.type !== "Item") return;
  const tokens = canvas.tokens.placeables.filter(token => token.visible && token.actor);
  const token = tokens.sort((a, b) => b.zIndex - a.zIndex).find(token => {
    const bounds = token.bounds;
    return data.x >= bounds.x && data.x <= bounds.x + bounds.width
      && data.y >= bounds.y && data.y <= bounds.y + bounds.height;
  });
  if (!token) return;
  if (data.sgiLoot) {
    void dropLootItem(data.sgiLoot, token.actor, undefined, data.sgiRotation).catch(warn);
    return false;
  }
  void (async () => {
    const item = await CONFIG.Item.documentClass.fromDropData(data);
    if (!item || !await handleTokenGearDrop(token, item, data)) throw new Error("Only inventory items can be dropped onto a token.");
  })().catch(warn);
  return false;
}
