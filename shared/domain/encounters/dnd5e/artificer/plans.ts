import type { PcBuild, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import type { ArtificerItem } from "shared/DTO/pcSheets/artificer.js";
import { artificerOf, isArmor, planName } from "./rules.js";

interface PlanAlternative {
  level: number;
  label: string;
  id?: string;
  typed?: string;
}

export const PLAN_LEVELS = [2, 2, 2, 2, 6, 10, 14, 18];

/** The rows of one printed table, from this Artificer level on. */
export const planRows = (level: number, ...labels: string[]): PlanAlternative[] => labels.map(label => ({ label, level }));
/** An open row: each item named there is a plan of its own. */
const open = (level: number, id: string, label: string): PlanAlternative => ({ id, label, level, typed: "Name the item. Each different item is its own plan." });

/** EFA pp9–10, the four Magic Item Plans tables of `classFeature:replicate magic item|artificer|efa|2|efa`. */
export const ARTIFICER_PLANS: readonly PlanAlternative[] = [
  ...planRows(2, "Alchemy Jug", "Bag of Holding", "Cap of Water Breathing"),
  open(2, "common-item", "Common magic item that isn't a Potion, a Scroll, or cursed"),
  ...planRows(2, "Goggles of Night", "Manifold Tool", "Repeating Shot", "Returning Weapon", "Rope of Climbing", "Sending Stones", "Shield +1",
    "Wand of Magic Detection", "Wand of Secrets", "Wand of the War Mage +1", "Weapon +1", "Wraps of Unarmed Power, +1"),
  ...planRows(6, "Armor +1", "Boots of Elvenkind", "Boots of the Winding Path", "Cloak of Elvenkind", "Cloak of the Manta Ray", "Dazzling Weapon",
    "Eyes of Charming", "Eyes of Minute Seeing", "Gloves of Thievery", "Helm of Awareness", "Lantern of Revealing", "Mind Sharpener",
    "Necklace of Adaptation", "Pipes of Haunting", "Repulsion Shield", "Ring of Swimming", "Ring of Water Walking", "Sentinel Shield",
    "Spell-Refueling Ring", "Wand of Magic Missiles", "Wand of Web", "Weapon of Warning"),
  ...planRows(10, "Armor of Resistance", "Dagger of Venom", "Elven Chain", "Ring of Feather Falling", "Ring of Jumping", "Ring of Mind Shielding", "Shield, +2"),
  open(10, "uncommon-item", "Uncommon Wondrous Item that isn't cursed"),
  ...planRows(10, "Wand of the War Mage, +2", "Weapon, +2", "Wraps of Unarmed Power, +2"),
  ...planRows(14, "Armor, +2", "Arrow-Catching Shield", "Flame Tongue"),
  open(14, "rare-item", "Rare Wondrous Item that isn't cursed"),
  ...planRows(14, "Ring of Free Action", "Ring of Protection", "Ring of the Ram"),
];

export const ARMOR_PLANS = new Set(["common-item", "Shield +1", "Armor +1", "Repulsion Shield", "Sentinel Shield", "Armor of Resistance", "Elven Chain", "Shield, +2",
  "Armor, +2", "Arrow-Catching Shield"]);

const alternativeId = (row: PlanAlternative) => row.id ?? planName(row.label).replace(/[^a-z0-9]+/g, "-");
const tables = new Map(ARTIFICER_PLANS.map(row => [alternativeId(row), row]));

export interface KnownPlan {
  slot: string;
  /** Identity independent of the question that granted it. */
  key: string;
  alternative: string;
  label: string;
  choices: PcFeatureChoice[];
  armorOnly: boolean;
  from: number;
}

export const planSlotKey = (slot: string) => `item-plan-${slot}`;
export const planAnswer = (slot: string, choice: PcFeatureChoice) =>
  choice.key === `branch.${planSlotKey(slot)}` || choice.key.startsWith(`${planSlotKey(slot)}-`);

// EFA prints the bonus after the name. The XDMG item offered by the open Wondrous Item row puts it first.
const planKey = (label: string) => planName(label).replace(/^\+([12]) wraps of unarmed power$/, "wraps of unarmed power, +$1");

/** A manual completion without its branch is not a plan. A closed named row is never a free-text license. */
export function planFromChoices(slot: string, choices: PcFeatureChoice[]): KnownPlan | undefined {
  const armorOnly = slot === "armor";
  const alternative = choices.find(choice => choice.key === `branch.${planSlotKey(slot)}`)?.selections[0]?.key;
  const row = alternative && tables.get(alternative);
  if (!alternative || !row || (armorOnly && !ARMOR_PLANS.has(row.id ?? row.label))) return;
  const label = row.typed ? choices.find(choice => choice.key === `${planSlotKey(slot)}-${alternative}`)?.selections[0]?.label.trim() : row.label;
  if (label) return { slot, choices, alternative, label, key: planKey(label), armorOnly, from: row.level };
}

export function knownPlans(build: PcBuild): KnownPlan[] {
  const owner = artificerOf(build);
  if (!owner?.limit) return [];
  const slots = PLAN_LEVELS.flatMap((from, index) => owner.level >= from ? [String(index + 1)] : []);
  if (owner.extraArmor) slots.push("armor");
  return slots.flatMap(slot => {
    const armorOnly = slot === "armor";
    const feature = owner.feature(armorOnly ? "Improved Armorer" : "Replicate Magic Item");
    const choices = feature?.choices.filter(choice => planAnswer(slot, choice)) ?? [];
    return planFromChoices(slot, choices) ?? [];
  });
}

export function planFits(plan: KnownPlan, item: ArtificerItem) {
  if (!item.plans.includes(plan.alternative) || (plan.armorOnly && !isArmor(item.category))) return false;
  return !plan.alternative.endsWith("-item") || [item.name, item.family].some(name => name && planKey(name) === plan.key);
}

/** Import identities are permanent, unlike names edited in a campaign. A specific retains its family's identity. */
export function itemPlans(
  importKey: string, item: Pick<ArtificerItem, "category" | "rarity">, wondrous: boolean, cursed: boolean,
): string[] {
  if (cursed) return [];
  const [name, source] = importKey.slice(importKey.indexOf(":") + 1).split(">")[0].split("|");
  const printed = name.replace(/ \(\*\)$/, "").replace(/^\+(\d) (.+)$/, "$2 +$1")
    .replace(/^armor of \w+ resistance$/, "armor of resistance");
  const id = printed.replace(/[^a-z0-9]+/g, "-");
  const choices: string[] = [];
  if ((source === "efa" || source === "xdmg") && tables.has(id)) choices.push(id);
  if (item.rarity === "common" && item.category !== "potion" && item.category !== "scroll") choices.push("common-item");
  if ((wondrous || item.category === "wondrous item") && (item.rarity === "uncommon" || item.rarity === "rare")) choices.push(`${item.rarity}-item`);
  return choices;
}

export function withinLimit(items: readonly { armor: boolean }[], limit: number, extraArmor: boolean) {
  return items.length <= limit || (extraArmor && items.length === limit + 1 && items.some(item => item.armor));
}
