import {ID, LOOT} from "./model.mjs";
import {t} from "./i18n.mjs";
import {warn} from "./actions.mjs";
import {node, renderGridSurface} from "./view.mjs";
import {CELL} from "./board.mjs";
import {displayedShape} from "./container-shape.mjs";
import {clipItemShape, renderItemRotation} from "./item-shape.mjs";
import {setArtworkFill} from "./artwork-fit.mjs";
import {playFileSound, preloadSounds} from "./sounds.mjs";
import {adjacentTokens, isLootLocked, isLootToken, lootAudio, LOOT_SOUND_DEFAULTS, LOOT_SOUND_EVENTS} from "./loot-model.mjs";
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

export async function chooseLootQuantity(item) {
  if (!(item.quantity > 1)) return 1;
  const maximum = Math.floor(item.quantity);
  const initial = Math.ceil(maximum / 2);
  const amount = await DialogV2.wait({
    classes: ["sbs-standard-swade-sheet"], window: {title: `Take ${item.name}`}, position: {width: 320},
    content: `<div class="sgi-loot-amount"><input type="range" name="slider" aria-label="Quantity" min="1" max="${maximum}" step="1" value="${initial}"><input type="number" name="amount" aria-label="Quantity to take" min="1" max="${maximum}" step="1" value="${initial}" required></div>`,
    render: (_event, dialog) => {
      const slider = dialog.element.querySelector('[name="slider"]');
      const input = dialog.element.querySelector('[name="amount"]');
      slider.addEventListener("input", () => { input.value = slider.value; });
      input.addEventListener("input", () => { if (input.validity.valid) slider.value = input.value; });
    },
    buttons: [
      {action: "take", label: "Take", default: true, callback: (_event, button) =>
        button.form.reportValidity() ? button.form.elements.amount.valueAsNumber : null},
      {action: "cancel", label: "Cancel", callback: () => null}
    ], rejectClose: false
  });
  return Number.isSafeInteger(amount) && amount >= 1 && amount <= maximum ? amount : null;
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
    if (isLootLocked(this.token)) {
      await this.close();
      return;
    }
    this.token.object?.renderFlags.set({refreshState: true});
    void playFileSound(this.data.sounds.open, {signal: this.#audio.signal});
    this.schedule();
  }

  request(action, item, options = {}) {
    return lootRequest(action, this.token, this.looter, item, {container: this.container, ...options});
  }

  async updateSearch(action, item, options) {
    this.data = await this.request(action, item, options);
    this.searchDeadline = performance.now() + this.data.remaining;
    if (!this.closed && action === "open") preloadLootAudio(this.data.sounds);
  }

  async _renderHTML() {
    const doc = document;
    this.revealSounds = this.data.items.filter(item => !item.hidden && !this.revealed.has(item.id) && item.revealSound)
      .map(item => item.revealSound);
    const body = node(doc, "section", "sgi-loot-body");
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
    if (this.data.grid) body.append(this.renderLootGrid(doc));
    const listed = this.data.grid ? this.data.items.filter(item => !item.footprint) : this.data.items;
    if (listed.length || !this.data.items.length) body.append(this.renderRows(doc, listed));
    this.revealed = new Set(this.data.items.filter(item => !item.hidden).map(item => item.id));
    return body;
  }

  hiddenItem(doc, item, tag = "li") {
    const element = node(doc, tag, "sgi-loot-hidden");
    if (item.searching) element.classList.add("sgi-loot-searching");
    element.setAttribute("aria-label", item.searching ? "Searching for an item" : "Unsearched item");
    return element;
  }

  itemImage(doc, item, grid) {
    const image = node(doc, "img", grid ? "sgi-item-art" : "");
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

  takeControl(doc, item) {
    const take = node(doc, "button", "icon fa-solid fa-hand sgi-loot-take");
    take.type = "button";
    take.setAttribute("aria-label", `Take ${item.name}`);
    take.dataset.tooltipText = "Take item";
    take.disabled = !this.looter;
    take.addEventListener("click", () => void this.take(item).catch(warn));
    return take;
  }

  renderLootGrid(doc) {
    const viewport = node(doc, "div", "sgi-board-viewport sgi-loot-grid-viewport");
    const board = node(doc, "div", "sgi-board");
    board.style.setProperty("--sgi-cell", `${CELL}px`);
    const grid = {...this.data.grid, item: {id: this.container, name: this.data.name}};
    viewport.dataset.sgiLootGrid = JSON.stringify(grid);
    const region = displayedShape(grid);
    const surface = renderGridSurface(doc, grid, region);
    for (const item of this.data.items) {
      if (!item.footprint) continue;
      const {x, y, width, height, rotated} = item.footprint;
      const tile = item.hidden ? this.hiddenItem(doc, item, "div") : node(doc, "div");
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
        tile.append(this.openControl(doc, item, true), this.takeControl(doc, item));
        if (item.quantity > 1) tile.append(node(doc, "span", "sgi-qty", `×${item.quantity}`));
      }
      surface.append(tile);
    }
    board.append(surface);
    viewport.append(board);
    return viewport;
  }

  renderRows(doc, items) {
    const rows = node(doc, "ol", "sgi-loot-rows");
    for (const item of items) {
      if (item.hidden) {
        const row = this.hiddenItem(doc, item);
        tileKeys.set(row, item.row);
        rows.append(row);
        continue;
      }
      const row = node(doc, "li", "sgi-loot-row");
      tileKeys.set(row, this.revealedKey(item));
      if (!this.revealed.has(item.id)) row.classList.add("sgi-loot-row-new");
      row.append(this.openControl(doc, item));
      row.append(node(doc, "span", "sgi-loot-quantity", `×${item.quantity}`), this.takeControl(doc, item));
      rows.append(row);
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

  _onRender(context, options) {
    super._onRender(context, options);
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
      classes: ["sbs-standard-swade-sheet"], window: {title: detail.name}, position: {width: 380},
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

  async take(item) {
    if (this.closed || this.busy) return;
    this.busy = true;
    try {
      const quantity = await chooseLootQuantity(item);
      if (quantity == null || this.closed) return;
      await this.updateSearch("take", item.id, {quantity});
      if (!this.closed) await this.render();
    } finally {
      this.busy = false;
      this.schedule();
    }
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
    this.#audio.abort();
    clearTimeout(this.timer);
    clearTimeout(this.refreshTimer);
    this.stopLoop();
    windows.delete(`${this.token.uuid}:${this.container ?? ""}`);
    this.token.object?.renderFlags.set({refreshState: true});
    void this.request("pause").catch(() => {});
    void playFileSound(this.data?.sounds.close);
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

export function lootSoundFields(sounds = {}) {
  const escape = value => foundry.utils.escapeHTML(String(value ?? ""));
  return LOOT_SOUND_EVENTS.map(key =>
    `<div class="form-group"><label for="sgi-loot-sound-${key}">${t(`swade-grid-inventory.Loot.${lootSoundLabels[key]}`)}</label><div class="form-fields"><file-picker id="sgi-loot-sound-${key}" name="${key}" type="audio" value="${escape(sounds[key])}"></file-picker></div></div>`).join("");
}

export function readLootSounds(form) {
  return Object.fromEntries(LOOT_SOUND_EVENTS.map(key => [key, form.querySelector(`file-picker[name="${key}"]`).value.trim()]));
}

export function registerLootSounds() {
  const title = t("swade-grid-inventory.Loot.DefaultSounds");
  class LootSoundDefaults extends ApplicationV2 {
    async render() {
      await DialogV2.wait({
        classes: ["sbs-standard-swade-sheet"], window: {title}, position: {width: 420},
        content: lootSoundFields(game.settings.get(ID, LOOT_SOUND_DEFAULTS)),
        buttons: [{action: "save", label: t("swade-grid-inventory.Loot.Save"), default: true,
          callback: (_event, {form}) => game.settings.set(ID, LOOT_SOUND_DEFAULTS, readLootSounds(form)).catch(warn)}],
        rejectClose: false
      });
      return this;
    }
  }
  game.settings.register(ID, LOOT_SOUND_DEFAULTS, {scope: "world", config: false, type: Object, default: {},
    onChange: sounds => { if (game.ready) preloadLootAudio(sounds); }});
  game.settings.registerMenu(ID, "editLootSoundDefaults", {name: title, label: t("swade-grid-inventory.Loot.ConfigureSounds"),
    hint: t("swade-grid-inventory.Loot.DefaultSoundsHint"), type: LootSoundDefaults, icon: "fa-solid fa-volume-high", restricted: true});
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

