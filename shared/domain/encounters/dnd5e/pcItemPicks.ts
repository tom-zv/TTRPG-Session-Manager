import type { PcCatalogItemPick } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcAttack, PcAttackId, PcBuild, PcFeature, PcFeatureId, PcInventoryRow, PcInventoryRowId, PcItemModifier, PcOrigin,
} from "shared/DTO/pcSheets/types.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import { pcAttackRow } from "./pcAttackCount.js";
import { pcPickAncestors } from "./pcAcquire/origins.js";
import { pcEffectIdentity } from "./pcVitals.js";

// ─── Infusions and runes ──────────────────────────────────────────────────────
// A feature whose benefit belongs to one item: the player picks the row in Gear (`PcFeature.itemRowId`), and the sheet works
// the effect out from that pick on each calculation. Nothing is written into the item, the armor or a stored attack, so an
// effect ends with its pick, its row or its feature. The option's rule (`metadata.itemPick`) is a server-owned
// `effect.itemPick=<json>` mark on the feature. `pcItemPicks` is the one reader of what counts now.

export const PC_ITEM_PICK_MARK = `${PC_EFFECT_MARK}itemPick=`;
/** An `applied` entry's own limit (`PC_LIMITS.label`), which the mark must fit. */
const MARK_MAX = 512;
const MAX_LEVEL = 20;

export const PC_ITEM_PICK_KINDS = ["armor", "shield", "weapon", "ammunitionWeapon", "thrownWeapon", "rodStaffWand", "object"] as const;

type Check = (value: unknown) => boolean;
const integer = (min: number, max: number): Check => value => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const oneOf = (...values: readonly unknown[]): Check => value => values.includes(value);
const optional = (check: Check): Check => value => value === undefined || check(value);
const text: Check = value => typeof value === "string" && value.length <= 80 && value.trim().length > 0;
const listOf = (check: Check): Check => value => Array.isArray(value) && value.length > 0 && value.length <= 13 && new Set(value).size === value.length && value.every(check);
const shaped = (fields: Record<string, Check>): Check => value => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, check]) => check((value as Record<string, unknown>)[key]));

const rule = shaped({
  bond: oneOf("infusion", "rune"),
  items: listOf(oneOf(...PC_ITEM_PICK_KINDS)),
  attunement: optional(oneOf(true)),
  bonus: optional(shaped({
    to: oneOf("armorClass", "weapon", "spellAttack"), amount: integer(1, 10),
    raised: optional(shaped({ level: integer(2, MAX_LEVEL), amount: integer(1, 10) })),
  })),
  speed: optional(integer(1, 100)),
  attack: optional(shaped({
    name: text, count: integer(1, 20), sides: integer(2, 20), type: text, range: optional(text), properties: optional(listOf(text)), notes: optional(text),
  })),
  toolExpertise: optional(oneOf(true)),
  resistances: optional(listOf(text)),
});

export const pcItemPickMark = (pick: PcCatalogItemPick): string => PC_ITEM_PICK_MARK + JSON.stringify(pick);
export const isPcItemPick = (value: unknown): value is PcCatalogItemPick =>
  rule(value) && pcItemPickMark(value as PcCatalogItemPick).length <= MARK_MAX;

/** The rule an origin's mark holds. A malformed mark reads as none. */
export function pcItemPickRule(origin: Pick<PcOrigin, "applied">): PcCatalogItemPick | undefined {
  const mark = origin.applied?.find(entry => entry.startsWith(PC_ITEM_PICK_MARK));
  if (!mark) return undefined;
  try {
    const value: unknown = JSON.parse(mark.slice(PC_ITEM_PICK_MARK.length));
    return isPcItemPick(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What a row is, as every viewer reads it. A typed row's own category counts; a hidden or deleted item says nothing. */
const categoryOf = (row: PcInventoryRow): string | undefined =>
  (row.rules?.category ?? (row.itemId === undefined ? row.category : undefined))?.toLowerCase();

/** Whether a row can be this kind of item. One that says nothing about its kind can be any. */
function fitsKind(row: PcInventoryRow, kind: typeof PC_ITEM_PICK_KINDS[number]): boolean {
  const weapon = row.rules?.weapon;
  const category = categoryOf(row);
  if (!category && !weapon) return true;
  const weaponRow = category === undefined || /weapon$|^staff$/.test(category);
  const has = (property: string) => weapon?.properties?.some(entry => entry.toLowerCase().startsWith(property)) ?? false;
  switch (kind) {
    case "armor": return /\barmor$/.test(category ?? "");
    case "shield": return category === "shield";
    case "weapon": return weapon ? !weapon.weaponCategory || ["simple", "martial"].includes(weapon.weaponCategory) : weaponRow;
    case "ammunitionWeapon": return weapon ? has("ammunition") : category === "ranged weapon";
    case "thrownWeapon": return weapon ? has("thrown") : weaponRow;
    // The plain rod and wand of the equipment tables are gear by category.
    case "rodStaffWand": return /^(?:rod|staff|wand)$/.test(category ?? "")
      || (category === "gear" && /\b(?:rod|staff|wand)\b/i.test(row.rules?.name ?? row.name));
    case "object": return category !== "mount" && category !== "vehicle";
  }
}
const fits = (row: PcInventoryRow, pick: PcCatalogItemPick) => pick.items.some(kind => fitsKind(row, kind));

/** An infusion's item is worn or wielded, a rune's is "worn or carried". */
const isInUse = (row: PcInventoryRow, pick: PcCatalogItemPick) => pick.bond === "rune" || row.equipped === true;

/**
 * The class the feature, or the one it was picked in, follows. One added on its own names none: with a single class it
 * can only be that one.
 */
function classOf(build: Pick<PcBuild, "classes" | "features">, feature: PcFeature) {
  const classId = feature.classId ?? pcPickAncestors(build, feature).find(entry => entry.classId)?.classId;
  if (classId === undefined) return build.classes.length === 1 ? build.classes[0] : undefined;
  return build.classes.find(entry => entry.id === classId);
}

/** The amount now, at the level of the feature's class. Without that link: the first. */
function amountOf(build: Pick<PcBuild, "classes" | "features">, feature: PcFeature, bonus: NonNullable<PcCatalogItemPick["bonus"]>): number {
  const level = classOf(build, feature)?.level ?? 0;
  return bonus.raised && level >= bonus.raised.level ? bonus.raised.amount : bonus.amount;
}

/** One infusion or rune that counts now. */
export interface PcActiveItemPick {
  featureId: PcFeatureId;
  row: PcInventoryRow;
  pick: PcCatalogItemPick;
  /** The bonus at this class level, 0 for a rule without one. */
  amount: number;
}

/**
 * The picks that count now: the feature held, its row in Gear and in use, and of a kind the rule allows. Two copies of one
 * option on one row count once, with the higher bonus.
 */
export function pcItemPicks(build: Pick<PcBuild, "classes" | "features">, rows: readonly PcInventoryRow[]): PcActiveItemPick[] {
  const active = new Map<unknown, PcActiveItemPick[]>();
  for (const feature of build.features) {
    if (feature.itemRowId === undefined) continue;
    const pick = pcItemPickRule(feature.source);
    const row = rows.find(entry => entry.rowId === feature.itemRowId);
    if (!pick || !row || !fits(row, pick) || !isInUse(row, pick)) continue;
    const next = { featureId: feature.id, row, pick, amount: pick.bonus ? amountOf(build, feature, pick.bonus) : 0 };
    const identity = pcEffectIdentity(feature.source);
    const held = active.get(identity) ?? [];
    const same = held.findIndex(entry => entry.row === row);
    if (same < 0) active.set(identity, [...held, next]);
    else if (held[same].amount < next.amount) held[same] = next;
  }
  return [...active.values()].flat();
}

/** The effects of active picks that work as an item's own do. `featureId` tells them from those. */
export const pcItemPickModifiers = (picks: readonly PcActiveItemPick[]): PcItemModifier[] => picks.flatMap(({ featureId, row, pick, amount }) => {
  const effects: PcItemModifier["effect"][] = [
    ...pick.bonus?.to === "armorClass" ? [{ kind: "armorClass", mode: "bonus", value: amount } as const] : [],
    ...pick.bonus?.to === "weapon" ? [{ kind: "attack", attackBonus: amount, damageBonus: amount } as const] : [],
    ...pick.bonus?.to === "spellAttack" ? [{ kind: "spellAttack", bonus: amount } as const] : [],
    ...(pick.resistances ?? []).map(value => ({ kind: "defense", mode: "resist", value }) as const),
  ];
  return effects.map(effect => ({ rowId: row.rowId, item: row.name, featureId, effect }));
});

/** The attacks picked items give, such as a suit of armor's gauntlets: magic melee weapons the wearer is proficient with. */
export const pcItemPickAttacks = (picks: readonly PcActiveItemPick[], abilities: Record<PcAbility, number>, magicIntelligence: boolean): PcAttack[] =>
  picks.flatMap(({ featureId, pick: { attack } }) => {
    if (!attack) return [];
    const ability: PcAbility = magicIntelligence && abilities.int > abilities.str ? "int" : "str";
    return [{
      id: `unarmed:${featureId}` as PcAttackId, name: attack.name, timing: "action", roll: { kind: "attack", ability, proficient: true },
      damage: [{ type: attack.type, dice: { count: attack.count, sides: attack.sides }, ability }],
      ...(attack.range ? { range: attack.range } : {}), ...(attack.properties ? { properties: [...attack.properties] } : {}),
      ...(attack.notes ? { notes: attack.notes } : {}),
    }];
  });

/** Whether a picked item doubles the proficiency bonus for every tool the character is proficient with. */
export const pcItemPickToolExpertise = (build: Pick<PcBuild, "classes" | "features">, rows: readonly PcInventoryRow[]): boolean =>
  pcItemPicks(build, rows).some(({ pick }) => pick.toolExpertise);

/** Rows some feature's effect needs worn or wielded, whatever else is known of them, so Gear can equip them. */
export const pcPickedRows = (build: Pick<PcBuild, "features">): ReadonlySet<PcInventoryRowId> => new Set(build.features.flatMap(feature =>
  feature.itemRowId !== undefined && pcItemPickRule(feature.source)?.bond === "infusion" ? [feature.itemRowId] : []));

export interface PcItemPickView {
  pick: PcCatalogItemPick;
  /** The rows the player can choose, in Gear's order. The chosen one stays listed while it is carried. */
  rows: { rowId: PcInventoryRowId; name: string; bears: string[]; magic: boolean }[];
  /** The chosen row while it is carried. */
  chosen?: PcInventoryRow;
  effects: string[];
  /** Why the chosen item gives nothing, or less, now. */
  notes: string[];
  counts: boolean;
}

const RARITY_OF_NONE = ["none", "unknown"];
/** An infusion goes into a nonmagical object. Told by the record a viewer sees, and only marked. */
const isMagicRow = (row: PcInventoryRow): boolean => {
  const rarity = row.item ? row.item.hidden ? undefined : row.item.rarity : row.itemId === undefined ? row.rarity : undefined;
  return rarity !== undefined && !RARITY_OF_NONE.includes(rarity);
};

/** What the control on the feature shows. Undefined for a feature that belongs to no item. Rows go by their name in Gear. */
export function pcItemPickView(build: PcBuild, rows: readonly PcInventoryRow[], feature: PcFeature, manualArmor = false): PcItemPickView | undefined {
  const pick = pcItemPickRule(feature.source);
  if (!pick) return undefined;
  const others = build.features.filter(entry => entry.id !== feature.id && entry.itemRowId !== undefined && pcItemPickRule(entry.source)?.bond === pick.bond);
  const chosen = rows.find(row => row.rowId === feature.itemRowId);
  const counts = pcItemPicks(build, rows).some(entry => entry.featureId === feature.id);
  const { bonus, speed, attack, toolExpertise, resistances } = pick;
  const target = bonus && { armorClass: "Armor Class", weapon: "attack and damage", spellAttack: "spell attacks" }[bonus.to];
  const doubled = chosen && !counts && fits(chosen, pick) && isInUse(chosen, pick);
  const notes = !chosen ? [] : [
    ...!fits(chosen, pick) ? ["This item is not of a kind it works on, so it adds nothing."] : [],
    ...!isInUse(chosen, pick) ? [bonus?.to === "weapon" && build.attacks.some(entry => entry.followsItem !== undefined && pcAttackRow(entry, [chosen]))
      ? "Equip the item in Gear to use it. Its attack already shows the bonus." : "Equip the item in Gear. It adds nothing until then."] : [],
    ...doubled ? ["Another copy of this feature already counts on this item."] : [],
    ...bonus?.to === "weapon" && !chosen.rules?.weapon && !build.attacks.some(entry => entry.id === `item:${chosen.rowId}`)
      ? ["The sheet has no attack made from this item. Add the bonus to the attack you typed."] : [],
    ...bonus?.to === "armorClass" && manualArmor ? ["Armor Class is set by hand and does not change."] : [],
    ...bonus?.raised && !classOf(build, feature) ? [`It follows no class, so it stays at +${bonus.amount}. Add the feature again with its class to raise it.`] : [],
    ...pick.attunement ? ["The item needs attunement. The sheet does not check this."] : [],
  ];
  return {
    pick, counts, notes, ...(chosen ? { chosen } : {}),
    rows: rows.filter(row => row === chosen || fits(row, pick)).map(row => ({
      rowId: row.rowId, name: row.name, bears: others.filter(entry => entry.itemRowId === row.rowId).map(entry => entry.name),
      magic: pick.bond === "infusion" && isMagicRow(row),
    })),
    effects: [
      ...bonus ? [`+${amountOf(build, feature, bonus)} to ${target}`] : [],
      ...speed ? [`+${speed} ft. walking speed`] : [],
      ...attack ? [`${attack.name}: ${attack.count}d${attack.sides} ${attack.type}`] : [],
      ...toolExpertise ? ["Doubled proficiency bonus with your tools"] : [],
      ...(resistances ?? []).map(value => `Resistance to ${value} damage`),
    ],
  };
}
