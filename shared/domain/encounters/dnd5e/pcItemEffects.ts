import { sameJson } from "shared/domain/sameJson.js";
import type { ItemEffect, ItemEffectRequirement, ItemSpellCost, ItemWielder } from "shared/domain/dnd5e/item.js";
import type {
  PcAbility, PcAttack, PcAttackId, PcBuild, PcCalculatedSheet, PcInventoryRow, PcItemBonus, PcItemModifier, PcItemPoolId, PcItemSpell,
  PcItemSpellSource, PcPoolView, PcRecoveryRule,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcMartialArtsDie, type PcUnarmedRules } from "./pcUnarmedRules.js";
import { extraMonkWeapons } from "./pcMonk/kensei.js";
import { canBePactWeapon, isPcAttackAtHand, pcAttackRow } from "./pcAttackCount.js";
import { pcItemPickModifiers, pcItemPicks, type PcActiveItemPick } from "./pcItemPicks.js";
import { castingItemActive } from "./pcCastingItems.js";
import {
  fightsAsMonk, hasPcPactRule, isFirearm, PC_WEAPON_BONUS_RULES, pcMarkedWeaponAttack, pcWeaponHas, pcWeaponUse, type PcWeaponRule, type PcWeaponUse,
} from "./pcWeaponRules.js";

// What carried items do on a player character's sheet. Only `calculatePcSheet` applies it, from the
// `rules` the server adds to a row (see DnD5eInventoryItemRules): a hidden or deleted item has none.

const ABILITY_SCORE_MAX = 30;

type EffectOf<K extends ItemEffect["kind"]> = Extract<ItemEffect, { kind: K }>;
type ModifierOf<K extends PcItemModifier["effect"]["kind"]> = PcItemModifier & { effect: EffectOf<K> };

/** The effects that apply to the character, each with the row it comes from. */
export interface PcItemProjection {
  modifiers: PcItemModifier[];
  spells: { row: PcInventoryRow; effect: EffectOf<"spell"> }[];
}

/** Is this the Armor Class of armor itself? A base that counts only without armor (Robe of the Archmagi) is not. */
export const isArmorBase = (effect: ItemEffect): boolean =>
  effect.kind === "armorClass" && effect.mode === "base" && effect.when === undefined;

const hasArmorBase = (row: PcInventoryRow) => row.rules?.effects?.some(isArmorBase) ?? false;

/** Armor and shields, also homebrew ones that list only their bonus. */
const isWornForArmorClass = (row: PcInventoryRow) =>
  hasArmorBase(row) || /^(?:shield|(?:light|medium|heavy) armor)$/.test(row.rules?.category ?? "");

/** What an effect's `wielder` is read from. */
type PcItemWielder = Pick<PcBuild, "classes" | "story">;

/** No alignment entered, or one without the word ("Neutral"), matches nothing. */
const isWielder = ({ classes, alignment }: ItemWielder, build: PcItemWielder | undefined): boolean =>
  build !== undefined && new RegExp(`\\b${alignment}\\b`, "i").test(build.story.alignment ?? "")
  && build.classes.some(entry => entry.level > 0
    && classes.some(name => name.toLowerCase() === entry.origin.name.trim().toLowerCase()));

/** An object within reach can illuminate without being equipped. The plate
 * needs both attunement and wear, including when it grants Etherealness. */
export function pcItemRequirement(row: PcInventoryRow, effect: ItemEffect): ItemEffectRequirement {
  if (effect.kind === "spell") {
    if (row.rules?.directMagic === "driftglobe") return "carried";
    if (row.rules?.directMagic === "etherealArmor") return row.copy?.attuned ? "equipped" : "attuned";
  }
  return effect.requires ?? (row.rules?.requiresAttunement ? "attuned" : "equipped");
}

function applies(row: PcInventoryRow, effect: ItemEffect, build: PcItemWielder | undefined): boolean {
  if (effect.wielder && !isWielder(effect.wielder, build)) return false;
  // Attunement alone does not put armor on.
  if (effect.kind === "armorClass" && !row.equipped && isWornForArmorClass(row)) return false;
  switch (pcItemRequirement(row, effect)) {
    case "carried": return true;
    case "equipped": return row.equipped === true;
    case "attuned": return row.copy?.attuned === true;
  }
}

/**
 * With `picks`, also what the infusions and runes on the rows do. Without `build`, no effect limited to a `wielder`
 * counts.
 */
export function projectItemEffects(
  rows: readonly PcInventoryRow[], picks: readonly PcActiveItemPick[] = [], build?: PcItemWielder,
): PcItemProjection {
  const projection: PcItemProjection = { modifiers: [], spells: [] };
  for (const row of rows) {
    for (const effect of row.rules?.effects ?? []) {
      if (!applies(row, effect, build)) continue;
      // The Hide's self-only Polymorph and its dawn price are one action in the form controls.
      if (row.rules?.feralGuardian && effect.kind === "spell") continue;
      const castingItem = effect.kind === "spellAttack" || effect.kind === "spellDc" ? row.rules?.castingItem : undefined;
      if (castingItem && !castingItemActive(row, build?.classes ?? [])) continue;
      if (effect.kind === "spell") projection.spells.push({ row, effect });
      else projection.modifiers.push({ rowId: row.rowId, item: row.name, effect, ...(castingItem && { castingItem }) });
    }
  }
  projection.modifiers.push(...pcItemPickModifiers(picks));
  return projection;
}

const ofKind = <K extends PcItemModifier["effect"]["kind"]>(modifiers: readonly PcItemModifier[], kind: K): ModifierOf<K>[] =>
  modifiers.filter((modifier): modifier is ModifierOf<K> => modifier.effect.kind === kind);

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** The named item bonuses to one kind of roll. */
export function itemBonuses(modifiers: readonly PcItemModifier[], kind: "saves" | "abilityChecks" | "spellAttack" | "spellDc"): PcItemBonus[] {
  return ofKind(modifiers, kind).map(({ rowId, item, effect }) => ({ rowId, item, amount: effect.bonus }));
}
export const itemBonusTotal = (bonuses: readonly PcItemBonus[]): number => sum(bonuses.map(bonus => bonus.amount));

/**
 * A score with its items: the highest `set` when it beats the own score, then every bonus, each up to
 * its own maximum. Sets that change nothing are marked overruled.
 */
export function itemAbilityScore(modifiers: readonly PcItemModifier[], ability: PcAbility, own: number): number {
  const scores = ofKind(modifiers, "abilityScore").filter(({ effect }) => effect.ability === ability);
  let score = own;
  let best: PcItemModifier | undefined;
  for (const modifier of scores) {
    if (modifier.effect.mode !== "set") continue;
    if (modifier.effect.value > score) {
      if (best) best.overruled = true;
      best = modifier;
      score = modifier.effect.value;
    } else modifier.overruled = true;
  }
  for (const { effect } of scores) {
    if (effect.mode !== "bonus") continue;
    const limit = effect.value > 0 ? Math.max(score, effect.max ?? ABILITY_SCORE_MAX) : ABILITY_SCORE_MAX;
    score = Math.max(1, Math.min(limit, score + effect.value));
  }
  return score;
}

/** What the character brings to worn armor and shields. */
export interface PcArmorWearer {
  /** Rows of shields that give this character no Armor Class. They still count as held. */
  untrainedShields?: ReadonlySet<string>;
  /** A selected armor option can include a shield without a corresponding inventory row. */
  untrainedOwnShield?: true;
  /** The most Dexterity medium armor adds, when more than the usual 2. */
  mediumDexterity?: number;
}
const MEDIUM_DEXTERITY = 2;

/**
 * Armor Class from the character's own calculation and the items. One armor counts, the best with its
 * own bonuses, since calculations never combine; one shield counts, the build's or the best carried
 * one; bonuses of other items add up. An effect with a condition (`when`) counts only while it holds,
 * whatever that armor or shield is worth.
 */
export function itemArmorClass(
  modifiers: readonly PcItemModifier[], rows: readonly PcInventoryRow[], own: { base: number; shield: number }, dexterity: number,
  { untrainedShields, untrainedOwnShield, mediumDexterity = 0 }: PcArmorWearer = {},
): number {
  const equipment = pcWornArmor(rows);
  const barred = ({ effect: { when } }: ModifierOf<"armorClass">) => when !== undefined
    && (equipment.armor.size > 0 || (when === "noArmorOrShield" && (equipment.shield || own.shield > 0)));
  const armor = ofKind(modifiers, "armorClass").filter(modifier => {
    if (!barred(modifier)) return true;
    modifier.overruled = true;
    return false;
  });
  const bonusOf = (rowId: string) =>
    sum(armor.filter(modifier => modifier.rowId === rowId && modifier.effect.mode === "bonus").map(({ effect }) => effect.value));
  const armorRows = new Set(rows.filter(hasArmorBase).map(row => row.rowId));
  const mediumRows = new Set(rows.filter(row => row.rules?.category === "medium armor").map(row => row.rowId));
  let base = own.base;
  let worn: PcItemModifier | undefined;
  for (const modifier of armor) {
    const { mode, value } = modifier.effect;
    if (mode !== "base") continue;
    const dexCap = modifier.effect.dexCap === MEDIUM_DEXTERITY && mediumRows.has(modifier.rowId)
      ? Math.max(MEDIUM_DEXTERITY, mediumDexterity) : modifier.effect.dexCap;
    const total = value + (dexCap === 0 ? 0 : Math.min(dexterity, dexCap ?? Infinity))
      + (armorRows.has(modifier.rowId) ? bonusOf(modifier.rowId) : 0);
    if (total <= base) continue;
    worn = modifier;
    base = total;
  }

  const shieldRows = new Set(rows.filter(row => row.rules?.category === "shield" && !armorRows.has(row.rowId)).map(row => row.rowId));
  let shield = untrainedOwnShield ? 0 : own.shield;
  let held: string | undefined;
  for (const rowId of shieldRows) {
    if (untrainedShields?.has(rowId) || bonusOf(rowId) <= shield) continue;
    held = rowId;
    shield = bonusOf(rowId);
  }

  let other = 0;
  for (const modifier of armor) {
    const { rowId, effect } = modifier;
    if (effect.mode === "base") {
      if (modifier !== worn) modifier.overruled = true;
    } else if (armorRows.has(rowId)) {
      if (rowId !== worn?.rowId) modifier.overruled = true;
    } else if (shieldRows.has(rowId)) {
      if (rowId !== held) modifier.overruled = true;
    } else other += effect.value;
  }
  return base + shield + other;
}

/** A manual Armor Class replaces every item effect on it. */
export function overruleItemArmorClass(modifiers: readonly PcItemModifier[]): void {
  for (const modifier of ofKind(modifiers, "armorClass")) modifier.overruled = true;
}

/**
 * What the character wears for the rules that depend on it (Unarmored Movement, a flying speed barred in medium or heavy
 * armor): equipped armor by weight (`other` for a homebrew base with no armor category) and whether a shield is held. The
 * same rows as Armor Class: only an item whose rules the character can see counts.
 */
export function pcWornArmor(rows: readonly PcInventoryRow[]): { armor: Set<"light" | "medium" | "heavy" | "other">; shield: boolean } {
  const armor = new Set<"light" | "medium" | "heavy" | "other">();
  let shield = false;
  for (const row of rows) {
    if (!row.equipped || !isWornForArmorClass(row)) continue;
    const weight = /^(light|medium|heavy) armor$/.exec(row.rules?.category ?? "")?.[1] as "light" | "medium" | "heavy" | undefined;
    if (!hasArmorBase(row) && row.rules?.category === "shield") shield = true;
    else armor.add(weight ?? "other");
  }
  return { armor, shield };
}

export function itemSpeeds(modifiers: readonly PcItemModifier[], own: DnD5eEntityDetails["speeds"]): DnD5eEntityDetails["speeds"] {
  const speeds = { ...own };
  for (const { effect } of ofKind(modifiers, "speed")) speeds[effect.mode] = Math.max(speeds[effect.mode] ?? 0, effect.value);
  return speeds;
}

type DefenseEntity = Partial<Pick<DnD5eEntityDetails, "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities">>;

/** The character's own defenses, then those of items. */
export function itemDefenses(modifiers: readonly PcItemModifier[], entity: DefenseEntity): PcCalculatedSheet["defenses"] {
  const damage = (entries: DefenseEntity["resistances"]) =>
    (entries ?? []).map(({ damageType, conditionNote }) => ({ value: damageType, ...(conditionNote ? { note: conditionNote } : {}) }));
  const defenses: PcCalculatedSheet["defenses"] = {
    resist: damage(entity.resistances),
    immune: damage(entity.immunities),
    vulnerable: damage(entity.vulnerabilities),
    conditionImmune: (entity.conditionImmunities ?? [])
      .map(({ conditionName, conditionNote }) => ({ value: conditionName, ...(conditionNote ? { note: conditionNote } : {}) })),
  };
  for (const { rowId, item, effect } of ofKind(modifiers, "defense")) defenses[effect.mode].push({ value: effect.value, rowId, item });
  return defenses;
}

// ─── Weapons ──────────────────────────────────────────────────────────────────

/**
 * Training entries are free text: "Martial weapons", "Longswords", "Firearms" for the whole group. Without any, assume the
 * character can use it.
 */
function isTrained(training: readonly string[], row: PcInventoryRow): boolean {
  return isFirearm(row) && training.some(entry => /\bfirearms?\b/i.test(entry))
    || pcWeaponTrained(training, row.rules?.weapon?.weaponCategory, row.name);
}

/** Whether these training entries cover a weapon of this category and name. Improvised weapons alone record nothing else. */
export function pcWeaponTrained(training: readonly string[], category: string | undefined, name: string): boolean {
  const words = [category, name].flatMap(word => word?.toLowerCase() ?? []);
  return training.every(entry => /improvised/i.test(entry)) || training.some(entry => {
    const text = entry.trim().toLowerCase();
    return text !== "" && words.some(word => text.includes(word) || word.includes(text.replace(/s$/, "")));
  });
}

/** What the item's own active effects and the held styles add to its attack. An infusion comes on top (`infusionOf`). */
function weaponBonus(row: PcInventoryRow, modifiers: readonly PcItemModifier[], use: PcWeaponUse): { attack: number; damage: number } {
  const own = ofKind(modifiers, "attack").filter(modifier => modifier.rowId === row.rowId && modifier.featureId === undefined);
  return {
    attack: sum(own.map(({ effect }) => effect.attackBonus ?? 0)) + use.attack,
    damage: sum(own.map(({ effect }) => effect.damageBonus ?? 0)) + use.damage,
  };
}

/**
 * An attack for each equipped weapon, with the bonuses of its own active effects and the rules of held features, on the best
 * ability it may use, without what an infusion adds (`withInfusedWeapon`). `ownShield`: the build's own armor option holds a shield, which no row shows. The player can add it to the build.
 */
export function suggestedAttacks(
  rows: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], abilities: Record<PcAbility, number>, build: PcBuild,
  rules: ReadonlySet<PcWeaponRule> = new Set(), ownShield = false, unarmed: PcUnarmedRules = new Map(),
): PcAttack[] {
  const worn = pcWornArmor(rows);
  const unarmored = worn.armor.size === 0 && !worn.shield && !ownShield;
  const dedicated = extraMonkWeapons(build, rows, pcDedicatedRow(build, rows, rules)?.rowId);
  const martialArtsDie = pcMartialArtsDie(unarmed, rows, unarmored, dedicated);
  return rows.flatMap((row): PcAttack[] => {
    const weapon = row.rules?.weapon;
    if (!weapon || !row.equipped) return [];
    const use = pcWeaponUse(row, rows, rules, unarmored, abilities.cha, martialArtsDie, dedicated);
    const { attack: adjustment, damage: flat } = weaponBonus(row, modifiers, use);
    const ability = use.abilities.reduce((best, candidate) => abilities[candidate] > abilities[best] ? candidate : best);
    const properties = [...weapon.properties ?? [], ...use.properties];
    const dice = /^(\d*)d(\d+)$/.exec(use.die ? `1d${use.die}` : weapon.damage.dice.replaceAll(" ", ""));
    const fixed = !use.die && /^\d+$/.test(weapon.damage.dice) ? Number(weapon.damage.dice) : 0;
    const damage = dice || fixed
      ? { ...(dice ? { dice: { count: Number(dice[1] || 1), sides: Number(dice[2]) } } : {}), ...(fixed + flat ? { flat: fixed + flat } : {}), ability } as const
      : { expression: `${weapon.damage.dice}${signed(flat + abilities[ability])}` };
    return [{
      id: `item:${row.rowId}` as PcAttackId, name: row.name, timing: "action",
      roll: { kind: "attack", ability, proficient: dedicated.has(row.rowId) || isTrained(build.training.weapons, row), ...(adjustment ? { adjustment } : {}) },
      damage: [{ type: weapon.damage.type ?? "", ...damage }],
      ...(weapon.range ? { range: weapon.range } : {}),
      ...(weapon.mastery?.length ? { mastery: weapon.mastery.join(", ") } : {}),
      ...(properties.length ? { properties } : {}),
      ...(use.notes.length ? { notes: use.notes.join(". ") } : {}),
    }];
  });
}

/**
 * The attacks "Add attack" stores, one per suggestion in the same order: the weapon without a style, a bonus of its own or
 * Martial Arts, marked with its item so that `withMarkedWeapons` adds what counts whenever the sheet is read. A weapon with no
 * catalog link has nothing to follow: its attack holds the style and the bonus, without a mark.
 */
export function addedWeaponAttacks(
  rows: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], abilities: Record<PcAbility, number>, build: PcBuild, rules: ReadonlySet<PcWeaponRule> = new Set(), ownShield = false,
): PcAttack[] {
  const plain = new Set([...rules].filter(rule => !PC_WEAPON_BONUS_RULES.has(rule)));
  // As if a shield were held, which leaves a Monk the weapon's own ability and dice.
  const unarmed = ownShield || rules.has("monk2024") || rules.has("monk2014");
  const complete = suggestedAttacks(rows, modifiers, abilities, build, rules, unarmed);
  return suggestedAttacks(rows, [], abilities, build, plain, unarmed).map((attack, index) => {
    const itemId = pcAttackRow(attack, rows)?.itemId;
    return itemId === undefined ? complete[index] : { ...attack, followsItem: itemId };
  });
}

/** Whether an attack follows an item its Gear row, which now suggests `current`, is no longer linked to. */
export const isPcWeaponReplaced = (copy: PcAttack, current: PcAttack): boolean =>
  copy.followsItem !== undefined && copy.followsItem !== current.followsItem;

/**
 * "Update attack": a copy that does not follow its Gear row, brought up to `current`, the attack the row would add. Only the
 * adjustment and the first damage part's numbers are replaced: nothing tells which part of an old adjustment was a style, and
 * every other field may be the player's own choice. After a new link the ability, damage type, range, properties and mastery
 * described another weapon, so they are replaced too.
 */
export function pcUpdatedWeaponCopy(copy: PcAttack, current: PcAttack): PcAttack {
  const replaced = isPcWeaponReplaced(copy, current);
  if (copy.roll.kind !== "attack" || current.roll.kind !== "attack" || (copy.followsItem !== undefined && !replaced)) return copy;
  const { adjustment } = current.roll;
  const roll = { ...copy.roll, ...(replaced ? { ability: current.roll.ability } : {}), ...(adjustment ? { adjustment } : {}) };
  if (!adjustment) delete roll.adjustment;
  const [now] = current.damage;
  return {
    ...copy, followsItem: current.followsItem,
    ...(replaced ? { range: current.range, properties: current.properties, mastery: current.mastery } : {}),
    roll,
    damage: copy.damage.map((part, index) => {
      if (index > 0) return part;
      const { ability: usual, ...numbers } = now;
      // Damage in words says nothing about an ability of its own.
      const ability = part.expression !== undefined || (replaced && part.ability) ? usual : part.ability;
      return { ...numbers, type: replaced ? now.type : part.type, ...(ability ? { ability } : {}) };
    }),
  };
}

/**
 * A sent build from a client that may not know `followsItem`. Where it left the mark out and the numbers as they are stored,
 * the mark stays. With other numbers nothing tells a changed own bonus from a complete total copied before the attack followed
 * its item, so `unclear` is that attack's index: taking either for the other would lose a bonus or count it twice.
 */
export function pcWithFollowedAttacks(stored: PcBuild | null | undefined, sent: PcBuild): { build: PcBuild; unclear?: number } {
  const followed = new Map(stored?.attacks.flatMap(attack => attack.followsItem !== undefined ? [[attack.id, attack] as const] : []));
  let unclear: number | undefined;
  const attacks = sent.attacks.map((attack, index): PcAttack => {
    const held = attack.followsItem !== undefined ? undefined : followed.get(attack.id);
    if (!held) return attack;
    // A save DC or a typed roll takes nothing from the item, so its numbers are clear.
    if (attack.roll.kind === "attack" && !(sameJson(held.roll, attack.roll) && sameJson(held.damage, attack.damage))) unclear ??= index;
    return { ...attack, followsItem: held.followsItem };
  });
  return { build: attacks.some((attack, index) => attack !== sent.attacks[index]) ? { ...sent, attacks } : sent, ...(unclear !== undefined ? { unclear } : {}) };
}

/** Damage written as dice sums takes a bonus on its last number. Other words are the player's own and stay. */
function withFlatDamage(expression: string, bonus: number): string {
  if (!bonus || !/^\s*(?:\d*d)?\d+(?:\s*[+-]\s*(?:\d*d)?\d+)*\s*$/i.test(expression)) return expression;
  const last = /\s*([+-])\s*(\d+)\s*$/.exec(expression);
  return last ? `${expression.slice(0, last.index)}${signed(Number(`${last[1]}${last[2]}`) + bonus)}` : `${expression.trim()}${signed(bonus)}`;
}

/** The notes with what a style now says about the weapon. `plain`: what the weapon says without one. */
function withStyleNotes(notes: string | undefined, plain: readonly string[], styled: readonly string[]): string | undefined {
  return styled.reduce<string | undefined>((text, note) => {
    if (plain.includes(note) || text?.includes(note)) return text;
    const own = plain.find(entry => note.startsWith(entry));
    if (own !== undefined) return text?.replace(own, note);
    return text ? `${text}. ${note}` : note;
  }, notes);
}

/** An attack that follows its item (`followsItem`) with the item's bonuses and the held styles, each on top of the player's own numbers. */
function withItemBonus(
  attack: PcAttack, row: PcInventoryRow, modifiers: readonly PcItemModifier[], use: PcWeaponUse, plainNotes: readonly string[],
): PcAttack {
  const { roll } = attack;
  if (roll.kind !== "attack") return attack;
  const bonus = weaponBonus(row, modifiers, use);
  return {
    ...attack,
    roll: { ...roll, ...(bonus.attack ? { adjustment: (roll.adjustment ?? 0) + bonus.attack } : {}) },
    damage: attack.damage.map((part, index) => index > 0 || !bonus.damage ? part
      : part.expression !== undefined ? { ...part, expression: withFlatDamage(part.expression, bonus.damage) } : { ...part, flat: (part.flat ?? 0) + bonus.damage }),
    notes: withStyleNotes(attack.notes, plainNotes, use.notes),
  };
}

/** What infusions add to the attack made from their row, the player's own copy of it included: nothing of it is stored. */
const infusionOf = (picks: readonly PcActiveItemPick[], id: PcAttackId, rules: ReadonlySet<PcWeaponRule>): { extra: number; magicIntelligence?: true } => {
  const own = picks.filter(({ row, pick }) => `item:${row.rowId}` === id && pick.bond === "infusion");
  return {
    extra: sum(own.map(({ pick, amount }) => pick.bonus?.to === "weapon" ? amount : 0)),
    // An infused weapon is magic.
    ...(own.length > 0 && rules.has("magicIntelligence") ? { magicIntelligence: true } : {}),
  };
};

/** A suggested attack with the infusions on its item. The same object when none changes it. */
export function withInfusedWeapon(
  attack: PcAttack, picks: readonly PcActiveItemPick[], abilities: Record<PcAbility, number>, rules: ReadonlySet<PcWeaponRule> = new Set(),
): PcAttack {
  const infused = infusionOf(picks, attack.id, rules);
  return infused.extra || infused.magicIntelligence ? pcMarkedWeaponAttack(attack, infused, [], abilities) : attack;
}

/** The equipped weapon an attack was added from. */
const heldRow = (rows: readonly PcInventoryRow[], attack: PcAttack): PcInventoryRow | undefined => {
  const row = pcAttackRow(attack, rows);
  return row?.equipped && row.rules?.weapon ? row : undefined;
};

const PACT_BLADES = ["pactBlade", "pactBlade2014"] as const;

/**
 * TCE p48: simple or martial, proficient, neither Heavy nor Special. A pact weapon is proficient, and so is a weapon whose
 * own attack has proficiency ticked.
 */
function canDedicate(build: PcBuild, row: PcInventoryRow, rules: ReadonlySet<PcWeaponRule>): boolean {
  const category = row.rules?.weapon?.weaponCategory;
  return (category === "simple" || category === "martial") && !pcWeaponHas(row, "heavy") && !pcWeaponHas(row, "special")
    && (isTrained(build.training.weapons, row) || (build.pactWeaponId === `item:${row.rowId}` && PACT_BLADES.some(rule => rules.has(rule)))
      || build.attacks.some(attack => pcAttackRow(attack, [row]) && attack.roll.kind === "attack" && attack.roll.proficient));
}

/**
 * The dedicated weapon while its mark counts: the feature held, its attack in the build (the row the mark is cleared on),
 * and the item equipped and still one the print allows.
 */
export function pcDedicatedRow(build: PcBuild, rows: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule>): PcInventoryRow | undefined {
  const listed = build.attacks.find(attack => attack.id === build.dedicatedWeaponId && canBePactWeapon(attack));
  const row = rules.has("dedicatedWeapon") && listed ? heldRow(rows, listed) : undefined;
  return row && canDedicate(build, row, rules) ? row : undefined;
}

/**
 * XGE p55: a weapon the holder is proficient with that lacks Two-Handed. An attack with no readable item says only whether
 * it is proficient.
 */
function canHex(build: PcBuild, rows: readonly PcInventoryRow[], attack: PcAttack): boolean {
  const row = heldRow(rows, attack);
  return row ? !pcWeaponHas(row, "two-handed") && isTrained(build.training.weapons, row) : attack.roll.kind === "attack" && attack.roll.proficient;
}

/**
 * The attacks the Hex Warrior and Dedicated Weapon marks are offered on, and which carries the latter. `hexOffered` is set
 * only without a Pact of the Blade feature, whose own mark may go on any weapon.
 */
export function pcWeaponMarks(build: PcBuild, rows: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule> = new Set()): {
  hexOffered?: PcAttackId[];
  dedicatedWeapon?: NonNullable<PcCalculatedSheet["dedicatedWeapon"]>;
} {
  const markable = build.attacks.filter(attack => canBePactWeapon(attack) && isPcAttackAtHand(attack, rows));
  const dedicated = pcDedicatedRow(build, rows, rules);
  const attackId = dedicated && markable.find(attack => attack.id === `item:${dedicated.rowId}`)?.id;
  return {
    ...(rules.has("hexWarrior") && !hasPcPactRule(rules)
      ? { hexOffered: markable.filter(attack => canHex(build, rows, attack)).map(attack => attack.id) } : {}),
    ...(rules.has("dedicatedWeapon") ? { dedicatedWeapon: {
      offered: markable.filter(attack => {
        const row = heldRow(rows, attack);
        return row && canDedicate(build, row, rules);
      }).map(attack => attack.id),
      ...(attackId ? { attackId } : {}),
    } } : {}),
  };
}

/** Who an item effect limited to a class or an alignment is judged by. */
export const pcItemWielder = ({ classes, story }: PcBuild, alignment: string | undefined): PcItemWielder =>
  ({ classes, story: { alignment: story.alignment ?? alignment } });

/**
 * The equipment an attack that follows its item is read with while that item is put away: as if it were equipped now, beside
 * whatever else is. Every step that asks what is in hand for such an attack must use it. Undefined for any other attack.
 */
function pcDrawnWeapon(
  build: PcBuild, rows: readonly PcInventoryRow[], attack: PcAttack, wielder: PcItemWielder,
): { rows: PcInventoryRow[]; modifiers: PcItemModifier[]; picks: PcActiveItemPick[] } | undefined {
  const away = attack.followsItem !== undefined ? pcAttackRow(attack, rows) : undefined;
  if (!away?.rules?.weapon || away.equipped) return undefined;
  const drawn = rows.map(row => row === away ? { ...row, equipped: true } : row);
  const picks = pcItemPicks(build, drawn);
  return { rows: drawn, modifiers: projectItemEffects(drawn, picks, wielder).modifiers, picks };
}

/**
 * The build's attacks with the rules of the two weapon marks on the marked ones and the infusions of `picks`, while their
 * item is equipped. Neither: unchanged. One that follows its item also takes the item's bonuses and the held styles, and
 * reads as if its item were equipped now, so putting the weapon away does not lower it.
 */
export function withMarkedWeapons(
  build: PcBuild, rows: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], abilities: Record<PcAbility, number>,
  rules: ReadonlySet<PcWeaponRule> = new Set(), ownShield = false, unarmed: PcUnarmedRules = new Map(), picks: readonly PcActiveItemPick[] = [],
  wielder: PcItemWielder = build,
): PcAttack[] {
  const now = weaponsInHand(build, rows, modifiers, abilities, rules, ownShield, unarmed, picks);
  return build.attacks.map(attack => {
    const drawn = pcDrawnWeapon(build, rows, attack, wielder);
    return drawn ? weaponsInHand(build, drawn.rows, drawn.modifiers, abilities, rules, ownShield, unarmed, drawn.picks)(attack) : now(attack);
  });
}

/** What the equipment of `rows` makes of one of the build's attacks. */
function weaponsInHand(
  build: PcBuild, rows: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], abilities: Record<PcAbility, number>,
  rules: ReadonlySet<PcWeaponRule>, ownShield: boolean, unarmed: PcUnarmedRules, picks: readonly PcActiveItemPick[],
): (attack: PcAttack) => PcAttack {
  const worn = pcWornArmor(rows);
  const unarmored = worn.armor.size === 0 && !worn.shield && !ownShield;
  const dedicated = extraMonkWeapons(build, rows, pcDedicatedRow(build, rows, rules)?.rowId);
  const monk = (["monk2024", "monk2014"] as const)
    .some(rule => rules.has(rule) && fightsAsMonk(rule, rows, unarmored, dedicated));
  const martialArtsDie = monk ? pcMartialArtsDie(unarmed, rows, unarmored, dedicated) : undefined;
  const plain = new Set([...rules].filter(rule => !PC_WEAPON_BONUS_RULES.has(rule)));
  return saved => {
    const source = pcAttackRow(saved, rows);
    // Its item is gone, or its row is linked to another: nothing of the row is this attack's.
    if (saved.followsItem !== undefined && !source) return saved;
    const row = source?.rules?.weapon && source;
    const useBy = (held: ReadonlySet<PcWeaponRule>) => row && pcWeaponUse(row, rows, held, unarmored, abilities.cha, martialArtsDie, dedicated);
    const use = useBy(rules);
    const attack = saved.followsItem !== undefined && row && use ? withItemBonus(saved, row, modifiers, use, useBy(plain)!.notes) : saved;
    const infused = infusionOf(picks, attack.id, rules);
    const markable = canBePactWeapon(attack) && isPcAttackAtHand(attack, rows);
    const pact = markable && attack.id === build.pactWeaponId;
    const asMonk = markable && monk && attack.id.startsWith("item:");
    if (!pact && !asMonk) return withInfusedWeapon(attack, picks, abilities, rules);
    // An item whose weapon rules cannot be read now (hidden, deleted or emptied) left its bonus in an attack that does not follow it.
    const known = source?.rules;
    const unread = attack.id.startsWith("item:") && !known?.weapon && !known?.effects;
    const bonused = infused.extra > 0 || (unread ? attack.followsItem === undefined && attack.roll.kind === "attack" && (attack.roll.adjustment ?? 0) > 0
      : ofKind(modifiers, "attack").some(({ rowId, effect }) => rowId === row?.rowId && (effect.attackBonus || effect.damageBonus)));
    return pcMarkedWeaponAttack(attack, {
      charisma: pact && (rules.has("pactBlade") || (rules.has("hexWarrior") && (PACT_BLADES.some(rule => rules.has(rule)) || canHex(build, rows, attack)))),
      proficient: pact && PACT_BLADES.some(rule => rules.has(rule)),
      ...infused, extra: infused.extra + (pact && rules.has("improvedPactWeapon") && !bonused ? 1 : 0),
      ...(asMonk && row ? { monk: { die: use?.die, own: row.rules!.weapon!.damage.dice } } : {}),
    }, use?.abilities ?? ["str", "dex"], abilities);
  };
}

const signed = (value: number) => value === 0 ? "" : value > 0 ? `+${value}` : String(value);

// ─── Spells ───────────────────────────────────────────────────────────────────

const POOL_NAME_LENGTH = 50;
/**
 * Uses are spent under the row and the spell's ID (`item:<row>:#12`), so renaming the spell keeps them;
 * an effect without an ID (imported by name) keys them by its name, within PC_LIMITS.localId.
 */
const poolId = (row: PcInventoryRow, { name, spellId }: Pick<EffectOf<"spell">, "name" | "spellId">): PcItemPoolId =>
  spellId !== undefined ? `item:${row.rowId}:#${spellId}` : nameKey(row, name);
const nameKey = (row: PcInventoryRow, name: string): PcItemPoolId =>
  `item:${row.rowId}:${name.trim().toLowerCase().slice(0, POOL_NAME_LENGTH).trim()}`;

const RECOVERY: Readonly<Record<Extract<ItemSpellCost, { kind: "perRest" }>["rest"], readonly PcRecoveryRule[]>> = {
  short: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
  long: [{ on: "long", kind: "all" }],
  dawn: [{ on: "dawn", kind: "manual" }],
};

/**
 * The uses of spells an item casts a number of times per rest or day. A linked spell's pool also names
 * the key its uses had before the link (`legacyId`), which counts while the pool's own key has none, so
 * a use spent then stays spent; unless another of the item's spells still uses that key.
 */
export function itemSpellPools(spells: PcItemProjection["spells"]): Omit<PcPoolView, "spent" | "current">[] {
  const pools = new Map<string, Omit<PcPoolView, "spent" | "current">>();
  for (const { row, effect } of spells) {
    if (effect.cost.kind !== "perRest") continue;
    const id = poolId(row, effect);
    const legacyId = effect.spellId !== undefined ? nameKey(row, effect.name) : undefined;
    if (!pools.has(id)) pools.set(id, {
      id, label: `${row.name}: ${effect.name}`, kind: "item", capacity: effect.cost.uses, source: { name: row.name },
      recovery: [...RECOVERY[effect.cost.rest]], ...(legacyId ? { legacyId } : {}),
    });
  }
  return [...pools.values()].map(pool => {
    if (pool.legacyId === undefined || !pools.has(pool.legacyId)) return pool;
    const own = { ...pool };
    delete own.legacyId;
    return own;
  });
}

/** DMG PDF 186 and XDMG p286. The command requires wear and attunement, but
 * dawn restores the armor itself. Resolve name aliases before filtering by
 * recovery so an independently owned name key stays with its own effect. */
export function inactiveEtherealnessPools(rows: readonly PcInventoryRow[]) {
  const spells: PcItemProjection["spells"] = [];
  for (const row of rows) {
    if (row.rules?.directMagic !== "etherealArmor" || row.equipped && row.copy?.attuned) continue;
    for (const effect of row.rules.effects ?? []) {
      if (effect.kind === "spell" && effect.name.trim().toLowerCase() === "etherealness") spells.push({ row, effect });
    }
  }
  return itemSpellPools(spells).filter(pool => pool.recovery.some(rule => rule.on === "dawn"));
}

/**
 * One spell source per item. Attack and DC use the character's best spellcasting ability, or none; a
 * spell the item casts with a number of its own carries that number.
 */
export function itemSpellSources(
  spells: PcItemProjection["spells"], rolls: { attack: number; dc: number; modifier: number },
): PcItemSpellSource[] {
  const sources = new Map<string, PcItemSpellSource>();
  for (const { row, effect } of spells) {
    const source = sources.get(row.rowId) ?? { rowId: row.rowId, item: row.name, ...rolls, spells: [] };
    const { name, spellId, source: book, level, saveDc, attackBonus, timing, noConcentration, note, cost } = effect;
    const spell: PcItemSpell = {
      name, ...(spellId !== undefined ? { spellId } : {}), ...(book ? { source: book } : {}), ...(level ? { level } : {}),
      ...(saveDc !== undefined ? { saveDc } : {}), ...(attackBonus !== undefined ? { attackBonus } : {}),
      ...(timing && { timing }), ...(noConcentration && { noConcentration }), ...(note && { note }), cost,
      ...(cost.kind === "perRest" ? { poolId: poolId(row, effect) } : {}),
    };
    source.spells.push(spell);
    sources.set(row.rowId, source);
  }
  return [...sources.values()];
}
