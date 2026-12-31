import { warcraftChecks } from "./pcWarcraft/validation.js";
import { wizardChecks } from "./pcWizard/validation.js";
import { artificerActionCheck } from "./artificer/validation.js";
import type { ReactionPayment } from "../../../DTO/pcSheets/reactions.js";
import { MONK_BREWS } from "../../../DTO/pcSheets/monk.js";
import type {
  PcAbility, PcAcquireRequest, PcAttack, PcBuild, PcBuildSave, PcCastingPayment, PcItemCastPayment, PcClass, PcCondition, PcFeatureChoice, PcFeatureChoiceSelection, PcFeature,
  PcLevelRecord, PcModifierInput, PcCustomNote, PcPartyLevelGrant, PcOrigin, PcOriginCustom, PcOriginScores, PcPoolDefinition, PcRecoveryRule, PcRest, PcSheetCommand, PcSheetCommandKind,
  PcSpell, PcSpellBinding, PcSpellSource,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogResource, PcCatalogSpellcastingRules, PcPactSlots, PcSpellTerms } from "shared/DTO/pcCatalog/types.js";
import type { WriteIssue, WriteValidation } from "../../writeValidation.js";
import { isPlainObject } from "../settings.js";
import { validateDnD5eEntityWrite } from "./entityValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_LIMITS, PLAYER_CHARACTER_SIZES } from "./playerCharacter.js";
import { parsePcOriginRef } from "./pcAcquire/origins.js";
import { PC_HIT_DICE } from "./pcClassRules.js";
import { expectedPcCommandDomains } from "./pcResources.js";
import { paladinActionCheck } from "./pcPaladin/validation.js";
import {
  isPcInteger, isPcManualPoolId, isPcStructuredId, pcConditionExpiry, PC_COIN_VALUES, PC_LIMITS,
  PC_SKILL_ABILITIES, PC_SHEET_VERSION,
} from "./pcSheet.js";
import { BEAST_ORDERS, BEAST_MANEUVERS, BEAST_DAMAGE, DRAKE_ESSENCES, type PrimalBeastAction } from "shared/DTO/pcSheets/ranger.js";
import { PET_FAMILY_IDS } from "./pcPetFamilies.js";
import { druidActionCheck } from "./pcDruid/validation.js";
import { INNERVATE_SLOT } from "./pcDruid/rules.js";
import { PC_DRUID_LANDS } from "shared/DTO/pcSheets/druid.js";

type Check = (value: unknown, path: string) => WriteIssue | undefined;

function isInput(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const issue = (path: string, message: string): WriteIssue => ({ path, message });
const matches = (test: (value: unknown) => boolean, message: string): Check =>
  (value, path) => test(value) ? undefined : issue(path, message);
const choices = (...allowed: (string | number | boolean | null)[]): Check =>
  matches(value => allowed.some(choice => choice === value), `Expected one of: ${allowed.join(", ")}.`);
const optional = (check: Check): Check => (value, path) => value === undefined ? undefined : check(value, path);
const integer = (min = 0, max: number = PC_LIMITS.amount): Check =>
  matches(value => isPcInteger(value, min, max), `Expected a whole number from ${min} to ${max}.`);
const text = (max: number, required = false): Check =>
  matches(value => typeof value === "string" && value.length <= max && (!required || value.trim().length > 0),
    `Expected ${required ? "nonempty " : ""}text of at most ${max} characters.`);

function fields(value: unknown, path: string, shape: Record<string, Check>): WriteIssue | undefined {
  if (!isInput(value)) return issue(path, "Expected an object.");
  for (const [key, check] of Object.entries(shape)) {
    const error = check(Object.hasOwn(value, key) ? value[key] : undefined, path ? `${path}.${key}` : key);
    if (error) return error;
  }
  const unknownKey = Object.keys(value).find(key => !Object.hasOwn(shape, key));
  if (unknownKey !== undefined) return issue(path ? `${path}.${unknownKey}` : unknownKey, "Unknown field.");
}

const object = <T extends object>(shape: { [K in keyof T]-?: Check }): Check =>
  (value, path) => fields(value, path, shape);
const list = (check: Check, max: number = PC_LIMITS.entries, min = 0): Check => (value, path) => {
  if (!Array.isArray(value) || value.length > max || value.length < min) {
    return issue(path, min ? `Expected an array of ${min} to ${max} entries.` : `Expected an array of at most ${max} entries.`);
  }
  for (const [index, entry] of value.entries()) {
    const error = check(entry, `${path}.${index}`);
    if (error) return error;
  }
};

function taggedVariant<T extends string>(key: string, variants: Record<T, Check>): Check {
  return (value, path) => {
    const tag = isInput(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    if (typeof tag !== "string" || !Object.hasOwn(variants, tag)) return issue(`${path}.${key}`, "Unknown kind.");
    return variants[tag as T](value, path);
  };
}

const flag = choices(true, false);
const confirmed = choices(true);
const amount = integer();
/** Negative when an item lowers Constitution. */
const credit = integer(-PC_LIMITS.amount);
const positive = integer(1);
const label = text(PC_LIMITS.label, true);
const shortText = text(PC_LIMITS.label);
const longText = text(PC_LIMITS.text);
const paragraphs = list(longText);
const combatBonus = integer(-PC_LIMITS.combatBonus, PC_LIMITS.combatBonus);
const combatTotal = integer(0, PC_LIMITS.combatBonus);
/** null asks for the derived value. */
const derivedOr = (check: Check): Check => (value, path) => value === null ? undefined : check(value, path);
const ability = choices(...ABILITY_KEYS);
const timing = choices("action", "bonus action", "reaction", "other");
const restKind = choices("short", "long");
const localId = (value: unknown): value is string => typeof value === "string"
  && value.length > 0 && value.length <= PC_LIMITS.localId && value.trim() === value && !/[\p{Cc}]/u.test(value);
const id = matches(localId, "Expected a bounded character-local ID.");
const poolId = matches(value => {
  if (typeof value !== "string") return false;
  if (!localId(value)) return false;
  if (/^slot:[1-9]$/.test(value) || value === INNERVATE_SLOT) return true;
  const generated = /^(?:hd|pact|arcane-recovery|item):(.+)$/.exec(value);
  if (generated) return localId(generated[1]);
  return isPcManualPoolId(value);
}, "Expected a manual or generated pool ID.");
const slotPoolId = matches(value => typeof value === "string" && localId(value) && /^(?:slot:[1-9]|pact:.+)$/.test(value), "Expected a spell slot pool ID.");
const manualPoolId = matches(value => localId(value) && isPcManualPoolId(value), "Expected an unreserved manual pool ID.");
const featureId = matches(value => localId(value) && isPcStructuredId(value), "Expected an unreserved feature ID.");
const rowId = matches(value => typeof value === "string" && value.length <= PC_LIMITS.rowId
  && value.length > 0 && !/[^A-Za-z0-9_-]/.test(value), "Expected a carried row ID.");

const catalogId = integer(1, PC_LIMITS.revision);
const skillName = choices(...Object.keys(PC_SKILL_ABILITIES));
const featureChoices = list(object<PcFeatureChoice>({
  key: id, distribution: optional(list(integer(1, PC_LIMITS.combatBonus), ABILITY_KEYS.length)), rank: optional(choices("expertise")),
  category: optional(choices("skill", "tool", "language", "weapon", "armor", "save")),
  selections: list(object<PcFeatureChoiceSelection>({
    key: id, label, paragraphs: optional(paragraphs), catalogId: optional(catalogId), spellId: optional(catalogId),
    weight: optional(integer(1, PC_LIMITS.combatBonus)),
  })),
}));
const origin = object<PcOrigin>({
  name: label, book: optional(shortText), page: optional(amount), catalogId: optional(catalogId),
  catalogRevision: optional(integer(0, PC_LIMITS.revision)), applied: optional(list(shortText)),
  custom: optional(object<PcOriginCustom>({
    abilities: optional(list(object<NonNullable<PcOriginCustom["abilities"]>[number]>({ ability, amount: choices(1, 2) }), 3)),
    feat: optional(featureId), skills: optional(list(skillName, Object.keys(PC_SKILL_ABILITIES).length)), tools: optional(list(label)),
  })),
  choices: optional(featureChoices),
});
/** A class, subclass, species or background of the build: linked, it carries its stored answers, `[]` when none (10-cut). */
const buildOrigin: Check = (value, path) => origin(value, path)
  ?? (isInput(value) && value.catalogId !== undefined && value.choices === undefined ? issue(`${path}.choices`, "Expected the answers this origin stores.") : undefined);
/** What a feature acquired for a choice names: a class, subclass, species, background or another feature. */
const pickOwnerRef = matches(value => {
  if (value === "species" || value === "background") return true;
  const { kind, id } = typeof value === "string" ? parsePcOriginRef(value) : { kind: "", id: "" };
  return (kind === "class" || kind === "subclass" || kind === "feature") && localId(id);
}, "Expected a class, subclass, species, background or feature.");

const byLevel = (check: Check) => list(check, PC_LIMITS.level, 1);
const progressionTable = byLevel(amount);
const slotCount = integer(0, PC_LIMITS.combatBonus);
const fraction = (max: number) => matches(value => typeof value === "number" && value >= 0 && value <= max, `Expected a number from 0 to ${max}.`);
const factor = fraction(PC_LIMITS.combatBonus);
const spellcastingShape = object<PcCatalogSpellcastingRules>({
  ability: optional(ability), progression: choices("full", "half", "third", "pact", "custom", "none"), roundUp: optional(flag),
  abilityBranches: optional(list(object({ ability, branch: object({ groupId: label, alternativeId: label }) }), PC_LIMITS.level)),
  slotsByLevel: optional(byLevel(list(slotCount, 9))), multiclassWeight: optional(fraction(1)),
  pactByLevel: optional(byLevel(object<PcPactSlots>({ slots: slotCount, slotLevel: integer(1, 9) }))),
  cantripsByLevel: optional(progressionTable), preparation: choices("prepared", "known", "none"),
  countByLevel: optional(progressionTable), countFormula: optional(object({ ability, levelFactor: factor })),
  ritualCasting: optional(flag), bookByLevel: optional(byLevel(integer(0, 100))), allowLowerBookLevels: optional(flag),
  fixedUnlocks: optional(byLevel(object({ level: integer(1, PC_LIMITS.level), spellLevel: integer(1, 9), count: integer(1, 100) }))),
});
/** A class or subclass spellcasting block, in the catalog and as copied onto a build. */
export const checkPcSpellcasting: Check = (value, path) => {
  const error = spellcastingShape(value, path);
  if (error) return error;
  const { progression, slotsByLevel, bookByLevel, allowLowerBookLevels, fixedUnlocks } = value as PcCatalogSpellcastingRules;
  if (progression === "custom" && !slotsByLevel) return issue(`${path}.slotsByLevel`, "A custom progression needs a slot table.");
  if (allowLowerBookLevels !== undefined && !bookByLevel) return issue(`${path}.allowLowerBookLevels`, "Supply book additions first.");
  if (fixedUnlocks && new Set(fixedUnlocks.map(row => `${row.level}:${row.spellLevel}`)).size !== fixedUnlocks.length) {
    return issue(`${path}.fixedUnlocks`, "Combine picks for the same class and spell level.");
  }
};
const capacityRule = (extra: Record<string, Check> = {}, table: Record<string, Check> = {}) => taggedVariant<PcCatalogResource["capacity"]["kind"]>("kind", {
  fixed: object({ kind: choices("fixed"), amount, ...extra }),
  table: object({ kind: choices("table"), by: choices("classLevel", "characterLevel"), table: progressionTable, acrossClasses: optional(confirmed),
    unlimitedFrom: optional(integer(1, PC_LIMITS.level)), ...extra, ...table }),
  formula: object({
    kind: choices("formula"), by: choices("classLevel", "characterLevel", "proficiency"), factor,
    plus: optional(combatBonus), ability: optional(ability), abilityTimes: optional(integer(2, 5)),
    minimum: optional(combatTotal), ...extra,
  }),
});
const pcClass = object<PcClass>({
  id, origin: buildOrigin, subclass: optional(buildOrigin), level: integer(1, PC_LIMITS.level), hitDie: choices(...PC_HIT_DICE),
  rules: optional(object<NonNullable<PcClass["rules"]>>({
    spellcasting: optional(checkPcSpellcasting), subclassSpellcasting: optional(checkPcSpellcasting), arcaneRecovery: optional(flag),
    unarmoredMovementByLevel: optional(byLevel(integer(0, 999))),
  })),
  rulesClass: optional(choices("bard", "cleric", "druid", "fighter", "paladin", "ranger", "rogue", "sorcerer", "warlock", "wizard", "custom")),
  preparedByLevel: optional(list(amount, PC_LIMITS.level)), spellcasting: optional(choices("full", "half", "third", "pact", "none")),
});
const modifier = object<PcModifierInput>({
  rank: optional(choices("none", "half", "proficient", "expertise")),
  adjustment: optional(combatBonus),
  conditional: optional(list(object({ amount: combatBonus, condition: label, source: label }))),
  totalOverride: optional((value, path) => value === null ? undefined
    : typeof value === "string" ? shortText(value, path) : combatBonus(value, path)),
});
const feature = object<PcFeature>({
  id: featureId, name: label, source: origin, category: choices("class", "subclass", "species", "background", "feat", "item", "other"),
  level: optional(integer(1, PC_LIMITS.level)),
  acquiredAtLevel: optional(integer(1, PC_LIMITS.level)),
  extra: optional(flag),
  classId: optional(id),
  from: optional(object<NonNullable<PcFeature["from"]>>({ ref: pickOwnerRef, choice: id })),
  combatManeuver: optional(flag),
  choices: featureChoices,
  timing: optional(timing), actionLabel: optional(shortText), paragraphs, sourceParagraphs: optional(paragraphs), poolIds: optional(list(poolId)), pinned: optional(flag),
  itemRowId: optional(rowId),
});
const spellCount = integer(1, 100);
const allowance = {
  kind: choices("limited"), recovery: restKind,
  capacity: taggedVariant<"fixed" | "ability" | "proficiency">("kind", {
    fixed: object({ kind: choices("fixed"), uses: spellCount }),
    ability: object({ kind: choices("ability"), ability }),
    proficiency: object({ kind: choices("proficiency") }),
  }),
};
const resourceCost = {
  kind: choices("resource"), resourceKey: choices("focus-points", "ki-points", "rages", "sorcery-points"), amount: spellCount,
};
const repeatable = { ritual: object({ kind: choices("ritual") }), chain: object({ kind: choices("chain") }) };
const limited = (extra: Record<string, Check>) => taggedVariant<"spell" | "group">("per", {
  spell: object({ ...allowance, ...extra, per: choices("spell") }),
  group: object({ ...allowance, ...extra, per: choices("group"), bucketId: id }),
});
export const checkPcSpellTerms = taggedVariant<PcSpellTerms["kind"]>("kind", {
  ...repeatable, atWill: object({ kind: choices("atWill"), whilePrepared: optional(choices(true)) }), pactSlot: object({ kind: choices("pactSlot") }), limited: limited({}), resource: object(resourceCost),
});
const binding = taggedVariant<PcSpellBinding["kind"]>("kind", {
  ...repeatable, atWill: object({ kind: choices("atWill"), whilePrepared: optional(choices(true)), withSlot: flag }), pactSlot: object({ kind: choices("pactSlot"), poolId: manualPoolId }),
  limited: limited({ poolId: manualPoolId, withSlot: flag }), resource: object({ ...resourceCost, classId: id }),
});
const checks = { choices, confirmed, integer, label, list, object, optional, taggedVariant, featureId, catalogId, slotPoolId, id, rowId };
export type PcValidationChecks = typeof checks;
const wizard = wizardChecks(checks);
const pcSpell = object<PcSpell>({
  magic: optional(wizard.facts),
  binding: optional(binding),
  id: featureId, spellId: optional(catalogId), name: label, source: optional(shortText), note: optional(longText), level: integer(0, 9),
  availability: choices("learned", "preparable", "alwaysPrepared"),
  inSpellbook: optional(flag), ritual: optional(flag), withSlot: optional(flag), atWill: optional(flag), castLevel: optional(integer(1, 9)),
  freeUsePoolId: optional(poolId), ability: optional(ability), attackOverride: optional(combatBonus), dcOverride: optional(combatTotal),
  details: optional(object({
    castingTime: shortText, range: shortText, duration: shortText, concentration: optional(flag), components: shortText,
    materialCost: optional(shortText), paragraphs, higherLevels: optional(paragraphs),
  })),
});
const spellSource = object<PcSpellSource>({
  id, origin, classId: optional(id), featureId: optional(featureId), ability: optional(ability),
  attackOverride: optional(combatBonus), dcOverride: optional(combatTotal), preparedLimit: optional(amount),
  ritualFromSpellbook: optional(flag), spells: list(pcSpell),
});
const fromLevel = optional(integer(1, PC_LIMITS.level));
const restFixed = object({ kind: choices("fixed"), on: restKind, amount: positive, condition: optional(label), fromLevel });
const initiativeFixed = object({ kind: choices("fixed"), on: choices("initiative"), amount: positive, whenEmpty: optional(confirmed), fromLevel });
const recovery = taggedVariant<PcRecoveryRule["kind"]>("kind", {
  all: object({ kind: choices("all"), on: restKind, fromLevel }),
  fixed: (value, path) => isInput(value) && value.on === "initiative" ? initiativeFixed(value, path) : restFixed(value, path),
  floor: object({ kind: choices("floor"), on: choices("initiative"), amount: positive, fromLevel }),
  optional: object({
    kind: choices("optional"), on: choices("initiative", "short"), allowance: id, fromLevel,
    levelFactor: optional(matches(value => typeof value === "number" && value > 0 && value <= PC_LIMITS.combatBonus,
      `Expected a positive factor up to ${PC_LIMITS.combatBonus}.`)),
    healsLevelPlusDie: optional(confirmed),
  }),
  choice: object({ kind: choices("choice"), on: restKind, amount: positive, condition: optional(label), fromLevel }),
  manual: object({ kind: choices("manual"), on: choices("dawn", "manual"), description: optional(longText), fromLevel }),
});
/** One limited-use resource of a catalog option. */
export const checkPcCatalogResource = object<PcCatalogResource>({
  key: id, label, capacity: capacityRule(), recovery: list(recovery), branch: optional(object({ groupId: id, alternativeId: id })),
});
const attackRoll = taggedVariant<PcAttack["roll"]["kind"]>("kind", {
  attack: object({ kind: choices("attack"), ability, proficient: flag, adjustment: optional(combatBonus), override: optional(combatBonus) }),
  save: object({ kind: choices("save"), ability, adjustment: optional(combatBonus), override: optional(combatTotal) }),
  spell: object({ kind: choices("spell"), sourceId: id, spellId: featureId, roll: choices("attack", "save") }),
  manual: object({ kind: choices("manual"), text: longText }),
});
const attack = object<PcAttack>({
  id: featureId, followsItem: optional(catalogId), name: label, timing, roll: attackRoll,
  damage: list(object({
    type: label, dice: optional(object({
      count: integer(1, PC_LIMITS.combatBonus), sides: integer(2, PC_LIMITS.combatBonus), cantripScaling: optional(choices("dice", "beams")),
    })),
    flat: optional(combatBonus), ability: optional(ability), expression: optional(shortText),
  })),
  range: optional(shortText), mastery: optional(shortText), properties: optional(list(shortText)),
  ammunition: optional(shortText), notes: optional(longText), featureId: optional(featureId),
});
const modifierMap = (keys: readonly string[]): Check =>
  object(Object.fromEntries(keys.map(key => [key, optional(modifier)])));
const playChoiceMap: Check = (value, path) => {
  if (!isInput(value)) return issue(path, "Expected an object.");
  const entries = Object.entries(value);
  if (entries.length > PC_LIMITS.entries) return issue(path, `Expected at most ${PC_LIMITS.entries} choices.`);
  for (const [key, shown] of entries) {
    const error = label(key, path) ?? flag(shown, `${path}.${key}`);
    if (error) return error;
  }
};
const levelFields = object<PcLevelRecord>({
  level: integer(1, PC_LIMITS.level), classId: id,
  hp: optional(object<NonNullable<PcLevelRecord["hp"]>>({ method: choices("max", "average", "roll", "manual"), value: integer(-PC_LIMITS.combatBonus, PC_LIMITS.combatBonus) })),
  rollOwed: optional(confirmed),
  covered: optional(object({ by: integer(2, PC_LIMITS.level), modifier: integer(-PC_LIMITS.combatBonus, PC_LIMITS.combatBonus) })),
  spells: list(catalogId),
  mysticChanges: optional(list(object({ from: featureId, to: featureId }), 2, 1)),
});
/** A recorded gain is in the maximum, so its level cannot owe a roll as well. Only a total typed above it counts an owed one. */
const levelRecord: Check = (value, path) => levelFields(value, path)
  ?? (isInput(value) && value.hp !== undefined && value.rollOwed !== undefined
    ? issue(`${path}.rollOwed`, "A level with recorded hit points owes no roll.")
    : isInput(value) && isInput(value.covered) && (value.rollOwed === undefined || Number(value.covered.by) <= Number(value.level))
      ? issue(`${path}.covered`, "Only a roll still owed can be counted in a total typed at a later level.") : undefined);
const build = object<PcBuild>({
  paladinAtonement: optional(object({ classId: id, deity: label, trial: optional((value, path) =>
    value === "unavailable" ? undefined : catalogId(value, path)) })),
  version: choices(PC_SHEET_VERSION), startingClassId: optional(id), classes: list(pcClass, PC_LIMITS.level),
  species: optional(buildOrigin), lineage: optional(shortText), background: optional(buildOrigin),
  advancement: choices("xp", "milestone"), progressionNotes: optional(longText),
  training: object({ armor: list(shortText), weapons: list(shortText), tools: list(shortText), languages: list(shortText) }),
  originLanguages: optional(object<NonNullable<PcBuild["originLanguages"]>>({
    table: choices("standard", "alliance", "horde", "unaffiliated"), learned: list(shortText),
  })),
  toolExpertise: optional(list(shortText)),
  story: object<PcBuild["story"]>({
    appearance: optional(longText), alignment: optional(shortText), personality: optional(longText),
    ideals: optional(longText), bonds: optional(longText), flaws: optional(longText), allies: optional(longText),
    backstory: optional(longText), notes: optional(longText), playNotes: optional(longText),
  }),
  features: list(feature), spellSources: list(spellSource),
  pools: list(object<PcPoolDefinition>({
    id: manualPoolId, label, capacity: amount, scaling: optional(capacityRule({ classId: optional(id) }, { sharers: optional(list(object({ classId: id, table: progressionTable }), PC_LIMITS.level)) })),
    source: origin, resourceKey: optional(id), recovery: list(recovery), pinned: optional(flag),
  })),
  attacks: list(attack), pactWeaponId: optional(id), dedicatedWeaponId: optional(id), skills: modifierMap(Object.keys(PC_SKILL_ABILITIES)), saves: modifierMap(ABILITY_KEYS),
  jackOfAllTrades: optional(flag), proficiencyOverride: optional(integer(0, PC_LIMITS.proficiency)),
  initiative: optional(modifier),
  passivePerceptionOverride: optional(derivedOr(combatTotal)),
  hpCredit: optional(credit), sizeOverride: optional(derivedOr(choices(...PLAYER_CHARACTER_SIZES))),
  armor: object({
    options: list(object({
      id, label, base: combatTotal, ability: optional(ability), maximumAbilityBonus: optional(combatBonus),
      shieldBonus: optional(combatTotal), adjustment: optional(combatBonus), condition: optional(label),
    })),
    selectedId: optional(id), manual: optional(derivedOr(combatTotal)),
  }),
  attunementLimit: optional(integer(0, PC_LIMITS.combatBonus)),
  rest: optional(object({ keepExhaustion: optional(flag), keepTempHp: optional(flag) })),
  featurePlacements: optional(list(object({ key: text(PC_LIMITS.text, true), hidden: optional(flag), level: optional(integer(1, PC_LIMITS.level)) }))),
  playChoices: optional(object({ actions: optional(playChoiceMap), limitedUses: optional(playChoiceMap) })),
  levels: optional(list(levelRecord, PC_LIMITS.level)),
  startingHitPoints: optional(choices("max", "keep")),
  originScores: optional(object<PcOriginScores>({
    method: choices("array", "pointBuy", "manual"),
    base: object<PcOriginScores["base"]>(Object.fromEntries(ABILITY_KEYS.map(key => [key, integer(1, 30)])) as Record<PcAbility, Check>),
  })),
  customNotes: optional(list(object<PcCustomNote>({
    decision: text(PC_LIMITS.label, true), kind: choices("outsideList", "ruleAside", "typedValue"), label: text(200, true),
  }), 100)),
});

type EntityPatch = NonNullable<PcBuildSave["entity"]>;
/** The template fields a build save may replace: a legacy write changing one advances the build revision. */
export const PC_BUILD_ENTITY_FIELDS = {
  name: true, imageUrl: true, abilityScores: true, hp: true, ac: true, speeds: true, size: true, alignment: true,
  passivePerception: true, saves: true, skills: true, senses: true, languages: true,
  resistances: true, immunities: true, vulnerabilities: true, conditionImmunities: true, traits: true, actions: true, spellcasting: true,
} satisfies Record<keyof EntityPatch, true>;

function boundedEntityValue(value: unknown, path: string, depth: number): WriteIssue | undefined {
  if (depth === 0) return issue(path, "Entity data is nested too deeply.");
  if (typeof value === "string") return longText(value, path);
  if (typeof value === "number") return integer(-PC_LIMITS.amount)(value, path);
  if (typeof value === "boolean") return undefined;
  if (Array.isArray(value)) return list((entry, entryPath) => boundedEntityValue(entry, entryPath, depth - 1))(value, path);
  if (!isInput(value)) return issue(path, "Expected an entity field value.");
  const entries = Object.entries(value);
  if (entries.length > PC_LIMITS.entries) return issue(path, "Too many entity fields.");
  for (const [key, entry] of entries) {
    const error = label(key, path) ?? boundedEntityValue(entry, `${path}.${key}`, depth - 1);
    if (error) return error;
  }
}

function validateEntityPatch(value: unknown): WriteValidation<EntityPatch> {
  const path = "entity";
  if (!isInput(value)) return { ok: false, issues: [issue(path, "Expected an object.")] };
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(PC_BUILD_ENTITY_FIELDS, key)) return { ok: false, issues: [issue(`entity.${key}`, "Unknown field.")] };
  }
  if (Object.keys(value).length === 0) return { ok: true, value: {} };
  const invalid = boundedEntityValue(value, path, 10);
  if (invalid) return { ok: false, issues: [invalid] };
  if (Object.keys(value).length === 0) return { ok: true, value: {} };
  const parsed = validateDnD5eEntityWrite(value, "update");
  if (!parsed.ok) {
    return { ok: false, issues: parsed.issues.map(error => issue(error.path ? `entity.${error.path}` : path, error.message)) };
  }
  const patch = Object.fromEntries(Object.keys(PC_BUILD_ENTITY_FIELDS)
    .filter(key => Object.hasOwn(value, key))
    .map(key => [key, parsed.value[key as keyof EntityPatch]])) as EntityPatch;
  return { ok: true, value: patch };
}

/** Acquire-plan keys hold catalog names and choice keys, so they are longer than a label. */
const acquireKeys = list(text(1024, true));
const acquire = list(object<PcAcquireRequest>({
  optionId: catalogId, classId: optional(id), classLevel: optional(integer(1, PC_LIMITS.level)), featureId: optional(featureId),
  selections: optional(featureChoices), keys: acquireKeys,
}), 100);

const levelPreparation = object<NonNullable<PcBuildSave["levelPreparation"]>>({
  classId: id, spellIds: list(catalogId, PC_LIMITS.entries, 1), expectedPlay: integer(0, PC_LIMITS.revision),
});

const confirmedMaximum = object<NonNullable<PcBuildSave["confirmedMaximum"]>>({
  maximum: integer(...PLAYER_CHARACTER_LIMITS.hp), credit,
});

/**
 * Decode transport fields. Resolve scoped catalog references and validate the resulting build before saving. A build's
 * `hpCredit` decodes so an unchanged sheet round-trips, but the server never trusts it: only the locked stored credit counts.
 */
export function validatePcBuildSave(value: unknown): WriteValidation<PcBuildSave> {
  const invalid = fields(value, "", {
    expectedRevision: integer(0, PC_LIMITS.revision), build, entity: () => undefined, acquire: optional(acquire), unprepared: optional(list(featureId)),
    earlyDemonHunter: optional(confirmed),
    paladinOath: optional(taggedVariant("kind", {
      earlyHero: object({ kind: choices("earlyHero"), approved: choices(true) }),
      fall: object({ kind: choices("fall"), approved: choices(true) }),
      correct: object({ kind: choices("correct"), mistaken: choices(true) }),
      atone: object({ kind: choices("atone"), approved: choices(true), demonstrated: choices(true), deity: label, replacement: catalogId }),
      cancelTrial: object({ kind: choices("cancelTrial"), approved: choices(true), mistaken: choices(true) }),
      replaceTrial: object({ kind: choices("replaceTrial"), approved: choices(true), replacement: catalogId }),
      trial: object({ kind: choices("trial"), completed: choices(true) }),
    })),
    mysticReplacements: optional(list(object({ from: featureId, spellId: catalogId }), 2, 1)),
    confirmedMaximum: optional(confirmedMaximum), typedMaximum: optional(confirmed), levelPreparation: optional(levelPreparation),
    scoresCountForMaximum: optional(confirmed), originTexts: optional(confirmed),
  });
  if (invalid) return { ok: false, issues: [invalid] };
  const { expectedRevision, build: decodedBuild, entity, acquire: requests, unprepared, levelPreparation: preparing, confirmedMaximum: confirmedHp, typedMaximum, scoresCountForMaximum, originTexts, mysticReplacements, paladinOath, earlyDemonHunter } = value as PcBuildSave;
  // A typed total is a statement about the maximum sent with it, never inferred from a note.
  if (typedMaximum && (!isPlainObject(entity) || entity.hp === undefined)) {
    return { ok: false, issues: [issue("typedMaximum", "A typed maximum needs entity.hp.")] };
  }
  if (scoresCountForMaximum && (!isPlainObject(entity) || entity.abilityScores === undefined)) {
    return { ok: false, issues: [issue("scoresCountForMaximum", "Scores that count for the maximum need entity.abilityScores.")] };
  }
  const decoded: PcBuildSave = {
    expectedRevision, build: decodedBuild, ...(requests ? { acquire: requests } : {}), ...(unprepared ? { unprepared } : {}),
    ...(preparing ? { levelPreparation: preparing } : {}),
    ...(mysticReplacements ? { mysticReplacements } : {}),
    ...(confirmedHp ? { confirmedMaximum: { maximum: confirmedHp.maximum, credit: confirmedHp.credit } } : {}),
    ...(typedMaximum ? { typedMaximum } : {}),
    ...(scoresCountForMaximum ? { scoresCountForMaximum } : {}),
    ...(originTexts ? { originTexts } : {}),
    ...(paladinOath ? { paladinOath } : {}),
    ...(earlyDemonHunter ? { earlyDemonHunter } : {}),
  };
  if (entity === undefined) return { ok: true, value: decoded };
  const parsed = validateEntityPatch(entity);
  return parsed.ok ? { ok: true, value: { ...decoded, entity: parsed.value } } : parsed;
}

const payment = taggedVariant<PcCastingPayment["kind"]>("kind", {
  slot: object({ kind: choices("slot"), poolId }),
  freeUse: object({ kind: choices("freeUse"), poolId }),
  resource: object({ kind: choices("resource"), poolId: manualPoolId }),
  atWill: object({ kind: choices("atWill") }),
  ritual: object({ kind: choices("ritual") }),
});
const monk = { action: text(80, true), option: text(256, true), choices: optional(list(text(256, true), 5, 1)),
  keepOnes: optional(confirmed),
  temporaryHp: optional(choices("keep", "replace")),
  target: optional(text(80, true)), rolls: optional(list(integer(1, 100), 100, 1)), incoming: optional(amount) };
const itemPayment = taggedVariant<PcItemCastPayment["kind"]>("kind", {
  charges: object({ kind: choices("charges"), amount: integer(1, PC_LIMITS.charges) }),
  perRest: object({ kind: choices("perRest"), poolId }),
  atWill: object({ kind: choices("atWill") }),
});
const reactionPayment = taggedVariant<ReactionPayment["kind"]>("kind", {
  monk: object({ kind: choices("monk"), inventory: integer(0, PC_LIMITS.revision), ...monk }),
  slot: payment, freeUse: payment, resource: payment, atWill: payment, ritual: payment,
  pool: object({ kind: choices("pool"), poolId }),
});
const artificerFocus = { focus: label, conduit: optional(confirmed) };
const artificerCast = optional(object(artificerFocus));
const reactionUse = object({
  targetId: integer(0, Number.MAX_SAFE_INTEGER), key: label, payment: optional(reactionPayment), override: flag, artificer: artificerCast,
  expected: object({ build: integer(0, PC_LIMITS.revision), play: integer(0, PC_LIMITS.revision), reaction: object({ start: integer(0, Number.MAX_SAFE_INTEGER), count: integer(0, Number.MAX_SAFE_INTEGER) }), inventory: optional(integer(0, PC_LIMITS.revision)) }),
});
/** The values of a `useReaction` request. */
export const validReactionUse = (value: unknown): boolean => reactionUse(value, "values") === undefined;
const recoveries = optional(list(object({ poolId, amount: positive, conditionMet: optional(confirmed) })));
const monkRest = {
  dedicatedWeaponId: optional(id),
  brew: optional(object({ flavors: list(choices(...MONK_BREWS), 2, 1), supplies: confirmed, vessel: choices("bottle", "flask"), enhance: optional(confirmed) })),
  brewHours: optional(integer(1, 8)),
};
const shortRestSelection = {
  naturalRecovery: optional(object({ slots: list(object({ poolId, amount: positive }), 5, 1) })),
  walkerInDreams: optional(object({ spellId: id, hasDestination: optional(flag) })),
  ...monkRest,
  mysticSlot: optional(slotPoolId),
  optional: optional(list(manualPoolId)),
  hitDice: optional(list(object({ poolId, roll: integer(1, Math.max(...PC_HIT_DICE)) }), PC_LIMITS.level)),
  recoveries,
  arcaneRecovery: optional(object({ classId: id, holdingBook: optional(flag), slots: list(object({ poolId, amount: positive }), 5) })),
};
const beastStamp = integer(1, PC_LIMITS.revision);
const beastDamage = choices(...BEAST_DAMAGE);
const beastFamily = { family: optional(choices(...PET_FAMILY_IDS)), tamed: optional(confirmed) };
const masteryPick = object({ ref: (value, path) => originRef(value, path), key: id, weapon: label });
const beastMastery = optional((value, path) => value === "none" ? undefined : masteryPick(value, path));
/** Apart from the shared selection: Prayer of Healing uses that one for its Short Rest. */
const beastShortRest = optional(object({ stamp: beastStamp, hitDice: list(integer(1, Math.max(...PC_HIT_DICE)), PC_LIMITS.level) }));
const beastHp = (type: string, min: number) => object({ type: choices(type), stamp: beastStamp, amount: integer(min) });
const primalBeast = taggedVariant<PrimalBeastAction["type"]>("type", {
  order: object({ type: choices("order"), stamp: beastStamp, cost: choices("bonus", "attack", "free", "action"),
    order: choices(...BEAST_ORDERS), maneuver: optional(choices(...BEAST_MANEUVERS)), absent: optional(confirmed) }),
  attack: object({ type: choices("attack"), stamp: optional(beastStamp) }),
  act: object({ type: choices("act"), stamp: beastStamp, order: choices(...BEAST_ORDERS) }),
  reaction: object({ type: choices("reaction"), stamp: beastStamp }),
  markedHit: object({ type: choices("markedHit"), stamp: beastStamp, applicationId: integer(0), quarryId: integer(0) }),
  share: object({ type: choices("share"), stamp: beastStamp, castAt: beastStamp, selfWithin30: confirmed }),
  summonDrake: object({ type: choices("summonDrake"), essence: choices(...DRAKE_ESSENCES), stamp: optional(beastStamp), poolId: optional(poolId) }),
  breath: object({ type: choices("breath"), damage: choices(...DRAKE_ESSENCES), poolId: optional(poolId), stamp: optional(beastStamp) }),
  summon: object({ type: choices("summon"), damage: optional(beastDamage), ...beastFamily, mastery: beastMastery }),
  bond: object({ type: choices("bond"), beastId: catalogId, stamp: optional(beastStamp), hoursSpent: optional(confirmed) }),
  damage: beastHp("damage", 1), heal: beastHp("heal", 1), tempHp: beastHp("tempHp", 0),
  revive: object({ type: choices("revive"), stamp: beastStamp, poolId, withinHour: confirmed }),
  return: object({ type: choices("return"), stamp: beastStamp, minutePassed: confirmed }),
  distance: object({ type: choices("distance"), stamp: beastStamp, within: flag }),
  spell: object({ type: choices("spell"), stamp: beastStamp, cost: optional(choices("bonus", "free")), maneuver: optional(choices(...BEAST_MANEUVERS)) }),
  ownerDied: object({ type: choices("ownerDied"), stamp: beastStamp }),
});
const rest = taggedVariant<PcRest["kind"]>("kind", {
  short: (value, path) => fields(value, path, {
    kind: choices("short"), completed: flag,
    ...(isInput(value) && value.completed === true ? { ...shortRestSelection, beast: beastShortRest } : {}),
  }),
  long: (value, path) => fields(value, path, {
    kind: choices("long"), completed: flag,
    ...(isInput(value) && value.completed === true ? { dawn: optional(flag), cenarionSanctuary: optional(confirmed), earthenSanctuary: optional(confirmed),
      paladinAwake: optional(confirmed), recoveries, ...monkRest,
      beast: optional(object({ stamp: beastStamp, replace: optional((value, path) => value === true ? undefined : beastDamage(value, path)), ...beastFamily, mastery: beastMastery })),
      druidOmen: optional(choices("weal", "woe")), druidLand: optional(choices(...PC_DRUID_LANDS)) }
      : { completedShortRest: optional(object({ ...shortRestSelection, beast: beastShortRest })) }),
  }),
});
const condition = object<PcCondition>({
  id, name: label, source: optional(shortText), expiresOn: optional(restKind),
  expiresAt: optional(matches(value => typeof value === "string" && value.length <= PC_LIMITS.label
    && Number.isFinite(pcConditionExpiry(value)), "Expected a valid expiration time.")),
});
/** Validate the same durable conditions in sheet and GM encounter writes. */
export function validPcConditions(value: unknown): value is PcCondition[] {
  return list(condition)(value, "conditions") === undefined
    && Array.isArray(value) && new Set(value.map((entry: PcCondition) => entry.id)).size === value.length;
}

const originRef = matches(value => {
  if (value === "species" || value === "background") return true;
  const { kind, id } = typeof value === "string" ? parsePcOriginRef(value) : { kind: "", id: "" };
  return ["class", "subclass", "feature", "spellSource", "pool"].includes(kind) && localId(id);
}, "Expected one of the character's origins.");
const coin = choices(...Object.keys(PC_COIN_VALUES));
const spellIds = { sourceId: id, spellId: featureId };
const startingPackage = optional(object({
  optionId: catalogId, revision: integer(0, PC_LIMITS.revision), choice: choices("equipment", "gold", "manual"),
  answers: list(object({ key: id, value: label }), 30),
}));
const commandFields = {
  paladin: { action: paladinActionCheck({ object, taggedVariant, choices, integer, optional, list, label, flag, id, poolId, payment,
    artificer: optional(object({ ...artificerFocus, revision: integer(0, PC_LIMITS.revision) })),
    rowId, revision: integer(0, PC_LIMITS.revision),
    prayer: object({ kind: choices("short"), completed: confirmed, ...shortRestSelection }) }) },
  warcraft: { action: warcraftChecks(checks) },
  wizard: { classId: id, action: wizard.action },
  wizardBook: { classId: id, action: wizard.book },
  wizardVolume: { classId: id, rowId, action: wizard.volume },
  cauldron: { action: taggedVariant("type", {
    withdraw: object({ type: choices("withdraw"), ally: optional(label) }),
    give: object({ type: choices("give"), rowId, ally: label }),
    consumed: object({ type: choices("consumed"), index: integer(0, 9) }),
    expire: object({ type: choices("expire") }),
  }) },
  startingGear: { choices: object({
    firstClass: startingPackage, background: startingPackage,
    trinket: optional((value, path) => isInput(value) && "manual" in value
      ? object({ manual: confirmed })(value, path) : object({ roll: integer(1, 100) })(value, path)),
  }) },
  artificer: { action: artificerActionCheck({ object, choices, optional, integer, list, taggedVariant, rowId, id, slotPoolId, catalogId, label, confirmed }) },
  druid: { action: druidActionCheck({ choices, object, taggedVariant, list, optional, integer, id, slotPoolId, rowId,
    revision: integer(0, PC_LIMITS.revision), positive, flag, confirmed, amount }) },
  monk,
  setHp: { hp: amount }, damage: { amount }, setTempHp: { hp: amount }, setConditions: { conditions: list(condition) },
  setExhaustion: { level: integer(0, PC_LIMITS.exhaustion) }, setInspiration: { inspired: flag }, setXp: { xp: amount }, grantLevel: { level: integer(0, PC_LIMITS.level) },
  setPrepared: { ...spellIds, prepared: flag }, cast: { ...spellIds, payment, plantGrowth: optional(choices("overgrowth", "enrichment")), feyMinute: optional(confirmed), noQuarry: optional(confirmed),
    winter: optional(object({ roll: integer(1, 10), tempHp: optional(object({ choice: choices("keep", "replace"), over: integer(1) })), haunt: optional(poolId) })), wizard: optional(wizard.cast),
    clearcasting: optional(object({ at: integer(1, PC_LIMITS.revision), critical: confirmed })), potionId: optional(catalogId), artificer: artificerCast, druidChoice: optional(integer(0, 3)),
    hitDice: optional(list(object({ poolId, count: integer(1, 9) }), 9, 1)) }, rest: { rest },
  primalBeast: { action: primalBeast },
  answerRecovery: { allowanceId: manualPoolId, accept: flag, mysticSlot: optional(slotPoolId) },
  tireless: { poolId: manualPoolId, roll: integer(1, 8), tempHp: optional(choices("keep", "replace")) },
  exchangePool: { poolId: manualPoolId, payerId: manualPoolId },
  convertSlot: { poolId: manualPoolId, slotPoolId, gain: choices("points", "slot") },
  spendPool: { poolId, amount: positive }, restorePool: { poolId, amount: positive }, correctPool: { poolId, amount },
  addCoin: { coin, amount: positive }, spendCoin: { coin, amount: positive },
  castItem: { rowId, name: label, level: optional(integer(1, 9)), payment: itemPayment },
  consumeItem: { rowId, amount: positive },
  spendCharge: { rowId, amount: integer(1, PC_LIMITS.charges) }, setCharges: { rowId, current: integer(0, PC_LIMITS.charges) },
  endAttunement: { rowId, completedRest: confirmed },
  attune: { rowId, completedRest: confirmed, prerequisiteMet: optional(confirmed) },
  refreshOrigin: { originRef, keys: optional(acquireKeys), acquire: optional(acquire) },
  settleMaxHp: {},
} satisfies Record<PcSheetCommandKind, Record<string, Check>>;

/** Decode shape and bounds before checking capability, revisions and state-dependent constraints. */
export function validatePcSheetCommand(value: unknown): WriteValidation<PcSheetCommand> {
  if (!isInput(value)) return { ok: false, issues: [issue("", "Expected an object.")] };
  if (!Object.hasOwn(value, "kind") || typeof value.kind !== "string" || !Object.hasOwn(commandFields, value.kind)) {
    return { ok: false, issues: [issue("kind", "Unknown command.")] };
  }
  const kind = value.kind as PcSheetCommandKind;
  const revision = integer(0, PC_LIMITS.revision);
  const revisions = { build: optional(revision), play: optional(revision), inventory: optional(revision) };
  for (const domain of expectedPcCommandDomains(kind)) revisions[domain] = revision;
  const invalid = fields(value, "", { kind: choices(kind), expected: object(revisions), ...commandFields[kind] });
  return invalid ? { ok: false, issues: [invalid] } : { ok: true, value: value as unknown as PcSheetCommand };
}

/** Decode a party level grant: whole-number entity IDs and target levels 1 to 20. */
export function validatePcPartyLevelGrant(value: unknown): WriteValidation<PcPartyLevelGrant> {
  const invalid = fields(value, "", {
    grants: list(object({ entityId: integer(1, Number.MAX_SAFE_INTEGER), toLevel: integer(1, PC_LIMITS.level) }), PC_LIMITS.entries, 1),
  });
  return invalid ? { ok: false, issues: [invalid] } : { ok: true, value: value as PcPartyLevelGrant };
}
