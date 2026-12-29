import {ID, LOOT, LOOT_ROOT} from "./model.mjs";
import {inventory, saveLootConfiguration, warn} from "./actions.mjs";
import {createItem} from "./config.mjs";
import {bindContainerPainter, containerPainter} from "./container-painter.mjs";
import {CELL} from "./board.mjs";
import {bindInventory} from "./interactions.mjs";
import {LOOT_SOUND_DEFAULTS, LOOT_SOUND_EVENTS, lootItems, unplacedLootItems} from "./loot-model.mjs";
import {openLootTemplates} from "./loot-templates.mjs";
import {lootSoundFields, readLootSounds} from "./loot-ui.mjs";
import {button, node, readInventoryScroll, renderGrid, renderItemList, restoreInventoryScroll} from "./view.mjs";
import {a, t} from "./i18n.mjs";

const {ApplicationV2, HandlebarsApplicationMixin, DialogV2} = foundry.applications.api;
const {ActorSheetV2} = foundry.applications.sheets;
const portrait = `modules/${ID}/assets/loot.png`;
const tokenScale = 0.7;
const tokenAlpha = 0.7;
const label = (key, values) => t(`swade-grid-inventory.Loot.${key}`, values);
const attr = (key, values) => a(`swade-grid-inventory.Loot.${key}`, values);
const lootImageLabels = {opened: "OpenedImage", locked: "LockedImage"};
const lootActorDefaults = "lootActorDefaults";

function defaultToken(img) {
  const {TOKEN_DISPLAY_MODES, TOKEN_DISPOSITIONS} = CONST;
  return {actorLink: false, disposition: TOKEN_DISPOSITIONS.NEUTRAL,
    displayName: TOKEN_DISPLAY_MODES.ALWAYS, displayBars: TOKEN_DISPLAY_MODES.NONE,
    alpha: tokenAlpha, texture: {src: img, scaleX: tokenScale, scaleY: tokenScale}};
}

export class LootActorSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  static DEFAULT_OPTIONS = {
    classes: ["swade", "sbs-standard-swade-sheet", "sgi-loot-sheet"],
    position: {width: 480, height: "auto"},
    window: {resizable: true},
    form: {submitOnChange: true},
    actions: {pickLootPortrait: LootActorSheet.#pickPortrait}
  };

  static PARTS = {sheet: {template: `modules/${ID}/templates/loot-actor.hbs`}};

  static #pickPortrait() {
    if (!this.isEditable) return;
    const actor = this.actor;
    return new foundry.applications.apps.FilePicker.implementation({
      type: "image", current: actor.img,
      callback: path => saveLootConfiguration(actor, {}, {texture: {src: path}}, path).catch(warn)
    }).render({force: true});
  }

  async _prepareContext(options) {
    return {...await super._prepareContext(options), actor: this.actor, editable: this.isEditable};
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const portrait = this.element.querySelector(".sgi-loot-portrait[data-action]");
    if (portrait) portrait.onkeydown = event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      portrait.click();
    };
    const body = this.element.querySelector(".sgi-loot-editor");
    if (!body) return;
    const doc = body.ownerDocument;
    const actor = this.actor;
    const state = inventory(actor);
    const grid = state.grids.get(LOOT_ROOT);
    const editable = this.isEditable;
    const tools = this.element.querySelector(".sgi-loot-editor-tools");
    if (editable && !tools.childElementCount) {
      tools.append(button(doc, label("AddItem"), "plus", () => createItem(actor)),
        button(doc, label("Settings"), "gear", () => editLootActor(actor).catch(warn)));
      if (game.user.isGM) tools.append(button(doc, t("swade-grid-inventory.LootTemplates.TemplateButton"),
        "layer-group", () => openLootTemplates(actor)));
    }
    const layout = node(doc, "div", "sgi-layout sgi-loot-editor-inventory");
    if (grid.list) {
      const list = renderItemList(doc, state, lootItems(actor, null, state), editable, label("Empty"), true);
      list.dataset.sgiContainerList = LOOT_ROOT;
      layout.append(list);
    } else {
      const viewport = node(doc, "div", "sgi-board-viewport");
      const board = node(doc, "div", "sgi-board");
      board.style.setProperty("--sgi-cell", `${CELL}px`);
      board.append(renderGrid(doc, grid, state.gridItems.get(LOOT_ROOT), state, editable, false, true));
      viewport.append(board);
      layout.append(viewport);
    }
    const items = unplacedLootItems(state);
    const unplaced = node(doc, "details", "sgi-loot-unplaced");
    unplaced.open = this.unplacedOpen ?? false;
    if (editable) unplaced.dataset.sgiIntake = "";
    const summary = node(doc, "summary", "", label("Unplaced"));
    if (items.length) summary.append(node(doc, "span", "sgi-loot-unplaced-count", items.length.toLocaleString()));
    unplaced.append(summary, renderItemList(doc, state, items, editable, label("UnplacedEmpty"), true));
    layout.append(unplaced);
    this.cleanupInventory?.();
    body.replaceChildren(layout);
    this.cleanupInventory = bindInventory(layout, this, actor, state, editable, {partyStorage: true});
    if (this.inventoryScroll) restoreInventoryScroll(body, this.inventoryScroll);
  }

  async _preRender(context, options) {
    const body = this.element?.querySelector(".sgi-loot-editor");
    if (body) {
      this.inventoryScroll = readInventoryScroll(body);
      this.unplacedOpen = body.querySelector(".sgi-loot-unplaced")?.open;
    }
    return super._preRender(context, options);
  }

  _onClose(options) {
    this.cleanupInventory?.();
    this.cleanupInventory = null;
    this.unplacedOpen = false;
    return super._onClose(options);
  }
}

export function registerLootActor() {
  game.settings.register(ID, lootActorDefaults, {scope: "world", config: false, type: Object, default: {}});
  game.settings.registerMenu(ID, "editLootSoundDefaults", {name: label("DefaultOptions"), label: label("ConfigureOptions"),
    hint: label("DefaultOptionsHint"), type: LootOptionsMenu, icon: "fa-solid fa-box-open", restricted: true});
  class LootData extends foundry.abstract.TypeDataModel {
    static defineSchema() { return {}; }

    async _preCreate(data, options, user) {
      if (await super._preCreate(data, options, user) === false) return false;
      const defaults = game.settings.get(ID, lootActorDefaults);
      const img = data.img || defaults.img || portrait;
      const token = foundry.utils.mergeObject(defaultToken(img), defaults.appearance ?? {});
      const loot = {...defaults.loot, ...data.flags?.[ID]?.loot};
      this.parent.updateSource({img, prototypeToken: foundry.utils.mergeObject(token, data.prototypeToken ?? {}),
        flags: {...data.flags, [ID]: {...data.flags?.[ID], loot}}});
    }
  }
  CONFIG.Actor.dataModels[LOOT] = LootData;
  foundry.documents.collections.Actors.registerSheet(ID, LootActorSheet, {
    types: [LOOT], makeDefault: true, label: "TYPES.Actor.swade-grid-inventory.loot"
  });
}

const displayNames = {
  NONE: "TOKEN.DISPLAY_NONE", CONTROL: "TOKEN.DISPLAY_CONTROL", OWNER_HOVER: "TOKEN.DISPLAY_OWNER_HOVER",
  HOVER: "TOKEN.DISPLAY_HOVER", OWNER: "TOKEN.DISPLAY_OWNER", ALWAYS: "TOKEN.DISPLAY_ALWAYS"
};

class LootOptionsMenu extends ApplicationV2 {
  async render() {
    const defaults = game.settings.get(ID, lootActorDefaults);
    const img = defaults.img || portrait;
    const token = foundry.utils.mergeObject(defaultToken(img), defaults.appearance ?? {});
    const {loot = {}} = defaults;
    try {
      const result = await lootSettingsDialog(label("DefaultOptions"), token,
        {...loot, sounds: game.settings.get(ID, LOOT_SOUND_DEFAULTS)}, img);
      if (result) {
        const {sounds, ...loot} = result.loot;
        await game.settings.set(ID, lootActorDefaults, {img: result.img, appearance: result.appearance, loot});
        await game.settings.set(ID, LOOT_SOUND_DEFAULTS, sounds);
      }
    } catch (error) { warn(error); }
    return this;
  }
}

async function editLootActor(actor) {
  const result = await lootSettingsDialog(label("TitleSettings", {name: actor.name}), actor.token ?? actor.prototypeToken,
    actor.flags?.[ID]?.loot ?? {});
  if (result) await saveLootConfiguration(actor, result.loot, result.appearance);
}

function lootSettingsDialog(title, token, loot, closedImage) {
  const grid = loot.grid ?? {};
  const imageFields = closedImage === undefined ? lootImageLabels : {closed: "ClosedImage", ...lootImageLabels};
  const modes = Object.entries(CONST.TOKEN_DISPLAY_MODES).map(([key, value]) =>
    `<option value="${value}" ${token.displayName === value ? "selected" : ""}>${foundry.utils.escapeHTML(game.i18n.localize(displayNames[key]))}</option>`).join("");
  let painted;
  return DialogV2.wait({
    classes: ["sbs-standard-swade-sheet", "sgi-loot-settings"],
    window: {title},
    position: {width: 500},
    content: `
      <fieldset><legend>${attr("Layout")}</legend>
        <div class="form-group"><label for="sgi-loot-locked">${attr("Locked")}</label>
          <div class="form-fields"><input id="sgi-loot-locked" type="checkbox" name="locked" ${loot.locked ? "checked" : ""}></div></div>
        <div class="form-group"><label for="sgi-loot-grid">${attr("UseGrid")}</label>
          <div class="form-fields"><input id="sgi-loot-grid" type="checkbox" name="grid" ${grid.enabled ? "checked" : ""}></div></div>
        <div data-loot-painter ${grid.enabled ? "" : "hidden"}>
          <input type="hidden" name="color" value="#58a79c">${containerPainter}
        </div>
      </fieldset>
      <fieldset><legend>${attr("Token")}</legend>
        ${Object.entries(imageFields).map(([state, label]) => `
          <div class="form-group"><label for="sgi-loot-image-${state}">${attr(label)}</label><div class="form-fields">
            <file-picker id="sgi-loot-image-${state}" name="${state}Image" type="image" value="${foundry.utils.escapeHTML(state === "closed" ? closedImage : loot.images?.[state] ?? "")}"></file-picker>
          </div></div>`).join("")}
        <div class="form-group"><label for="sgi-loot-blinking">${attr("Blinking")}</label>
          <div class="form-fields"><input id="sgi-loot-blinking" type="checkbox" name="blinking" ${loot.blinking ? "checked" : ""}></div></div>
        <div class="form-group"><label for="sgi-loot-display">${attr("DisplayName")}</label><div class="form-fields"><select id="sgi-loot-display" name="displayName">${modes}</select></div></div>
        <div class="form-group"><label for="sgi-loot-scale">${attr("Scale")}</label><div class="form-fields"><input id="sgi-loot-scale" type="number" name="scale" min="0.01" step="0.01" required value="${Math.round(Math.abs(token.texture.scaleX) * 100) / 100}"></div></div>
        <div class="form-group"><label for="sgi-loot-alpha">${attr("Opacity")}</label><div class="form-fields"><input id="sgi-loot-alpha" type="number" name="alpha" min="0" max="1" step="0.01" required value="${Math.round(token.alpha * 100) / 100}"></div></div>
      </fieldset>
      <fieldset><legend>${attr("Sounds")}</legend>${lootSoundFields(loot.sounds, closedImage === undefined ? loot.mutedSounds ?? {} : undefined)}</fieldset>`,
    render: (_event, dialog) => {
      const root = dialog.element;
      const painter = root.querySelector("[data-loot-painter]");
      root.querySelector('[name="grid"]').addEventListener("change", event => {
        painter.hidden = !event.target.checked;
        dialog.setPosition({height: "auto"});
      });
      painted = bindContainerPainter(root, grid);
      for (const event of LOOT_SOUND_EVENTS) {
        const toggle = root.querySelector(`[name="enable-${event}"]`);
        const picker = root.querySelector(`file-picker[name="${event}"]`);
        toggle?.addEventListener("change", () => picker.toggleAttribute("disabled", !toggle.checked));
      }
    },
    buttons: [{action: "save", label: label("Save"), default: true, callback: (_event, {form}) => {
      if (!form.reportValidity()) throw new Error(label("InvalidToken"));
      const enabled = form.elements.grid.checked;
      const shape = enabled ? painted() : grid;
      const readImage = state => form.querySelector(`file-picker[name="${state}Image"]`).value.trim();
      return {
        ...(closedImage !== undefined && {img: readImage("closed") || portrait}),
        loot: {locked: form.elements.locked.checked, blinking: form.elements.blinking.checked,
          ...(closedImage === undefined && {mutedSounds: Object.fromEntries(LOOT_SOUND_EVENTS.map(event =>
            [event, !form.elements.namedItem(`enable-${event}`).checked]))}),
          images: Object.fromEntries(Object.keys(lootImageLabels).map(state => [state, readImage(state)])),
          grid: {...grid, ...shape, enabled}, sounds: readLootSounds(form)},
        appearance: {
          displayName: Number(form.elements.displayName.value), alpha: form.elements.alpha.valueAsNumber,
          texture: {scaleX: form.elements.scale.valueAsNumber, scaleY: form.elements.scale.valueAsNumber}
        }
      };
    }}],
    rejectClose: false
  });
}
