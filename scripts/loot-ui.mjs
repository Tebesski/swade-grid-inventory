import {ID, LOOT, LOOT_ROOT, isGear, replacementFits} from "./model.mjs";
import {a, t} from "./i18n.mjs";
import {warn} from "./actions.mjs";
import {node, renderGridSurface} from "./view.mjs";
import {CELL} from "./board.mjs";
import {displayedShape} from "./container-shape.mjs";
import {clipItemShape, renderItemRotation} from "./item-shape.mjs";
import {setArtworkFill} from "./artwork-fit.mjs";
import {playFileSound, preloadSounds} from "./sounds.mjs";
import {adjacentTokens, isLootLocked, isLootToken, lootAudio, LOOT_SOUND_DEFAULTS, LOOT_SOUND_EVENTS} from "./loot-model.mjs";
import {installLootArtwork, refreshLootArtwork, setLootWindowArtwork} from "./loot-artwork.mjs";
import {activePickup, cellAt, installPickup, previewPickup} from "./drag.mjs";
import {createGridPreview, gridTarget, lootGridOccupancy, previewGridSwap} from "./grid-preview.mjs";
import {installLootService, lootRequest, onLootChanged} from "./loot-service.mjs";

const windows = new Map();
const tileKeys = new WeakMap();
const {ApplicationV2, DialogV2} = foundry.applications.api;

function syncChildren(parent, children) {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  let next = parent.firstElementChild;
  for (const child of children) {
    if (child === next) next = next.nextElementSibling;
    else parent.insertBefore(child, next);
  }
}

function syncLootTiles(current, incoming) {
  // Retain unchanged artwork so its mask animation and image paint do not restart.
  const existing = new Map();
  const children = [];
  for (const child of current.children) {
    if (tileKeys.has(child)) existing.set(tileKeys.get(child), child);
    else children.push(child);
  }
  for (const candidate of incoming.children) {
    const key = tileKeys.get(candidate);
    if (key === undefined) continue;
    const tile = existing.get(key);
    if (tile && candidate.dataset.sgiLootRow !== undefined) tile.dataset.sgiLootRow = candidate.dataset.sgiLootRow;
    if (tile && candidate.classList.contains("sgi-loot-hidden")) {
      tile.classList.toggle("sgi-loot-searching", candidate.classList.contains("sgi-loot-searching"));
      tile.setAttribute("aria-label", candidate.getAttribute("aria-label"));
    }
    children.push(tile ?? candidate);
  }
  syncChildren(current, children);
}

function queueRefresh(app) {
  clearTimeout(app.refreshTimer);
  app.refreshTimer = setTimeout(() => {
    if (app.closed) return;
    if (app.busy) {
      app.refreshQueued = true;
      return;
    }
    void app.refresh().catch(error => app.fail(error));
  }, 100);
}

export function playerLooter(token) {
  return canvas.tokens.controlled.find(object => object.actor?.type === "character"
    && object.actor.isOwner && adjacentTokens(object.document, token))?.document
    ?? canvas.tokens.placeables.find(object => object.actor?.id === game.user.character?.id
      && object.actor?.isOwner && adjacentTokens(object.document, token))?.document;
}

class LootWindow extends ApplicationV2 {
  #placeNearToken = true;
  #audio = new AbortController();

  static DEFAULT_OPTIONS = {
    classes: ["swade", "sgi-loot-window", "sbs-standard-swade-sheet"],
    position: {width: 350, height: "auto"},
    window: {resizable: false, minimizable: false}
  };

  constructor(token, looter, container) {
    super({window: {title: container?.name ?? token.name}});
    this.token = token;
    this.looter = looter;
    this.container = container?.id ?? null;
    this.closed = false;
    this.busy = false;
    this.revealed = new Set();
  }

  async open() {
    await this.updateSearch("open");
    this.revealed = new Set(this.data.items.filter(item => !item.hidden).map(item => item.id));
    if (this.closed || isLootLocked(this.token)) return;
    await this.render({force: true});
    if (this.closed) return;
    if (isLootLocked(this.token)) {
      await this.close();
      return;
    }
    setLootWindowArtwork(this.token, this, true);
    this.token.object?.renderFlags.set({refreshState: true});
    void playFileSound(this.data.sounds.open, {signal: this.#audio.signal});
    this.schedule();
  }

  request(action, item, options = {}) {
    return lootRequest(action, this.token, this.looter, item, {container: this.container, ...options});
  }

  async updateSearch(action, item, options) {
    const next = await this.request(action, item, {...options, frame: this.data?.frame});
    if (next.patches) {
      next.items = this.data.items.slice();
      for (const {index, item} of next.patches) next.items[index] = item;
    }
    this.data = next;
    this.searchDeadline = performance.now() + this.data.remaining;
    if (!this.closed && action === "open") preloadLootAudio(this.data.sounds);
  }

  async _renderHTML() {
    const doc = document;
    const changed = this.data.patches?.map(({item}) => item) ?? this.data.items;
    this.revealSounds = changed.filter(item => !item.hidden && !this.revealed.has(item.id) && item.revealSound)
      .map(item => item.revealSound);
    const body = node(doc, "section", "sgi-loot-body");
    body.dataset.sgiLootDrop = "";
    if (this.data.pending) {
      const status = node(doc, "p", "sgi-loot-status", "Looting...");
      status.setAttribute("role", "status");
      body.append(status);
      const progress = node(doc, "div", "sgi-loot-progress");
      const overall = this.data.overall;
      progress.setAttribute("role", "progressbar");
      progress.setAttribute("aria-label", "Overall loot search");
      progress.setAttribute("aria-valuemin", "0");
      progress.setAttribute("aria-valuemax", "100");
      progress.setAttribute("aria-valuenow", String(Math.round(overall.fraction * 100)));
      progress.style.setProperty("--sgi-search-start", String(overall.fraction));
      progress.style.setProperty("--sgi-search-end", String(overall.next));
      progress.style.setProperty("--sgi-search-time", `${this.data.pending ? this.data.remaining : 0}ms`);
      progress.append(node(doc, "span"));
      body.append(progress);
    }
    if (!this.data.patches) this.appendLootContents(body);
    return body;
  }

  appendLootContents(body) {
    const doc = body.ownerDocument;
    if (this.data.grid) body.append(this.renderLootGrid(doc));
    const showRows = !this.data.grid || !this.data.items.length || this.data.items.some(item => !item.footprint);
    if (showRows) body.append(this.renderRows(doc));
  }

  hiddenItem(doc, item, tag = "li") {
    const element = node(doc, tag, "sgi-loot-hidden");
    if (item.searching) element.classList.add("sgi-loot-searching");
    element.setAttribute("aria-label", item.searching ? "Searching for an item" : "Unsearched item");
    return element;
  }

  itemImage(doc, item, grid) {
    const image = node(doc, "img", "sgi-item-art");
    image.src = item.img || "icons/svg/item-bag.svg";
    image.alt = "";
    image.draggable = false;
    if (grid) setArtworkFill(image, item.fillImage);
    return image;
  }

  openControl(doc, item, grid = false) {
    const open = node(doc, "button", grid ? "sgi-loot-grid-open" : "sgi-loot-open");
    open.type = "button";
    open.setAttribute("aria-label", `Open ${item.name}`);
    open.dataset.tooltipText = item.name;
    open.append(this.itemImage(doc, item, grid));
    if (!grid) open.append(node(doc, "span", "sgi-loot-name", item.name));
    open.addEventListener("click", () => void this.inspect(item).catch(warn));
    return open;
  }

  renderLootGrid(doc) {
    const viewport = node(doc, "div", "sgi-board-viewport sgi-loot-grid-viewport");
    const board = node(doc, "div", "sgi-board");
    board.style.setProperty("--sgi-cell", `${CELL}px`);
    const grid = {...this.data.grid, item: {id: this.container ?? LOOT_ROOT, name: this.data.name}};
    viewport.dataset.sgiLootGrid = JSON.stringify(grid);
    const region = displayedShape(grid);
    const surface = renderGridSurface(doc, grid, region);
    for (const [index, item] of this.data.items.entries()) {
      if (item.footprint) surface.append(this.renderLootGridTile(doc, item, index, region));
    }
    board.append(surface);
    viewport.append(board);
    return viewport;
  }

  renderLootGridTile(doc, item, index, region) {
    const {x, y, width, height, rotated} = item.footprint;
    const tile = item.hidden ? this.hiddenItem(doc, item, "div") : node(doc, "div");
    tile.dataset.sgiLootRow = index;
    tile.classList.add("sgi-item", "sgi-item-grid", "sgi-loot-grid-item");
    tile.style.gridArea = `${y - region.y + 1} / ${x - region.x + 1} / span ${height} / span ${width}`;
    if (item.footprint.runs) clipItemShape(tile, item.footprint);
    renderItemRotation(tile, rotated);
    if (item.hidden) {
      const image = this.itemImage(doc, item, true);
      image.classList.add("sgi-loot-hatched-art");
      tile.append(image);
      tileKeys.set(tile, JSON.stringify([item.footprint, item.img, item.fillImage]));
    } else {
      tileKeys.set(tile, this.revealedKey(item));
      if (!this.revealed.has(item.id)) tile.classList.add("sgi-loot-row-new");
      tile.dataset.sgiLootItem = item.id;
      tile.dataset.sgiDraggable = "";
      tile.append(this.openControl(doc, item, true));
      if (item.quantity > 1) tile.append(node(doc, "span", "sgi-qty", `×${item.quantity}`));
    }
    return tile;
  }

  renderLootRow(doc, item, index) {
    const row = item.hidden ? this.hiddenItem(doc, item) : node(doc, "li", "sgi-loot-row");
    row.dataset.sgiLootRow = index;
    tileKeys.set(row, item.hidden ? item.row : this.revealedKey(item));
    if (!item.hidden) {
      row.dataset.sgiLootItem = item.id;
      row.dataset.sgiDraggable = "";
      if (!this.revealed.has(item.id)) row.classList.add("sgi-loot-row-new");
      row.append(this.openControl(doc, item), node(doc, "span", "sgi-loot-quantity", `×${item.quantity}`));
    }
    return row;
  }

  renderRows(doc) {
    const rows = node(doc, "ol", "sgi-loot-rows");
    for (const [index, item] of this.data.items.entries()) {
      if (!this.data.grid || !item.footprint) rows.append(this.renderLootRow(doc, item, index));
    }
    if (!this.data.items.length) {
      const empty = node(doc, "li", "hint", "No loot remaining.");
      tileKeys.set(empty, "empty");
      rows.append(empty);
    }
    return rows;
  }

  revealedKey(item) {
    return JSON.stringify([item.id, item.name, item.img, item.quantity, item.container, item.footprint, item.fillImage]);
  }

  _replaceHTML(result, content) {
    const body = content.querySelector(".sgi-loot-body");
    if (this.data.patches && body && this.patchLootContents(body, result)) return;
    if (this.data.patches) this.appendLootContents(result);
    if (!body) {
      content.replaceChildren(result);
      return;
    }
    const rows = body.querySelector(".sgi-loot-rows");
    const viewport = body.querySelector(".sgi-loot-grid-viewport");
    let replacementViewport;
    const scroll = viewport && [viewport.scrollLeft, viewport.scrollTop];
    const children = [...result.children].map(child => {
      if (rows && child.classList.contains("sgi-loot-rows")) {
        syncLootTiles(rows, child);
        return rows;
      }
      if (viewport && child.dataset.sgiLootGrid === viewport.dataset.sgiLootGrid) {
        syncLootTiles(viewport.querySelector(".sgi-grid"), child.querySelector(".sgi-grid"));
        return viewport;
      }
      if (child.classList.contains("sgi-loot-grid-viewport")) replacementViewport = child;
      return child;
    });
    syncChildren(body, children);
    if (scroll && replacementViewport) replacementViewport.scrollTo(...scroll);
  }

  patchLootContents(body, result) {
    const updates = this.data.patches.map(({index, item}) => ({index, item,
      tile: body.querySelector(`[data-sgi-loot-row="${index}"]`)}));
    if (updates.some(({tile}) => !tile)) return false;
    const grid = body.querySelector(".sgi-loot-grid-viewport .sgi-grid");
    for (const {index, item, tile} of updates) {
      if (item.hidden) {
        tile.classList.toggle("sgi-loot-searching", item.searching);
        tile.setAttribute("aria-label", item.searching ? "Searching for an item" : "Unsearched item");
        continue;
      }
      const doc = body.ownerDocument;
      const next = item.footprint && grid ? this.renderLootGridTile(doc, item, index, {
        x: Number(grid.dataset.sgiGridLeft), y: Number(grid.dataset.sgiGridTop)
      }) : this.renderLootRow(doc, item, index);
      tile.replaceWith(next);
    }
    const inventory = [...body.children].filter(child => child.matches(".sgi-loot-grid-viewport, .sgi-loot-rows"));
    syncChildren(body, [...result.children, ...inventory]);
    return true;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    this.bindLootDrops();
    if (this.data.patches) {
      for (const {item} of this.data.patches) if (!item.hidden) this.revealed.add(item.id);
    } else this.revealed = new Set(this.data.items.filter(item => !item.hidden).map(item => item.id));
    delete this.data.patches;
    for (const path of this.revealSounds ?? []) void playFileSound(path, {signal: this.#audio.signal});
    this.revealSounds = [];
    if (game.user.isGM && !this.element.querySelector(".sgi-loot-actor")) {
      const header = this.element.querySelector(".window-header");
      const button = node(this.element.ownerDocument, "button", "header-control icon fa-solid fa-user sgi-loot-actor");
      button.type = "button";
      const title = this.token.actor.type === LOOT
        ? t("swade-grid-inventory.Loot.OpenSheet") : "Open NPC sheet";
      button.setAttribute("aria-label", title);
      button.dataset.tooltipText = title;
      button.addEventListener("click", () => void this.token.actor.sheet.render({force: true}));
      header?.querySelector('[data-action="close"]')?.before(button);
    }
  }

  _updatePosition(position) {
    if (!this.#placeNearToken || !this.element?.isConnected) return super._updatePosition(position);
    this.#placeNearToken = false;
    const object = this.token?.object;
    const canvasView = canvas.app?.view;
    if (!object || !canvasView) return super._updatePosition(position);
    const bounds = object.getBounds();
    const view = canvasView.getBoundingClientRect();
    const width = (Number(position.width) || this.element.offsetWidth) * (position.scale ?? 1);
    const right = view.left + bounds.x + bounds.width + 8;
    const viewportWidth = this.element.ownerDocument.documentElement.clientWidth;
    const left = right + width <= viewportWidth ? right : view.left + bounds.x - width - 8;
    return super._updatePosition({...position, left, top: view.top + bounds.y});
  }

  bringToFront() {
    if (this.element?.isConnected && !this.closed) return super.bringToFront();
  }

  async inspect(item) {
    if (item.container) return openLoot(this.token, item, this.looter);
    const detail = await this.request("describe", item.id);
    await DialogV2.wait({
      classes: ["sbs-standard-swade-sheet", "sgi-loot-description"], window: {title: detail.name}, position: {width: 380},
      content: detail.description || "<p>No description.</p>",
      buttons: [{action: "close", label: "Close"}], rejectClose: false
    });
  }

  schedule() {
    clearTimeout(this.timer);
    if (this.closed) return;
    if (this.refreshQueued) {
      this.refreshQueued = false;
      queueRefresh(this);
    }
    if (!this.data.pending) {
      this.stopLoop();
      return;
    }
    const path = this.data.sounds.search;
    if (path !== this.loop?.path) {
      this.stopLoop();
      if (path) {
        const controller = new AbortController();
        const loop = {path, controller};
        this.loop = loop;
        loop.playback = playFileSound(path, {loop: true, signal: controller.signal}).then(sound => {
          if (!sound && this.loop === loop) this.loop = null;
          return sound;
        });
      }
    }
    this.timer = setTimeout(() => void this.step().catch(error => this.fail(error)),
      Math.max(10, this.searchDeadline - performance.now()));
  }

  stopLoop() {
    const loop = this.loop;
    if (!loop) return;
    this.loop = null;
    loop.controller.abort();
    void loop.playback.then(sound => sound?.stop()).catch(console.warn);
  }

  async step() {
    if (this.closed || this.busy) return;
    this.busy = true;
    try {
      await this.updateSearch("step");
      if (!this.closed) await this.render();
    } finally {
      this.busy = false;
      this.schedule();
    }
  }

  bindLootDrops() {
    const container = this.container ?? LOOT_ROOT;
    if (!this.pickupState) {
      this.pickupState = {placements: new Map(), grids: new Map()};
      this.pickupItems = new Map();
    }
    const state = this.pickupState;
    state.grids.set(container, {list: !this.data.grid});
    const patches = this.data.patches;
    if (!patches) {
      state.placements.clear();
      this.pickupItems.clear();
      this.gridRevision = this.data;
    }
    const updated = patches?.map(({item}) => item) ?? this.data.items;
    for (const item of updated) {
      if (item.hidden) continue;
      state.placements.set(item.id, item.footprint ? {kind: "grid", container, ...item.footprint} : {rotated: item.rotated});
      const sgiLoot = {token: this.token.uuid, looter: this.looter?.uuid, container: this.container,
        item: item.id, quantity: item.quantity, name: item.name, wholeStack: item.wholeStack};
      this.pickupItems.set(item.id, {...item, sgiLoot, flags: {[ID]: {item: item.size}},
        toDragData: () => ({type: "Item", sgiLoot})});
    }
    const root = this.element;
    root.toggleAttribute("data-sgi-loot-drop", !this.data.grid);
    if (this.dropEvents) return;
    this.dropEvents = new AbortController();
    const {signal} = this.dropEvents;
    this.cancelPickup = installPickup(root, tile => this.pickupItems.get(tile.dataset.sgiLootItem), state, this.token.actor, {
      onGrab: item => {
        preloadSounds([item.revealSound, item.equipSound]);
        return playFileSound(item.pickupSound);
      }
    });
    let highlighted;
    let previewData, occupancy;
    const preview = createGridPreview();
    const clear = () => {
      highlighted?.classList.remove("sgi-loot-drop-active");
      highlighted = null;
      preview.clear();
    };
    root.addEventListener("dragover", event => {
      const zone = event.target.closest("[data-sgi-loot-drop]");
      if (!zone || event.target.closest(".sgi-loot-hidden") || !event.dataTransfer?.types.includes("text/plain")) return clear();
      event.preventDefault();
      event.stopPropagation();
      const target = event.target.closest("[data-sgi-loot-item], .sgi-grid") ?? (this.data.grid ? zone : root);
      if (highlighted !== target) {
        clear();
        highlighted = target;
        highlighted.classList.add("sgi-loot-drop-active");
      }
      const surface = event.target.closest("[data-sgi-grid]");
      const pickup = previewPickup(event);
      if (!surface || !pickup?.item) return;
      const {item, rotated, offset} = pickup;
      if (previewData !== this.gridRevision) {
        previewData = this.gridRevision;
        occupancy = lootGridOccupancy(container, this.data.grid, this.data.items);
      }
      // An embedded ID from another inventory can coincide with an item in this loot.
      const local = pickup.actor?.uuid === this.token.actor?.uuid;
      const candidate = local ? item : (pickup.lootPreviewItem ??= {id: Symbol(), flags: item.flags});
      const other = this.pickupItems.get(target.dataset.sgiLootItem);
      const replaced = other && (!local || other.id !== item.id) ? other : null;
      const position = replaced && state.placements.get(replaced.id);
      const point = cellAt(event, surface, pickup);
      const requested = gridTarget(surface, point, item, rotated, offset);
      const fitted = position ? previewGridSwap(occupancy, candidate, replaced, position, rotated) : requested;
      preview.show(surface, item, fitted ?? {...position, rotated},
        !fitted || !replacementFits(occupancy, candidate, replaced, fitted));
    }, {signal});
    root.addEventListener("dragleave", event => { if (!highlighted?.contains(event.relatedTarget)) clear(); }, {signal});
    root.addEventListener("drop", event => {
      clear();
      if (!event.target.closest("[data-sgi-loot-drop]")) return;
      const pickup = activePickup(event);
      const data = pickup?.item.toDragData() ?? foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
      if (data.type !== "Item") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.target.closest(".sgi-loot-hidden")) return;
      const source = data.sgiLoot;
      if (source && source.token !== this.token.uuid) return warn("Move the item to your inventory before transferring it to other loot.");
      const other = event.target.closest("[data-sgi-loot-item]")?.dataset.sgiLootItem;
      const surface = event.target.closest("[data-sgi-grid]");
      const rotated = pickup?.rotated ?? data.sgiRotation;
      const drop = {kind: "container", ...(other !== source?.item && {other})};
      if (surface) {
        const point = cellAt(event, surface, pickup);
        Object.assign(drop, gridTarget(surface, point, pickup?.item ?? {}, rotated, pickup?.offset));
      }
      void this.request("deposit", source?.item ?? data.uuid, {drop, rotation: rotated,
        fromLoot: !!source, sourceContainer: source?.container}).then(() => queueRefresh(this)).catch(warn);
    }, {signal});
  }

  async refresh() {
    if (this.closed || this.busy) return;
    this.busy = true;
    clearTimeout(this.timer);
    try {
      await this.updateSearch("refresh");
      if (!this.closed) await this.render();
    } finally {
      this.busy = false;
      this.schedule();
    }
  }

  fail(error) {
    if (!isLootLocked(this.token)) warn(error);
    void this.close();
  }

  _onClose(options) {
    this.closed = true;
    this.cancelPickup?.();
    this.dropEvents?.abort();
    this.#audio.abort();
    clearTimeout(this.timer);
    clearTimeout(this.refreshTimer);
    this.stopLoop();
    windows.delete(`${this.token.uuid}:${this.container ?? ""}`);
    setLootWindowArtwork(this.token, this, false);
    this.token.object?.renderFlags.set({refreshState: true});
    void this.request("pause").catch(() => {});
    if (this.data) void playFileSound(lootAudio(this.token).close);
    return super._onClose(options);
  }
}

function preloadLootAudio({open, search, close}) {
  preloadSounds([open, search, close]);
}

export async function openLoot(token, container = null, character = null) {
  if (isLootLocked(token)) {
    if (!container && token.actor.isOwner) await token.actor.sheet.render({force: true});
    return;
  }
  const key = `${token.uuid}:${container?.id ?? ""}`;
  const existing = windows.get(key);
  if (existing) {
    existing.bringToFront();
    return;
  }
  const looter = character ?? playerLooter(token);
  if (!game.user.isGM && !looter) throw new Error("Move your character next to the loot token to search it.");
  preloadLootAudio(lootAudio(token));
  const app = new LootWindow(token, looter, container);
  windows.set(key, app);
  try {
    await app.open();
  } catch (error) {
    if (!isLootLocked(token)) throw error;
  } finally {
    if (!app.rendered) windows.delete(key);
  }
}

const lootSoundLabels = {open: "OpenSound", close: "CloseSound", search: "SearchSound"};

export function lootSoundFields(sounds = {}, muted) {
  const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
  return LOOT_SOUND_EVENTS.map(key => {
    const label = t(`swade-grid-inventory.Loot.${lootSoundLabels[key]}`);
    const mute = a("swade-grid-inventory.Loot.MuteSound");
    const enabled = a("swade-grid-inventory.Loot.EnableSound", {sound: label});
    return `<div class="form-group"><label for="sgi-loot-sound-${key}">${escape(label)}</label><div class="form-fields">
      <file-picker id="sgi-loot-sound-${key}" name="${key}" type="audio" value="${escape(sounds[key])}" ${muted?.[key] ? "disabled" : ""}></file-picker>
      ${muted ? `<input class="sgi-loot-mute" type="checkbox" name="enable-${key}" aria-label="${enabled}" data-tooltip-text="${mute}" ${muted[key] ? "" : "checked"}>` : ""}
    </div></div>`;
  }).join("");
}

export function readLootSounds(form) {
  return Object.fromEntries(LOOT_SOUND_EVENTS.map(key => [key, form.querySelector(`file-picker[name="${key}"]`).value.trim()]));
}

export function registerLootSounds() {
  game.settings.register(ID, LOOT_SOUND_DEFAULTS, {scope: "world", config: false, type: Object, default: {},
    onChange: sounds => { if (game.ready) preloadLootAudio(sounds); }});
}

export async function editTokenInventory(token) {
  if (!game.user.isGM || (token.actor?.type ?? token.type) !== "npc") return;
  const sounds = token.flags?.[ID]?.loot?.sounds ?? {};
  const result = await DialogV2.wait({
    classes: ["sbs-standard-swade-sheet"],
    window: {title: `${token.name} — Inventory settings`}, position: {width: 400},
    content: lootSoundFields(sounds),
    buttons: [{action: "save", label: "Save", default: true, callback: (_event, {form}) => readLootSounds(form)}],
    rejectClose: false
  });
  if (result && typeof result === "object") await token.setFlag(ID, "loot.sounds", result);
}

export function renderLootHUD(app, root) {
  const token = app.document ?? app.object?.document;
  if (token?.actor?.type === LOOT) {
    root.querySelectorAll('[data-action="target"], [data-action="combat"], [data-palette="movementActions"]')
      .forEach(control => control.remove());
    root.querySelector(".sgi-loot-lock")?.remove();
    const config = root.querySelector('[data-action="config"]');
    const column = root.querySelector(".col.left");
    if (token.actor.isOwner && (config || column)) {
      const toggle = node(root.ownerDocument, "button", "control-icon sgi-loot-control sgi-loot-lock");
      toggle.type = "button";
      const refresh = () => {
        const locked = isLootLocked(token);
        const label = t(locked ? "swade-grid-inventory.Loot.Unlock" : "swade-grid-inventory.Loot.Lock");
        toggle.classList.toggle("active", locked);
        toggle.setAttribute("aria-pressed", String(locked));
        toggle.setAttribute("aria-label", label);
        toggle.dataset.tooltipText = label;
      };
      refresh();
      toggle.append(node(root.ownerDocument, "i", "fa-solid fa-key"));
      toggle.addEventListener("click", event => {
        event.stopPropagation();
        toggle.disabled = true;
        void token.actor.setFlag(ID, "loot.locked", !isLootLocked(token)).then(refresh)
          .catch(warn).finally(() => { toggle.disabled = false; });
      });
      if (config) config.after(toggle);
      else column.append(toggle);
    }
    return;
  }
  if (!game.user.isGM || token?.actor?.type !== "npc") return;
  root.querySelectorAll(".sgi-loot-control").forEach(element => element.remove());
  const config = root.querySelector('[data-action="config"]');
  if (!config) return;
  const toggle = node(root.ownerDocument, "button", "control-icon sgi-loot-control");
  toggle.type = "button";
  toggle.classList.toggle("active", isLootToken(token));
  toggle.setAttribute("aria-pressed", String(isLootToken(token)));
  toggle.dataset.tooltipText = "Loot mode";
  toggle.setAttribute("aria-label", "Loot mode");
  toggle.append(node(root.ownerDocument, "i", "fa-solid fa-box-open"));
  toggle.addEventListener("click", event => {
    event.stopPropagation();
    toggle.disabled = true;
    void token.setFlag(ID, "loot.enabled", !isLootToken(token)).then(() => {
      toggle.classList.toggle("active", isLootToken(token));
      toggle.setAttribute("aria-pressed", String(isLootToken(token)));
    }).catch(warn).finally(() => { toggle.disabled = false; });
  });
  config.after(toggle);
}

export function installLoot() {
  installLootService();
  installLootArtwork();
  preloadLootAudio(game.settings.get(ID, LOOT_SOUND_DEFAULTS) ?? {});
  Hooks.on("hoverToken", (object, hovering) => {
    const token = object.document;
    if (hovering && isLootToken(token) && !isLootLocked(token) && (game.user.isGM || playerLooter(token))) {
      preloadLootAudio(lootAudio(token));
    }
  });
  const prototype = CONFIG.Token.objectClass.prototype;
  const animate = prototype.animate;
  prototype.animate = function (to, options) {
    return animate.call(this, to, this.actor?.type === LOOT ? {...options, duration: 0} : options);
  };
  const setTarget = prototype.setTarget;
  prototype.setTarget = function (target = true, options) {
    if (!target || this.actor?.type !== LOOT) return setTarget.call(this, target, options);
  };
  const updateTarget = prototype._updateTarget;
  prototype._updateTarget = function (target, user) {
    if (!target || this.actor?.type !== LOOT) return updateTarget.call(this, target, user);
  };
  const targets = foundry.canvas.placeables.tokens.UserTargets.prototype;
  const addTarget = targets.add;
  targets.add = function (token) {
    return token.actor?.type === LOOT ? this : addTarget.call(this, token);
  };
  const layer = CONFIG.Canvas.layers.tokens.layerClass.prototype;
  const setTargets = layer.setTargets;
  layer.setTargets = function (ids, options) {
    return setTargets.call(this, [...ids].filter(id => this.get(id)?.actor?.type !== LOOT), options);
  };
  const tokenClass = CONFIG.Token.documentClass;
  const createCombatants = tokenClass.createCombatants;
  tokenClass.createCombatants = async function (tokens, options) {
    const eligible = [...tokens].filter(token => token.actor?.type !== LOOT);
    return eligible.length ? createCombatants.call(this, eligible, options) : [];
  };
  Hooks.on("preCreateCombatant", combatant => {
    if ((combatant.token?.actor ?? combatant.actor)?.type === LOOT) return false;
  });
  const canView = prototype._canView;
  const doubleClick = prototype._onClickLeft2;
  prototype._canView = function (...args) {
    return (isLootToken(this.document) && this.layer.active && !canvas.regions?._placementContext
      && !this.layer._draggedToken && !canvas.controls.ruler.active) || canView.apply(this, args);
  };
  prototype._onClickLeft2 = function (event) {
    if (!isLootToken(this.document)) return doubleClick.call(this, event);
    event.stopPropagation();
    void openLoot(this.document).catch(warn);
  };
  for (const object of canvas.tokens?.placeables ?? []) {
    const manager = object.mouseInteractionManager;
    if (!manager) continue;
    manager.permissions.clickLeft2 = prototype._canView;
    manager.callbacks.clickLeft2 = prototype._onClickLeft2;
  }
  Hooks.on("renderTokenHUD", renderLootHUD);
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const blinking = new Set();
  let ticker;
  const fullyVisible = token => {
    if (token.hover) return true;
    for (const app of windows.values()) {
      if (app.rendered && app.token.uuid === token.document.uuid) return true;
    }
    return false;
  };
  const tick = () => {
    const pulse = .7 + .3 * Math.cos(performance.now() * 2 * Math.PI / 3600);
    for (const token of blinking) {
      if (!token.mesh || token.mesh.destroyed || token.document.hidden || !token.visible) continue;
      token.mesh.alpha = fullyVisible(token) ? 1 : token.alpha * token.document.alpha * pulse;
    }
  };
  const stopBlinking = token => {
    if (!blinking.delete(token)) return false;
    if (!blinking.size) {
      ticker?.remove(tick);
      ticker = undefined;
    }
    return true;
  };
  const syncBlinking = token => {
    const enabled = token.actor?.type === LOOT && token.actor.flags?.[ID]?.loot?.blinking === true
      && !reducedMotion.matches;
    if (enabled) {
      blinking.add(token);
      if (!ticker && canvas.app?.ticker) {
        ticker = canvas.app.ticker;
        ticker.add(tick);
      }
    } else if (stopBlinking(token)) token.renderFlags.set({refreshState: true});
  };
  const syncScene = () => { for (const token of canvas.tokens?.placeables ?? []) syncBlinking(token); };
  syncScene();
  reducedMotion.addEventListener("change", syncScene);
  Hooks.on("canvasReady", syncScene);
  Hooks.on("drawToken", syncBlinking);
  Hooks.on("destroyToken", stopBlinking);
  const validate = changed => {
    if (!windows.size) return;
    const uuid = (changed.document ?? changed).uuid;
    for (const app of windows.values()) {
      if (app.token.uuid !== uuid && app.looter?.uuid !== uuid) continue;
      if (!isLootToken(app.token) || isLootLocked(app.token)
        || (!game.user.isGM && (app.token.hidden || !adjacentTokens(app.looter, app.token)))) {
        if (app.rendered) void app.close();
      }
    }
  };
  Hooks.on("updateToken", token => {
    if (token.actor?.type === LOOT) {
      for (const user of token.object?.targeted ?? []) token.object._updateTarget(false, user);
    }
    if (token.object) syncBlinking(token.object);
    validate(token);
  });
  Hooks.on("refreshToken", (token, flags) => {
    if (token.actor?.type === LOOT && token.mesh && !token.document.hidden
      && fullyVisible(token)) {
      token.mesh.alpha = 1;
    }
    if (flags.refreshPosition || flags.refreshElevation || flags.refreshShape || flags.refreshSize || flags.refreshVisibility) validate(token);
  });
  Hooks.on("deleteToken", token => {
    for (const app of windows.values()) if (app.token.uuid === token.uuid) void app.close();
  });
  Hooks.on("canvasTearDown", () => {
    ticker?.remove(tick);
    ticker = undefined;
    blinking.clear();
    for (const app of windows.values()) void app.close();
  });
  onLootChanged(uuid => {
    for (const app of windows.values()) {
      if (app.token.uuid === uuid || app.data?.actor === uuid) queueRefresh(app);
    }
  });
  const refreshForItem = item => {
    if (!windows.size || !isGear(item)) return;
    for (const app of windows.values()) {
      if (app.data?.actor !== item.actor?.uuid) continue;
      queueRefresh(app);
    }
  };
  Hooks.on("createItem", (item, options) => { if (!options?.sgiSwapStaging) refreshForItem(item); });
  for (const event of ["updateItem", "deleteItem"]) Hooks.on(event, refreshForItem);
  Hooks.on("updateActor", actor => {
    if (actor.type !== LOOT) return;
    for (const token of canvas.tokens?.placeables ?? []) {
      if (token.actor?.uuid !== actor.uuid) continue;
      syncBlinking(token);
      refreshLootArtwork(token);
      if (token.hasActiveHUD) void token.layer.hud.render();
    }
    for (const app of windows.values()) {
      if (app.token.actor?.uuid !== actor.uuid) continue;
      if (isLootLocked(app.token)) {
        if (app.rendered) void app.close();
      } else queueRefresh(app);
    }
  });
}

