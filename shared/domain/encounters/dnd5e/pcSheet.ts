import { ebonSpellFilter } from "./pcPaladin/runes.js";
import { privatePaladinHp } from "./pcPaladin/vampiric.js";
import { paladinOf } from "./pcPaladin/traits.js";
import { pcBranchedMark, pcPlainMark } from "./pcBranchMarks.js";
import { applyPaladinAuras, divineShieldActive, paladinAttackCount, paladinDefenses, paladinSpeeds } from "./pcPaladin/aura.js";
import { paladinConditions, reconcilePaladin, type PaladinConditions } from "./pcPaladin/state.js";
import { devoutPools } from "./pcPaladin/devout.js";
import { pcHeldFeatSpellSlot, pcHeldSpellUse, pcSpellUsePayments, pcWithFeatSpellSlots, type PcFeatSpellSlot, type PcSpellUse } from "./pcFeatSpellSlot.js";
import { pcHeldPoolRule, pcRuledPools, type PcHeldPoolRule } from "./pcPoolRules.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import type {
  PcAbility, PcAttack, PcBuild, PcCalculatedModifier, PcCalculatedSheet, PcClass, PcCoin, PcCondition,
  PcFeature, PcFieldIssue, PcInventoryRow, PcItemBonus, PcItemModifier, PcModifierInput, PcPlayState,
  PcPoolDefinition, PcPoolId, PcPoolView, PcRank, PcRevisions, PcSheet, PcSheetContext, PcSkill, PcSpell, PcSpellSource, PcSpellView,
  PcSpeedBonus, PcWalkingSpeed,
} from "shared/DTO/pcSheets/types.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { PC_SPELL_POOL, pcFixedSpell, pcSpellPlaces, pcSpellRights, pcWithSpellPoolNames } from "./pcSpellGrants.js";
import { pcRangerPayments } from "./pcRanger.js";
import { pcUntrainedArmor } from "./pcArmorTraining.js";
import { pcAttacksPerAction } from "./pcAttackCount.js";
import { pcPickAncestors } from "./pcAcquire/origins.js";
import { classCasting, hasArcaneRecovery, pcRulesClass, PC_HIT_DICE, poolCapacity, poolClasses, poolUnlimited, spellcastingSlots } from "./pcClassRules.js";
import {
  itemAbilityScore, itemArmorClass, itemBonuses, itemBonusTotal, itemDefenses, itemSpeeds, itemSpellPools, itemSpellSources,
  overruleItemArmorClass, pcWornArmor, projectItemEffects, pcDedicatedRow, pcWeaponMarks, suggestedAttacks, withInfusedWeapon, withMarkedWeapons,
} from "./pcItemEffects.js";
import { pcItemPickAttacks, pcItemPicks } from "./pcItemPicks.js";
import { pcSpellItemBonuses } from "./pcCastingItems.js";
import { reconcilePcLevels } from "./pcLevels.js";
import { recoveryOfferViews, retainedOffers, shortRestRecoveries } from "./pcRecoveryOffers.js";
import { withToolCantrips } from "./artificer/tools.js";
import { modelAttacks } from "./artificer/armor.js";
import { inactiveArmor, withWorkshopEffects } from "./artificer/benefits.js";
import { artificerRecovery, withDrainedSlot } from "./artificer/resources.js";
import { pcCreatedSlots, withoutLostCreatedSlots } from "./pcSlotConversion.js";
import {
  pcArmorBonus, pcArmorFormulas, pcArmorWearer, pcDerivedSize, pcEffectIdentity, pcEffectOwners, pcFallbackArmorClass, pcHitPointBonus, pcItemHitPoints, pcOwedHitPoints, pcVitalEffects,
  type PcVitalEffects,
} from "./pcVitals.js";
import {
  PC_INITIATIVE_TARGETS, PC_PASSIVE_PERCEPTION_TARGETS, pcHeldBonus, pcNumberBonus, pcSaveTargets, pcSkillTargets,
  type PcHeldBonus, type PcNumberBonus,
} from "./pcRollBonuses.js";
import { activeWizardForm, wizardFormSheet } from "./pcWizard/shape.js";
import { wizardBonuses } from "./pcWizard/bonuses.js";
import { withWardPools } from "./pcWizard/pools.js";
import { reconcileMagePowers } from "./pcWarcraft/mageDamage.js";
import { reconcileMageCast } from "./pcWarcraft/mage.js";
import { pcReconcileRecall } from "./pcSpellRecall.js";
import { pcClassPreparations, pcPreparationViews } from "./pcClassPreparations.js";
import { arcaneRecoveryUses, extraPrepared, volumePreparations, wizardVolumeBuild, wizardVolumePlay } from "./pcWizard/volumes.js";
import { reconcileWizards, wizardSpellViews } from "./pcWizard/state.js";
import { pcWornRows } from "./pcTypedArmor.js";
import { extraMonkWeapons } from "./pcMonk/kensei.js";
import { monkVitals, reconcileMonk, retireMonkEffects } from "./pcMonk/state.js";
import { availableBrewPools } from "./pcMonk/brewing.js";
import { monkAttacks, monkSpellDcs, monkView } from "./pcMonk/projection.js";
import { mysticList, prepareMysticSpells } from "./pcMonk/mysticSpells.js";
import { isPcUnarmedRule, pcUnarmedAttacks, type PcUnarmedRule } from "./pcUnarmedRules.js";
import { hasPcPactRule, isPcWeaponRule, type PcWeaponRule } from "./pcWeaponRules.js";
import { ABILITY_KEYS, DEFAULT_PLAYER_CHARACTER, PLAYER_CHARACTER_SIZES } from "./playerCharacter.js";
import { calculateDruidSheet } from "./pcDruid/projection.js";
import { druidSlots, reconcileDruidPlay } from "./pcDruid/rules.js";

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

/**
 * The first build of a character whose stat block shows exactly the AC the rules give it, with or without what it wears.
 * Nobody typed that number (a character made from its name alone has 10), so the build derives AC and follows the armor
 * put on. Any other AC was typed and stays manual, and so does what the build itself says about armor.
 */
export function pcWithDerivedFirstArmor(build: PcBuild, entity: DnD5eEntityDetails, rows: readonly PcInventoryRow[]): PcBuild {
  if (build.armor.manual !== undefined || build.armor.selectedId !== undefined) return build;
  const plain = initialPcBuild(entity);
  const derived = { ...plain, armor: { ...plain.armor, manual: null } };
  // Gear put on before the first build left the stat block as it was.
  const untyped = [rows, []].some(worn => calculatePcSheet(entity, derived, initialPcPlayState(), worn).ac.total === entity.ac);
  return untyped ? { ...build, armor: { ...build.armor, manual: null } } : build;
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

/** The stored count of a pool, read from its key before a link (`legacyId`) while its own holds none. */
export function pcPoolStored(spent: PcPlayState["spent"], pool: Pick<PcPoolView, "id" | "legacyId">): number {
  return pool.legacyId !== undefined && !Object.hasOwn(spent, pool.id) ? pcPoolSpent(spent, pool.legacyId) : pcPoolSpent(spent, pool.id);
}

/** Spent uses as the sheet counts them: a scaled pool whose maximum shrank is fully spent, not overspent. */
export function pcPoolUsed(spent: PcPlayState["spent"], pool: Pick<PcPoolView, "id" | "capacity" | "scaling" | "legacyId">): number {
  const count = pcPoolStored(spent, pool);
  // A free cast a later option raised loses that maximum with the option.
  return pool.scaling || pool.id.startsWith(PC_SPELL_POOL) ? Math.min(count, pool.capacity) : count;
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
 * the player's `adjustment`, and `owners` the bonuses that name their owner.
 */
export function calculatePcModifier(
  ability: PcAbility, score: number, bonus: number, input: PcModifierInput = {}, defaultRank: PcRank = "none",
  items: PcItemBonus[] = [], plain = 0, owners?: PcNumberBonus,
): PcCalculatedModifier {
  let rank = RANKS.indexOf(input.rank ?? "none") >= RANKS.indexOf(defaultRank) ? input.rank ?? "none" : defaultRank;
  let proficiency = { none: 0, half: Math.floor(bonus / 2), proficient: bonus, expertise: bonus * 2 }[rank];
  const grantedBy = [...owners?.bonuses ?? []];
  // One number has the proficiency bonus once: a whole one replaces any half, and the larger of two halves counts.
  if (owners && (rank === "none" || rank === "half")) {
    if (owners.full) {
      rank = "none";
      proficiency = 0;
      grantedBy.push(owners.full);
    } else if (owners.half > proficiency) {
      rank = "half";
      proficiency = owners.half;
    }
  }
  const granted = plain + grantedBy.reduce((sum, entry) => sum + entry.amount, 0);
  const abilityModifier = scoreModifier(score);
  const adjustment = input.adjustment ?? 0;
  const derived = abilityModifier + proficiency + adjustment + granted + itemBonusTotal(items);
  const override = typeof input.totalOverride === "string" ? legacyTotal(input.totalOverride) : input.totalOverride ?? undefined;
  return { ability, abilityModifier, rank, proficiency, adjustment, ...(granted ? { granted } : {}), ...(grantedBy.length > 0 ? { grantedBy } : {}), ...(items.length > 0 ? { items } : {}), conditional: input.conditional ?? [], derived, total: override ?? derived, override,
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
  createdSlots: ReadonlyMap<number, number> = new Map(), items: readonly PcInventoryRow[] = [],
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
        capacity: arcaneRecoveryUses(entry, items), classId: entry.id, source: entry.origin, recovery: [...long],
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

const whilePrepared = ({ binding }: PcSpell) => binding?.kind === "atWill" && binding.whilePrepared === true;

/**
 * Sets `prepared` on each grant that casts only while its spell is prepared, from the other copies of the spell on the same
 * class's own sources in `build`. A copy whose spell ID the build lacks (a player's read of a spell hidden since) cannot be
 * matched and stays as it is: the server settles it from the saved build.
 */
export function pcFollowPreparation(spells: PcSpellView[], build: PcBuild): PcSpellView[] {
  if (!spells.some(whilePrepared)) return spells;
  const copies = new Map(build.spellSources.flatMap(source => source.spells.map(({ id, spellId }) =>
    [`${source.id}/${id}`, { spellId, list: source.classId !== undefined && source.featureId === undefined ? `class/${source.classId}` : `source/${source.id}` }] as const)));
  const copyOf = (spell: PcSpellView) => copies.get(`${spell.sourceId}/${spell.id}`);
  for (const spell of spells) {
    const own = copyOf(spell);
    if (!whilePrepared(spell) || own?.spellId === undefined) continue;
    spell.prepared = spell.eligible && spells.some(other => {
      const copy = other.prepared && !whilePrepared(other) ? copyOf(other) : undefined;
      return copy !== undefined && copy.spellId === own.spellId && copy.list === own.list;
    });
  }
  return spells;
}

/** A feature's spells that name no ability are cast with that of the class it, or what it was picked in, belongs to. */
function featureAbility(build: PcBuild, { classId, featureId }: PcSpellSource): PcAbility | undefined {
  const feature = classId === undefined && featureId !== undefined ? build.features.find(entry => entry.id === featureId) : undefined;
  if (!feature) return undefined;
  const casterId = feature.classId ?? pcPickAncestors(build, feature).find(entry => entry.classId)?.classId;
  const caster = build.classes.find(entry => entry.id === casterId);
  return caster && classCasting(caster).ability;
}

function spellViews(
  build: PcBuild, play: PcPlayState, modifiers: Record<PcAbility, number>, proficiency: number, items: PcItemModifier[], attackBonus: number,
  paid: ReturnType<typeof pcSpellUsePayments>,
): PcSpellView[] {
  let grantRights: ReturnType<typeof pcSpellRights> | undefined;
  const mystic = mysticList(build);
  const ebon = ebonSpellFilter(build, play);
  return pcFollowPreparation(build.spellSources.flatMap(source => {
    const entry = build.classes.find(candidate => candidate.id === source.classId);
    const bonus = pcSpellItemBonuses(items, entry);
    const maxLevel = sourceSpellLevel(entry);
    const casting = entry && classCasting(entry);
    // The build keeps earlier Mystic Arts picks for level Undo. They are no
    // longer known spells, including in the Cantrips and Unprepared groups.
    const current = mystic?.source.id === source.id && mystic.inactive.size
      ? source.spells.filter(spell => !mystic.inactive.has(spell.id))
      : source.spells;
    return (ebon ? current.filter(ebon) : current).map(spell => {
      const ability = spell.ability ?? source.ability ?? casting?.ability ?? featureAbility(build, source);
      const abilityModifier = ability === undefined ? undefined : modifiers[ability];
      const base = abilityModifier === undefined ? undefined : abilityModifier + proficiency;
      // Class preparation caps do not limit separate feature/item access like Mystic Arcanum.
      const rights = spell.binding && (grantRights ??= pcSpellRights(build))(source, spell, spell.binding);
      const owned = mystic?.source.id === source.id && mystic.ids.has(spell.id);
      const eligible = spell.binding ? !!rights : spell.level <= maxLevel || (entry !== undefined && pcFixedSpell(entry, spell));
      // A known caster's book entries and slotless extras are not spells known.
      const known = casting?.knowsSpells && spell.availability === "learned" && !spell.inSpellbook && spell.withSlot !== false;
      return {
        ...spell, ...paid.get(spell.id), sourceId: source.id, ability, abilityModifier, proficiency, eligible,
        ...(spell.binding ? { rights: rights ?? { withSlot: false, ritual: false, atWill: false } } : {}),
        prepared: eligible && (owned || spell.level === 0 || spell.availability === "alwaysPrepared" || known === true
          || (spell.availability === "preparable" && play.preparedSpellIds.includes(spell.id))),
        canPrepare: !owned && !spell.binding && eligible && spell.level > 0 && spell.availability === "preparable",
        attack: spell.attackOverride ?? source.attackOverride ?? (base === undefined ? undefined : base + bonus.attack + attackBonus),
        dc: spell.dcOverride ?? source.dcOverride ?? (base === undefined ? undefined : 8 + base + bonus.dc),
      };
    });
  }), build);
}

/** Attacks per action with the two weapon marks. A Hexblade's mark without a pact counts only where it is offered. */
function weaponMarkViews(
  build: PcBuild, items: readonly PcInventoryRow[], rules: ReadonlySet<PcWeaponRule> = new Set(),
): Pick<PcCalculatedSheet, "attacksPerAction" | "pactWeapon" | "dedicatedWeapon"> {
  const { hexOffered, dedicatedWeapon } = pcWeaponMarks(build, items, rules);
  const { attacksPerAction, pactWeapon } = pcAttacksPerAction(build, items, hasPcPactRule(rules) || rules.has("hexWarrior"));
  const marks = { attacksPerAction, ...(dedicatedWeapon ? { dedicatedWeapon } : {}) };
  if (!pactWeapon || !hexOffered || pactWeapon.attacks !== undefined) return { ...marks, ...(pactWeapon ? { pactWeapon } : {}) };
  const { attackId } = pactWeapon;
  return { ...marks, pactWeapon: { hexOffered, ...(attackId && hexOffered.includes(attackId) ? { attackId } : {}) } };
}

function deriveAttacks(
  attacks: PcAttack[], modifiers: Record<PcAbility, number>, proficiency: number, spells: PcSpellView[], cantripMultiplier: number,
  attackBonus = 0,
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
        rollValue = roll.override ?? (modifiers[roll.ability] + (roll.proficient ? proficiency : 0) + (roll.adjustment ?? 0) + attackBonus);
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
  & Partial<Pick<DnD5eEntityDetails, "alignment" | "size" | "speeds" | "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities">>;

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
  const modifiers = Object.fromEntries(ABILITY_KEYS.map(key => [key, scoreModifier(scores[key])])) as Record<PcAbility, number>;
  return { classes: build.classes, characterLevel: level, derivedProficiency, proficiency, scores, modifiers };
}

export function calculatePcSheet(
  entity: LegacyEntity, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[] = [], conditions?: PaladinConditions,
): PcCalculatedSheet {
  const picks = pcItemPicks(build, items);
  const { modifiers: itemModifiers, spells: itemSpells } = projectItemEffects(items, picks,
    { classes: build.classes, story: { alignment: build.story.alignment ?? entity.alignment } });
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
  const paladinCover = conditions ? applyPaladinAuras(build, play, conditions, effects) : 0;
  const inactiveSuit = inactiveArmor(build, play, items, effects);
  for (const { pick } of picks) if (pick.speed) (effects.speedBonus ??= []).push({ amount: pick.speed, modes: ["walk"] });
  const bonus = pcHitPointBonus(build, build.classes, effects) + pcItemHitPoints(build, entity.abilityScores.con, scores.con);
  const jack = pcJackOfAllTrades(build, effects);
  const attuned = items.filter(item => item.copy?.attuned).length;
  const bonusesFor = (targets: readonly string[]) => pcNumberBonus(effects.bonuses ?? [], targets, { modifiers, proficiency, attuned });
  const totalFor = (ability: PcAbility, old: string | undefined, bonuses: PcItemBonus[], input?: PcModifierInput, rank?: PcRank, granted?: number, owners?: PcNumberBonus) =>
    calculatePcModifier(ability, scores[ability], proficiency,
      { totalOverride: old, ...input }, rank, bonuses, granted, owners);
  const skills = Object.fromEntries((Object.entries(PC_SKILL_ABILITIES) as [PcSkill, PcAbility][]).map(([key, ability]) => [
    key, totalFor(ability, oldSkills.standard[key], checkBonuses, build.skills[key], jack ? "half" : "none",
      undefined, bonusesFor(pcSkillTargets(ability, key))),
  ])) as PcCalculatedSheet["skills"];
  // A swapped save moves the proficiency the character has (Strength of Mind): without one in `from`, nothing moves.
  const swaps = (effects.saveSwaps ?? []).filter(({ from }) => build.saves[from]?.rank === "proficient");
  const saves = Object.fromEntries(ABILITY_KEYS.map(ability => [
    ability, totalFor(ability, oldSaves.standard[ability], saveBonuses,
      swaps.some(({ from }) => from === ability) ? { ...build.saves[ability], rank: "none" } : build.saves[ability],
      swaps.some(({ to }) => to === ability) ? "proficient" : undefined, undefined, bonusesFor(pcSaveTargets(ability))),
  ])) as PcCalculatedSheet["saves"];
  const perception = skills.perception;
  const passiveBonus = bonusesFor(PC_PASSIVE_PERCEPTION_TARGETS).bonuses.reduce((sum, entry) => sum + entry.amount, 0);
  const passive = 10 + (typeof perception.total === "number" ? perception.total : perception.derived) + passiveBonus;
  const passiveOverride = build.passivePerceptionOverride === null
    ? undefined : build.passivePerceptionOverride ?? entity.passivePerception;

  const unarmored = 10 + modifiers.dex;
  const wearer = pcArmorWearer(build, items, effects);
  const options = build.armor.options.map(option => ({
    ...option,
    total: option.base + (option.ability
      ? Math.min(modifiers[option.ability], option.maximumAbilityBonus ?? Infinity) : 0)
      + (wearer.untrainedOwnShield ? 0 : option.shieldBonus ?? 0) + (option.adjustment ?? 0),
  }));
  const selectedArmor = options.find(option => option.id === build.armor.selectedId);
  const formulas = pcArmorFormulas(build, items, modifiers, effects, selectedArmor || build.armor.manual != null ? undefined : itemModifiers);
  const selectedFormula = selectedArmor ? undefined : formulas.find(entry => entry.id === build.armor.selectedId);
  const selectedId = selectedArmor?.id ?? selectedFormula?.id;
  // Without an explicit null, the stat block's AC is a manual one. It also holds the last written total,
  // so adding item effects to it would add them again on every save.
  const manual = build.armor.manual ?? (selectedId || build.armor.manual === null ? undefined : entity.ac);
  if (manual !== undefined) overruleItemArmorClass(itemModifiers);
  const ownShield = selectedArmor?.shieldBonus ?? 0;
  const untrainedShield = ownShield > 0 && wearer.untrainedOwnShield || items.some(row => row.equipped && wearer.untrainedShields?.has(row.rowId));
  // Everything that asks what is worn reads these rows: a printed armor typed as the selected option counts like its item.
  const wornRows = pcWornRows(build, items);
  const untrainedArmor = pcUntrainedArmor(build, wornRows);
  // An ineligible formula already reports the fallback, including the same item and catalog bonuses.
  const armorClass = manual ?? selectedFormula?.total ?? (selectedArmor
    ? itemArmorClass(itemModifiers, wornRows, { base: selectedArmor.total - (wearer.untrainedOwnShield ? 0 : ownShield), shield: ownShield }, modifiers.dex, wearer)
    : pcFallbackArmorClass(itemModifiers, items, modifiers.dex, wearer)) + pcArmorBonus(build, wornRows, effects);
  const worn = pcWornArmor(wornRows);
  const unarmedAttacks = effects.unarmedRules ? pcUnarmedAttacks(effects.unarmedRules, {
    rows: items, weaponRules: effects.weaponRules ?? new Set(), abilities: modifiers, armor: worn.armor.size > 0, shield: worn.shield || ownShield > 0,
    simpleWeapons: build.training.weapons.length === 0 || build.training.weapons.some(entry => /\bsimple\b/i.test(entry)),
    dedicated: extraMonkWeapons(build, items, pcDedicatedRow(build, items, effects.weaponRules ?? new Set())?.rowId),
  }) : [];
  const suggested = suggestedAttacks(wornRows, itemModifiers, modifiers, build, effects.weaponRules, ownShield > 0, effects.unarmedRules);
  // "Add attack" stores the weapon's own numbers. Reapply Martial Arts as levels or equipment change.
  const ordinary = effects.weaponRules?.has("monk2024") || effects.weaponRules?.has("monk2014")
    ? suggestedAttacks(wornRows, itemModifiers, modifiers, build, effects.weaponRules, true, effects.unarmedRules) : undefined;
  const cantripMultiplier = level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1;
  const itemCasting = pcSpellItemBonuses(itemModifiers);
  const attackBonus = effects.attackBonus ?? 0;
  const spellBuild = wizardVolumeBuild(withToolCantrips(build, play, items), items);
  const spellPlay = wizardVolumePlay(spellBuild, play, items);
  const views = spellViews(spellBuild, spellPlay, modifiers, proficiency, itemModifiers, attackBonus,
    pcSpellUsePayments(build, effects.spellUses ?? [], level));
  const prepared = volumePreparations(build, spellPlay, pcPreparationViews(spellBuild, views), items);
  const spells = monkSpellDcs(build, items, wizardSpellViews(build, spellPlay, prepared));
  const castingAbilities = [...build.classes.map(entry => classCasting(entry).ability), ...build.spellSources.filter(source => !pcIsSaveDcSource(build, source)).map(source => source.ability)]
    .flatMap(ability => ability === undefined ? [] : [modifiers[ability]]);
  const itemCast = proficiency + (castingAbilities.length > 0 ? Math.max(...castingAbilities) : 0);
  const spellPreparation = build.spellSources.map(source => {
    const entry = build.classes.find(candidate => candidate.id === source.classId);
    const casting = entry && classCasting(entry);
    const place = entry && pcSpellPlaces(build, entry);
    const limit = preparationLimit(source, entry, modifiers);
    return {
      sourceId: source.id, maxLevel: sourceSpellLevel(entry),
      limit: limit === undefined || source.featureId ? limit : limit + extraPrepared(entry, spellPlay, spells),
      count: spells.filter(spell => spell.sourceId === source.id && (place ? place(spell) === "spell" : spell.level > 0)
        && spell.prepared && spell.availability !== "alwaysPrepared" && !whilePrepared(spell)).length,
      cantripLimit: casting?.cantripLimit,
      ...(casting?.knowsSpells ? { known: true as const } : {}),
    };
  });
  const ruled = effects.poolRules ? { ...build, pools: pcRuledPools(build, effects.poolRules) } : build;
  const { pools, effectiveCasterLevel } = buildPools(ruled, pool => poolCapacity(pool, context),
    withDrainedSlot(build, play, druidSlots(build, play, pcCreatedSlots(build, play))), items);
  artificerRecovery(build, play, attuned, pools);
  const slotted = pcWithFeatSpellSlots(pcWithSpellPoolNames(pools, build), build, effects.featSpellSlots ?? [], level);
  const poolViews = [...slotted, ...itemSpellPools(itemSpells), ...devoutPools(build, items)].map(pool => {
    if (poolUnlimited(pool, context)) return { ...pool, spent: 0, current: pool.capacity, unlimited: true as const };
    const spent = pcPoolUsed(play.spent, pool);
    return { ...pool, spent, current: Math.max(0, pool.capacity - spent) };
  });
  const limit = pcAttunementLimit(build);
  return {
    level, proficiency, derivedProficiency, abilities, skills, saves,
    ...(paladinOf(build)?.traits.coil && { creatureType: "undead" as const }),
    ...(untrainedArmor && { untrainedArmor }),
    customSkills: oldSkills.custom, customSaves: oldSaves.custom,
    passivePerception: { total: passiveOverride ?? passive, derived: 10 + perception.derived + passiveBonus, override: passiveOverride },
    initiative: totalFor("dex", undefined, checkBonuses, build.initiative,
      effects.initiative.has("proficiency") ? "proficient" : jack === "skillsAndInitiative" ? "half" : "none",
      effects.initiative.has("plusFive") ? 5 : 0, bonusesFor(PC_INITIATIVE_TARGETS)),
    hp: { bonus, owed: pcOwedHitPoints(bonus, build.hpCredit) },
    size: pcDerivedSize(build, level, effects) ?? entity.size ?? DEFAULT_PLAYER_CHARACTER.size,
    ac: { total: armorClass + paladinCover, unarmored, manual, options, formulas, selectedId, ...(untrainedShield && { untrainedShield: true as const }) },
    attacks: deriveAttacks(monkAttacks(build, play, items, itemModifiers, [
      ...withMarkedWeapons(build, wornRows, itemModifiers, modifiers, effects.weaponRules, ownShield > 0, effects.unarmedRules, picks),
      ...modelAttacks(build, play, items, unarmedAttacks), ...pcItemPickAttacks(picks, modifiers, effects.weaponRules?.has("magicIntelligence") ?? false),
    ]), modifiers, proficiency, spells, cantripMultiplier, effects.attackBonus),
    suggestedAttacks: deriveAttacks(monkAttacks(build, play, items, itemModifiers, suggested.map(attack => withInfusedWeapon(attack, picks, modifiers, effects.weaponRules)), true), modifiers, proficiency, spells, cantripMultiplier, effects.attackBonus)
      .map((attack, index) => ({
        ...attack, rowId: attack.id.slice("item:".length),
        ...(ordinary || picks.some(({ row }) => `item:${row.rowId}` === attack.id) ? { stored: ordinary?.[index] ?? suggested[index] } : {}),
      })),
    ...paladinAttackCount(weaponMarkViews(build, items, effects.weaponRules), build, play, conditions),
    itemModifiers,
    itemSpells: itemSpellSources(itemSpells, { attack: itemCast + itemCasting.attack + attackBonus, dc: 8 + itemCast + itemCasting.dc }),
    speeds: paladinSpeeds(pcSpeeds(build, entity.speeds ?? {}, effects, scores.str, wornRows, itemModifiers, ownShield > 0, inactiveSuit,
      !!conditions && divineShieldActive(build, play)), build, play, conditions),
    defenses: paladinDefenses(itemDefenses(itemModifiers, entity), build, play, conditions),
    cantripMultiplier, spells, spellPreparation, effectiveCasterLevel,
    pools: withWardPools(build, play, availableBrewPools(build, play, poolViews), modifiers.int),
    offers: recoveryOfferViews(build, play, poolViews),
    optionalRecoveries: shortRestRecoveries(build, poolViews),
    copperValue: (Object.keys(PC_COIN_VALUES) as PcCoin[])
      .reduce((sum, coin) => sum + play.coins[coin] * PC_COIN_VALUES[coin], 0),
    attunement: { limit, used: attuned, available: Math.max(0, limit - attuned) },
  };
}

// ─── Effects of accepted owners (08) ─────────────────────────────────────────

/**
 * Server-owned on an accepted owner's `applied`: an effect its option grants. `effect.initiative=proficiency` or `=plusFive`,
 * `effect.jack=skills` or `=skillsAndInitiative`, `effect.toolExpertise=all`, a bonus to saves, checks, initiative or a passive score
 * `effect.bonus=…` (`pcRollBonuses.ts`), and an accepted speed equal to the walking speed,
 * `effect.walking=fly` or `effect.walking=fly/noMediumOrHeavyArmor`. The sheet derives from the owners that remain, so
 * a removed owner takes its effect with it. A bonus to speeds is `effect.speedBonus=10:walk/noHeavyArmor` or
 * `effect.speedBonus=10:walk+climb+swim`;
 * `effect.shieldTraining=none` on a class whose record gives no shield, so a character known to lack the training gets
 * no Armor Class from a 2024 shield (`pcArmorWearer`);
 * A bonus to every attack roll is `effect.attackBonus=2`; the highest counts.
 * a rule for the attacks of equipped weapons is `effect.weapon=<id>` (`PC_WEAPON_RULES`), once however many owners hold it;
 * an unarmed strike or natural attack is `effect.unarmed=<id>` (`PC_UNARMED_RULES`), whose die can follow the owner's class level. A speed of
 * a fixed distance is on the stat block, and `effect.fixedSpeed=fly:50/noMediumOrHeavyArmor` says which armor bars it. HP and speed bonuses stack across distinct catalog identities.
 * An effect one alternative of a group gives names it at the end (`pcBranchMarks.ts`).
 */
export { PC_EFFECT_MARK };
export const pcEffectMark = (effect: "initiative" | "jack" | "toolExpertise" | "bonus" | "walking" | "hp" | "armor" | "armorBonus" | "attackBonus" | "mediumArmorDexterity" | "size" | "fixedSpeed" | "speedBonus" | "saveSwap" | "weapon" | "unarmed" | "poolRule" | "shieldTraining" | "featSpellSlot", value: string): string => `${PC_EFFECT_MARK}${effect}=${value}`;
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
  attackBonus?: number;
  saveSwaps?: { from: PcAbility; to: PcAbility }[];
  fixedSpeeds?: PcFixedSpeed[];
  weaponRules?: Set<PcWeaponRule>;
  /** Each with the highest level of a class that gives it, 0 where none does. */
  unarmedRules?: Map<PcUnarmedRule, number>;
  bonuses?: PcHeldBonus[];
  /** Changes a held option makes to a counter. */
  poolRules?: PcHeldPoolRule[];
  featSpellSlots?: PcFeatSpellSlot[];
  spellUses?: PcSpellUse[];
}

function fixedSpeed(value: string): PcFixedSpeed | undefined {
  const match = /^(climb|swim|fly|burrow):([1-9]\d{0,2})(?:\/(noHeavyArmor|noMediumOrHeavyArmor))?$/.exec(value);
  return match ? {
    mode: match[1] as PcFixedSpeed["mode"], distance: Number(match[2]), ...(match[3] ? { restriction: match[3] as PcFixedSpeed["restriction"] } : {}),
  } : undefined;
}

function speedBonus(value: string): PcSpeedBonus | undefined {
  const match = /^([1-9]\d{0,2}):((?:walk|climb|swim)(?:\+(?:walk|climb|swim))*)(?:\/(noHeavyArmor|armor))?$/.exec(value);
  return match ? { amount: Number(match[1]), modes: match[2].split("+") as PcSpeedBonus["modes"], ...(match[3] ? { when: match[3] as PcSpeedBonus["when"] } : {}) } : undefined;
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
  for (const { origin, classId, choices, mark } of owners.flatMap(({ origin, classId, choices }) => (origin.applied ?? []).map(mark => ({ origin, classId, choices, mark: pcPlainMark(mark) })))) {
    if (!mark.startsWith(PC_EFFECT_MARK)) continue;
    const [effect, value = ""] = mark.slice(PC_EFFECT_MARK.length).split("=", 2);
    if (effect === "initiative" && (value === "proficiency" || value === "plusFive")) effects.initiative.add(value);
    else if (effect === "jack" && (value === "skills" || value === "skillsAndInitiative")) effects.jack.add(value);
    else if (effect === "bonus") {
      const bonus = pcHeldBonus(mark, origin.name, choices);
      if (bonus) (effects.bonuses ??= []).push(bonus);
    }
    else if (effect === "poolRule") {
      const held = pcHeldPoolRule(mark, choices);
      if (held) (effects.poolRules ??= []).push(held);
    }
    else if (effect === "featSpellSlot" || effect === "slotPool") {
      const slot = pcHeldFeatSpellSlot(mark, origin);
      if (slot) (effects.featSpellSlots ??= []).push(slot);
    }
    else if (effect === "spellUse" || effect === "usePool") {
      const use = pcHeldSpellUse(mark, origin);
      if (use) (effects.spellUses ??= []).push(use);
    }
    else if (effect === "attackBonus") {
      if (/^[1-9]\d?$/.test(value)) effects.attackBonus = Math.max(effects.attackBonus ?? 0, Number(value));
    }
    else if (effect === "speedBonus") {
      const bonus = speedBonus(value);
      if (!bonus || sped.has(pcEffectIdentity(origin))) continue;
      (effects.speedBonus ??= []).push(bonus);
      sped.add(pcEffectIdentity(origin));
    } else if (effect === "saveSwap") {
      const [from, to] = value.split(":").map(part => ABILITY_KEYS.find(key => key === part));
      if (from && to) (effects.saveSwaps ??= []).push({ from, to });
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
/**
 * The Duergar of MTF is a PHB dwarf under its own name; a typed one that names no book may be it. MPMM's Duergar prints no
 * such trait. Matched as a whole name, so a homebrew name that only holds the word does not count.
 */
const isSteadyDuergar = (name: string, book: string | undefined) => /^duergar$/i.test(name.trim()) && (book === undefined || book === "MTF");
/** A lineage typed on a build that records no species: only the printed dwarves' own names, with the gold, shield and gray dwarves of PHB p20. */
const TYPED_DWARF_LINEAGE = /^(?:(?:hill|mountain|gold|shield|gr[ae]y) )?dwarf$|^duergar$/i;
/** "Your speed isn't reduced if you are … wearing heavy armor" (DMG p156, XDMG p240). */
const STEADY_BOOTS = "Boots of Striding and Springing";

/**
 * "The arcane armor lacks this requirement for you" (TCE p15, EFA p15): the Armorer's Arcane Armor, held as a feature of an
 * Artificer of level 3 or more. Worn armor counts as the Arcane Armor, as for the Armorer's other benefits. Read by name and
 * book, so a sheet that took it before this rule needs no Update; a typed one names no book.
 */
function wearsArcaneArmor(build: PcBuild): boolean {
  const named = (origin: { name: string; book?: string } | undefined, name: string) => origin?.name.trim().toLowerCase() === name
    && (origin.book === undefined || origin.book === "TCE" || origin.book === "EFA");
  const armorers = build.classes.filter(entry => entry.level >= 3 && entry.origin.name.trim().toLowerCase() === "artificer" && named(entry.subclass, "armorer"));
  return armorers.length > 0 && build.features.some(({ name, source, classId }) =>
    (named(source, "arcane armor") || (source.catalogId === undefined && named({ ...source, name }, "arcane armor")))
    && (classId === undefined || armorers.some(entry => entry.id === classId)));
}

/**
 * Whether worn armor asks for more Strength than the character has. A species saved before this rule keeps its exemption
 * by its own name and book; a typed dwarf that names no book keeps its speed too.
 */
function slowedByArmor(build: PcBuild, strength: number, items: readonly PcInventoryRow[], modifiers: readonly PcItemModifier[], inactiveSuit: boolean): boolean {
  if (!items.some(row => row.equipped && row.rules?.category === "heavy armor" && (row.rules.strength ?? 0) > strength)) return false;
  const { species } = build;
  if (species ? (/\bdwarf\b/i.test(species.name) && STEADY_DWARF_BOOKS.includes(species.book)) || isSteadyDuergar(species.name, species.book)
    : TYPED_DWARF_LINEAGE.test(build.lineage?.trim() ?? "")) return false;
  if (!inactiveSuit && wearsArcaneArmor(build)) return false;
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
  modifiers: readonly PcItemModifier[], ownShield: boolean, inactiveSuit = false, preventReduction = false,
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
    .reduce((sum, entry) => sum + (entry.modes.includes(mode)
      && !(entry.when === "noHeavyArmor" && worn.armor.has("heavy")) && !(entry.when === "armor" && worn.armor.size === 0) ? entry.amount : 0), 0);
  if (base.walk !== undefined && (own.walk ?? 0) > 0) base.walk += added("walk");
  if (!preventReduction && base.walk !== undefined && slowedByArmor(build, strength, items, modifiers, inactiveSuit)) base.walk = Math.max(0, base.walk - 10);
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
  ranger?: PcSheet["ranger"];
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

/**
 * What a command plans against. A Wizard or Druid form replaces the body first, then the Artificer's passing workshop
 * effects apply to that result, each once. Stat-block and HP writes keep using `calculatePcSheet`.
 */
function currentBody(
  entity: DnD5eEntityDetails, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], shown: Pick<PcSheet, "context" | "vitals" | "ranger">,
) {
  const conditions = paladinConditions(shown);
  const calculate: typeof calculatePcSheet = (body, held, state, gear) => calculatePcSheet(body, held, state, gear, conditions);
  const wizard = activeWizardForm(build, play) && wizardFormSheet(calculate, entity, build, play, items);
  const { calculated, worn } = calculateDruidSheet(entity, build, play, items, calculate, shown.context.authority, wizard);
  pcRangerPayments(shown.ranger, calculated.spells);
  return { calculated: withWorkshopEffects(build, play, worn, calculated), worn };
}

export function calculatePcCommandSheet(
  entity: DnD5eEntityDetails, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], shown: Pick<PcSheet, "context" | "vitals" | "ranger">,
): PcCalculatedSheet {
  return currentBody(entity, build, play, items, shown).calculated;
}

/**
 * The sheet as it reads in play: the same, without the Monk effects the current vitals have ended, and with the Monk's
 * passing effects on top, each once. A command still plans against the stored effects, which it retires itself.
 */
export function calculatePcPlaySheet(
  entity: DnD5eEntityDetails, build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], shown: Pick<PcSheet, "context" | "vitals" | "ranger">,
): PcCalculatedSheet {
  const status = monkVitals(shown);
  const active = retireMonkEffects(play, status);
  const { calculated, worn } = currentBody(entity, build, active, items, shown);
  const wizard = wizardBonuses(calculated, build, active, worn, shown.vitals, shown.context.authority);
  return monkView(wizard, build, active, worn, status);
}

/** Read projection. Missing documents use defaults independently of their revisions. */
export function projectPcSheet(input: PcSheetInput): PcSheet {
  const { entity, context } = input;
  const build = input.build ?? initialPcBuild(entity);
  const items = [...(input.inventory ?? [])];
  const play = wizardVolumePlay(wizardVolumeBuild(build, items), input.play ?? initialPcPlayState(), items);
  const revisions = { build: 0, play: 0, inventory: 0, ...input.revisions };
  const vitals = context.authority.kind === "live" ? context.authority.vitals : {
    ...privatePaladinHp(build, play, entity.hp, input.currentHp),
    tempHp: play.tempHp, conditions: play.conditions.filter(condition => !hasPcConditionExpired(condition, input.asOf)),
    exhaustion: play.exhaustion,
  };
  return {
    ...(input.ranger && { ranger: input.ranger }),
    entity, build, hasStoredBuild: input.build != null, play, revisions, context, vitals,
    inventory: { items, revision: revisions.inventory },
    calculated: calculatePcPlaySheet(entity, build, play, items, { context, vitals, ranger: input.ranger }),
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
  if (build.hpCredit !== undefined && !isPcInteger(build.hpCredit, -PC_LIMITS.amount)) issue("hpCredit", "Invalid maximum HP credit.");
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
 * The counter a replaced grant or a changed answer left (`resting.<grantId>=<poolId>`, on a species ids as in `replaced.`,
 * on any owner `pcOptionResource`): its spent uses stay in play under that ID until a long rest, so it comes back with the
 * uses it had (D4).
 */
export const PC_RESTING_MARK = "resting.";
export const pcRestingMark = (grantId: string, poolId: PcPoolId): string => `${PC_RESTING_MARK}${grantId}=${poolId}`;

/** The grant ID of an option's own counter. */
export const pcOptionResource = (optionId: number, resourceKey: string): string => `option-${optionId}-${resourceKey}`;

/** The counters a build set aside with a replaced grant or a changed answer. */
export const pcRestingPools = (build: Pick<PcBuild, "species" | "features" | "classes" | "background"> | null): { mark: string; grantId: string; poolId: PcPoolId }[] =>
  (build ? [build.species, build.background, ...build.classes.flatMap(entry => [entry.origin, entry.subclass]), ...build.features.map(feature => feature.source)] : [])
    .flatMap(origin => origin?.applied ?? []).flatMap(mark => {
    const at = mark.indexOf("=");
    return mark.startsWith(PC_RESTING_MARK) && at > 0
      ? [{ mark, grantId: mark.slice(PC_RESTING_MARK.length, at), poolId: mark.slice(at + 1) as PcPoolId }] : [];
  });

/** Retain spent counts for reusable IDs. A retired catalog spell allowance goes with its last grant, unless a lineage only set it aside. */
export function reconcilePcPlayState(saved: PcBuild, stored: PcPlayState, items: readonly PcInventoryRow[] = []): PcPlayState {
  const build = wizardVolumeBuild(saved, items);
  const active = wizardVolumePlay(build, stored, items);
  const retained = reconcileDruidPlay(build, withoutLostCreatedSlots(build, active));
  const mystic = prepareMysticSpells(build, reconcileMonk(build, retained));
  const prepared = pcClassPreparations(build, reconcileWizards(build, mystic));
  const mage = reconcileMageCast(build, pcReconcileRecall(build, prepared));
  const play = reconcilePaladin(build, reconcileMagePowers(build, mage));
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
