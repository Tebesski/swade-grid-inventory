import {ID, LOOT} from "./model.mjs";
import {lootImageOverride} from "./loot-model.mjs";

const channel = `module.${ID}`;
const localWindows = new Map();
const remoteWindows = new Map();
const loading = new WeakMap();

function isOpened(uuid) {
  if (localWindows.has(uuid)) return true;
  for (const tokens of remoteWindows.values()) if (tokens.has(uuid)) return true;
  return false;
}

export function refreshLootArtwork(token) {
  if (token.actor?.type !== LOOT || token.isPreview) return;
  const mesh = token.mesh;
  if (!mesh || mesh.destroyed || !token.texture) return;
  const path = lootImageOverride(token.document, isOpened(token.document.uuid));
  const show = texture => {
    if (!texture || mesh.texture === texture) return;
    mesh.texture = texture;
    token.renderFlags.set({refreshMesh: true, refreshState: true});
  };
  const current = loading.get(token);
  if (!path || path === token.document.texture.src) {
    loading.delete(token);
    show(token.texture);
    return;
  }
  if (current?.path === path && current.mesh === mesh) return;
  const request = {path, mesh};
  loading.set(token, request);
  void foundry.canvas.loadTexture(path).then(texture => {
    if (loading.get(token) !== request || token.mesh !== mesh || mesh.destroyed) return;
    show(texture ?? token.texture);
  }).catch(error => {
    if (loading.get(token) !== request || token.mesh !== mesh || mesh.destroyed) return;
    show(token.texture);
    console.warn(`${ID} | Could not load Loot token image`, error);
  });
}

function broadcast() {
  game.socket.emit(channel, {kind: "lootArtworkPresence", user: game.user.id, tokens: [...localWindows.keys()]});
}

export function setLootWindowArtwork(token, window, open) {
  const uuid = token.uuid;
  let windows = localWindows.get(uuid);
  if (open) {
    if (token.actor?.type !== LOOT) return;
    if (windows) {
      windows.add(window);
      return;
    }
    localWindows.set(uuid, new Set([window]));
  } else {
    if (!windows?.delete(window) || windows.size) return;
    localWindows.delete(uuid);
  }
  if (token.object) refreshLootArtwork(token.object);
  broadcast();
}

function updatePresence(user, next) {
  const previous = remoteWindows.get(user) ?? new Set();
  if (next.size) remoteWindows.set(user, next);
  else remoteWindows.delete(user);
  for (const token of canvas.tokens?.placeables ?? []) {
    const uuid = token.document.uuid;
    if (previous.has(uuid) !== next.has(uuid)) refreshLootArtwork(token);
  }
}

export function installLootArtwork() {
  game.socket.on(channel, message => {
    if (message?.user === game.user.id || !game.users.get(message?.user)?.active) return;
    if (message.kind === "lootArtworkQuery" && localWindows.size) broadcast();
    if (message.kind === "lootArtworkPresence" && Array.isArray(message.tokens)) {
      updatePresence(message.user, new Set(message.tokens));
    }
  });
  const sync = () => {
    for (const token of canvas.tokens?.placeables ?? []) refreshLootArtwork(token);
    game.socket.emit(channel, {kind: "lootArtworkQuery", user: game.user.id});
  };
  if (canvas.ready) sync();
  Hooks.on("canvasReady", sync);
  Hooks.on("drawToken", token => {
    // Foundry can redraw the same mesh with the document's original texture.
    loading.delete(token);
    refreshLootArtwork(token);
  });
  Hooks.on("updateToken", token => { if (token.object) refreshLootArtwork(token.object); });
  Hooks.on("userConnected", (user, connected) => { if (!connected) updatePresence(user.id, new Set()); });
}
