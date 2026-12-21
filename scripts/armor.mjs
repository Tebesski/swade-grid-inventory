import {inventory} from "./actions.mjs";
import {EQUIP} from "./model.mjs";
import {t} from "./i18n.mjs";

function armorPair(layers = []) {
  return layers.filter(item => !item.system.isNaturalArmor)
    .sort((a, b) => b.system.armor - a.system.armor || b.system.weight - a.system.weight);
}

export function layeredArmorSources(layers) {
  const [primary, secondary] = armorPair(layers);
  if (!secondary) return null;
  const sources = {};
  const add = (item, value) => {
    let label = item.name;
    for (let i = 2; Object.hasOwn(sources, label); i++) label = `${item.name} (${i})`;
    Object.defineProperty(sources, label, {value, enumerable: true});
  };
  add(primary, primary.system.armor);
  add(secondary, Math.floor(secondary.system.armor / 2));
  for (const item of layers) if (item.system.isNaturalArmor) add(item, item.system.armor);
  return sources;
}

export function layeredArmorStrength(state, item) {
  const requirement = item.system?.minStr ?? "";
  if (!requirement || item.type !== "armor" || !state) return requirement;
  const layers = [...state.armorCoverage.values()].some(coverage => {
    if (coverage.length < 2 || !coverage.includes(item)) return false;
    const [primary, secondary] = armorPair(coverage);
    return secondary && primary === item;
  });
  if (!layers) return requirement;
  const match = /^d(4|6|8|10|12)\s*(?:([+-])\s*(\d+))?$/i.exec(requirement.trim());
  if (!match) return requirement;
  const sides = Number(match[1]);
  const modifier = Number(match[3] ?? 0) * (match[2] === "-" ? -1 : 1) + Number(sides === 12);
  return `d${Math.min(12, sides + 2)}${modifier > 0 ? "+" : ""}${modifier || ""}`;
}

export function installLayeredArmor() {
  const prototype = CONFIG.Actor.documentClass.prototype;
  const original = prototype._getArmorSourcesForLocation;
  prototype._getArmorSourcesForLocation = function (location) {
    if (this.type === "character") {
      const coverage = inventory(this).armorCoverage.get(location);
      if (coverage?.length > 1) {
        const sources = layeredArmorSources(coverage.filter(item => item.system.equipStatus >= EQUIP.worn));
        if (sources) return sources;
      }
    }
    return original.call(this, location);
  };
}

export function renderLayeredArmorStrength(item, root) {
  if (item.type !== "armor" || item.actor?.type !== "character") return;
  const input = root.querySelector('input[name="system.minStr"]');
  if (!input) return;
  const group = input.closest(".form-group");
  group?.querySelector(".sgi-layered-strength")?.remove();
  const requirement = layeredArmorStrength(inventory(item.actor), item);
  if (requirement === item.system.minStr || !group) return;
  const hint = root.ownerDocument.createElement("p");
  hint.className = "hint sgi-layered-strength";
  hint.textContent = t("swade-grid-inventory.Armor.LayeredStrength", {requirement});
  group.append(hint);
}
