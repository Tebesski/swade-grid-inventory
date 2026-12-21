import {ID, LOOT, LOOT_ROOT} from "./model.mjs";
import {inventory, saveLootConfiguration, warn} from "./actions.mjs";
import {createItem} from "./config.mjs";
import {bindContainerPainter, containerPainter} from "./container-painter.mjs";
import {CELL} from "./board.mjs";
import {bindInventory} from "./interactions.mjs";
import {lootItems, unplacedLootItems} from "./loot-model.mjs";
import {lootSoundFields, readLootSounds} from "./loot-ui.mjs";
import {button, node, readInventoryScroll, renderGrid, renderItemList, restoreInventoryScroll} from "./view.mjs";
import {a, t} from "./i18n.mjs";

const {HandlebarsApplicationMixin, DialogV2} = foundry.applications.api;
const {ActorSheetV2} = foundry.applications.sheets;
const portrait = `modules/${ID}/assets/loot.png`;
const tokenScale = 0.7;
const tokenAlpha = 0.7;
const label = (key, values) => t(`swade-grid-inventory.Loot.${key}`, values);
const attr = (key, values) => a(`swade-grid-inventory.Loot.${key}`, values);

export class LootActorSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  static DEFAULT_OPTIONS = {
    classes: ["swade", "sbs-standard-swade-sheet", "sgi-loot-sheet"],
    position: {width: 480, height: "auto"},
    window: {resizable: true},
    form: {submitOnChange: true}
  };

  static PARTS = {sheet: {template: `modules/${ID}/templates/loot-actor.hbs`}};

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
  class LootData extends foundry.abstract.TypeDataModel {
    static defineSchema() { return {}; }

    async _preCreate(data, options, user) {
      if (await super._preCreate(data, options, user) === false) return false;
      const {TOKEN_DISPLAY_MODES, TOKEN_DISPOSITIONS} = CONST;
      const img = data.img || portrait;
      const defaults = {actorLink: true, disposition: TOKEN_DISPOSITIONS.NEUTRAL,
        displayName: TOKEN_DISPLAY_MODES.ALWAYS, displayBars: TOKEN_DISPLAY_MODES.NONE,
        alpha: tokenAlpha, texture: {src: img, scaleX: tokenScale, scaleY: tokenScale}};
      this.parent.updateSource({img, prototypeToken: foundry.utils.mergeObject(defaults, data.prototypeToken ?? {})});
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

async function editLootActor(actor) {
  const loot = actor.flags?.[ID]?.loot ?? {};
  const grid = loot.grid ?? {};
  const token = actor.token ?? actor.prototypeToken;
  const modes = Object.entries(CONST.TOKEN_DISPLAY_MODES).map(([key, value]) =>
    `<option value="${value}" ${token.displayName === value ? "selected" : ""}>${foundry.utils.escapeHTML(game.i18n.localize(displayNames[key]))}</option>`).join("");
  let painted;
  const result = await DialogV2.wait({
    classes: ["sbs-standard-swade-sheet", "sgi-loot-settings"],
    window: {title: label("TitleSettings", {name: actor.name})},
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
        <div class="form-group"><label for="sgi-loot-blinking">${attr("Blinking")}</label>
          <div class="form-fields"><input id="sgi-loot-blinking" type="checkbox" name="blinking" ${loot.blinking ? "checked" : ""}></div></div>
        <div class="form-group"><label for="sgi-loot-display">${attr("DisplayName")}</label><div class="form-fields"><select id="sgi-loot-display" name="displayName">${modes}</select></div></div>
        <div class="form-group"><label for="sgi-loot-scale">${attr("Scale")}</label><div class="form-fields"><input id="sgi-loot-scale" type="number" name="scale" min="0.01" step="0.01" required value="${Math.round(Math.abs(token.texture.scaleX) * 100) / 100}"></div></div>
        <div class="form-group"><label for="sgi-loot-alpha">${attr("Opacity")}</label><div class="form-fields"><input id="sgi-loot-alpha" type="number" name="alpha" min="0" max="1" step="0.01" required value="${Math.round(token.alpha * 100) / 100}"></div></div>
      </fieldset>
      <fieldset><legend>${attr("Sounds")}</legend>${lootSoundFields(loot.sounds)}</fieldset>`,
    render: (_event, dialog) => {
      const root = dialog.element;
      const painter = root.querySelector("[data-loot-painter]");
      root.querySelector('[name="grid"]').addEventListener("change", event => {
        painter.hidden = !event.target.checked;
        dialog.setPosition({height: "auto"});
      });
      painted = bindContainerPainter(root, grid);
    },
    buttons: [{action: "save", label: label("Save"), default: true, callback: (_event, {form}) => {
      if (!form.reportValidity()) throw new Error(label("InvalidToken"));
      const enabled = form.elements.grid.checked;
      const shape = enabled ? painted() : grid;
      return {
        loot: {...loot, locked: form.elements.locked.checked, blinking: form.elements.blinking.checked,
          grid: {...grid, ...shape, enabled}, sounds: {...loot.sounds, ...readLootSounds(form)}},
        appearance: {
          displayName: Number(form.elements.displayName.value), alpha: form.elements.alpha.valueAsNumber,
          texture: {scaleX: form.elements.scale.valueAsNumber, scaleY: form.elements.scale.valueAsNumber}
        }
      };
    }}],
    rejectClose: false
  });
  if (!result) return;
  if (actor.isToken) {
    await saveLootConfiguration(actor, result.loot);
    await token.update(result.appearance);
    return;
  }
  await saveLootConfiguration(actor, result.loot, result.appearance);
  for (const scene of game.scenes) {
    const tokens = scene.tokens.filter(token => token.actorId === actor.id)
      .map(token => ({_id: token.id, ...result.appearance}));
    if (tokens.length) await scene.updateEmbeddedDocuments("Token", tokens);
  }
}
