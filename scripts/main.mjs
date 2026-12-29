import {t as sbsI18n} from "./i18n.mjs";
import {canConfigureItem, editItem, registerSettings} from "./config.mjs";
import {button, closeInventory, refreshCoatingIcons, renderContainerInventory, renderInventory, saveInventoryScroll, skipNativeGearRows} from "./view.mjs";
import {getBulkLoad, installWeight, registerWeight, renderEquippedWeight} from "./weight.mjs";
import {ContainerSheet, closeContainerTab, refreshContainerSheets, registerContainers, renderContainerTab} from "./container-sheet.mjs";
import {partyStorage} from "./party-storage.mjs";
import {bulkEnabled, bulkTotals, bulkValue, formatBulk, weightToBulk} from "./bulk.mjs";
import {buildState, CONTAINER, inventoryParent, isGear, isNaturalWeapon, matchesFlag, registerStorageType, settings} from "./model.mjs";
import {installInventoryAudio, playSound} from "./sounds.mjs";
import {installNativeDragPreview} from "./drag.mjs";
import {bindSoundFlagPicker} from "./sound-flag-input.mjs";
import {checkBulkPlacementUpdate, checkQuantityUpdate, inventory, placeNewLootItem, prepareCarriedItems, storeHeldItems} from "./actions.mjs";
import {renderNaturalWeapon} from "./natural-weapons.mjs";
import {installHudInventory} from "./hud.mjs";
import {preserveTransferPlacement, transferActorDrop} from "./transfers.mjs";
import {installLoot, registerLootSounds} from "./loot-ui.mjs";
import {bindNpcContainerOpening, prepareNpcInventory, renderNpcInventorySettings} from "./npc-inventory.mjs";
import {dropItemOnToken, handleTokenGearDrop, installTokenDrops} from "./token-drops.mjs";
import {openSlotPicker} from "./slot-picker.mjs";
import {installLayeredArmor, renderLayeredArmorStrength} from "./armor.mjs";
import {LootActorSheet, registerLootActor} from "./loot-actor.mjs";
import {registerLootTemplates} from "./loot-templates.mjs";

Hooks.once("init", () => {
  if (game.system.id !== "swade") return;
  registerSettings();
  registerWeight();
  registerContainers();
  registerLootActor();
  registerLootTemplates();
  registerLootSounds();
  game.modules.get("swade-grid-inventory").api = {partyStorage, bulkValue, getBulkLoad, handleTokenGearDrop, storeHeldItems, prepareCarriedItems, matchesFlag, playSound, inventory, openSlotPicker, bindSoundFlagPicker,
    containerStorage: Object.freeze({CONTAINER, buildState, inventoryParent, registerStorageType, renderContainerInventory, closeInventory,
      bulkEnabled, formatBulk, weightToBulk,
      totalBulk: (state) => {
        const {loaded} = bulkTotals(state);
        return [...loaded].reduce((total, [id, bulk]) => total + (inventoryParent(state, id) ? 0 : bulk), 0);
      },
      isGear, isNaturalWeapon, isContainer: item => item.type === CONTAINER || !!settings(item).container?.enabled})};
});

Hooks.once("setup", () => {
  if (game.system.id !== "swade") return;
  installWeight();
  installLayeredArmor();
});

Hooks.once("ready", () => {
  if (game.system.id !== "swade") return;
  installInventoryAudio();
  installHudInventory();
  skipNativeGearRows();
  installLoot();
  installNativeDragPreview();
  if (!game.modules.get("swade-better-setting")?.api?.handlesTokenDrops) {
    Hooks.on("dropCanvasData", dropItemOnToken);
    installTokenDrops();
  }
  Hooks.on("dropActorSheetData", transferActorDrop);
  Hooks.on("preCreateItem", preserveTransferPlacement);
  Hooks.on("preCreateItem", placeNewLootItem);
  Hooks.on("preUpdateItem", checkQuantityUpdate);
  Hooks.on("preUpdateItem", checkBulkPlacementUpdate);
  Hooks.on("createItem", (item, options) => { if (!options?.sgiSwapStaging) refreshContainerSheets(item); });
  for (const action of ["updateItem", "deleteItem"]) Hooks.on(action, refreshContainerSheets);
  for (const action of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) Hooks.on(action, refreshCoatingIcons);
  Hooks.on("closeApplicationV2", closeInventory);
  Hooks.on("closeApplicationV2", closeContainerTab);
  Hooks.on("preRenderApplicationV2", saveInventoryScroll);
  Hooks.on("preRenderApplicationV2", prepareNpcInventory);
  Hooks.on("renderApplicationV2", (app, root) => {
    renderInventory(app, root);
    if (app instanceof ContainerSheet || app instanceof LootActorSheet) root.classList.add("sbs-standard-swade-sheet");
    const item = app.document;
    renderNpcInventorySettings(app, root);
    bindNpcContainerOpening(app, root);
    if (item?.documentName === "Item") {
      renderContainerTab(app, root);
      renderEquippedWeight(app, root);
      renderNaturalWeapon(app, root);
      renderLayeredArmorStrength(item, root);
      // Better Effects may inject its field later in the same render hook.
      if (app.isEditable) queueMicrotask(() => bindSoundFlagPicker(() => {
        const field = app.element?.querySelector(".sbe-tags-field");
        return field?.querySelector(".sbe-tags-value") ?? field?.querySelector("input");
      }, {sheet: app}));
    }
    if (!canConfigureItem(item) || !app.isEditable) return;
    const header = root.querySelector(".window-header");
    const controls = header?.querySelector('[data-action="toggleControls"], [data-action="close"]');
    if (!controls || header.querySelector(".sgi-item-settings")) return;
    const settings = button(root.ownerDocument, sbsI18n("swade-grid-inventory.UI.Inventorysettings_13c28b0dbd"), sbsI18n("swade-grid-inventory.UI.boxesstacked_23ccd8e4fa"), () => editItem(item), true);
    settings.classList.add("header-control", sbsI18n("swade-grid-inventory.UI.sgiitemsettings_85275e1444"));
    controls.before(settings);
  });
});
