import type { ItemEffect, ItemEffectRequirement, ItemSpellCost, ItemWielder } from "shared/domain/dnd5e/item.js";
import type {
  PcAbility, PcAttack, PcAttackId, PcBuild, PcCalculatedSheet, PcInventoryRow, PcItemBonus, PcItemModifier, PcItemPoolId, PcItemSpell,
  PcItemSpellSource, PcPoolView, PcRecoveryRule,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcMartialArtsDie, type PcUnarmedRules } from "./pcUnarmedRules.js";
import { extraMonkWeapons } from "./pcMonk/kensei.js";
import { canBePactWeapon, isPcAttackAtHand } from "./pcAttackCount.js";
import { pcItemPickModifiers, type PcActiveItemPick } from "./pcItemPicks.js";
import { castingItemActive } from "./pcCastingItems.js";
import { fightsAsMonk, hasPcPactRule, isFirearm, pcMarkedWeaponAttack, pcWeaponHas, pcWeaponUse, type PcWeaponRule } from "./pcWeaponRules.js";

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
export type PcItemWielder = Pick<PcBuild, "classes" | "story">;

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
    const own = ofKind(modifiers, "attack").filter(modifier => modifier.rowId === row.rowId && modifier.featureId === undefined);
    const use = pcWeaponUse(row, rows, rules, unarmored, abilities.cha, martialArtsDie, dedicated);
    const adjustment = sum(own.map(({ effect }) => effect.attackBonus ?? 0)) + use.attack;
    const flat = sum(own.map(({ effect }) => effect.damageBonus ?? 0)) + use.damage;
    const ability = use.abilities.reduce((best, candidate) => abilities[candidate] > abilities[best] ? candidate : best);
    const properties = [...weapon.properties ?? [], ...use.properties];
    const dice = /^(\d+)d(\d+)$/.exec(use.die ? `1d${use.die}` : weapon.damage.dice.replaceAll(" ", ""));
    const fixed = !use.die && /^\d+$/.test(weapon.damage.dice) ? Number(weapon.damage.dice) : 0;
    const damage = dice || fixed
      ? { ...(dice ? { dice: { count: Number(dice[1]), sides: Number(dice[2]) } } : {}), ...(fixed + flat ? { flat: fixed + flat } : {}), ability } as const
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

/** The equipped weapon a mark or an attack names. */
const markedRow = (rows: readonly PcInventoryRow[], id: PcAttackId | undefined) =>
  rows.find(entry => `item:${entry.rowId}` === id && entry.equipped && entry.rules?.weapon);

const PACT_BLADES = ["pactBlade", "pactBlade2014"] as const;

/**
 * TCE p48: simple or martial, proficient, neither Heavy nor Special. A pact weapon is proficient, and so is a weapon whose
 * own attack has proficiency ticked.
 */
function canDedicate(build: PcBuild, row: PcInventoryRow, rules: ReadonlySet<PcWeaponRule>): boolean {
  const category = row.rules?.weapon?.weaponCategory;
  return (category === "simple" || category === "martial") && !pcWeaponHas(row, "heavy") && !pcWeaponHas(row, "special")
    && (isTrained(build.training.weapons, row) || (build.pactWeaponId === `item:${row.rowId}` && PACT_BLADES.some(rule => rules.has(rule)))
      || build.attacks.some(attack => attack.id === `item:${row.rowId}` && attack.roll.kind === "attack" && attack.roll.proficient));
}

/**
 * The dedicated weapon while its mark counts: the feature held, its attack in the build (the row the mark is cleared on),
 * and the item equipped and still one the print allows.
 */
export function pcDedicatedRow(build: PcBuild, rows: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule>): PcInventoryRow | undefined {
  const listed = build.attacks.some(attack => attack.id === build.dedicatedWeaponId && canBePactWeapon(attack));
  const row = rules.has("dedicatedWeapon") && listed ? markedRow(rows, build.dedicatedWeaponId) : undefined;
  return row && canDedicate(build, row, rules) ? row : undefined;
}

/**
 * XGE p55: a weapon the holder is proficient with that lacks Two-Handed. An attack with no readable item says only whether
 * it is proficient.
 */
function canHex(build: PcBuild, rows: readonly PcInventoryRow[], attack: PcAttack): boolean {
  const row = markedRow(rows, attack.id);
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
  const markable = build.attacks.filter(attack => canBePactWeapon(attack) && isPcAttackAtHand(attack.id, rows));
  const dedicated = pcDedicatedRow(build, rows, rules);
  const attackId = dedicated && markable.find(attack => attack.id === `item:${dedicated.rowId}`)?.id;
  return {
    ...(rules.has("hexWarrior") && !hasPcPactRule(rules)
      ? { hexOffered: markable.filter(attack => canHex(build, rows, attack)).map(attack => attack.id) } : {}),
    ...(rules.has("dedicatedWeapon") ? { dedicatedWeapon: {
      offered: markable.filter(attack => {
        const row = markedRow(rows, attack.id);
        return row && canDedicate(build, row, rules);
      }).map(attack => attack.id),
      ...(attackId ? { attackId } : {}),
    } } : {}),
  };
}

/**
 * The build's attacks with the rules of the two weapon marks on the marked ones and the infusions of `picks`, while their
 * item is equipped. Neither: unchanged.
 */
export function withMarkedWeapons(
  build: PcBuild, rows: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], abilities: Record<PcAbility, number>,
  rules: ReadonlySet<PcWeaponRule> = new Set(), ownShield = false, unarmed: PcUnarmedRules = new Map(), picks: readonly PcActiveItemPick[] = [],
): PcAttack[] {
  const worn = pcWornArmor(rows);
  const unarmored = worn.armor.size === 0 && !worn.shield && !ownShield;
  const dedicated = extraMonkWeapons(build, rows, pcDedicatedRow(build, rows, rules)?.rowId);
  const monk = (["monk2024", "monk2014"] as const)
    .some(rule => rules.has(rule) && fightsAsMonk(rule, rows, unarmored, dedicated));
  const martialArtsDie = monk ? pcMartialArtsDie(unarmed, rows, unarmored, dedicated) : undefined;
  return build.attacks.map(attack => {
    const infused = infusionOf(picks, attack.id, rules);
    const markable = canBePactWeapon(attack) && isPcAttackAtHand(attack.id, rows);
    const pact = markable && attack.id === build.pactWeaponId;
    const asMonk = markable && monk && attack.id.startsWith("item:");
    if (!pact && !asMonk) return withInfusedWeapon(attack, picks, abilities, rules);
    const row = rows.find(entry => `item:${entry.rowId}` === attack.id && entry.rules?.weapon);
    const use = row && pcWeaponUse(row, rows, rules, unarmored, abilities.cha, martialArtsDie, dedicated);
    // An item whose weapon rules cannot be read now (hidden, deleted or emptied) left its bonus in the attack stored from it.
    const known = rows.find(entry => `item:${entry.rowId}` === attack.id)?.rules;
    const unread = attack.id.startsWith("item:") && !known?.weapon && !known?.effects;
    const bonused = infused.extra > 0 || (unread ? attack.roll.kind === "attack" && (attack.roll.adjustment ?? 0) > 0
      : ofKind(modifiers, "attack").some(({ rowId, effect }) => rowId === row?.rowId && (effect.attackBonus || effect.damageBonus)));
    return pcMarkedWeaponAttack(attack, {
      charisma: pact && (rules.has("pactBlade") || (rules.has("hexWarrior") && (PACT_BLADES.some(rule => rules.has(rule)) || canHex(build, rows, attack)))),
      proficient: pact && PACT_BLADES.some(rule => rules.has(rule)),
      ...infused, extra: infused.extra + (pact && rules.has("improvedPactWeapon") && !bonused ? 1 : 0),
      ...(asMonk && row ? { monk: { die: use?.die, own: row.rules!.weapon!.damage.dice } } : {}),
    }, use?.abilities ?? ["str", "dex"], abilities);
  });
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
  spells: PcItemProjection["spells"], rolls: { attack: number; dc: number },
): PcItemSpellSource[] {
  const sources = new Map<string, PcItemSpellSource>();
  for (const { row, effect } of spells) {
    const source = sources.get(row.rowId) ?? { rowId: row.rowId, item: row.name, ...rolls, spells: [] };
    const { name, spellId, source: book, level, saveDc, attackBonus, cost } = effect;
    const spell: PcItemSpell = {
      name, ...(spellId !== undefined ? { spellId } : {}), ...(book ? { source: book } : {}), ...(level ? { level } : {}),
      ...(saveDc !== undefined ? { saveDc } : {}), ...(attackBonus !== undefined ? { attackBonus } : {}), cost,
      ...(cost.kind === "perRest" ? { poolId: poolId(row, effect) } : {}),
    };
    source.spells.push(spell);
    sources.set(row.rowId, source);
  }
  return [...sources.values()];
}
