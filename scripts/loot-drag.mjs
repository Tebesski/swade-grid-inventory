import {lootRequest} from "./loot-service.mjs";
import {playFileSound} from "./sounds.mjs";

export async function dropLootItem(source, actor, drop, rotation) {
  const token = fromUuidSync(source.token);
  const looter = source.looter ? fromUuidSync(source.looter) : null;
  if (!token || !actor) throw new Error("This loot is no longer available.");
  const quantity = drop?.other || source.wholeStack ? undefined : await chooseLootQuantity(source);
  if (quantity === null) return;
  const {sound} = await lootRequest("transfer", token, looter, source.item, {
    container: source.container, destination: actor.uuid, drop, rotation, quantity
  });
  void playFileSound(sound);
}

async function chooseLootQuantity(item) {
  if (!(item.quantity > 1)) return 1;
  const maximum = Math.floor(item.quantity);
  const initial = Math.ceil(maximum / 2);
  const amount = await foundry.applications.api.DialogV2.wait({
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

