import { t as sbsI18n, a as sbsI18nAttribute } from "./i18n.mjs"
import {
   BUILTIN_TYPES,
   CONTAINER,
   DEFAULT_SLOTS,
   EVENTS,
   ID,
   MONEY,
   PAPER_DOLL_DEFAULT,
   baseSlots,
   hasInventory,
   paperDollConfiguration,
   settings,
   splitList,
} from "./model.mjs"
import { checkConfiguration, inventory, saveItemConfiguration, serialize, warn } from "./actions.mjs"
import { bindContainerPainter, containerPainter } from "./container-painter.mjs"
import { bindItemShapeEditor, itemShapeEditor } from "./item-shape-editor.mjs"
import { containerShape } from "./container-shape.mjs"
import {bulkCapacity, capitalizeLightBulk, bulkEnabled, bulkReductionMode, bulkValue, parseBulk} from "./bulk.mjs"
import { normalizeSoundDefaults, preloadInventorySounds } from "./sounds.mjs"
import { bindSoundFlagPicker } from "./sound-flag-input.mjs"
import {
   bindSlotDesigner,
   collectSlotGroups,
   layoutAttributes,
   readLayout,
} from "./slot-designer.mjs"

const { ApplicationV2, DialogV2 } = foundry.applications.api
const DOLL = `modules/${ID}/assets/paper-doll.svg`
const eventNames = {
   get drag() {
      return sbsI18n("swade-grid-inventory.UI.Pickup_0ab5431518")
   },
   get equip() {
      return sbsI18n("swade-grid-inventory.UI.Equip_885fd3041d")
   },
   get place() {
      return sbsI18n("swade-grid-inventory.UI.Placeingrid_03b5032728")
   },
   get open() {
      return sbsI18n("swade-grid-inventory.UI.Opencontainer_55f0e5f361")
   },
   get close() {
      return sbsI18n("swade-grid-inventory.UI.Closecontainer_888539af92")
   },
}
const unit = () =>
   game.settings.get("swade", "weightUnit") === "imperial" ? "lb" : "kg"
const escape = (value) => foundry.utils.escapeHTML(String(value ?? ""))
const formData = (button) => new FormData(button.form)
const dollEditors = new WeakMap()

export function paperDoll(actor) {
   const data = paperDollConfiguration(actor).paperDoll ?? {}
   return {
      image: data.image || DOLL,
      x: Number(data.x) || 0,
      y: Number(data.y) || 0,
      scale: Number(data.scale) || 100,
   }
}

export function paintDoll(image, { image: path, x, y, scale }) {
   if (image.getAttribute("src") !== path) image.src = path
   image.classList.toggle("sgi-default-doll", path === DOLL)
   image.style.transform = `translate(${x}%, ${y}%) scale(${scale / 100})`
}

function input(label, name, value, attributes = "") {
   return `<label><span>${label}</span><input name="${name}" value="${escape(value)}" ${attributes}></label>`
}

function file(label, name, type, value, placeholder = "") {
   return `<label><span>${label}</span><file-picker type="${type}" name="${name}" value="${escape(value)}"
    placeholder="${escape(placeholder)}"></file-picker></label>`
}

function soundInputs(sounds = {}, events = EVENTS) {
   return events
      .map((event) =>
         file(
            eventNames[event],
            event,
            "audio",
            sounds[event],
            "sfx/item*.ogg",
         ),
      )
      .join("")
}

function readSounds(root, events = EVENTS) {
   return Object.fromEntries(
      events.map((event) => [
         event,
         root.querySelector(`file-picker[name="${event}"]`).value.trim(),
      ]),
   )
}

function option(value, label) {
   return `<option value="${escape(value)}">${escape(label)}</option>`
}

function typeOptions() {
   const types = [
      ...new Set([
         ...BUILTIN_TYPES,
         ...Object.keys(CONFIG.Item.dataModels),
         "container",
         "money",
      ]),
   ]
   return types.map((type) => option(type, type)).join("")
}

function quantityRuleRow({
   kind = sbsI18n("swade-grid-inventory.UI.type_1303c06b0b"),
   match = "",
   limit = 1,
} = {}) {
   return `<div class="sgi-quantity-rule">
    <select aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Matchby_91d6f6c398")}"><option value="type" ${kind === "type" ? "selected" : ""}>${sbsI18n("swade-grid-inventory.UI.Type_baaddf70fb")}</option><option value="flag" ${kind === "flag" ? "selected" : ""}>${sbsI18n("swade-grid-inventory.UI.Flag_552127973f")}</option></select>
    <input class="sgi-quantity-match" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Typeorflag_06e057501a")}" placeholder="${sbsI18nAttribute("swade-grid-inventory.UI.consumableorpotion_f16e7501aa")}" value="${escape(match)}">
    <input class="sgi-quantity-max" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Maximumquantity_a9d1f8826b")}" type="number" min="1" step="1" value="${escape(limit)}">
    <button type="button" class="icon sgi-remove-quantity-rule" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Removequantitylimit_d8dc66e9d6")}"><i class="fa-solid fa-xmark"></i></button>
  </div>`
}

function slotRow(definition = {}) {
   const {
      id = "",
      label = "",
      types = [],
      icon = sbsI18n("swade-grid-inventory.UI.diamond_81c9d6128b"),
      iconImage = "",
      iconDisplay = "default",
      containerOnly = false,
      group = "",
   } = definition
   return `<div class="sgi-setting-row" data-slot-id="${escape(id)}"
    data-sgi-slot-key="${escape(id || foundry.utils.randomID())}" data-sgi-group="${escape(group)}" data-sgi-icon-display="${escape(iconDisplay)}"
    data-sgi-container-only="${Boolean(containerOnly)}" ${layoutAttributes(definition)}>
    <input type="text" class="slot-id" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.SlotID_d9042bb4b3")}" placeholder="${sbsI18nAttribute("swade-grid-inventory.UI.SlotID_d9042bb4b3")}" value="${escape(id)}" ${id ? "readonly" : ""}>
    <input type="text" class="slot-label" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Slotlabel_a7e09c7269")}" placeholder="${sbsI18nAttribute("swade-grid-inventory.UI.Displayname_2b7f6a84de")}" value="${escape(label)}" required>
    <input type="text" class="slot-types" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Acceptedtypesorflags_0762021399")}" placeholder="${sbsI18nAttribute("swade-grid-inventory.UI.Anyitem_71723b9111")}" value="${escape(types.join(", "))}">
    <input class="slot-icon" type="hidden" value="${escape(iconImage)}">
    <button type="button" class="icon sgi-slot-icon-picker" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Choosesloticon_868bde72af")}" data-tooltip-text="${sbsI18nAttribute("swade-grid-inventory.UI.Choosesloticon_868bde72af")}">
      ${iconImage ? `<img src="${escape(iconImage)}" alt="">` : `<i class="fa-solid fa-${escape(icon)}"></i>`}
    </button>
    <button type="button" class="icon sgi-slot-options" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.SlotSettings")}" data-tooltip-text="${sbsI18nAttribute("swade-grid-inventory.UI.SlotSettings")}"><i class="fa-solid fa-gear"></i></button>
    <button type="button" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Removeslot_8c09755dcb")}" class="icon sgi-remove"><i class="fa-solid fa-xmark"></i></button>
  </div>`
}

function slotsEditor(definitions, title, { help, attachments = false } = {}) {
   return `<fieldset class="sgi-slot-settings" ${attachments ? "data-sgi-attachments" : ""}>
    <legend>${title}</legend>${help ? `<p class="hint">${help}</p>` : ""}
    <div class="sgi-setting-row sgi-row-labels"><span>${sbsI18n("swade-grid-inventory.UI.SlotID_d9042bb4b3")}</span><span>${sbsI18n("swade-grid-inventory.UI.Label_0e66373f45")}</span><span>${sbsI18n("swade-grid-inventory.UI.Acceptedtypesorflags_0762021399")}</span><span>${sbsI18n("swade-grid-inventory.UI.Icon_a35abcd6da")}</span></div>
    <div class="sgi-setting-rows">${definitions.map(slotRow).join("")}</div>
    <button type="button" class="sgi-add"><i class="fa-solid fa-plus"></i> ${sbsI18n("swade-grid-inventory.UI.Addslot_21ac8a985a")}</button>
  </fieldset>`
}

function bindRows(editor, row, redraw = () => {}) {
   editor.addEventListener("input", (event) => {
      if (event.target.matches(".slot-label")) redraw()
   })
   editor.addEventListener("click", (event) => {
      if (event.target.closest(".sgi-remove")) {
         event.target.closest(".sgi-setting-row").remove()
         redraw()
      }
      if (event.target.closest(".sgi-add")) {
         const rows = editor.querySelector(".sgi-setting-rows")
         rows.insertAdjacentHTML("beforeend", row())
         rows.lastElementChild.querySelector("input").focus()
         redraw()
      }
      const icon = event.target.closest(".sgi-slot-icon-picker")
      const options = event.target.closest(".sgi-slot-options")
      if (options) void editSlotOptions(options.closest(".sgi-setting-row"), editor.hasAttribute("data-sgi-attachments"))
      if (icon) {
         const field = icon
            .closest(".sgi-setting-row")
            .querySelector(".slot-icon")
         void new CONFIG.ux.FilePicker({
            type: "image",
            current: field.value,
            callback: (path) => {
               field.value = path
               const img = icon.ownerDocument.createElement("img")
               img.src = path
               img.alt = ""
               icon.replaceChildren(img)
               redraw()
            },
         }).render({
            force: true,
            window: { windowId: icon.ownerDocument.defaultView.id },
         })
      }
   })
}

function editSlotOptions(row, attachments) {
   const prefix = "swade-grid-inventory.UI."
   const choices = [
      ["default", "SlotIconDefault"],
      ["fit", "SlotIconFit"],
      ["replace", "SlotIconReplace"],
   ]
   const current = row.dataset.sgiIconDisplay
   return editDialog(sbsI18n(prefix + "SlotSettings"), `<label>
      <span>${sbsI18n(prefix + "SlotIconDisplay")}</span>
      <select name="iconDisplay">
         ${choices.map(([value, key]) => `<option value="${value}" ${value === current ? "selected" : ""}>${sbsI18n(prefix + key)}</option>`).join("")}
      </select>
   </label>${attachments ? `<label class="sgi-check">
      <input type="checkbox" name="containerOnly" ${row.dataset.sgiContainerOnly === "true" ? "checked" : ""}>
      ${sbsI18n(prefix + "SlotContainerOnly")}
   </label>` : ""}`, {
      width: 350,
      save: values => {
         row.dataset.sgiIconDisplay = values.get("iconDisplay")
         if (attachments) row.dataset.sgiContainerOnly = String(values.has("containerOnly"))
      },
   })
}

function collectSlots(editor, existing = [], saveLayout = false) {
   const known = new Map(
      [...DEFAULT_SLOTS, ...existing].map((slot) => [slot.id, slot]),
   )
   const ids = new Set()
   return [
      ...editor.querySelectorAll(".sgi-setting-rows .sgi-setting-row"),
   ].map((row) => {
      const label = row.querySelector(".slot-label").value.trim()
      const id = (row.querySelector(".slot-id").value.trim() || label)
         .toLowerCase()
         .replace(/[^a-z0-9_-]+/g, "-")
         .replace(/^-+|-+$/g, "")
      const types = splitList(row.querySelector(".slot-types").value)
      const iconImage = row.querySelector(".slot-icon").value
      if (!id || !label)
         throw new Error(
            sbsI18n("swade-grid-inventory.UI.GiveeachslotauniqueID_d006ecc61c"),
         )
      if (ids.has(id))
         throw new Error(
            sbsI18n("swade-grid-inventory.UI.DuplicateslotID_c136f04b07", {
               p0: id,
            }),
         )
      ids.add(id)
      const base = known.get(id)
      return {
         ...base,
         ...(saveLayout ? readLayout(row) : {}),
         ...(editor.hasAttribute("data-sgi-attachments") ? {containerOnly: row.dataset.sgiContainerOnly === "true"} : {}),
         id,
         label,
         types,
         iconImage,
         iconDisplay: row.dataset.sgiIconDisplay,
      }
   })
}

function editDialog(title, content, { render, save, width = 560 } = {}) {
   return DialogV2.prompt({
      classes: ["sgi-dialog", "sbs-standard-swade-sheet"],
      window: { title, resizable: true },
      position: { width },
      form: { closeOnSubmit: false },
      content: `<div class="sgi-config">${content}</div>`,
      ok: {
         label: sbsI18n("swade-grid-inventory.UI.Save_1509f561f2"),
         callback: async (_event, button, dialog) => {
            try {
               await save(formData(button), button.form)
               await dialog.close({ submitted: true })
            } catch (error) {
               warn(error)
            }
         },
      },
      render: (_event, dialog) => render?.(dialog.element, dialog),
   })
}

export function isPaperDollOpen(app) {
   return dollEditors.has(app)
}

export async function editPaperDoll(actor, app, anchor) {
   const open = dollEditors.get(app)
   if (open) return open.close()
   const rect = anchor.getBoundingClientRect()
   const available = anchor.ownerDocument.defaultView.innerWidth
   const width = Math.min(690, available - 16)
   const right = available - rect.right - 10
   const left = rect.left - 10
   const position = Math.max(right, left) >= width
      ? { width, left: right >= width ? rect.right + 8 : rect.left - width - 8 }
      : { width }
   const dialog = paperDollEditor(actor, position)
   const forget = () => {
      if (dollEditors.get(app) === dialog) dollEditors.delete(app)
      app.element
         ?.querySelector(".sgi-configure-doll")
         ?.setAttribute("aria-expanded", "false")
   }
   dialog.addEventListener("close", forget, { once: true })
   dollEditors.set(app, dialog)
   anchor.setAttribute("aria-expanded", "true")
   try {
      await app.renderChild(dialog, { force: true })
   } catch (error) {
      forget()
      throw error
   }
}

function paperDollEditor(actor, position) {
   const data = paperDoll(actor)
   const { slots, slotGroups } = paperDollConfiguration(actor)
   const editCapacity = actor && bulkEnabled() && game.user.isGM
   const content = `<div class="sgi-config">
  ${actor ? "" : `<p class="hint">${sbsI18n("swade-grid-inventory.UI.DefaultPaperDollHint")}</p>`}
  <div class="sgi-doll-designer">
  <fieldset>
    <legend>${sbsI18n("swade-grid-inventory.UI.Paperdollimage_cdd07c3225")}</legend>
    ${file("Image", "image", "image", data.image)}
    <div class="sgi-image-preview" tabindex="0" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Paperdollpositionandscale_00d7bc558f")}"
      data-tooltip-text="${sbsI18nAttribute("swade-grid-inventory.UI.DragtomoveScrolltoscale_b39d24d223")}"><img alt="${sbsI18nAttribute("swade-grid-inventory.UI.Paperdollpreview_b44d11f765")}" draggable="false"></div>
  </fieldset>
  <fieldset class="sgi-slot-designer">
    <legend>${sbsI18n("swade-grid-inventory.UI.Slotlayout_bbf8c79ab5")}</legend>
    <p class="hint">${sbsI18n("swade-grid-inventory.UI.PositionEquipmentSlots")}</p>
    <div class="sgi-designer-board" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Paperdollslotlayout_ecba8f3508")}">
      <div class="sgi-doll-art"><img class="sgi-designer-art" alt="" draggable="false"></div>
    </div>
    <div class="sgi-designer-tray">
      <span>${sbsI18n("swade-grid-inventory.UI.Unpositioned_04c02b2905")}</span>
      <div class="sgi-designer-unpositioned"></div>
    </div>
  </fieldset>
  </div>
  ${editCapacity ? `<fieldset><legend>${sbsI18n("swade-grid-inventory.Bulk.CarryCapacity")}</legend><div class="sgi-fields-3">
    ${input(sbsI18n("swade-grid-inventory.Bulk.Adjustment"), "capacityAdjustment", actor.flags?.[ID]?.bulkCapacity?.adjustment ?? 0, 'type="number" step="1"')}
    ${input(sbsI18n("swade-grid-inventory.Bulk.ThresholdOverride"), "capacityEncumbered", actor.flags?.[ID]?.bulkCapacity?.encumbered ?? "", 'type="number" min="0" step="1"')}
    ${input(sbsI18n("swade-grid-inventory.Bulk.MaximumOverride"), "capacityMaximum", actor.flags?.[ID]?.bulkCapacity?.maximum ?? "", 'type="number" min="0" step="1"')}
  </div></fieldset>` : ""}
  <fieldset class="sgi-designer-groups">
    <legend>${sbsI18n("swade-grid-inventory.UI.Slotgroups_89124e689a")}</legend>
    <div class="sgi-designer-group-list"></div>
    <button type="button" class="sgi-add-group"><i class="fa-solid fa-plus"></i> ${sbsI18n("swade-grid-inventory.UI.Addslotgroup_d4be31fe43")}</button>
  </fieldset>
  ${slotsEditor(slots, sbsI18n("swade-grid-inventory.UI.Equipmentslots_6e79bc0fa3"), {help: sbsI18n("swade-grid-inventory.UI.Separatetypesandflagswithcommas_fcafb11a52")})}
  <button type="button" class="sgi-reset-slots">${sbsI18n("swade-grid-inventory.UI.Restoredefaultslots_f5fe140492")}</button></div>`
   let saving = false
   const dialog = new DialogV2({
      classes: ["sgi-dialog", "sbs-standard-swade-sheet"],
      window: {
         title: sbsI18n(
            actor ? "swade-grid-inventory.UI.ConfigurePaperDoll_f6da9366dd" : "swade-grid-inventory.UI.DefaultPaperDoll",
         ),
         resizable: true,
      },
      form: { closeOnSubmit: false },
      position,
      content,
      buttons: [
         ...(actor ? [] : [{
            action: "apply-all",
            label: sbsI18n("swade-grid-inventory.UI.ApplyPaperDollToAll"),
            callback: (_event, button) => save(button.form, true),
         }]),
         {
            action: "save",
            label: sbsI18n("swade-grid-inventory.UI.Save_1509f561f2"),
            default: true,
            callback: (_event, button) => save(button.form),
         },
      ],
   })
   async function save(form, applyAll = false) {
      if (saving) return
      saving = true
      try {
         const layout = {
            slots: collectSlots(form.querySelector(".sgi-slot-settings"), slots, true),
            slotGroups: collectSlotGroups(form),
            paperDoll: {
               ...data,
               image:
                  form
                     .querySelector('file-picker[name="image"]')
                     .value.trim() || DOLL,
            },
         }
         if (!actor) {
            if (applyAll && !await confirmDefaultPaperDoll()) return
            await saveDefaultPaperDoll(layout, applyAll)
            await dialog.close({ submitted: true })
            return
         }
         const changes = Object.fromEntries(Object.entries(layout).map(([key, value]) => [`flags.${ID}.${key}`, value]))
         if (editCapacity) {
            const values = new FormData(form)
            changes[`flags.${ID}.bulkCapacity`] = {
               adjustment: Number(values.get("capacityAdjustment")) || 0,
               encumbered: values.get("capacityEncumbered") === "" ? null : Number(values.get("capacityEncumbered")),
               maximum: values.get("capacityMaximum") === "" ? null : Number(values.get("capacityMaximum")),
            }
         }
         await serialize(actor, async () => {
            checkConfiguration(actor, layout.slots)
            await actor.update(changes)
         })
         await dialog.close({ submitted: true })
      } catch (error) {
         warn(error)
      } finally {
         saving = false
      }
   }
   dialog.addEventListener(
      "render",
      () => {
         const root = dialog.element
         const designer = bindSlotDesigner(root, slotGroups)
         dialog.addEventListener("close", bindDollPreview(root, data), {
            once: true,
         })
         const editor = root.querySelector(".sgi-slot-settings")
         bindRows(editor, slotRow, designer.draw)
         root
            .querySelector(".sgi-reset-slots")
            .addEventListener("click", () => {
               const defaults = actor ? paperDollConfiguration() : { slots: DEFAULT_SLOTS, slotGroups: [] }
               editor.querySelector(".sgi-setting-rows").innerHTML =
                  defaults.slots.map(slotRow).join("")
               designer.reset(defaults.slotGroups)
            })
      },
      { once: true },
   )
   return dialog
}

function confirmDefaultPaperDoll() {
   return DialogV2.confirm({
      classes: ["sgi-dialog", "sbs-standard-swade-sheet"],
      window: { title: sbsI18n("swade-grid-inventory.UI.ApplyPaperDollToAll") },
      content: `<p>${sbsI18n("swade-grid-inventory.UI.ApplyPaperDollConfirmation")}</p>`,
      modal: true,
      rejectClose: false,
      yes: { label: sbsI18n("swade-grid-inventory.UI.ApplyPaperDollToAll") },
   })
}

async function saveDefaultPaperDoll(layout, applyAll) {
   const characters = game.actors.filter(actor => actor.type === "character")
   const affected = characters.filter(actor => applyAll || actor.flags?.[ID]?.slots == null)
   for (const scene of game.scenes) {
      for (const token of scene.tokens) {
         if (token.actorLink || token.baseActor?.type !== "character") continue
         const actor = token.actor
         if (!actor) continue
         const ownSlots = applyAll ? token.delta?.flags?.[ID]?.slots : actor.flags?.[ID]?.slots
         if (ownSlots == null) affected.push(actor)
      }
   }
   // Check every affected inventory before changing the shared layout.
   for (const actor of affected) {
      try {
         checkConfiguration(actor, layout.slots)
      } catch (error) {
         throw new Error(sbsI18n("swade-grid-inventory.UI.PaperDollConfigurationConflict", { name: actor.name, reason: error.message }))
      }
   }

   await game.settings.set(ID, PAPER_DOLL_DEFAULT, layout)
   if (!applyAll) return
   const keys = Object.keys(layout)
   const changes = characters.flatMap(actor => {
      const fields = keys.filter(key => Object.hasOwn(actor.flags?.[ID] ?? {}, key))
      return fields.length ? [{
         _id: actor.id,
         ...Object.fromEntries(fields.map(key => [`flags.${ID}.-=${key}`, null])),
      }] : []
   })
   if (changes.length) {
      const updated = await CONFIG.Actor.documentClass.updateDocuments(changes)
      if (updated.length !== changes.length) throw new Error(sbsI18n("swade-grid-inventory.UI.PaperDollApplyIncomplete"))
   }
   ui.notifications.info(sbsI18n("swade-grid-inventory.UI.PaperDollApplied", { count: characters.length }))
}

function refreshDefaultPaperDoll() {
   if (!game.ready) return
   const tokens = globalThis.canvas?.scene?.tokens.map(token => token.actor).filter(Boolean) ?? []
   for (const actor of new Set([...game.actors, ...tokens])) {
      if (actor.type !== "character") continue
      const flags = actor.flags?.[ID]
      if (flags?.slots && flags?.slotGroups && flags?.paperDoll) continue
      actor.reset()
      actor.render(false)
      if (!flags?.slots) Hooks.callAll("swadeGridInventoryCarrySettingsChanged", actor)
   }
}

function bindDollPreview(root, data) {
   const preview = root.querySelector(".sgi-image-preview")
   const images = [
      preview.firstElementChild,
      root.querySelector(".sgi-designer-art"),
   ]
   const file = root.querySelector('file-picker[name="image"]')
   const refresh = () => {
      for (const image of images)
         paintDoll(image, { ...data, image: file.value?.trim() || DOLL })
   }
   const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
   let start
   const page = root.ownerDocument.documentElement
   const endPan = () => {
      start = null
      page.classList.remove("sgi-doll-panning")
   }
   file.addEventListener("input", refresh)
   file.addEventListener("change", refresh)
   preview.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      preview.focus({ preventScroll: true })
      preview.setPointerCapture(event.pointerId)
      start = { x: event.clientX, y: event.clientY, left: data.x, top: data.y }
      page.classList.add("sgi-doll-panning")
      game.tooltip.deactivate()
   })
   preview.addEventListener("pointermove", (event) => {
      if (!start || !preview.hasPointerCapture(event.pointerId)) return
      data.x = clamp(
         start.left + (100 * (event.clientX - start.x)) / preview.clientWidth,
         -100,
         100,
      )
      data.y = clamp(
         start.top + (100 * (event.clientY - start.y)) / preview.clientHeight,
         -100,
         100,
      )
      refresh()
   })
   preview.addEventListener("lostpointercapture", endPan)
   preview.addEventListener(
      "wheel",
      (event) => {
         if (!event.deltaY) return
         event.preventDefault()
         data.scale = clamp(
            data.scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1),
            10,
            400,
         )
         refresh()
      },
      { passive: false },
   )
   preview.addEventListener("keydown", (event) => {
      const offsets = {
         ArrowLeft: [-2, 0],
         ArrowRight: [2, 0],
         ArrowUp: [0, -2],
         ArrowDown: [0, 2],
      }
      if (offsets[event.key]) {
         const [x, y] = offsets[event.key]
         data.x = clamp(data.x + x, -100, 100)
         data.y = clamp(data.y + y, -100, 100)
      } else if (["+", "-", "="].includes(event.key)) {
         data.scale = clamp(
            data.scale + (event.key === "-" ? -10 : 10),
            10,
            400,
         )
      } else return
      event.preventDefault()
      refresh()
   })
   refresh()
   return endPan
}

export function editItem(item) {
   const data = settings(item)
   const container = data.container ?? {}
   const portable = item.type === CONTAINER
   const vault = item.flags?.["swade-better-setting"]?.partyStorageRoot
   const list = portable && container.layout === "list"
   const events = portable ? [...EVENTS, "open", "close"] : EVENTS
   const bulk = bulkEnabled()
   const bulkFields = bulk ? `<fieldset><legend>${sbsI18n("swade-grid-inventory.Bulk.Label")}</legend>
     <div class="sgi-fields-2">
       ${input(sbsI18n("swade-grid-inventory.Bulk.Label"), "bulkValue", capitalizeLightBulk(data.bulk?.value) ?? "", `placeholder="${bulkValue(item) === 0.1 ? "L" : bulkValue(item)}"`)}
       ${game.settings.get(ID, "equippedWeight") ? input(sbsI18n("swade-grid-inventory.Bulk.Equipped"), "bulkEquipped", capitalizeLightBulk(data.bulk?.equipped) ?? "") : ""}
       ${input(sbsI18n("swade-grid-inventory.Bulk.PerQuantity"), "bulkPer", data.bulk?.per ?? 1, 'type="number" min="1" step="1"')}
     </div><p class="hint">${sbsI18n("swade-grid-inventory.Bulk.InputHint")}</p></fieldset>` : ""
   let paintedShape, footprint
   const content = `<fieldset>
    <legend>${sbsI18n("swade-grid-inventory.UI.Size_1af8519073")}</legend>
    ${itemShapeEditor}
    <div class="sgi-fields-2">
      ${input("Width (cells)", sbsI18n("swade-grid-inventory.UI.width_dec0f004ea"), data.width ?? 1, sbsI18n("swade-grid-inventory.UI.typenumbermin1max50_3b2e8aaaa2"))}
      ${input("Height (cells)", sbsI18n("swade-grid-inventory.UI.height_39e0f5efdc"), data.height ?? 1, sbsI18n("swade-grid-inventory.UI.typenumbermin1max50_3b2e8aaaa2"))}
      ${input(sbsI18n("swade-grid-inventory.UI.Customtype_2e67d6c7a1"), sbsI18n("swade-grid-inventory.UI.customType_b1fe4fe42c"), data.customType, sbsI18n("swade-grid-inventory.UI.placeholderpotion_f52faaf60f"))}
      ${input(sbsI18n("swade-grid-inventory.UI.EquipmentslotIDs_6f762505c6"), sbsI18n("swade-grid-inventory.UI.slot_6558838331"), data.slot, sbsI18n("swade-grid-inventory.UI.listsgislotidsplaceholderbelt_a5a2fb2379"))}
    </div>
    <label class="sgi-check"><input type="checkbox" name="fillImage" ${data.fillImage ? "checked" : ""}> ${sbsI18n("swade-grid-inventory.UI.Fillgridsquareswiththeitem_dc29089674")}</label>
    <datalist id="sgi-slot-ids">${[...new Set([...DEFAULT_SLOTS, ...paperDollConfiguration().slots, ...(item.parent?.type === "character" ? baseSlots(item.parent) : [])].map((slot) => slot.id))].map((id) => option(id, id)).join("")}</datalist>
    ${input(sbsI18n("swade-grid-inventory.UI.Flagtags_15e87cd7fa"), sbsI18n("swade-grid-inventory.UI.tags_978c2f8941"), data.tags?.join(", "), sbsI18n("swade-grid-inventory.UI.placeholderpotionhealing_d0bcdbb393"))}
  </fieldset>
  ${bulkFields}<fieldset>
    <legend>${sbsI18n("swade-grid-inventory.UI.Container_0c7823e8c7")}</legend>
    ${
       portable
          ? `<label><span>${sbsI18n("swade-grid-inventory.UI.Inventorylayout_e397eb1a67")}</span><select name="layout">
      <option value="grid" ${list ? "" : "selected"}>${sbsI18n("swade-grid-inventory.UI.Grid_0d7d12ac62")}</option>
      <option value="list" ${list ? "selected" : ""}>${sbsI18n("swade-grid-inventory.UI.List_6f202f54a7")}</option>
    </select></label>`
          : `<label class="sgi-check"><input type="checkbox" name="container" ${container.enabled ? "checked" : ""}> ${sbsI18n("swade-grid-inventory.UI.Providesstoragewhileequipped_5f4e44ec09")}</label>`
    }
    <div class="sgi-container-fields" ${portable || container.enabled ? "" : "hidden"}>
      ${
         portable
            ? `<div class="sgi-fields-2">
        ${[
           [
              sbsI18n("swade-grid-inventory.UI.Visibility_7448611d5f"),
              "visibility",
           ],
           [
              sbsI18n("swade-grid-inventory.UI.Accessibility_d3368cbffe"),
              "accessibility",
           ],
        ]
           .map(
              ([label, key]) =>
                 `<label><span>${label}</span><select name="${key}" ${vault ? "disabled" : ""}>
            <option value="public" ${container[key] !== "private" ? "selected" : ""}>${sbsI18n("swade-grid-inventory.UI.Public_591935b15b")}</option>
            <option value="private" ${container[key] === "private" ? "selected" : ""}>${sbsI18n("swade-grid-inventory.UI.Private_c63eb6720c")}</option>
          </select></label>`,
           )
           .join("")}
      </div>${vault ? `<p class="hint">${sbsI18n("swade-grid-inventory.UI.Changevaultaccessintheparty_375cbfbbba")}</p>` : ""}`
            : ""
      }
      <div class="sgi-container-shape" ${list ? "hidden" : ""}>
        ${containerPainter}
      </div>
      <div class="sgi-fields-2">
        <div class="sgi-container-outline" ${list ? "hidden" : ""}>${input("Outline", sbsI18n("swade-grid-inventory.UI.color_74284d9dcb"), container.color ?? "#58a79c", sbsI18n("swade-grid-inventory.UI.typecolor_43ea3922b2"))}</div>
        ${bulk ? input(sbsI18n("swade-grid-inventory.Bulk.Capacity"), "bulkLimit", bulkCapacity(container), 'type="number" min="0" step="0.1"') : input(`Weight limit (${unit()})`, "limit", container.limit ?? 0, sbsI18n("swade-grid-inventory.UI.typenumbermin0stepany_d3e53eb6de"))}
        ${bulk ? `<label><span>${sbsI18n("swade-grid-inventory.Bulk.Reduction")}</span><select name="bulkReduction">
          ${["none", "flat", "percent"].map(mode => `<option value="${mode}" ${bulkReductionMode(container) === mode ? "selected" : ""}>${sbsI18n(`swade-grid-inventory.Bulk.Reduction_${mode}`)}</option>`).join("")}
        </select></label>
        ${input(sbsI18n("swade-grid-inventory.Bulk.Ignored"), "bulkIgnored", container.bulkIgnored ?? 0, 'type="number" min="0" step="0.1"')}
        ${input(sbsI18n("swade-grid-inventory.Bulk.ContentsPercent"), "bulkFactor", (container.bulkFactor ?? container.factor ?? 1) * 100, 'type="number" min="0" max="100"')}
        <label class="sgi-check"><input type="checkbox" name="bulkWhileNested" ${container.bulkWhileNested ? "checked" : ""}>${sbsI18n("swade-grid-inventory.Bulk.WhileNested")}</label>` : portable ? input(sbsI18n("swade-grid-inventory.UI.Contentsweight_1a6fa20647"), "factor", (container.factor ?? 1) * 100, sbsI18n("swade-grid-inventory.UI.typenumbermin0max100_3237991a95")) : ""}
      </div>
      <details class="sgi-quantity-limits">
        <summary>${sbsI18n("swade-grid-inventory.UI.Quantitylimits_beae0ad710")}</summary>
        ${input(sbsI18n("swade-grid-inventory.UI.Maximumcombinedquantity_7ded51e7d1"), sbsI18n("swade-grid-inventory.UI.quantityLimit_33dec3c9c1"), container.quantityLimit ?? 0, sbsI18n("swade-grid-inventory.UI.typenumbermin0step1_c0fa527962"))}
        <p class="hint">${sbsI18n("swade-grid-inventory.UI.0meansunlimitedStackquantitiesare_d2437d6d06")}</p>
        <div class="sgi-quantity-rules">${(container.quantityRules ?? []).map(quantityRuleRow).join("")}</div>
        <button type="button" class="sgi-add-quantity-rule"><i class="fa-solid fa-plus"></i> ${sbsI18n("swade-grid-inventory.UI.Addtypeorflaglimit_37e11043a1")}</button>
      </details>
      ${input(sbsI18n("swade-grid-inventory.UI.Acceptedtypes_e4f5b874f9"), sbsI18n("swade-grid-inventory.UI.types_8d8460221b"), container.types?.join(", "), sbsI18n("swade-grid-inventory.UI.placeholdergearconsumablemoneylistsgi_19d583b135"))}
      <datalist id="sgi-item-types">${typeOptions()}</datalist>
      ${input(sbsI18n("swade-grid-inventory.UI.Acceptedflags_6d95bb391a"), sbsI18n("swade-grid-inventory.UI.flags_2934fb49d6"), container.flags?.join(", "), sbsI18n("swade-grid-inventory.UI.placeholderpotionscopekeyvalue_0e3031f04d"))}
      <p class="hint">${sbsI18n("swade-grid-inventory.UI.Anitemcanmatchanylisted_f439abae12")}</p>
      ${bulk ? `<p class="hint">${sbsI18n("swade-grid-inventory.Bulk.CapacityHint")}</p>` : portable ? `<p class="hint">${sbsI18n("swade-grid-inventory.UI.Theweightlimitappliesbeforethis_584676bd5d")}</p>` : ""}
    </div>
  </fieldset>
  ${slotsEditor(data.slots ?? [], sbsI18n("swade-grid-inventory.UI.Attachmentslots_241e177737"), {attachments: true})}
  <fieldset><legend>${sbsI18n("swade-grid-inventory.UI.Itemsounds_50caa6c31a")}</legend>
    <div class="sgi-fields-3">${soundInputs(data.sounds, events)}</div>
  </fieldset>`
   return editDialog(`${item.name} · Inventory Settings`, content, {
      render: (root, dialog) => {
         for (const field of root.querySelectorAll('[name="bulkValue"], [name="bulkEquipped"]')) {
            field.addEventListener("input", () => {
               const text = capitalizeLightBulk(field.value)
               if (text !== field.value) field.value = text
            })
         }
         footprint = bindItemShapeEditor(root, item, data)
         bindSoundFlagPicker(() => root.querySelector('[name="tags"]'), {inventoryTags: true, sheet: dialog})
         paintedShape = bindContainerPainter(root, container)
         const enabled = root.querySelector('[name="container"]')
         const fields = root.querySelector(".sgi-container-fields")
         const toggle = () => {
            fields.hidden = !enabled.checked
            for (const field of fields.querySelectorAll("input"))
               field.disabled = !enabled.checked
         }
         if (enabled) {
            enabled.addEventListener("change", toggle)
            toggle()
         }
         const layout = root.querySelector('[name="layout"]')
         layout?.addEventListener("change", () => {
            for (const control of root.querySelectorAll(
               ".sgi-container-shape, .sgi-container-outline",
            )) {
               control.hidden = layout.value === "list"
            }
         })
         bindRows(root.querySelector(".sgi-slot-settings"), slotRow)
         const quantity = root.querySelector(".sgi-quantity-limits")
         quantity.addEventListener("click", (event) => {
            if (event.target.closest(".sgi-add-quantity-rule")) {
               quantity
                  .querySelector(".sgi-quantity-rules")
                  .insertAdjacentHTML("beforeend", quantityRuleRow())
            }
            event.target
               .closest(".sgi-remove-quantity-rule")
               ?.closest(".sgi-quantity-rule")
               .remove()
         })
      },
      save: (values, form) => {
         if (bulk && [values.get("bulkValue"), values.get("bulkEquipped")].some(value => Number.isNaN(parseBulk(value)))) throw new Error(sbsI18n("swade-grid-inventory.Bulk.Invalid"))
         const enabled = portable || values.has("container")
         const layout = values.get("layout") === "list" ? "list" : "grid"
         const config = {
            ...data,
            ...(bulk ? {bulk: {...data.bulk, value: capitalizeLightBulk(values.get("bulkValue").trim()),
              ...(values.has("bulkEquipped") ? {equipped: capitalizeLightBulk(values.get("bulkEquipped").trim())} : {}), per: Number(values.get("bulkPer")) || 1}} : {}),
            ...footprint(),
            fillImage: values.has("fillImage"),
            customType: values.get("customType").trim().toLowerCase(),
            slot: splitList(values.get("slot").toLowerCase()).join(", "),
            tags: splitList(values.get("tags")?.toLowerCase()),
            sounds: readSounds(form, events),
            slots: collectSlots(
               form.querySelector(".sgi-slot-settings"),
               data.slots,
            ),
            container: {
               ...container,
               ...(bulk ? {bulkLimit: Number(values.get("bulkLimit")) || 0,
                 bulkReduction: values.get("bulkReduction"), bulkIgnored: Number(values.get("bulkIgnored")) || 0,
                 bulkWhileNested: values.has("bulkWhileNested"), bulkFactor: Number(values.get("bulkFactor")) / 100} : {}),
               ...(enabled ? paintedShape() : containerShape(container)),
               color: values.get("color") ?? container.color ?? "#58a79c",
               limit: Number(values.get("limit") ?? container.limit) || 0,
               types: values.has("types")
                  ? splitList(values.get("types")?.toLowerCase())
                  : (container.types ?? []),
               flags: values.has("flags")
                  ? splitList(values.get("flags"))
                  : (container.flags ?? []),
               quantityLimit: values.has("quantityLimit")
                  ? Number(values.get("quantityLimit")) || 0
                  : (container.quantityLimit ?? 0),
               quantityRules: [
                  ...form.querySelectorAll(".sgi-quantity-rule"),
               ].map((row) => {
                  const match = row
                     .querySelector(".sgi-quantity-match")
                     .value.trim()
                  const limit =
                     row.querySelector(".sgi-quantity-max").valueAsNumber
                  if (!match || !Number.isSafeInteger(limit) || limit < 1)
                     throw new Error(
                        sbsI18n(
                           "swade-grid-inventory.UI.Giveeachquantityruleatype_fe894064d6",
                        ),
                     )
                  return {
                     kind: row.querySelector("select").value,
                     match,
                     limit,
                  }
               }),
               ...(portable
                  ? {
                       layout,
                       factor: Number(values.get("factor") ?? (container.factor ?? 1) * 100) / 100,
                       visibility:
                          values.get("visibility") ??
                          container.visibility ??
                          "public",
                       accessibility:
                          values.get("accessibility") ??
                          container.accessibility ??
                          "public",
                    }
                  : {}),
               enabled,
            },
         }
         const actor = item.parent
         if (!hasInventory(actor) && actor?.type !== "npc") return saveItemConfiguration(actor, item, config, [])
         return serialize(actor, async () => {
            const current = actor.items.get(item.id)
            if (!current)
               throw new Error(
                  sbsI18n(
                     "swade-grid-inventory.UI.Thisitemwasremoved_42d7901277",
                  ),
               )
            const edited = {
               id: current.id,
               name: current.name,
               type: current.type,
               system: current.system,
               isPhysicalItem: current.isPhysicalItem,
               flagSource: current,
               flags: {
                  ...current.flags,
                  [ID]: { ...current.flags[ID], item: config },
               },
            }
            const original = inventory(actor)
            const updates = checkConfiguration(actor, baseSlots(actor), edited, {relocateAttachments: true})
            const moved = updates.filter(({_id}) =>
               original.attachmentSlots.get(original.placements.get(_id)?.slot)?.parent.id === current.id)
               .map(({_id}) => original.items.get(_id).name)
            await saveItemConfiguration(actor, current, config, updates)
            if (moved.length) ui.notifications.info(sbsI18n("swade-grid-inventory.UI.AttachmentsRelocated", {items: moved.join(", ")}))
         })
      },
   })
}

export async function createItem(actor, onAdded) {
   const setting = game.modules.get("swade-better-setting")?.api
   if (setting?.openItemBrowser && ["character", "npc"].includes(actor.type)) {
      await setting.openItemBrowser(actor, "gear", {onAdded})
      return false
   }
   const builder = setting?.openInventoryItemBuilder
   if (builder) return builder(actor)
   const choices = [...BUILTIN_TYPES, CONTAINER].filter(type => CONFIG.Item.dataModels[type])
      .map((type) =>
         option(type, game.i18n.localize(CONFIG.Item.typeLabels[type] ?? type)),
      )
      .join("")
   return DialogV2.prompt({
      classes: ["sbs-standard-swade-sheet"],
      window: {
         title: sbsI18n("swade-grid-inventory.UI.AddInventoryItem_795d1ad848"),
      },
      content: `<label>${sbsI18n("swade-grid-inventory.UI.Itemtype_5b71c546c6")} <select name="type">${choices}</select></label>`,
      ok: {
         label: sbsI18n("swade-grid-inventory.UI.Create_4759498ac2"),
         callback: (event, button) =>
            serialize(actor, async () => {
               const type = formData(button).get("type")
               const name = CONFIG.Item.documentClass.defaultName({
                  type,
                  parent: actor,
               })
               await actor.createEmbeddedDocuments("Item", [{ type, name }], {
                  renderSheet: true,
               })
               return true
            }),
      },
   })
}

function soundRule(rule = {}) {
   return `<div class="sgi-setting-row sgi-sound-row">
    ${input(sbsI18n("swade-grid-inventory.UI.Itemflag_9fa82c503b"), sbsI18n("swade-grid-inventory.UI.flag_807d0fbcae"), rule.flag, sbsI18n("swade-grid-inventory.UI.placeholderBlankforallitems_7fe3c11165"))}
    ${soundInputs(rule)}
    <button type="button" aria-label="${sbsI18nAttribute("swade-grid-inventory.UI.Removesoundrule_7dd9e803b1")}" class="icon sgi-remove"><i class="fa-solid fa-xmark"></i></button>
  </div>`
}

class SoundRules extends ApplicationV2 {
   async render() {
      const label = "swade-grid-inventory.UI.DefaultSounds"
      const content = `<div class="sgi-setting-row sgi-sound-row sgi-sound-default" role="group" aria-label="${sbsI18nAttribute(label)}">
         <span>${sbsI18n(label)}</span>
         ${soundInputs(game.settings.get(ID, "soundDefault"))}
      </div>
      <p class="hint">${sbsI18n("swade-grid-inventory.UI.LeaveItemflagblanktoset_552400b53e")}</p>
      <div class="sgi-setting-rows">${game.settings.get(ID, "soundRules").map(soundRule).join("")}</div>
      <button type="button" class="sgi-add"><i class="fa-solid fa-plus"></i> ${sbsI18n("swade-grid-inventory.UI.Addrule_a27cff51a2")}</button>`
      await editDialog(
         sbsI18n("swade-grid-inventory.UI.InventorySoundRules_2c05751064"),
         content,
         {
            width: 780,
            render: (root) =>
               bindRows(root.querySelector(".sgi-config"), soundRule),
            save: async (_values, form) => {
               await game.settings.set(ID, "soundDefault", readSounds(form.querySelector(".sgi-sound-default")))
               await game.settings.set(
                  ID,
                  "soundRules",
                  [...form.querySelectorAll(".sgi-setting-rows .sgi-sound-row")]
                     .map((row) => ({
                        flag: row
                           .querySelector('input[name="flag"]')
                           .value.trim(),
                        ...readSounds(row),
                     }))
                     .filter((rule) => EVENTS.some((event) => rule[event])),
               )
            },
         },
      )
      return this
   }
}

class DefaultPaperDoll extends ApplicationV2 {
   async render() {
      const width = Math.min(690, window.innerWidth - 16)
      await paperDollEditor(null, { width }).render({ force: true })
      return this
   }
}

export function registerSettings() {
   const refreshAudio = () => { if (game.ready) preloadInventorySounds() }
   game.settings.register(ID, PAPER_DOLL_DEFAULT, {
      scope: "world", config: false, type: Object, default: {}, onChange: refreshDefaultPaperDoll,
   })
   game.settings.registerMenu(ID, "editDefaultPaperDoll", {
      name: sbsI18n("swade-grid-inventory.UI.DefaultPaperDoll"),
      label: sbsI18n("swade-grid-inventory.UI.ConfigurePaperDoll_f6da9366dd"),
      hint: sbsI18n("swade-grid-inventory.UI.DefaultPaperDollSettingHint"),
      icon: "fa-solid fa-user-gear",
      type: DefaultPaperDoll,
      restricted: true,
   })
   game.settings.register(ID, "soundDefault", {
      scope: "world", config: false, type: normalizeSoundDefaults, default: {}, onChange: refreshAudio,
   })
   game.settings.register(ID, "soundRules", {
      scope: "world",
      config: false,
      type: Array,
      default: [],
      onChange: refreshAudio,
   })
   game.settings.register(ID, "soundsEnabled", {
      name: sbsI18n("swade-grid-inventory.UI.Inventorysounds_9f3a6c1a31"),
      hint: sbsI18n(
         "swade-grid-inventory.UI.Playpickupequipandplacementsounds_34f0d1e7ea",
      ),
      scope: "client",
      config: true,
      type: Boolean,
      default: true,
      onChange: refreshAudio,
   })
   game.settings.registerMenu(ID, "editSounds", {
      name: sbsI18n(
         "swade-grid-inventory.UI.Globalinventorysoundrules_213e3ecc48",
      ),
      label: sbsI18n("swade-grid-inventory.UI.ConfigureSounds_f956242270"),
      hint: sbsI18n(
         "swade-grid-inventory.UI.Setdefaultpickupequipandplacement_8af52f7930",
      ),
      icon: "fa-solid fa-volume-high",
      type: SoundRules,
      restricted: true,
   })
}

export function canConfigureItem(item) {
   return (
      item?.documentName === "Item" &&
      item.isOwner &&
      (item.parent?.documentName !== "Actor" || hasInventory(item.parent) || item.parent.type === "npc") &&
      (item.type !== MONEY || game.modules.get("swade-better-money")?.active)
   )
}
