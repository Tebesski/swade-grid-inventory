import {ID, splitList} from "./model.mjs";
import {t} from "./i18n.mjs";
import {warn} from "./actions.mjs";

export function soundFlagSuggestions(rules, inventoryTags) {
  const suggestions = new Set();
  for (const rule of rules) {
    for (const entry of (rule.flag ?? "").split(/[;,]/)) {
      const selector = entry.trim().toLowerCase();
      if (!selector || selector.startsWith("#") !== inventoryTags) continue;
      const flag = (inventoryTags ? selector.slice(1) : selector).replaceAll("*", "").trim();
      if (flag) suggestions.add(flag);
    }
  }
  return [...suggestions].sort((left, right) => left.localeCompare(right));
}

export function bindSoundFlagPicker(getInput, {inventoryTags = false, sheet} = {}) {
  const input = getInput();
  if (!input || input.disabled || input.parentElement.querySelector(".sgi-sound-flag-picker")) return;
  const doc = input.ownerDocument;
  const title = t("swade-grid-inventory.SoundFlags.Pick");
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "icon fa-solid fa-volume-high sgi-sound-flag-picker";
  button.title = button.ariaLabel = title;
  const damageButton = input.parentElement.querySelector("button.fa-droplet");
  if (damageButton) damageButton.after(button);
  else if (inventoryTags) {
    const row = doc.createElement("span");
    row.className = "sgi-sound-flag-field";
    input.before(row);
    row.append(input, button);
  } else input.after(button);

  let dialog;
  button.addEventListener("click", async () => {
    if (dialog) return dialog.bringToFront();
    const content = doc.createElement("div");
    const search = doc.createElement("input");
    search.type = "search";
    search.placeholder = t("swade-grid-inventory.SoundFlags.Search");
    search.ariaLabel = search.placeholder;
    const list = doc.createElement("div");
    list.className = "sgi-sound-flag-options";
    content.append(search, list);

    const flags = soundFlagSuggestions(game.settings.get(ID, "soundRules"), inventoryTags);
    const normalize = value => value.toLowerCase();
    for (const flag of flags) {
      const label = doc.createElement("label");
      const box = doc.createElement("input");
      box.type = "checkbox";
      box.checked = splitList(getInput()?.value).some(value => normalize(value) === flag);
      box.addEventListener("change", () => {
        const field = getInput();
        if (!field?.isConnected || field.disabled) return;
        const tags = splitList(field.value).filter(value => normalize(value) !== flag);
        if (box.checked) tags.push(flag);
        field.value = tags.join(", ");
        field.dispatchEvent(new Event("input", {bubbles: true}));
        field.dispatchEvent(new Event("change", {bubbles: true}));
      });
      label.append(box, doc.createTextNode(flag));
      search.addEventListener("input", () => { label.hidden = !flag.includes(normalize(search.value.trim())); });
      list.append(label);
    }
    if (!flags.length) list.textContent = t("swade-grid-inventory.SoundFlags.Empty");

    dialog = new foundry.applications.api.DialogV2({
      window: {title}, position: {width: 380}, content: "<div data-sgi-sound-choices></div>",
      buttons: [{action: "done", label: "Close"}]
    });
    const close = () => void dialog?.close();
    const cleanup = () => {
      sheet?.removeEventListener("close", close);
      dialog = undefined;
    };
    dialog.addEventListener("close", cleanup, {once: true});
    sheet?.addEventListener("close", close, {once: true});
    const picker = dialog;
    try {
      await picker.render({force: true});
      picker.element?.querySelector("[data-sgi-sound-choices]")?.replaceWith(content);
      picker.setPosition({left: null, top: null, height: "auto"});
      search.focus({preventScroll: true});
    } catch (error) {
      cleanup();
      warn(error);
    }
  });
}
