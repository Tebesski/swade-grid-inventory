import {ID, LOOT} from "./model.mjs";
import {containerShape} from "./container-shape.mjs";
import {saveLootConfiguration, warn} from "./actions.mjs";
import {a, t} from "./i18n.mjs";
import {LOOT_SOUND_EVENTS} from "./loot-model.mjs";

const {ApplicationV2, DialogV2} = foundry.applications.api;
const packName = "sgi-loot-templates";
const packId = `world.${packName}`;
const inclusion = "lootTemplateSections";
const defaults = ["token", "sounds", "grid"];
const sections = {token: "Token", sounds: "Sounds", grid: "Layout", locked: "LockState"};
const key = name => `swade-grid-inventory.LootTemplates.${name}`;
const label = (name, values) => t(key(name), values);
const attr = (name, values) => a(key(name), values);
let creatingPack;

function includedSections(actor) {
  const saved = actor.flags?.[ID]?.[inclusion];
  return Array.isArray(saved) ? Object.keys(sections).filter(section => saved.includes(section)) : defaults;
}

function templateSettings(actor, included) {
  const current = actor.flags?.[ID]?.loot ?? {};
  const loot = {};
  if (included.includes("sounds")) {
    const {open = "", close = "", search = ""} = current.sounds ?? {};
    loot.sounds = {open, close, search};
    loot.mutedSounds = Object.fromEntries(LOOT_SOUND_EVENTS.map(event => [event, !!current.mutedSounds?.[event]]));
  }
  if (included.includes("grid")) loot.grid = {...containerShape(current.grid ?? {}), enabled: !!current.grid?.enabled};
  if (included.includes("locked")) loot.locked = !!current.locked;
  if (!included.includes("token")) return {loot};

  const {displayName, alpha, texture: {src, scaleX, scaleY}} = actor.token ?? actor.prototypeToken;
  loot.blinking = !!current.blinking;
  const {opened = "", locked = ""} = current.images ?? {};
  loot.images = {opened, locked};
  return {loot, portrait: actor.img, appearance: {displayName, alpha, texture: {src, scaleX, scaleY}}};
}

function actorData(name, {loot, portrait, appearance}, included) {
  return {
    name, type: LOOT,
    ...(portrait && {img: portrait}),
    ...(appearance && {prototypeToken: appearance}),
    flags: {[ID]: {loot, ...(included && {[inclusion]: included})}}
  };
}

function starterTemplates() {
  const preset = (name, portrait, door, width, height, enabled, alpha) => actorData(label(name), {
    portrait,
    appearance: {displayName: CONST.TOKEN_DISPLAY_MODES.ALWAYS, alpha, texture: {src: portrait, scaleX: 0.7, scaleY: 0.7}},
    loot: {grid: {width, height, enabled, pattern: null}, sounds: {
      open: `sounds/doors/${door}/open.ogg`, close: `sounds/doors/${door}/close.ogg`, search: `sounds/doors/${door}/test.ogg`
    }, blinking: false}
  }, defaults);
  return [
    preset("WoodenChest", "icons/containers/chest/chest-worn-oak-tan.webp", "wood", 4, 3, true, 0.85),
    preset("MetalLocker", "icons/containers/chest/chest-tech-silver.webp", "metal", 3, 4, false, 0.7)
  ];
}

async function createPack() {
  const {CompendiumCollection} = foundry.documents.collections;
  let pack;
  try {
    pack = await CompendiumCollection.createCompendium({name: packName, label: label("Title"), type: "Actor", system: game.system.id});
  } catch (error) {
    // Another GM may have opened the library while it was being created.
    pack = game.packs.get(packId);
    if (pack?.documentName === "Actor") return pack;
    throw error;
  }
  await pack.documentClass.createDocuments(starterTemplates(), {pack: pack.collection});
  return pack;
}

function library() {
  if (creatingPack) return creatingPack;
  const pack = game.packs.get(packId);
  if (pack?.documentName === "Actor") return pack;
  creatingPack = createPack().finally(() => { creatingPack = null; });
  return creatingPack;
}

async function configureSections({actor, pack, editing = false}) {
  const initial = editing ? includedSections(actor) : defaults;
  const controls = Object.entries(sections).map(([section, title]) => `
    <div class="form-group"><label for="sgi-loot-template-${section}">${attr(title)}</label><div class="form-fields">
      <input id="sgi-loot-template-${section}" name="sections" type="checkbox" value="${section}" ${initial.includes(section) ? "checked" : ""}>
    </div></div>`).join("");
  return DialogV2.wait({
    classes: ["sbs-standard-swade-sheet"],
    window: {title: editing ? label("EditSections") : label("SaveAsTemplate", {name: actor.name})}, position: {width: 420},
    content: `${editing ? "" : `<div class="form-group"><label for="sgi-loot-template-name">${attr("Name")}</label><div class="form-fields">
      <input id="sgi-loot-template-name" type="text" name="name" value="${foundry.utils.escapeHTML(actor.name)}" pattern=".*\\S.*" required>
    </div></div>`}<fieldset><legend>${attr("Included")}</legend>${controls}</fieldset>`,
    render: (_event, dialog) => {
      const checkboxes = [...dialog.element.querySelectorAll('[name="sections"]')];
      const save = dialog.element.querySelector('[data-action="save"]');
      const update = () => { save.disabled = !checkboxes.some(input => input.checked); };
      for (const input of checkboxes) input.addEventListener("change", update);
      update();
    },
    buttons: [{action: "save", label: label("Save"), default: true, callback: async (_event, {form}) => {
      const included = [...form.querySelectorAll('[name="sections"]:checked')].map(input => input.value);
      if (!included.length) return warn(label("ChooseSections"));
      if (editing) {
        await actor.setFlag(ID, inclusion, included).catch(warn);
        return;
      }
      const name = form.elements.name.value.trim();
      if (!name) return warn(label("EnterName"));
      try {
        await saveTemplate(actor, pack, name, included);
      } catch (error) { warn(error); }
    }}],
    rejectClose: false
  });
}

function option(entry, description = entry.name) {
  const escape = foundry.utils.escapeHTML;
  return `<option value="${escape(entry._id)}">${escape(description)}</option>`;
}

async function saveTemplate(actor, pack, name, included) {
  const matches = (await pack.getIndex({fields: [`flags.${ID}.${inclusion}`]}))
    .filter(entry => entry.type === LOOT && entry.name === name);
  let replaceId;
  if (matches.length) {
    const select = matches.length > 1 ? `
      <div class="form-group"><label for="sgi-loot-replace">${attr("Replacement")}</label><div class="form-fields">
        <select id="sgi-loot-replace" name="replacement">${matches.map(entry => {
          const summary = includedSections(entry).map(section => label(sections[section])).join(", ");
          return option(entry, `${entry.name} · ${summary || entry._id} (${entry._id})`);
        }).join("")}</select>
      </div></div>` : "";
    const choice = await DialogV2.wait({
      classes: ["sbs-standard-swade-sheet"], position: {width: 480},
      window: {title: label("DuplicateTitle")},
      content: `<p>${attr("DuplicateName", {name})}</p>${select}`,
      buttons: [
        {action: "keep", label: label("KeepBoth")},
        {action: "replace", label: label("Replace"), callback: (_event, {form}) => ({id: form.elements.replacement?.value ?? matches[0]._id})},
        {action: "cancel", label: "Cancel", default: true}
      ], rejectClose: false
    });
    if (!choice || choice === "cancel") return;
    replaceId = choice.id;
  }
  if (pack.locked) throw new Error(label("PackLocked"));
  const settings = templateSettings(actor, included);
  if (replaceId) {
    const target = await pack.getDocument(replaceId);
    if (target?.type !== LOOT || target.name !== name) throw new Error(label("TemplateMissing"));
    await saveLootConfiguration(target, settings.loot, settings.appearance, settings.portrait, included);
    ui.notifications.info(label("Replaced", {name}));
  } else if (await pack.documentClass.create(actorData(name, settings, included), {pack: pack.collection})) {
    ui.notifications.info(label("Saved", {name}));
  }
}

export async function openLootTemplates(actor) {
  if (!game.user.isGM || (actor && (!actor.isOwner || actor.type !== LOOT))) return;
  if (actor?.pack === packId) return configureSections({actor, editing: true});

  const pack = await library();
  const index = await pack.getIndex({fields: [`flags.${ID}.${inclusion}`]});
  const entries = index.filter(entry => entry.type === LOOT && includedSections(entry).length)
    .sort((left, right) => left.name.localeCompare(right.name, game.i18n.lang));
  const counts = new Map();
  for (const {name} of entries) counts.set(name, (counts.get(name) ?? 0) + 1);
  const options = entries.map(entry => option(entry, counts.get(entry.name) > 1 ? `${entry.name} (${entry._id})` : entry.name)).join("");
  const buttons = [];
  if (entries.length) buttons.push({
    action: actor ? "apply" : "create", label: label(actor ? "Apply" : "CreateActor"), default: true,
    ...(actor && {icon: "fa-solid fa-check", class: "sgi-loot-template-apply"}),
    callback: async (_event, {form}) => {
      const template = await pack.getDocument(form.elements.template.value);
      if (template?.type !== LOOT) return warn(label("TemplateMissing"));
      const included = includedSections(template);
      if (!included.length) return warn(label("ChooseSections"));
      const settings = templateSettings(template, included);
      if (actor) {
        try {
          await saveLootConfiguration(actor, settings.loot, settings.appearance, settings.portrait);
          ui.notifications.info(label("Applied", {name: template.name}));
        } catch (error) { warn(error); }
      } else await pack.documentClass.create(actorData(template.name, settings), {renderSheet: true}).catch(warn);
    }
  });
  if (actor && !pack.locked) buttons.push({action: "saveTemplate", label: label("SaveAsTemplate", {name: actor.name})});
  buttons.push({action: "openPack", label: label("OpenPack"), callback: () => { pack.render(true); }});
  const result = await DialogV2.wait({
    classes: ["sbs-standard-swade-sheet", "sgi-loot-templates"],
    window: {title: label("Title")}, position: {width: 480},
    content: entries.length ? `
      <div class="form-group"><label for="sgi-loot-template">${attr("Template")}</label><div class="form-fields sgi-loot-template-row">
        <select id="sgi-loot-template" name="template">${options}</select>
      </div></div>` : `<p>${attr("Empty")}</p>`,
    render: (_event, dialog) => {
      const apply = dialog.element.querySelector(".sgi-loot-template-apply");
      if (apply) dialog.element.querySelector(".sgi-loot-template-row").append(apply);
    },
    buttons, rejectClose: false
  });
  if (result === "saveTemplate") return configureSections({actor, pack});
}

class LootTemplatesMenu extends ApplicationV2 {
  async render() {
    await openLootTemplates().catch(warn);
    return this;
  }
}

export function registerLootTemplates() {
  game.settings.registerMenu(ID, "lootTemplates", {
    name: label("Title"), label: label("TemplateButton"), hint: label("SettingsHint"),
    icon: "fa-solid fa-layer-group", type: LootTemplatesMenu, restricted: true
  });
}
