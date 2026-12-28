import { ARMOR_PLANS as ARMOR, ARTIFICER_PLANS as PLANS, PLAN_LEVELS, planRows as from } from "shared/domain/encounters/dnd5e/artificer/plans.js";
import type { SavedAlternative, SavedQuestion } from "./featureBenefits.js";

// The items an Artificer learns to make, by the level of the printed table (C6c-5), worded as the record prints them. An
// answer is a known recipe: it adds no item, effect, attunement or charge. `itemPlans.test.ts` reads the tables again.

const LIST = "item-plan";

/** One question for `slot` of the list, with its typed completions named after it. */
const plan = (slot: string, label: string, alternatives: readonly SavedAlternative[], level?: number): SavedQuestion => ({
  id: `${LIST}-${slot}`, label, list: LIST, ...(level ? { level } : {}),
  alternatives: alternatives.map(entry => entry.typed ? { ...entry, typedLabel: `${label}: the item` } : entry),
});

/**
 * EFA p8, the Plans Known column: 4 at 2, then one more at 6, 10, 14 and 18. Each plan is a question of its own, so the
 * one learned at 10 stays the sixth whatever it is exchanged for, and Undo of 10 takes that one.
 */
export const ITEM_PLANS: readonly SavedQuestion[] = PLAN_LEVELS.map((level, at) => plan(`${at + 1}`, `Magic item plan ${at + 1}`, PLANS, level));

/** EFA p16, Armor Replication: one more plan, of the Armor category only. */
export const ARMOR_PLAN: SavedQuestion = plan("armor", "Armor plan", PLANS.filter(({ id, label }) => ARMOR.has(id ?? label))
  .map(entry => entry.typed ? { ...entry, typed: "Name the item. It must be in the Armor category." } : entry));

/** TCE p22-23, the Replicable Items tables: one item each time the infusion is learned. */
export const REPLICATED_ITEM: SavedQuestion = { id: "replicated-item", label: "Choose the magic item you replicate", distinct: true, alternatives: [
  ...from(2, "Alchemy jug", "Bag of holding", "Cap of water breathing", "Goggles of night", "Rope of climbing", "Sending stones",
    "Wand of magic detection", "Wand of secrets"),
  { id: "common-item", label: "Common magic item that isn't a potion or scroll", typed: "Name the item.", typedLabel: "The common magic item you replicate" },
  ...from(6, "Boots of elvenkind", "Cloak of elvenkind", "Cloak of the manta ray", "Eyes of charming", "Gloves of thievery", "Lantern of revealing",
    "Pipes of haunting", "Ring of water walking"),
  ...from(10, "Boots of striding and springing", "Boots of the Winterlands", "Bracers of archery", "Brooch of shielding", "Cloak of protection",
    "Eyes of the eagle", "Gauntlets of ogre power", "Gloves of missile snaring", "Gloves of swimming and climbing", "Hat of disguise",
    "Headband of intellect", "Helm of telepathy", "Medallion of thoughts", "Necklace of adaptation", "Periapt of wound closure", "Pipes of the sewers",
    "Quiver of Ehlonna", "Ring of jumping", "Ring of mind shielding", "Slippers of spider climbing", "Ventilating lungs", "Winged boots"),
  ...from(14, "Amulet of health", "Arcane propulsion arm", "Belt of hill giant strength", "Boots of levitation", "Boots of speed", "Bracers of defense",
    "Cloak of the bat", "Dimensional shackles", "Gem of seeing", "Horn of blasting", "Ring of free action", "Ring of protection", "Ring of the ram"),
] };
