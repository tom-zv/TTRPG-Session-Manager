import { pcBranchedMark, pcPlainMark } from "./pcBranchMarks.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import type {
  PcAbility, PcAttack, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcClass, PcCoin, PcCondition,
  PcFeature, PcFieldIssue, PcInventoryRow, PcItemBonus, PcItemModifier, PcModifierInput, PcPlayState,
  PcPoolDefinition, PcPoolId, PcPoolView, PcRank, PcRevisions, PcSheet, PcSheetContext, PcSkill, PcSpellSource, PcSpellView,
  PcSpeedBonus, PcWalkingSpeed,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { PC_SPELL_POOL, pcFixedSpell, pcSpellPlaces, pcSpellRights } from "./pcSpellGrants.js";
import { pcAttacksPerAction } from "./pcAttackCount.js";
import { classCasting, hasArcaneRecovery, pcRulesClass, PC_HIT_DICE, poolCapacity, poolClasses, poolUnlimited, spellcastingSlots } from "./pcClassRules.js";
import {
  itemAbilityScore, itemArmorClass, itemBonuses, itemBonusTotal, itemDefenses, itemSpeeds, itemSpellPools, itemSpellSources,
  overruleItemArmorClass, pcWornArmor, projectItemEffects, suggestedAttacks,
} from "./pcItemEffects.js";
import { reconcilePcLevels } from "./pcLevels.js";
import { recoveryOfferViews, retainedOffers, shortRestRecoveries } from "./pcRecoveryOffers.js";
import { pcCreatedSlots, withoutLostCreatedSlots } from "./pcSlotConversion.js";
import {
  pcArmorBonus, pcArmorFormulas, pcArmorWearer, pcDerivedSize, pcEffectIdentity, pcEffectOwners, pcFallbackArmorClass, pcHitPointBonus, pcOwedHitPoints, pcVitalEffects,
  type PcVitalEffects,
} from "./pcVitals.js";
import { isPcUnarmedRule, pcUnarmedAttacks, type PcUnarmedRule } from "./pcUnarmedRules.js";
import { isPcWeaponRule, type PcWeaponRule } from "./pcWeaponRules.js";
import { ABILITY_KEYS, DEFAULT_PLAYER_CHARACTER, PLAYER_CHARACTER_SIZES } from "./playerCharacter.js";

export const PC_SHEET_VERSION = 1;
export const PC_LIMITS = {
  amount: 1_000_000_000,
  revision: 4_294_967_295,
  level: 20,
  exhaustion: 6,
  attunement: 3,
  charges: 999,
  rowId: 64,
  localId: 128,
  proficiency: 12,
  combatBonus: 100,
  label: 512,
  text: 65_535,
  entries: 500,
} as const;
export const PC_COIN_VALUES: Readonly<Record<PcCoin, number>> = { cp: 1, sp: 10, ep: 50, gp: 100, pp: 1000 };

export const PC_SKILL_ABILITIES: Readonly<Record<PcSkill, PcAbility>> = {
  acrobatics: "dex", "animal handling": "wis", arcana: "int", athletics: "str",
  deception: "cha", history: "int", insight: "wis", intimidation: "cha", investigation: "int",
  medicine: "wis", nature: "int", perception: "wis", performance: "cha", persuasion: "cha",
  religion: "int", "sleight of hand": "dex", stealth: "dex", survival: "wis",
};

function preparationLimit(source: PcSpellSource, entry: PcClass | undefined, modifiers: Record<PcAbility, number>): number | undefined {
  if (source.preparedLimit !== undefined || !entry) return source.preparedLimit;
  const casting = classCasting(entry);
  // Nothing is prepared before the class casts at all, whatever its formula's minimum says.
  return casting.maxSpellLevel < 0 ? 0 : casting.preparedLimit(modifiers);
}

export function initialPcBuild(entity: DnD5eEntityDetails): PcBuild {
  return {
    version: PC_SHEET_VERSION,
    classes: [],
    advancement: "milestone",
    training: { armor: [], weapons: [], tools: [], languages: [...(entity.languages ?? [])] },
    story: { alignment: entity.alignment },
    features: [],
    spellSources: [],
    pools: [],
    attacks: [],
    skills: {},
    saves: {},
    armor: { options: [] },
  };
}

export function initialPcPlayState(): PcPlayState {
  return {
    version: PC_SHEET_VERSION, xp: 0, inspired: false, tempHp: 0, conditions: [],
    exhaustion: 0, preparedSpellIds: [], spent: {}, coins: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
  };
}

export function isPcInteger(value: unknown, min = 0, max: number = PC_LIMITS.amount): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Generated pool keys and object prototype members are reserved. */
export function isPcManualPoolId(id: string): boolean {
  return !/^(hd|slot|pact|arcane-recovery|item):/.test(id) && !Object.hasOwn(Object.prototype, id);
}

export function isPcStructuredId(id: string): boolean {
  return !id.startsWith("legacy:");
}

export function pcPoolSpent(spent: PcPlayState["spent"], id: PcPoolId): number {
  return Object.hasOwn(spent, id) ? spent[id] ?? 0 : 0;
}

/** Spent uses as the sheet counts them: a scaled pool whose maximum shrank is fully spent, not overspent. */
export function pcPoolUsed(spent: PcPlayState["spent"], pool: Pick<PcPoolView, "id" | "capacity" | "scaling" | "legacyId">): number {
  const count = pool.legacyId !== undefined && !Object.hasOwn(spent, pool.id) ? pcPoolSpent(spent, pool.legacyId) : pcPoolSpent(spent, pool.id);
  return pool.scaling ? Math.min(count, pool.capacity) : count;
}

function modifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

function legacyTotal(text: string): number | string {
  const trimmed = text.trim();
  const number = Number(trimmed);
  return /^[+-]?\d+$/.test(trimmed) && Number.isSafeInteger(number) ? number || 0 : text;
}

const RANKS: readonly PcRank[] = ["none", "half", "proficient", "expertise"];

/**
 * Use a different ability for a situational check while keeping the skill's training. The stronger of the player's rank
 * and `defaultRank` (what the character's owners give) counts, once. `granted` is an owner's fixed bonus, kept apart from
 * the player's `adjustment`.
 */
export function calculatePcModifier(
  ability: PcAbility, score: number, bonus: number, input: PcModifierInput = {}, defaultRank: PcRank = "none",
  items: PcItemBonus[] = [], granted = 0,
): PcCalculatedModifier {
  const rank = RANKS.indexOf(input.rank ?? "none") >= RANKS.indexOf(defaultRank) ? input.rank ?? "none" : defaultRank;
  const proficiency = { none: 0, half: Math.floor(bonus / 2), proficient: bonus, expertise: bonus * 2 }[rank];
  const abilityModifier = modifier(score);
  const adjustment = input.adjustment ?? 0;
  const derived = abilityModifier + proficiency + adjustment + granted + itemBonusTotal(items);
  const override = typeof input.totalOverride === "string" ? legacyTotal(input.totalOverride) : input.totalOverride ?? undefined;
  return { ability, abilityModifier, rank, proficiency, adjustment, ...(granted ? { granted } : {}), ...(items.length > 0 ? { items } : {}), conditional: input.conditional ?? [], derived, total: override ?? derived, override,
    overrideText: typeof input.totalOverride === "string" ? input.totalOverride : undefined,
  };
}

/** Keep the saved rules intact. Rest previews, commands and combat start see only unlocked rules. */
export function pcActiveRecovery(pool: PcPoolDefinition, classes: PcBuild["classes"]) {
  const level = classes.find(entry => entry.id === pool.scaling?.classId)?.level ?? 0;
  return pool.recovery.filter(rule => rule.fromLevel === undefined || level >= rule.fromLevel);
}

function buildPools(
  build: PcBuild, manualCapacity: (pool: PcPoolDefinition) => number = pool => pool.capacity,
  createdSlots: ReadonlyMap<number, number> = new Map(),
): { pools: Omit<PcPoolView, "spent" | "current">[]; effectiveCasterLevel: number } {
  const pools: Omit<PcPoolView, "spent" | "current">[] = build.pools
    .map(pool => ({ ...pool, recovery: pcActiveRecovery(pool, build.classes), capacity: manualCapacity(pool), kind: "manual" }));
  const long = [{ on: "long", kind: "all" }] as const;
  for (const entry of build.classes) {
    pools.push({
      id: `hd:${entry.id}`, label: `${entry.origin.name} d${entry.hitDie}`, kind: "hitDie",
      capacity: entry.level, die: entry.hitDie, classId: entry.id, source: entry.origin, recovery: [...long],
    });
    const { pact } = classCasting(entry);
    if (pact && pact.slots > 0) {
      pools.push({
        id: `pact:${entry.id}`, label: `Pact Magic (level ${pact.slotLevel})`, kind: "pact", slotLevel: pact.slotLevel,
        capacity: pact.slots, classId: entry.id, source: entry.origin, recovery: [{ on: "short", kind: "all" }, ...long],
      });
    }
  }

  const { slots, only, effectiveCasterLevel } = spellcastingSlots(build.classes);
  // A created slot can be of a level the class table does not reach yet.
  for (let level = 1; level <= Math.max(slots.length, ...createdSlots.keys()); level++) {
    const created = createdSlots.get(level) ?? 0;
    const capacity = (slots[level - 1] ?? 0) + created;
    // A custom table can skip spell levels.
    if (capacity > 0) pools.push({
      id: `slot:${level}`, label: `Level ${level} spell slots`, kind: "slot", slotLevel: level, capacity,
      ...(created ? { created } : {}), source: only?.origin ?? { name: "Spellcasting" }, recovery: [...long],
    });
  }

  // Acquired features remain displayable even when rules also supply a built-in tracker.
  for (const entry of build.classes) {
    if (hasArcaneRecovery(entry)) {
      pools.push({
        id: `arcane-recovery:${entry.id}`, label: "Arcane Recovery", kind: "arcaneRecovery",
        capacity: 1, classId: entry.id, source: entry.origin, recovery: [...long],
      });
    }
  }
  return { pools, effectiveCasterLevel };
}

function sourceSpellLevel(entry: PcClass | undefined): number {
  return entry ? classCasting(entry).maxSpellLevel : 9;
}

/** The question a species asks for the ability of a save DC alone (Kender's Taunt). */
export const PC_SAVE_DC_ABILITY = "save-dc-ability";

/**
 * Whether the source holds that ability, which is no spellcasting ability. Told by the species' answer, which a viewer the species
 * is hidden from still reads: both links are gone for them, so the name matches instead.
 */
export const pcIsSaveDcSource = ({ species }: Pick<PcBuild, "species">, { classId, featureId, origin }: PcSpellSource): boolean =>
  classId === undefined && featureId === undefined && species !== undefined && !!species.choices?.some(answer => answer.key === PC_SAVE_DC_ABILITY)
  && origin.catalogId === species.catalogId && (origin.catalogId !== undefined || origin.name === species.name);

function spellViews(build: PcBuild, play: PcPlayState, modifiers: Record<PcAbility, number>, proficiency: number, items: { attack: number; dc: number }): PcSpellView[] {
  let grantRights: ReturnType<typeof pcSpellRights> | undefined;
  return build.spellSources.flatMap(source => {
    const entry = build.classes.find(candidate => candidate.id === source.classId);
    const maxLevel = sourceSpellLevel(entry);
    const casting = entry && classCasting(entry);
    return source.spells.map(spell => {
      const ability = spell.ability ?? source.ability ?? casting?.ability;
      const abilityModifier = ability === undefined ? undefined : modifiers[ability];
      const base = abilityModifier === undefined ? undefined : abilityModifier + proficiency;
      // Class preparation caps do not limit separate feature/item access like Mystic Arcanum.
      const rights = spell.binding && (grantRights ??= pcSpellRights(build))(source, spell, spell.binding);
      const eligible = spell.binding ? !!rights : spell.level <= maxLevel || (entry !== undefined && pcFixedSpell(entry, spell));
      // A known caster's book entries and slotless extras are not spells known.
      const known = casting?.knowsSpells && spell.availability === "learned" && !spell.inSpellbook && spell.withSlot !== false;
      return {
        ...spell, sourceId: source.id, ability, abilityModifier, proficiency, eligible,
        ...(spell.binding ? { rights: rights ?? { withSlot: false, ritual: false, atWill: false } } : {}),
        prepared: eligible && (spell.level === 0 || spell.availability === "alwaysPrepared" || known === true
          || (spell.availability === "preparable" && play.preparedSpellIds.includes(spell.id))),
        canPrepare: !spell.binding && eligible && spell.level > 0 && spell.availability === "preparable",
        attack: spell.attackOverride ?? source.attackOverride ?? (base === undefined ? undefined : base + items.attack),
        dc: spell.dcOverride ?? source.dcOverride ?? (base === undefined ? undefined : 8 + base + items.dc),
      };
    });
  });
}

function deriveAttacks(
  attacks: PcAttack[], modifiers: Record<PcAbility, number>, proficiency: number, spells: PcSpellView[], cantripMultiplier: number,
): PcCalculatedSheet["attacks"] {
  return attacks.map(attack => {
    const roll = attack.roll;
    let rollValue: number | string | undefined;
    switch (roll.kind) {
      case "manual":
        rollValue = roll.text;
        break;
      case "spell": {
        const spell = spells.find(entry => entry.sourceId === roll.sourceId && entry.id === roll.spellId);
        rollValue = roll.roll === "attack" ? spell?.attack : spell?.dc;
        break;
      }
      case "attack":
        rollValue = roll.override ?? (modifiers[roll.ability] + (roll.proficient ? proficiency : 0) + (roll.adjustment ?? 0));
        break;
      case "save":
        rollValue = roll.override ?? (8 + modifiers[roll.ability] + proficiency + (roll.adjustment ?? 0));
        break;
    }
    const damageValues = attack.damage.map(damage => {
      const dice = damage.dice;
      const flat = (damage.flat ?? 0) + (damage.ability ? modifiers[damage.ability] : 0);
      const count = (dice?.count ?? 0) * (dice?.cantripScaling === "dice" ? cantripMultiplier : 1);
      const formula = dice
        ? `${count}d${dice.sides}${flat === 0 ? "" : flat > 0 ? `+${flat}` : flat}`
        : String(Math.max(0, flat));
      return {
        expression: damage.expression ?? formula, type: damage.type,
        beams: dice?.cantripScaling === "beams" ? cantripMultiplier : undefined,
      };
    });
    return { ...attack, rollValue, damageValues };
  });
}

type LegacyEntity = Pick<DnD5eEntityDetails, "skills" | "saves" | "passivePerception" | "abilityScores" | "ac">
  & Partial<Pick<DnD5eEntityDetails, "size" | "speeds" | "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities">>;

function splitLegacyTotals(legacy: Record<string, string> | undefined, keys: readonly string[]) {
  const standard: Record<string, string> = {};
  const custom = [];
  for (const [key, text] of Object.entries(legacy ?? {})) {
    const normalized = key.trim().toLowerCase().replaceAll("_", " ");
    if (keys.includes(normalized) && !Object.hasOwn(standard, normalized)) standard[normalized] = text;
    else custom.push([key, text]);
  }
  return { standard, custom: Object.fromEntries(custom) as Record<string, string> };
}

export function pcCapacityContext(build: Pick<PcBuild, "classes" | "proficiencyOverride">, abilityScores: LegacyEntity["abilityScores"], itemModifiers: PcItemModifier[]) {
  const level = build.classes.reduce((sum, entry) => sum + entry.level, 0);
  const derivedProficiency = 2 + Math.floor((Math.max(level, 1) - 1) / 4);
  const proficiency = build.proficiencyOverride ?? derivedProficiency;
  const scores = Object.fromEntries(ABILITY_KEYS.map(key =>
    [key, itemAbilityScore(itemModifiers, key, abilityScores[key])])) as Record<PcAbility, number>;
  const modifiers = Object.fromEntries(ABILITY_KEYS.map(key => [key, modifier(scores[key])])) as Record<PcAbility, number>;
  return { classes: build.classes, characterLevel: level, derivedProficiency, proficiency, scores, modifiers };
}

export function calculatePcSheet(
  entity: LegacyEntity, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[] = [],
): PcCalculatedSheet {
  const { modifiers: itemModifiers, spells: itemSpells } = projectItemEffects(items);
  const context = pcCapacityContext(build, entity.abilityScores, itemModifiers);
  const { characterLevel: level, derivedProficiency, proficiency, scores, modifiers } = context;
  const checkBonuses = itemBonuses(itemModifiers, "abilityChecks");
  const saveBonuses = itemBonuses(itemModifiers, "saves");
  const abilities = Object.fromEntries(ABILITY_KEYS.map(key => [
    key, { score: scores[key], modifier: modifiers[key] },
  ])) as PcCalculatedSheet["abilities"];
  const oldSkills = splitLegacyTotals(entity.skills, Object.keys(PC_SKILL_ABILITIES));
  const oldSaves = splitLegacyTotals(entity.saves, ABILITY_KEYS);
  const effects = pcGrantedEffects(build);
  const bonus = pcHitPointBonus(build, build.classes, effects);
  const jack = pcJackOfAllTrades(build, effects);
  const totalFor = (ability: PcAbility, old: string | undefined, bonuses: PcItemBonus[], input?: PcModifierInput, rank?: PcRank, granted?: number) =>
    calculatePcModifier(ability, scores[ability], proficiency,
      { totalOverride: old, ...input }, rank, bonuses, granted);
  const skills = Object.fromEntries((Object.entries(PC_SKILL_ABILITIES) as [PcSkill, PcAbility][]).map(([key, ability]) => [
    key, totalFor(ability, oldSkills.standard[key], checkBonuses, build.skills[key], jack ? "half" : "none"),
  ])) as PcCalculatedSheet["skills"];
  const saves = Object.fromEntries(ABILITY_KEYS.map(ability => [
    ability, totalFor(ability, oldSaves.standard[ability], saveBonuses, build.saves[ability]),
  ])) as PcCalculatedSheet["saves"];
  const perception = skills.perception;
  const passive = 10 + (typeof perception.total === "number" ? perception.total : perception.derived);
  const passiveOverride = build.passivePerceptionOverride === null
    ? undefined : build.passivePerceptionOverride ?? entity.passivePerception;

  const unarmored = 10 + modifiers.dex;
  const options = build.armor.options.map(option => ({
    ...option,
    total: option.base + (option.ability
      ? Math.min(modifiers[option.ability], option.maximumAbilityBonus ?? Infinity) : 0)
      + (option.shieldBonus ?? 0) + (option.adjustment ?? 0),
  }));
  const selectedArmor = options.find(option => option.id === build.armor.selectedId);
  const formulas = pcArmorFormulas(build, items, modifiers, effects, selectedArmor || build.armor.manual != null ? undefined : itemModifiers);
  const selectedFormula = selectedArmor ? undefined : formulas.find(entry => entry.id === build.armor.selectedId);
  const selectedId = selectedArmor?.id ?? selectedFormula?.id;
  // Without an explicit null, the stat block's AC is a manual one. It also holds the last written total,
  // so adding item effects to it would add them again on every save.
  const manual = build.armor.manual ?? (selectedId || build.armor.manual === null ? undefined : entity.ac);
  if (manual !== undefined) overruleItemArmorClass(itemModifiers);
  const wearer = pcArmorWearer(build, items, effects);
  const ownShield = selectedArmor?.shieldBonus ?? 0;
  // An ineligible formula already reports the fallback, including the same item and catalog bonuses.
  const armorClass = manual ?? selectedFormula?.total ?? (selectedArmor
    ? itemArmorClass(itemModifiers, items, { base: selectedArmor.total - ownShield, shield: ownShield }, modifiers.dex, wearer)
    : pcFallbackArmorClass(itemModifiers, items, modifiers.dex, wearer)) + pcArmorBonus(build, items, effects);
  const worn = pcWornArmor(items);
  const unarmedAttacks = effects.unarmedRules ? pcUnarmedAttacks(effects.unarmedRules, {
    rows: items, weaponRules: effects.weaponRules ?? new Set(), abilities: modifiers, armor: worn.armor.size > 0, shield: worn.shield || ownShield > 0,
  }) : [];
  const cantripMultiplier = level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1;
  const itemCasting = {
    attack: itemBonusTotal(itemBonuses(itemModifiers, "spellAttack")), dc: itemBonusTotal(itemBonuses(itemModifiers, "spellDc")),
  };
  const spells = spellViews(build, play, modifiers, proficiency, itemCasting);
  const castingAbilities = [...build.classes.map(entry => classCasting(entry).ability), ...build.spellSources.filter(source => !pcIsSaveDcSource(build, source)).map(source => source.ability)]
    .flatMap(ability => ability === undefined ? [] : [modifiers[ability]]);
  const itemCast = proficiency + (castingAbilities.length > 0 ? Math.max(...castingAbilities) : 0);
  const spellPreparation = build.spellSources.map(source => {
    const entry = build.classes.find(candidate => candidate.id === source.classId);
    const casting = entry && classCasting(entry);
    const place = entry && pcSpellPlaces(build, entry);
    return {
      sourceId: source.id, maxLevel: sourceSpellLevel(entry),
      limit: preparationLimit(source, entry, modifiers),
      count: spells.filter(spell => spell.sourceId === source.id && (place ? place(spell) === "spell" : spell.level > 0)
        && spell.prepared && spell.availability !== "alwaysPrepared").length,
      cantripLimit: casting?.cantripLimit,
      ...(casting?.knowsSpells ? { known: true as const } : {}),
    };
  });
  const { pools, effectiveCasterLevel } = buildPools(build, pool => poolCapacity(pool, context), pcCreatedSlots(build, play));
  const poolViews = [...pools, ...itemSpellPools(itemSpells)].map(pool => {
    if (poolUnlimited(pool, context)) return { ...pool, spent: 0, current: pool.capacity, unlimited: true as const };
    const spent = pcPoolUsed(play.spent, pool);
    return { ...pool, spent, current: Math.max(0, pool.capacity - spent) };
  });
  const limit = pcAttunementLimit(build);
  const used = items.filter(item => item.copy?.attuned).length;
  return {
    level, proficiency, derivedProficiency, abilities, skills, saves,
    customSkills: oldSkills.custom, customSaves: oldSaves.custom,
    passivePerception: { total: passiveOverride ?? passive, derived: 10 + perception.derived, override: passiveOverride },
    initiative: totalFor("dex", undefined, checkBonuses, build.initiative,
      effects.initiative.has("proficiency") ? "proficient" : jack === "skillsAndInitiative" ? "half" : "none",
      effects.initiative.has("plusFive") ? 5 : 0),
    hp: { bonus, owed: pcOwedHitPoints(bonus, build.hpCredit) },
    size: pcDerivedSize(build, level, effects) ?? entity.size ?? DEFAULT_PLAYER_CHARACTER.size,
    ac: { total: armorClass, unarmored, manual, options, formulas, selectedId },
    attacks: deriveAttacks([...build.attacks, ...unarmedAttacks], modifiers, proficiency, spells, cantripMultiplier),
    suggestedAttacks: deriveAttacks(suggestedAttacks(items, itemModifiers, modifiers, build, effects.weaponRules, ownShield > 0, effects.unarmedRules), modifiers, proficiency, spells, cantripMultiplier)
      .map(attack => ({ ...attack, rowId: attack.id.slice("item:".length) })),
    ...pcAttacksPerAction(build, items),
    itemModifiers,
    itemSpells: itemSpellSources(itemSpells, { attack: itemCast + itemCasting.attack, dc: 8 + itemCast + itemCasting.dc }),
    speeds: pcSpeeds(build, entity.speeds ?? {}, effects, scores.str, items, itemModifiers, ownShield > 0),
    defenses: itemDefenses(itemModifiers, entity),
    cantripMultiplier, spells, spellPreparation, effectiveCasterLevel,
    pools: poolViews,
    offers: recoveryOfferViews(build, play, poolViews),
    optionalRecoveries: shortRestRecoveries(build, poolViews),
    copperValue: (Object.keys(PC_COIN_VALUES) as PcCoin[])
      .reduce((sum, coin) => sum + play.coins[coin] * PC_COIN_VALUES[coin], 0),
    attunement: { limit, used, available: Math.max(0, limit - used) },
  };
}

// ─── Effects of accepted owners (08) ─────────────────────────────────────────

/**
 * Server-owned on an accepted owner's `applied`: an effect its option grants. `effect.initiative=proficiency` or `=plusFive`,
 * `effect.jack=skills` or `=skillsAndInitiative`, and an accepted speed equal to the walking speed,
 * `effect.walking=fly` or `effect.walking=fly/noMediumOrHeavyArmor`. The sheet derives from the owners that remain, so
 * a removed owner takes its effect with it. A bonus to speeds is `effect.speedBonus=10:walk/noHeavyArmor` or
 * `effect.speedBonus=10:walk+climb+swim`;
 * a rule for the attacks of equipped weapons is `effect.weapon=<id>` (`PC_WEAPON_RULES`), once however many owners hold it;
 * an unarmed strike or natural attack is `effect.unarmed=<id>` (`PC_UNARMED_RULES`), whose die can follow the owner's class level. A speed of
 * a fixed distance is on the stat block, and `effect.fixedSpeed=fly:50/noMediumOrHeavyArmor` says which armor bars it. HP and speed bonuses stack across distinct catalog identities.
 * An effect one alternative of a group gives names it at the end (`pcBranchMarks.ts`).
 */
export { PC_EFFECT_MARK };
export const pcEffectMark = (effect: "initiative" | "jack" | "walking" | "hp" | "armor" | "armorBonus" | "mediumArmorDexterity" | "size" | "fixedSpeed" | "speedBonus" | "weapon" | "unarmed", value: string): string => `${PC_EFFECT_MARK}${effect}=${value}`;
export const pcWalkingMark = ({ mode, restriction, branch }: PcWalkingSpeed): string =>
  pcBranchedMark(pcEffectMark("walking", restriction ? `${mode}/${restriction}` : mode), branch);
export const pcSpeedBonusMark = ({ amount, modes, when }: PcSpeedBonus): string =>
  pcEffectMark("speedBonus", `${amount}:${modes.join("+")}${when ? `/${when}` : ""}`);

/** A fixed speed an owner gives, and the armor that takes it away. */
interface PcFixedSpeed {
  mode: PcWalkingSpeed["mode"];
  distance: number;
  restriction?: PcWalkingSpeed["restriction"];
}
export const PC_FIXED_SPEED_MODES = ["climb", "swim", "fly", "burrow"] as const;
export const pcFixedSpeedMark = ({ mode, distance, restriction }: PcFixedSpeed): string =>
  pcEffectMark("fixedSpeed", `${mode}:${distance}${restriction ? `/${restriction}` : ""}`);

const WALKING_MODES: readonly string[] = PC_FIXED_SPEED_MODES;
const RESTRICTIONS: readonly string[] = ["noHeavyArmor", "noMediumOrHeavyArmor"];

export interface PcGrantedEffects extends PcVitalEffects {
  initiative: Set<"proficiency" | "plusFive">;
  jack: Set<"skills" | "skillsAndInitiative">;
  walking: PcWalkingSpeed[];
  speedBonus?: PcSpeedBonus[];
  fixedSpeeds?: PcFixedSpeed[];
  weaponRules?: Set<PcWeaponRule>;
  /** Each with the highest level of a class that gives it, 0 where none does. */
  unarmedRules?: Map<PcUnarmedRule, number>;
}

function fixedSpeed(value: string): PcFixedSpeed | undefined {
  const match = /^(climb|swim|fly|burrow):([1-9]\d{0,2})(?:\/(noHeavyArmor|noMediumOrHeavyArmor))?$/.exec(value);
  return match ? {
    mode: match[1] as PcFixedSpeed["mode"], distance: Number(match[2]), ...(match[3] ? { restriction: match[3] as PcFixedSpeed["restriction"] } : {}),
  } : undefined;
}

function speedBonus(value: string): PcSpeedBonus | undefined {
  const match = /^([1-9]\d{0,2}):((?:walk|climb|swim)(?:\+(?:walk|climb|swim))*)(\/noHeavyArmor)?$/.exec(value);
  return match ? { amount: Number(match[1]), modes: match[2].split("+") as PcSpeedBonus["modes"], ...(match[3] ? { when: "noHeavyArmor" } : {}) } : undefined;
}

/** The fixed speeds the build's owners give, by their marks. */
export const pcFixedSpeedMarks = (build: PcBuild): PcFixedSpeed[] =>
  pcEffectOwners(build).flatMap(({ origin }) => origin.applied ?? []).flatMap(mark => {
    const prefix = pcEffectMark("fixedSpeed", "");
    return mark.startsWith(prefix) ? fixedSpeed(mark.slice(prefix.length)) ?? [] : [];
  });

/** The effects the build's remaining owners hold. A mark the sheet does not know counts for nothing. */
export function pcGrantedEffects(build: PcBuild): PcGrantedEffects {
  const owners = pcEffectOwners(build);
  const effects: PcGrantedEffects = { initiative: new Set(), jack: new Set(), walking: [], ...pcVitalEffects(build, owners) };
  const walking = new Map<string, PcWalkingSpeed>();
  const sped = new Set<ReturnType<typeof pcEffectIdentity>>();
  for (const { origin, classId, mark } of owners.flatMap(({ origin, classId }) => (origin.applied ?? []).map(mark => ({ origin, classId, mark: pcPlainMark(mark) })))) {
    if (!mark.startsWith(PC_EFFECT_MARK)) continue;
    const [effect, value = ""] = mark.slice(PC_EFFECT_MARK.length).split("=", 2);
    if (effect === "initiative" && (value === "proficiency" || value === "plusFive")) effects.initiative.add(value);
    else if (effect === "jack" && (value === "skills" || value === "skillsAndInitiative")) effects.jack.add(value);
    else if (effect === "speedBonus") {
      const bonus = speedBonus(value);
      if (!bonus || sped.has(pcEffectIdentity(origin))) continue;
      (effects.speedBonus ??= []).push(bonus);
      sped.add(pcEffectIdentity(origin));
    } else if (effect === "fixedSpeed") {
      const speed = fixedSpeed(value);
      if (speed) (effects.fixedSpeeds ??= []).push(speed);
    } else if (effect === "weapon") {
      if (isPcWeaponRule(value)) (effects.weaponRules ??= new Set()).add(value);
    } else if (effect === "unarmed") {
      if (!isPcUnarmedRule(value)) continue;
      const level = build.classes.find(entry => entry.id === classId)?.level ?? 0;
      const held = effects.unarmedRules ??= new Map();
      held.set(value, Math.max(level, held.get(value) ?? 0));
    } else if (effect === "walking") {
      const [mode, restriction] = value.split("/", 2);
      if (!WALKING_MODES.includes(mode) || (restriction !== undefined && !RESTRICTIONS.includes(restriction))) continue;
      // The same speed from two owners counts once; an unrestricted one wins over a restricted one.
      const held = walking.get(mode);
      if (!held || (held.restriction && (!restriction || restriction === "noHeavyArmor"))) {
        walking.set(mode, { mode, ...(restriction ? { restriction } : {}) } as PcWalkingSpeed);
      }
    }
  }
  effects.walking = [...walking.values()];
  return effects;
}

/**
 * Jack of All Trades: the player's own setting wins. Otherwise an accepted owner's mark, the 2014 printing also on
 * initiative. A class without catalog rules keeps the name rule (a Bard of level 2 or more); a class with them does not.
 */
export function pcJackOfAllTrades(build: PcBuild, effects = pcGrantedEffects(build)): "skills" | "skillsAndInitiative" | undefined {
  if (build.jackOfAllTrades === false) return undefined;
  if (effects.jack.has("skillsAndInitiative")) return "skillsAndInitiative";
  if (build.jackOfAllTrades === true || effects.jack.has("skills")) return "skills";
  return build.classes.some(entry => entry.level >= 2 && pcRulesClass(entry) === "bard") ? "skills" : undefined;
}

/** A table's entry for a level. A table shorter than the level keeps its last entry. */
const atLevel = (table: readonly number[], level: number) => level >= 1 && table.length > 0 ? table[Math.min(level, table.length) - 1] : 0;

/** "Your speed is not reduced by wearing heavy armor": PHB p20 and PSK's dwarf. The later printings dropped it. */
const STEADY_DWARF_BOOKS: readonly (string | undefined)[] = ["PHB", "PSK", undefined];
/** "Your speed isn't reduced if you are … wearing heavy armor" (DMG p156, XDMG p240). */
const STEADY_BOOTS = "Boots of Striding and Springing";

/**
 * Whether worn armor asks for more Strength than the character has. A species saved before this rule keeps its exemption
 * by its own name and book; a typed dwarf that names no book keeps its speed too.
 */
function slowedByArmor(build: PcBuild, strength: number, items: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[]): boolean {
  if (!items.some(row => row.equipped && row.rules?.category === "heavy armor" && (row.rules.strength ?? 0) > strength)) return false;
  if (build.species && /\bdwarf\b/i.test(build.species.name) && STEADY_DWARF_BOOKS.includes(build.species.book)) return false;
  return !modifiers.some(({ item, effect }) => effect.kind === "speed" && item === STEADY_BOOTS);
}

/**
 * The character's speeds. The stat block's values are the player's and never change here. Unarmored Movement adds its
 * class's bonus for that class's own level (never the character level) to the walking speed while no armor is worn and no
 * shield held, an item or the build's own shield. An owner's bonus to speed adds to that, typed or not, and never gives a
 * speed the character does not have. Heavy armor above the wearer's Strength then takes 10 feet of the walk. Items then raise a speed to their minimum. An accepted walking-relative
 * speed equals the walking speed that results (08-R3), unless the stat block has its own value for the mode or the
 * character wears armor its restriction bars; an item's own grant of that mode still counts where it is faster. A fixed
 * speed every owner of that distance bars in the worn armor is hidden; one the player typed with another distance stays.
 */
export function pcSpeeds(
  build: PcBuild, own: DnD5eEntityDetails["speeds"], effects: Pick<PcGrantedEffects, "walking" | "speedBonus" | "fixedSpeeds">, strength: number, items: readonly PcInventoryRow[],
  modifiers: readonly PcItemModifier[], ownShield: boolean,
): DnD5eEntityDetails["speeds"] {
  const base = { ...own };
  const worn = pcWornArmor(items);
  const barred = (restriction: PcWalkingSpeed["restriction"]) => restriction !== undefined
    && (worn.armor.has("heavy") || (restriction === "noMediumOrHeavyArmor" && worn.armor.has("medium")));
  for (const mode of PC_FIXED_SPEED_MODES) {
    const owners = (effects.fixedSpeeds ?? []).filter(entry => entry.mode === mode && entry.distance === base[mode]);
    if (owners.length > 0 && owners.every(entry => barred(entry.restriction))) delete base[mode];
  }
  const bonus = Math.max(0, ...build.classes.map(entry => atLevel(entry.rules?.unarmoredMovementByLevel ?? [], entry.level)));
  if (bonus > 0 && base.walk !== undefined && worn.armor.size === 0 && !worn.shield && !ownShield) base.walk += bonus;
  const added = (mode: PcSpeedBonus["modes"][number]) => (effects.speedBonus ?? [])
    .reduce((sum, entry) => sum + (entry.modes.includes(mode) && !(entry.when && worn.armor.has("heavy")) ? entry.amount : 0), 0);
  if (base.walk !== undefined && (own.walk ?? 0) > 0) base.walk += added("walk");
  if (base.walk !== undefined && slowedByArmor(build, strength, items, modifiers)) base.walk = Math.max(0, base.walk - 10);
  const speeds = itemSpeeds(modifiers, base);
  for (const mode of ["climb", "swim"] as const) {
    const speed = speeds[mode] ?? 0;
    if (speed > 0) speeds[mode] = speed + added(mode);
  }
  const walk = speeds.walk ?? 0;
  for (const { mode, restriction } of effects.walking) {
    if (base[mode] !== undefined || walk <= 0 || barred(restriction)) continue;
    speeds[mode] = Math.max(speeds[mode] ?? 0, walk);
  }
  return speeds;
}

/** Server-owned on an accepted owner's `applied`: the attunement limit its option grants (`attunement.4`). */
export const PC_ATTUNEMENT_MARK = "attunement.";

/**
 * How many items the character can attune to: a manual limit wins (policy 3). Otherwise the greatest limit an owner it
 * still holds accepted, never a sum of them (D6 case J), and at least the standard three. A removed owner takes its
 * mark with it, so the limit falls back; attuned items stay and the overage shows as used above the limit.
 */
export function pcAttunementLimit(build: PcBuild): number {
  if (build.attunementLimit !== undefined) return build.attunementLimit;
  const granted = pcEffectOwners(build).flatMap(({ origin }) => origin.applied ?? []).flatMap(mark => {
    const limit = mark.startsWith(PC_ATTUNEMENT_MARK) ? Number(mark.slice(PC_ATTUNEMENT_MARK.length)) : undefined;
    return isPcInteger(limit, 1, PC_LIMITS.combatBonus) ? [limit] : [];
  });
  return Math.max(PC_LIMITS.attunement, ...granted);
}

export function legacyPcFeatures(entity: Pick<DnD5eEntityDetails, "actions" | "traits">): PcFeature[] {
  const legacy = { name: "Legacy stat block" };
  return [
    ...(entity.traits ?? []).map((trait, index): PcFeature => ({
      id: `legacy:trait:${index}` as PcFeature["id"], name: trait.name, source: legacy, category: "other",
      choices: [], paragraphs: [trait.description],
    })),
    ...(entity.actions ?? []).map((action, index): PcFeature => ({
      id: `legacy:action:${index}` as PcFeature["id"], name: action.name, source: legacy, category: "other",
      choices: [], paragraphs: [action.description], actionLabel: action.actionType,
      timing: action.actionType === "action" || action.actionType === "bonus action" || action.actionType === "reaction"
        ? action.actionType : "other",
    })),
  ];
}

export interface PcSheetInput {
  entity: DnD5eEntityDetails;
  build?: PcBuild | null;
  play?: PcPlayState | null;
  currentHp?: number | null;
  inventory?: readonly PcInventoryRow[];
  revisions?: Partial<PcRevisions>;
  context: PcSheetContext;
  asOf?: number;
}

export function pcConditionExpiry(value: string): number {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
}

export function hasPcConditionExpired(condition: PcCondition, asOf?: number): boolean {
  return asOf !== undefined && condition.expiresAt !== undefined && pcConditionExpiry(condition.expiresAt) <= asOf;
}

/** Read projection. Missing documents remain virtual at revision zero. */
export function projectPcSheet(input: PcSheetInput): PcSheet {
  const { entity, context } = input;
  const build = input.build ?? initialPcBuild(entity);
  const play = input.play ?? initialPcPlayState();
  const revisions = { build: 0, play: 0, inventory: 0, ...input.revisions };
  const vitals = context.authority.kind === "live" ? context.authority.vitals : {
    maxHp: entity.hp, currentHp: Math.min(entity.hp, Math.max(0, input.currentHp ?? entity.hp)),
    tempHp: play.tempHp, conditions: play.conditions.filter(condition => !hasPcConditionExpired(condition, input.asOf)),
    exhaustion: play.exhaustion,
  };
  const items = [...(input.inventory ?? [])];
  return {
    entity, build, play, revisions, context, vitals,
    inventory: { items, revision: revisions.inventory },
    calculated: calculatePcSheet(entity, build, play, items),
    legacyFeatures: legacyPcFeatures(entity),
  };
}

/** Why a background's custom increases break the rule (+2/+1 or +1/+1/+1, each on a different ability), or undefined. None is blank, not wrong. */
export function pcCustomIncreaseIssue(increases: readonly { ability: string; amount: number }[]): string | undefined {
  // None placed yet: the part is chosen and left blank.
  if (increases.length === 0) return undefined;
  const amounts = increases.map(entry => entry.amount).sort((a, b) => b - a).join(",");
  if (amounts !== "2,1" && amounts !== "1,1,1") return "The increases are +2 and +1, or +1 three times.";
  if (new Set(increases.map(entry => entry.ability)).size !== increases.length) return "Each increase must go to a different ability.";
  return undefined;
}

/** Validate identities and mechanical references after structural decoding and catalog resolution. */
export function validatePcBuild(build: PcBuild): PcFieldIssue[] {
  const issues: PcFieldIssue[] = [];
  const issue = (field: string, message: string) => issues.push({ field, message });
  function checkIds(field: string, entries: readonly { id: string }[]) {
    const ids = new Set(entries.map(entry => entry.id));
    if (ids.size !== entries.length || ids.has("")) issue(field, "IDs must be nonempty and unique.");
    return ids;
  }
  const classes = checkIds("classes", build.classes);
  const features = checkIds("features", build.features);
  if (build.features.some(feature => !isPcStructuredId(feature.id))) issue("features", "The legacy feature namespace is reserved.");
  const armor = checkIds("armor.options", build.armor.options);
  checkIds("attacks", build.attacks);
  if (build.attacks.some(attack => !isPcStructuredId(attack.id))) issue("attacks", "The legacy feature namespace is reserved.");
  checkIds("spellSources", build.spellSources);
  checkIds("spellSources.spells", build.spellSources.flatMap(source => source.spells));
  checkIds("pools", build.pools);
  if (build.startingClassId !== undefined && !classes.has(build.startingClassId)) issue("startingClassId", "Unknown class.");
  if (build.armor.selectedId !== undefined && !armor.has(build.armor.selectedId)
    && !pcVitalEffects(build).armor?.some(entry => entry.id === build.armor.selectedId)) {
    issue("armor.selectedId", "Unknown armor calculation.");
  }
  if (build.classes.some(entry => !isPcInteger(entry.level, 1, PC_LIMITS.level))
    || build.classes.reduce((sum, entry) => sum + entry.level, 0) > PC_LIMITS.level) {
    issue("classes", "Class levels must be positive and sum to at most 20.");
  }
  if (!reconcilePcLevels(build)) {
    issue("levels", "Each class level needs one record in character level order.");
  }
  const customOn = [...build.classes.flatMap(entry => [entry.origin, entry.subclass]), build.species,
    ...build.features.map(feature => feature.source), ...build.spellSources.map(source => source.origin), ...build.pools.map(pool => pool.source)];
  if (customOn.some(origin => origin?.custom !== undefined)) issue("custom", "Only a background takes custom parts.");
  const custom = build.background?.custom;
  const increaseIssue = custom?.abilities && pcCustomIncreaseIssue(custom.abilities);
  if (increaseIssue) issue("background.custom.abilities", increaseIssue);
  if (custom?.skills && new Set(custom.skills).size !== custom.skills.length) issue("background.custom.skills", "A skill is repeated.");
  if (custom?.tools && new Set(custom.tools.map(tool => tool.trim().toLowerCase())).size !== custom.tools.length) issue("background.custom.tools", "A tool is repeated.");
  // The custom feat is held only through the background: deleting it elsewhere is refused with where to change it.
  if (custom?.feat !== undefined && !build.features.some(feature => feature.id === custom.feat && feature.category === "feat")) {
    issue("background.custom.feat", "Change this feat at Origin: Background › Customize.");
  }
  if (build.customNotes && new Set(build.customNotes.map(note => note.decision)).size !== build.customNotes.length) {
    issue("customNotes", "Each decision has at most one note.");
  }
  if (build.hpCredit !== undefined && !isPcInteger(build.hpCredit)) issue("hpCredit", "Invalid maximum HP credit.");
  if (build.sizeOverride != null && !PLAYER_CHARACTER_SIZES.includes(build.sizeOverride)) issue("sizeOverride", "Invalid size.");
  if (build.attunementLimit !== undefined && !isPcInteger(build.attunementLimit, 0, PC_LIMITS.combatBonus)) issue("attunementLimit", "Invalid attunement limit.");
  if (build.proficiencyOverride !== undefined && !isPcInteger(build.proficiencyOverride, 0, PC_LIMITS.proficiency)) {
    issue("proficiencyOverride", "Invalid proficiency bonus.");
  }
  if (build.armor.manual !== undefined && build.armor.manual !== null && !isPcInteger(build.armor.manual, 0, PC_LIMITS.combatBonus)) {
    issue("armor.manual", "Invalid manual armor class.");
  }

  for (const entry of build.classes) {
    if (!PC_HIT_DICE.includes(entry.hitDie)) issue("classes.hitDie", "Expected a d4, d6, d8, d10, d12 or d20.");
    if (entry.preparedByLevel?.some(limit => !isPcInteger(limit))) issue("classes.preparedByLevel", "Invalid preparation table.");
  }
  for (const pool of build.pools) {
    if (!isPcInteger(pool.capacity) || !isPcManualPoolId(pool.id)) issue("pools", "Invalid manual pool ID or capacity.");
    const { scaling } = pool;
    if (scaling && (scaling.classId === undefined ? "by" in scaling && scaling.by === "classLevel" : !classes.has(scaling.classId))) {
      issue("pools.scaling.classId", "Uses that scale with a class level need one of the character's classes.");
    }
    // Only a pool shared across classes is handed over when one of them goes.
    const shares = scaling?.kind === "table" && scaling.sharers !== undefined;
    if (scaling && (poolClasses(scaling).some(({ classId }) => !classes.has(classId))
      || shares && (scaling.by !== "classLevel" || !scaling.acrossClasses))) {
      issue("pools.scaling.sharers", "Classes that share uses must be the character's.");
    }
    if (pool.recovery.some(rule => "amount" in rule && !isPcInteger(rule.amount, 1))) {
      issue("pools.recovery", "Recovery amounts must be positive bounded integers.");
    }
    if (pool.recovery.some(rule => rule.fromLevel !== undefined && !isPcInteger(rule.fromLevel, 1, PC_LIMITS.level))) {
      issue("pools.recovery", "Recovery requires a class level from 1 to 20.");
    }
  }
  const poolIds = new Set(buildPools(build).pools.map(pool => pool.id));
  for (const feature of build.features) {
    if (feature.poolIds?.some(id => !poolIds.has(id))) issue("features.poolIds", "A feature refers to an unavailable pool.");
    if (feature.classId !== undefined && !classes.has(feature.classId)) issue("features.classId", "Unknown class.");
  }
  for (const source of build.spellSources) {
    if (source.classId !== undefined && !classes.has(source.classId)) issue("spellSources.classId", "Unknown class.");
    if (source.featureId !== undefined && !features.has(source.featureId)) issue("spellSources.featureId", "Unknown feature.");
    if (source.preparedLimit !== undefined && !isPcInteger(source.preparedLimit)) issue("spellSources.preparedLimit", "Invalid preparation limit.");
    for (const spell of source.spells) {
      if (!isPcStructuredId(spell.id)) issue("spellSources.spells", "The legacy feature namespace is reserved.");
      if (!isPcInteger(spell.level, 0, 9)) issue("spellSources.spells.level", "Spell level must be between 0 and 9.");
      if (spell.freeUsePoolId !== undefined && !poolIds.has(spell.freeUsePoolId)) {
        issue("spellSources.spells.freeUsePoolId", "A spell refers to an unavailable pool.");
      }
    }
  }
  for (const feature of build.features) {
    for (const choice of feature.choices) {
      // A weighted allocation is complete: one distinct pick per weight of the chosen distribution, in order.
      const weights = choice.selections.map(selection => selection.weight);
      const { distribution } = choice;
      if (distribution === undefined
        ? weights.some(weight => weight !== undefined)
        : distribution.length !== weights.length || distribution.some((weight, index) => weights[index] !== weight)
          || new Set(choice.selections.map(selection => selection.key)).size !== weights.length) {
        issue("features.choices.distribution", "Each weight of the chosen distribution needs exactly one distinct selection.");
      }
    }
  }
  for (const attack of build.attacks) {
    const roll = attack.roll;
    if (attack.featureId !== undefined && !features.has(attack.featureId)) issue("attacks.featureId", "Unknown feature.");
    if (roll.kind === "spell" && !build.spellSources.some(source => source.id === roll.sourceId && source.spells.some(spell => spell.id === roll.spellId))) {
      issue("attacks.roll", "An attack refers to an unavailable spell.");
    }
  }
  return issues;
}

/**
 * On a species, the counter a replaced grant left (`resting.<grantId>=<poolId>`, ids as in `replaced.`): its spent uses stay
 * in play under that ID until a long rest, so the grant comes back with the uses it had (D4).
 */
export const PC_RESTING_MARK = "resting.";
export const pcRestingMark = (grantId: string, poolId: PcPoolId): string => `${PC_RESTING_MARK}${grantId}=${poolId}`;

/** The counters a build's species left with a replaced grant. */
export const pcRestingPools = (build: Pick<PcBuild, "species"> | null): { mark: string; grantId: string; poolId: PcPoolId }[] =>
  (build?.species?.applied ?? []).flatMap(mark => {
    const at = mark.indexOf("=");
    return mark.startsWith(PC_RESTING_MARK) && at > 0
      ? [{ mark, grantId: mark.slice(PC_RESTING_MARK.length, at), poolId: mark.slice(at + 1) as PcPoolId }] : [];
  });

/** Retain spent counts for reusable IDs. A retired catalog spell allowance goes with its last grant, unless a lineage only set it aside. */
export function reconcilePcPlayState(build: PcBuild, stored: PcPlayState): PcPlayState {
  const play = withoutLostCreatedSlots(build, stored);
  const validPrepared = new Set(build.spellSources.flatMap(source => {
    const entry = build.classes.find(candidate => candidate.id === source.classId);
    const maxLevel = sourceSpellLevel(entry);
    return source.spells.filter(spell => spell.availability === "preparable" && spell.level > 0 && spell.level <= maxLevel).map(spell => spell.id);
  }));
  const preparedSpellIds = play.preparedSpellIds.filter(id => validPrepared.has(id));
  const resting = new Set(pcRestingPools(build).map(entry => entry.poolId));
  const retired = (Object.keys(play.spent) as PcPoolId[]).filter(id => id.startsWith(PC_SPELL_POOL) && !resting.has(id) && !build.pools.some(pool => pool.id === id));
  const offers = retainedOffers(build, play).map(entry => entry.offer);
  const offersChanged = play.offers !== undefined && offers.length !== play.offers?.length;
  if (!retired.length && preparedSpellIds.length === play.preparedSpellIds.length && !offersChanged) return play;
  const spent = { ...play.spent };
  for (const id of retired) delete spent[id];
  return { ...play, preparedSpellIds, spent, ...(offersChanged && { offers }) };
}
