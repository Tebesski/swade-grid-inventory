[Default paper doll image source](https://commons.wikimedia.org/wiki/File:Human_outline_generic.svg)

Optional Bulk rules can be enabled in **Module Settings → SWADE Grid Inventory → Use Bulk carrying capacity**. They are off by default. Existing item weights automatically supply Bulk: below 0.1 lb is negligible, below 5 lb is light, 5–10 lb is 1 Bulk, and larger weights round up per 10 lb. Metric worlds are converted to pounds first. Saved weights remain available when Bulk is disabled.

Set explicit Bulk, equipped Bulk and Bulk per quantity in an item's Inventory Settings. Blank values use the automatic conversion. The existing **Use weight when equipped** setting also controls equipped Bulk. Ten light units count as 1 Bulk; leftover light units are displayed and ignored for character thresholds. Unplaced, stored hierarchies and natural weapons do not count. Money uses ordinary item rules.

Strength d4 gives capacity points 0, increasing by 1 for each die step and each positive modifier beyond d12. SWADE encumbrance-step bonuses also add points. The encumbrance threshold is 5 + points; maximum capacity is 10 + points. Existing SWADE encumbrance penalties apply above the first threshold. Players cannot increase a carried load above the maximum; GMs can override it. Removing load remains possible. GMs can adjust or override the two capacities in Configure paper doll.

Containers support Bulk capacity, a fixed allowance or percentage reduction, and an option for special reductions to work while nested or unequipped. Ordinary reductions require direct equipment on the character. Capacity checks use contents before the container's own reduction. Existing overloaded contents stay accessible. Moving a loaded container retains its nested contents and recalculates the destination load.

Existing contents-weight percentage discounts also apply to Bulk by default. An explicit Contents Bulk reduction setting can override this behavior. Bulk percentage overrides are saved separately from physical-weight percentages.

The summary reads **Bulk: 1, 1L / E: 5 / M: 10**. The rules are adapted from [PF2e Bulk](https://2e.aonprd.com/Rules.aspx?ID=2153).

## Loot Actor Templates

Open **Module Settings → SWADE Grid Inventory → Loot Actor Templates** to create a Loot actor or open the world's editable template compendium. The library starts with a Wooden Chest and a Metal Locker.

On a Loot actor, **Templates** beside **Inventory settings** lets you apply a template or save the current setup as one. Choose which sections to save. Applying a template changes those sections and keeps the actor's name and items. If a new grid shape cannot fit an existing item, that item goes to **Unplaced**. Open a template's sheet from the compendium to edit its settings or change which sections it includes.
