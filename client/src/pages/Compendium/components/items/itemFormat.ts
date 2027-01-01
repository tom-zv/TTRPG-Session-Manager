import {
  ITEM_LIMITS,
  OPTIONAL_ITEM_ATTUNEMENT,
  type ItemDetails,
  type ItemEffect,
  type ItemEffectRequirement,
  type ItemGmState,
  type ItemKind,
  type ItemLink,
  type ItemSpellCost,
  type ItemSummary,
  type ItemVisibility,
} from "shared/domain/dnd5e/item.js";

import { amountText, armorChangeText, hitAmountText, hitLimitText, isHitChange, isSpellAttackBonus, WORN_TEXT, type HitChange } from "shared/domain/dnd5e/statChange.js";
import { currentTerms } from "../../api/query/libraryVocabulary.js";
import { capitalize } from "src/utils/text.js";


export const KIND_LABELS: Record<ItemKind, string> = { concrete: "Item", family: "Magic variant", group: "Group" };

/** Gold has two more decimal places than the stored copper value. */
export const itemValueInGold = (valueCp: number) =>
  (valueCp / 100).toFixed(ITEM_LIMITS.decimals + 2).replace(/\.?0+$/, "");

/** 1500 cp → "15 gp", 50 → "5 sp", 0.5 → "0.5 cp". */
export function formatItemValue(valueCp: number): string {
  const trim = (value: number) => String(Number(value.toFixed(4)));
  if (valueCp >= 100) return `${itemValueInGold(valueCp)} gp`;
  if (valueCp >= 10 && valueCp % 10 === 0) return `${trim(valueCp / 10)} sp`;
  return `${trim(valueCp)} cp`;
}

export const formatItemWeight = (weightLb: number) => `${Number(weightLb.toFixed(4))} lb.`;

export const formatItemLink = (link: ItemLink) => `${link.name} (${link.source})`;

/** "Requires attunement by a wizard", "Optional attunement", or nothing. */
export function formatAttunement(item: Pick<ItemSummary, "requiresAttunement" | "attunementNote">): string | null {
  if (item.requiresAttunement) return item.attunementNote ? `Requires attunement ${item.attunementNote}` : "Requires attunement";
  if (item.attunementNote === OPTIONAL_ITEM_ATTUNEMENT) return "Optional attunement";
  return null;
}

/** "Wondrous item, rare" for the card's subtitle. Groups and families say what they are. */
/** A GM-registered term's label for `code` ("RT" → "Rune Tools"); built-in codes read as they are. */
const customLabel = (kind: "itemCategory" | "itemRarity", code: string): string | undefined =>
  currentTerms(kind).find(term => !term.builtIn && term.code.toLowerCase() === code.toLowerCase())?.label;

/**
 * "Melee weapon, rare". A category or rarity the GM registered reads as its label; a component that
 * shows it mounts `useVocabulary` so it follows the terms once they load.
 */
export function formatItemType(item: Pick<ItemSummary, "kind" | "category" | "rarity">): string {
  const category = item.category === undefined ? undefined : customLabel("itemCategory", item.category) ?? capitalize(item.category);
  const type = item.kind === "concrete" ? category ?? "Item" : KIND_LABELS[item.kind];
  if (item.rarity === "none" || item.rarity === "unknown") return type;
  // The type of a variant already says magic; its book gives no rarity (the AI book's Vicious +1 weapons).
  if (item.kind === "family" && item.rarity === "unknown (magic)") return `${type}, rarity not stated`;
  const rarity = customLabel("itemRarity", item.rarity);
  return `${type}, ${rarity ? rarity.charAt(0).toLowerCase() + rarity.slice(1) : item.rarity}`;
}

/** "A", "A and B", "A, B and C". */
const formatList = (names: readonly string[]): string =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The GM's line about an item's scope and visibility in the campaign read (see
 * shared/domain/compendiumScope.ts), or null for a shared item that players see as the library does.
 */
export function itemScopeLine(
  gm: ItemVisibility & Partial<Pick<ItemGmState, "libraryHidden" | "overridden">>,
  campaignName: (id: number) => string,
): string | null {
  const parts: string[] = [];
  if (gm.campaignIds !== undefined) parts.push(`Only in ${formatList(gm.campaignIds.map(campaignName))}.`);
  if (gm.overridden) {
    parts.push(`${gm.hidden ? "Hidden from" : "Shown to"} players in this campaign (library default: ${gm.libraryHidden ? "hidden" : "shown"}).`);
  } else if (gm.hidden) {
    parts.push("Hidden from players.");
  }
  if (!gm.hidden && gm.hiddenByFamily) parts.push("Hidden from players with its family.");
  return parts.length > 0 ? parts.join(" ") : null;
}

const ABILITY_NAMES: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

const SPEED_NAMES: Record<string, string> = { walk: "Walking", fly: "Flying", swim: "Swimming", climb: "Climbing", burrow: "Burrowing" };

const REST_NAMES: Record<Extract<ItemSpellCost, { kind: "perRest" }>["rest"], string> = {
  short: "per short or long rest",
  long: "per long rest",
  dawn: "per day (at dawn)",
};

const signed = (value: number) => (value < 0 ? `−${Math.abs(value)}` : `+${value}`);
const ordinal = (level: number) => `${level}${level === 1 ? "st" : level === 2 ? "nd" : level === 3 ? "rd" : "th"}`;

/** "3 charges", "once per long rest", "2 times per day (at dawn)", "at will". */
export function formatSpellCost(cost: ItemSpellCost): string {
  switch (cost.kind) {
    case "charges": return `${cost.amount} ${cost.amount === 1 ? "charge" : "charges"}`;
    case "perRest": return `${cost.uses === 1 ? "once" : `${cost.uses} times`} ${REST_NAMES[cost.rest]}`;
    case "atWill": return "at will";
  }
}

/** The numbers an item prints for its own spell, cast with those instead of the character's. */
export const fixedSpellRolls = ({ saveDc, attackBonus }: { saveDc?: number; attackBonus?: number }): string[] => [
  ...(attackBonus !== undefined ? [`attack ${signed(attackBonus)}`] : []),
  ...(saveDc !== undefined ? [`save DC ${saveDc}`] : []),
];

/**
 * An effect in the sheet's words: "+1 to Armor Class", "Armor Class 13 + Dex (max 2)", "Resistance to
 * fire", "Fireball (5th level), 3 charges". Without the requirement; see `effectRequirement`.
 */
export function describeEffect(effect: ItemEffect): string {
  return `${describeRule(effect)}${describeWielder(effect.wielder)}`;
}

/** " for a good Cleric or Paladin", or nothing. */
const describeWielder = (wielder: ItemEffect["wielder"]): string => wielder
  ? ` for ${wielder.alignment === "evil" ? "an" : "a"} ${wielder.alignment} ${wielder.classes.join(" or ")}` : "";

/** "+1 to attack rolls", "+2d6 Fire damage, while ablaze". Only what is not about the item's own attacks says what it is about. */
function describeHit(row: HitChange): string {
  const { to, amount, type, types, only: { with: kinds, ...limits } = {}, when } = row;
  const spells = isSpellAttackBonus(row), own = kinds?.length === 1 && kinds[0] === "this";
  const about = spells ? "" : hitLimitText({ ...(kinds && !own && { with: kinds }), ...limits });
  const named = type ? [type] : types ?? [];
  const what = to === "attack" ? `to ${spells ? "spell " : ""}attack rolls` : named.length || typeof amount !== "number" ? `${[...named.map(capitalize)].join(" or ")} damage`.trim() : "to damage rolls";
  return [hitAmountText(amount), what, about].filter(Boolean).join(" ") + (when ? `, ${when}` : "");
}

/** The same bonus to both rolls of a weapon is one line, though each roll has a row of its own. */
export function joinRolls<Line extends { text: string }>(lines: readonly Line[]): Line[] {
  const both = (line?: Line, next?: Line) => !!line && !!next && line.text.includes(" to attack rolls") && !line.text.includes("spell")
    && next.text === line.text.replace(" to attack rolls", " to damage rolls");
  return lines.flatMap((line, index) => both(lines[index - 1], line) ? [] : both(line, lines[index + 1]) ? [{ ...line, text: line.text.replace(" to attack rolls", " to attack and damage rolls") }] : [line]);
}

function describeRule(effect: ItemEffect): string {
  switch (effect.kind) {
    case "add": return isHitChange(effect) ? describeHit(effect) : `${amountText(effect.amount)} to Armor Class${effect.needs ? ` ${WORN_TEXT[effect.needs]}` : ""}${effect.when ? `, ${effect.when}` : ""}`;
    case "base":
    case "atLeast": return armorChangeText(effect, "Armor Class");
    case "saves": return `${signed(effect.bonus)} to saving throws`;
    case "abilityChecks": return `${signed(effect.bonus)} to ability checks`;
    case "spellDc": return `${signed(effect.bonus)} to spell save DC`;
    case "abilityScore": {
      const name = ABILITY_NAMES[effect.ability] ?? effect.ability;
      if (effect.mode === "set") return `${name} becomes ${effect.value}`;
      return `${signed(effect.value)} ${name}${effect.max === undefined ? "" : ` (max ${effect.max})`}`;
    }
    case "defense":
      switch (effect.mode) {
        case "resist": return `Resistance to ${effect.value}`;
        case "immune": return `Immunity to ${effect.value}`;
        case "vulnerable": return `Vulnerability to ${effect.value}`;
        case "conditionImmune": return `Immunity to the ${effect.value} condition`;
      }
      break;
    case "speed": return `${SPEED_NAMES[effect.mode] ?? capitalize(effect.mode)} speed ${effect.value} ft.`;
    case "spell": {
      const level = effect.level ? ` (${ordinal(effect.level)} level)` : "";
      return [`${effect.name}${level}`, ...fixedSpellRolls(effect), ...(effect.timing ? [`cast as ${/^[ar]/.test(effect.timing) ? "an" : "a"} ${effect.timing}`] : []), ...(effect.noConcentration ? ["no Concentration"] : []), formatSpellCost(effect.cost)].join(", ") + (effect.note ? `. ${effect.note}` : "");
    }
  }
  return "";
}

/** What a carried copy must be for the effect to count: its own, or the item's default. */
export const effectRequirement = (effect: ItemEffect, requiresAttunement: boolean | undefined): ItemEffectRequirement =>
  effect.requires ?? (requiresAttunement ? "attuned" : "equipped");

export const EFFECT_REQUIREMENT_TEXT: Record<ItemEffectRequirement, string> = {
  equipped: "while equipped",
  attuned: "while attuned",
  carried: "while carried",
};

/** "+1 to Armor Class while attuned". */
export const describeEffectWithRequirement = (effect: ItemEffect, requiresAttunement: boolean | undefined): string =>
  `${describeEffect(effect)} ${EFFECT_REQUIREMENT_TEXT[effectRequirement(effect, requiresAttunement)]}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An item (or its official write body) with `details.effects` in words, for the reset diff: each
 * effect becomes `{ text }`, which the diff treats as a list of texts and shows only the changed ones.
 */
export function withEffectsInWords(record: unknown): unknown {
  if (!isRecord(record) || !isRecord(record.details) || !Array.isArray(record.details.effects)) return record;
  const attunement = record.requiresAttunement === true;
  const effects = record.details.effects.map(effect => (isRecord(effect) && typeof effect.kind === "string"
    ? { text: describeEffectWithRequirement(effect as ItemEffect, attunement) } : effect));
  return { ...record, details: { ...record.details, effects } };
}

const RECHARGE_TIMES: Record<string, string> = {
  dawn: "at dawn", dusk: "at dusk", midnight: "at midnight", restLong: "after a long rest", restShort: "after a short rest",
};

/** "1d6 + 4 at dawn", "after a long rest", or null without a recharge time. */
export function formatRecharge({ recharge, rechargeAmount }: Pick<ItemDetails, "recharge" | "rechargeAmount">): string | null {
  if (!recharge) return null;
  return [rechargeAmount, RECHARGE_TIMES[recharge] ?? recharge].filter(Boolean).join(" ");
}
