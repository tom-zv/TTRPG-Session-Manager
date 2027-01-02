import { TURN_KINDS } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { FIGHTER_USES } from "shared/domain/encounters/dnd5e/pcFighterResources.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { PC_INVOCATION_ABILITY } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { PC_ATTACKS_MAX } from "shared/domain/encounters/dnd5e/pcAttackCount.js";
import { isPcItemPick } from "shared/domain/encounters/dnd5e/pcItemPicks.js";
import { isPcFeatureValue, PC_FEATURE_VALUES_MAX } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { PC_ARMOR_FORMULAS, pcArmorFormula, pcChangeMark, PC_VITAL_BONUS_MAX } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { pcBranchedMark } from "shared/domain/encounters/dnd5e/pcBranchMarks.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { PC_LIMITS, PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { PC_UNARMED_RULES } from "shared/domain/encounters/dnd5e/pcUnarmedRules.js";
import { PC_WEAPON_RULES } from "shared/domain/encounters/dnd5e/pcWeaponRules.js";
import { PALADIN_GRANTS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { PC_MONK_RULES } from "shared/domain/encounters/dnd5e/pcMonk/grants.js";
import { WARCRAFT_RULES } from "shared/DTO/pcSheets/warcraft.js";
import { WIZARD_RULES } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { checkPcCastTerms, checkPcCatalogResource, checkPcSpellcasting, checkPcSpellTerms } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { pcFixedIdentity, pcTrainingIdentity, pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { validateCampaignsInput, validatePlacement, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import { validateFeatureUses } from "shared/domain/dnd5e/featureUse.js";
import { statChangeIssues, validOwnChange } from "shared/domain/dnd5e/statChange.js";
import { SPELL_CASTING_UNITS, SPELL_SCHOOLS } from "shared/domain/dnd5e/spell.js";
import type { OptionRef, OptionResolveRequest } from "shared/domain/dnd5e/references.js";
import type { WriteIssue, WriteValidation } from "shared/domain/writeValidation.js";
import { pcSharedDailyListKey, pcSpellAllowanceKey } from "./spellGrants.js";
import {
  PC_CATALOG_KINDS, type PcCatalogBranch, type PcCatalogCampaigns, type PcCatalogChoiceInput, type PcCatalogCreateInput, type PcCatalogDuplicateInput, type PcAbilityMinimums, type PcCatalogMetadata, type PcCatalogTableColumn,
  type PcCatalogOptionInput, type PcCatalogReplaceInput, type PcCatalogProficiency, type PcCatalogReferenceInput,
  type PcCatalogSectionInput, type PcCatalogSpellFilter, type PcCatalogSpellGrant, type PcCatalogSpellGroup, type PcCatalogSpellList, type PcCatalogSuggestion,
  type PcCatalogTextSuggestion, type PcCatalogValue, type PcCatalogVisibilityInput, type PcCatalogPoolRule,
} from "./types.js";

export const PC_CATALOG_LIMITS = {
  diceCount: 20, id: 2_147_483_647, name: 255, source: 32, text: 16_000, level: 20, entries: 100,
  query: 128, pageSize: 100, defaultPageSize: 25, offset: 1_000_000,
} as const;

type Check = (value: unknown, path: string) => WriteIssue | undefined;
const issue = (path: string, message: string): WriteIssue => ({ path, message });
const matches = (test: (value: unknown) => boolean, message: string): Check =>
  (value, path) => test(value) ? undefined : issue(path, message);
const optional = (check: Check): Check => (value, path) => value === undefined ? undefined : check(value, path);
const oneOf = (...values: (string | number | boolean)[]): Check =>
  matches(value => values.some(allowed => allowed === value), `Expected one of: ${values.join(", ")}.`);
const integer = (min: number, max: number): Check =>
  matches(value => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max,
    `Expected a whole number from ${min} to ${max}.`);
const text = (max: number): Check =>
  matches(value => typeof value === "string" && value.length <= max && value.trim().length > 0,
    `Expected nonempty text of at most ${max} characters.`);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const object = <T extends object>(shape: { [K in keyof T]-?: Check }): Check => (value, path) => {
  if (!isRecord(value)) return issue(path, "Expected an object.");
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(shape, key)) return issue(path ? `${path}.${key}` : key, "Unknown field.");
  }
  for (const [key, check] of Object.entries<Check>(shape)) {
    const error = check(Object.hasOwn(value, key) ? value[key] : undefined, path ? `${path}.${key}` : key);
    if (error) return error;
  }
};

const list = (check: Check, min = 0, max: number = PC_CATALOG_LIMITS.entries): Check => (value, path) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    return issue(path, `Expected ${min} to ${max} entries.`);
  }
  for (const [index, entry] of value.entries()) {
    const error = check(entry, `${path}.${index}`);
    if (error) return error;
  }
};

const optionId = integer(1, PC_CATALOG_LIMITS.id);
const level = integer(1, PC_CATALOG_LIMITS.level);
/** The import key of a link whose target is not imported yet. The server accepts only the option's own. */
const pendingKey = text(512);
const label = text(PC_CATALOG_LIMITS.name);
const source = text(PC_CATALOG_LIMITS.source);
const paragraph = text(PC_CATALOG_LIMITS.text);
const ability = oneOf(...ABILITY_KEYS);
const minimum = optional(integer(1, 30));
const minimumShape = object<PcAbilityMinimums>({ str: minimum, dex: minimum, con: minimum, int: minimum, wis: minimum, cha: minimum });
const abilityMinimums: Check = (value, path) => minimumShape(value, path)
  ?? (Object.keys(value as object).length ? undefined : issue(path, "Name an ability."));
const skill = oneOf(...Object.keys(PC_SKILL_ABILITIES));
const flag = oneOf(true, false);
const count = integer(1, PC_CATALOG_LIMITS.entries);
const distance = integer(0, 999);

const ruleId = matches(value => typeof value === "string" && value.length > 0 && value.length <= PC_LIMITS.localId
  && value === value.trim() && !/[\p{Cc}]/u.test(value), "Expected a bounded rule ID.");
const branch = object<PcCatalogBranch>({ groupId: ruleId, alternativeId: ruleId });
const ownChangeFields = object<NonNullable<PcCatalogMetadata["changes"]>[number]>({ row: (value, path) => {
  const [found] = statChangeIssues(value);
  if (found) return issue([path, found.path].filter(Boolean).join("."), found.message);
  if (!validOwnChange(value)) return issue(path, "Expected a change of Armor Class, a roll or a DC.");
}, branch: optional(branch) });
/** A sheet keeps the row together with the answer that it belongs to. */
const ownChange: Check = (value, path) => {
  const found = ownChangeFields(value, path);
  if (found) return found;
  const { row, branch: answer } = value as NonNullable<PcCatalogMetadata["changes"]>[number];
  if (pcBranchedMark(pcChangeMark(row), answer).length > PC_LIMITS.label) return issue(`${path}.row`, "This is too long to keep on a sheet. Use fewer limits or a shorter text.");
};

const namedRule = { id: ruleId, label };
const allowanceLines = optional(list(object({ text: paragraph, feature: optional(label) }), 1, PC_CATALOG_LIMITS.entries));
const fixedGrant = { grantId: optional(ruleId), branch: optional(branch) };
const ceiling = integer(1, 30);
const trainingKinds = ["skill", "tool", "language", "weapon", "armor", "save"] as const;
const defenseKinds = ["resistances", "immunities", "vulnerabilities", "conditionImmunities"] as const;
const trainingKind = oneOf(...trainingKinds);
const rank = oneOf("proficient", "expertise");
const proficiency = object<PcCatalogProficiency>({
  kind: trainingKind, value: label, label, source: optional(source), ...fixedGrant, rank: optional(rank),
});
const spellMode = oneOf("innate", "known", "prepared", "expanded");
const spellGrant = object<PcCatalogSpellGrant>({
  terms: optional(checkPcSpellTerms),
  groupId: ruleId, levelBasis: optional(oneOf("classLevel", "characterLevel", "slotLevel")), withSlot: optional(flag),
  book: optional(oneOf(true)),
  castLevel: optional(integer(1, 9)),
  castTerms: optional(checkPcCastTerms),
  daily: optional(object({ uses: count, per: oneOf("group", "spell"), recovery: oneOf("short", "long") })),
});
const suggestion = {
  name: label, source, label: optional(label), level: optional(integer(0, 20)), quantity: optional(integer(1, 999)),
  group: optional(label), mode: optional(spellMode),
};
const spellSuggestion = object({ ...suggestion, spellGrant: optional(spellGrant) });
const display = { pack: optional(integer(0, PC_CATALOG_LIMITS.entries - 1)), displayName: optional(label), rollLabel: optional(label) };
const itemSuggestion = object({ ...suggestion, ...display });
const textSuggestion = object<PcCatalogTextSuggestion>({
  kind: oneOf("text"), label, quantity: optional(integer(1, 999)), group: optional(label), ...display,
});
/** An item by name and source, or text that names none (`kind: "text"`). */
const equipmentSuggestion: Check = (value, path) => isRecord(value) && Object.hasOwn(value, "kind")
  ? textSuggestion(value, path) : itemSuggestion(value, path);

const byLevel = (check: Check) => list(check, 1, PC_CATALOG_LIMITS.level);
const fixedUnlocks = byLevel(object({ level, spellLevel: integer(1, 9), count }));
// The sheet snapshot still has a closed shape. Reuse its checks for every common field.
const catalogSpellcasting: Check = (value, path) => {
  if (!isRecord(value)) return issue(path, "Expected spellcasting rules.");
  const { bookByLevel, allowLowerBookLevels, fixedUnlocks: unlocks, ...base } = value;
  const error = checkPcSpellcasting(base, path)
    ?? optional(byLevel(integer(0, PC_CATALOG_LIMITS.entries)))(bookByLevel, `${path}.bookByLevel`)
    ?? optional(flag)(allowLowerBookLevels, `${path}.allowLowerBookLevels`)
    ?? optional(fixedUnlocks)(unlocks, `${path}.fixedUnlocks`);
  if (error) return error;
  if (allowLowerBookLevels !== undefined && !bookByLevel) return issue(`${path}.allowLowerBookLevels`, "Supply book additions first.");
};
const dice = object({ count: integer(1, PC_CATALOG_LIMITS.diceCount), faces: oneOf(...PC_HIT_DICE) });
const featureValue = matches(isPcFeatureValue, "Expected a feature value of a known kind and terms.");
const poolRuleTerms = {
  shortRest: optional(oneOf(true)),
  uses: optional((value, path) => value === "proficiency" ? undefined : object<{ abilityOf: string }>({ abilityOf: ruleId })(value, path)),
};
const poolRuleByKey = object<Extract<PcCatalogPoolRule, { resourceKey: string }>>({ resourceKey: ruleId, ...poolRuleTerms });
const poolRuleBySpell = object<Extract<PcCatalogPoolRule, { spell: string }>>({
  spell: label, of: object<{ name: string; book: string }>({ name: label, book: label }), ...poolRuleTerms,
});
const checkPcPoolRule: Check = (value, path) =>
  typeof value === "object" && value !== null && "resourceKey" in value ? poolRuleByKey(value, path) : poolRuleBySpell(value, path);
const featureUses: Check = (value, path) => {
  const checked = validateFeatureUses(value, path);
  return checked.ok ? undefined : checked.issues[0];
};

const metadata = object<PcCatalogMetadata>({
  paladin: optional(oneOf(...PALADIN_GRANTS)),
  fighterUse: optional(oneOf(...FIGHTER_USES)),
  wizardRule: optional(oneOf(...WIZARD_RULES)),
  warcraftRule: optional(oneOf(...WARCRAFT_RULES)),
  spellRecall: optional(oneOf(true)),
  psionicSorcery: optional(oneOf(true)),
  hitDie: optional(dice),
  featureDice: optional(byLevel(dice)),
  featureValues: optional(list(featureValue, 1, PC_FEATURE_VALUES_MAX)),
  uses: optional(featureUses),
  attacksByLevel: optional(byLevel(integer(1, PC_ATTACKS_MAX))),
  pactWeaponAttacks: optional(integer(1, PC_ATTACKS_MAX)),
  slotConversion: optional(object({
    resourceKey: ruleId, slot: oneOf("create", "recover"), costs: list(object({ points: integer(1, 99), level: optional(level) }), 1, 9),
    takes: optional(object({ slot: optional(oneOf(...TURN_KINDS)), points: optional(oneOf(...TURN_KINDS)) })),
  })),
  useRestores: optional(list(object({
    resourceKey: ruleId, again: optional(oneOf(true)), takes: optional(oneOf(...TURN_KINDS)), during: optional(oneOf(true)),
    price: (value, path) => isRecord(value) && value.kind === "slot" ? object({ kind: oneOf("slot"), level: integer(1, 9), exact: optional(oneOf(true)) })(value, path)
      : isRecord(value) && value.kind === "points" ? object({ kind: oneOf("points"), resourceKey: ruleId, amount: integer(1, 99) })(value, path)
      : object({ kind: oneOf("pact") })(value, path),
  }), 1)),
  pactRecovery: optional(oneOf("half", "all")),
  featSpellSlot: optional(object({ resourceKey: ruleId, family: ruleId })),
  spellUse: optional(object({ resourceKey: ruleId, castLevelAt: list(integer(1, 20), 1) })),
  savingThrows: optional(list(ability)),
  startingProficiencies: optional(list(proficiency)),
  multiclassProficiencies: optional(list(proficiency)),
  proficiencies: optional(list(proficiency)),
  abilityIncreases: optional(list(object({ ability, amount: integer(-30, 30), ceiling: optional(ceiling), ...fixedGrant }))),
  groups: optional(list(object({
    ...namedRule, distinct: optional(oneOf(true)), level: optional(level), except: optional(ruleId), unless: optional(branch), printed: optional(ruleId), list: optional(ruleId), allowances: allowanceLines,
    alternatives: list(object({ ...namedRule, textOnly: optional(oneOf(true)), level: optional(level) }), 2),
  }), 1)),
  replacesParentGrants: optional(list(ruleId, 1)),
  replacesClassFeatures: optional(list(object({ name: label, source, level }), 1)),
  subclassEntryLevel: optional(level),
  sizes: optional(list(label)),
  sizeByLevel: optional(byLevel(object({ level, size: oneOf(...PLAYER_CHARACTER_SIZES) }))),
  hitPointBonus: optional(object({ by: oneOf("level", "class", "flat"), amount: integer(1, PC_VITAL_BONUS_MAX) })),
  changes: optional(list(ownChange, 1)),
  mediumArmorDexterity: optional(integer(3, 10)),
  armorFormulas: optional(list(object({
    id: ruleId, label, base: integer(0, PC_LIMITS.combatBonus), abilities: list(ability, 0, 2),
    maximumAbilityBonus: optional(integer(0, PC_LIMITS.combatBonus)),
    armor: oneOf("none", "cannotWear", "any"), shield: oneOf("allowed", "forbidden"),
  }), 1)),
  speeds: optional(object({ walk: optional(distance), climb: optional(distance), swim: optional(distance),
    fly: optional(distance), burrow: optional(distance) })),
  speedBranches: optional(object({ climb: optional(branch), swim: optional(branch), fly: optional(branch), burrow: optional(branch) })),
  senses: optional(object({ darkvision: optional(distance), blindsight: optional(distance),
    tremorsense: optional(distance), truesight: optional(distance) })),
  defenses: optional(list(object({ category: oneOf(...defenseKinds), value: label, conditionNote: optional(label), level: optional(level), ...fixedGrant }))),
  senseEffects: optional(list(object({
    sense: oneOf("darkvision", "blindsight", "tremorsense", "truesight"), mode: oneOf("absolute", "add"),
    distance: integer(1, 999), conditionNote: optional(label), ...fixedGrant,
  }))),
  walkingSpeeds: optional(list(object({
    mode: oneOf("climb", "swim", "fly", "burrow"), restriction: optional(oneOf("noHeavyArmor", "noMediumOrHeavyArmor")), branch: optional(branch),
  }), 1, 4)),
  speedRestrictions: optional(list(object({
    mode: oneOf("climb", "swim", "fly", "burrow"), restriction: oneOf("noHeavyArmor", "noMediumOrHeavyArmor"),
  }), 1, 4)),
  saveSwaps: optional(list(object({ from: ability, to: ability, branch }))),
  speedBonus: optional(object({
    amount: integer(1, 999), modes: list(oneOf("walk", "climb", "swim"), 1, 3), when: optional(oneOf("noHeavyArmor", "armor")), branches: optional(list(branch)),
  })),
  itemPick: optional(matches(isPcItemPick, "Expected the kinds of item and what the picked one gives.")),
  weaponRules: optional(list(oneOf(...PC_WEAPON_RULES), 1)),
  monkRule: optional(oneOf(...PC_MONK_RULES)),
  unarmedRules: optional(list(oneOf(...PC_UNARMED_RULES), 1)),
  unarmedBranches: optional(object(Object.fromEntries(PC_UNARMED_RULES.map(rule => [rule, optional(branch)])))),
  unarmoredMovementByLevel: optional(byLevel(distance)),
  jackOfAllTrades: optional(oneOf("skills", "skillsAndInitiative")),
  toolExpertise: optional(oneOf(true)),
  attunementLimit: optional(integer(1, PC_LIMITS.combatBonus)),
  arcaneRecovery: optional(flag),
  consumes: optional(list(object({ resourceKey: ruleId, amount: count }), 1)),
  spellGroups: optional(list(object<PcCatalogSpellGroup>({
    ...namedRule, branch: optional(branch), ability: optional(ability), abilityChoiceKey: optional(label),
  }), 1)),
  spellLists: optional(list(object<PcCatalogSpellList>({
    groupId: ruleId, level: optional(level),
    levels: optional(list(integer(0, 9), 1)), classes: optional(list(label, 1)), sources: optional(list(source, 1)),
  }))),
  spellSuggestions: optional(list(spellSuggestion)),
  equipmentSuggestions: optional(list(equipmentSuggestion)),
  spellcastingAbility: optional(ability),
  spellcasting: optional(catalogSpellcasting),
  spellChanges: optional(list(object({ text: paragraph, level: optional(integer(1, 20)) }), 1, PC_CATALOG_LIMITS.entries)),
  repeatable: optional(oneOf(true)),
  resources: optional(list(checkPcCatalogResource)),
  tableColumns: optional(list(object<PcCatalogTableColumn>({
    label: text(64), cells: list(text(64), PC_CATALOG_LIMITS.level, PC_CATALOG_LIMITS.level),
  }), 1, 12)),
  poolRules: optional(list(checkPcPoolRule, 1, 4)),
  primaryAbilities: optional(list(ability)),
  multiclassRequirements: optional(list(abilityMinimums, 1)),
  requiredSpecies: optional(list(label, 1)),
  owes: optional(list(oneOf("abilities", "feat"), 1)),
  grantedPackages: optional(list(ruleId, 1)),
});

const choiceBase = {
  key: label, label, level: optional(level), branch: optional(branch),
  allowances: allowanceLines,
};
const offer = object<PcCatalogValue>({
  value: label, label, item: optional(object({ name: label, source: optional(source) })),
  category: optional(oneOf(...trainingKinds, ...defenseKinds)), rank: optional(rank),
  eligibility: optional(oneOf("proficient", "untrained")),
  weaponCategory: optional(oneOf("simple", "martial")),
  level: optional((_value, path) => issue(path, "Only a group's alternative has a level.")),
});
const finite = {
  ...choiceBase, count, values: list(offer, 1),
  amount: optional(integer(1, 30)), context: optional(oneOf("starting", "multiclass", "spellcasting", "lineage")),
};
const linked = (kind: "lineage" | "variant" | "catalog") =>
  object({ ...choiceBase, kind: oneOf(kind), count, optionIds: list(optionId), pendingKeys: optional(list(pendingKey, 1)) });
const group = (kind: "feat" | "optionalFeature") => object({
  ...choiceBase, kind: oneOf(kind), count, filter: object({ families: list(label), sources: optional(list(source, 1)) }),
});
const choiceShapes: Record<PcCatalogChoiceInput["kind"], Check> = {
  ability: object({ ...finite, kind: oneOf("ability"), ceiling: optional(ceiling), linkedSave: optional(oneOf("any", "untrained")) }),
  skill: object({ ...finite, kind: oneOf("skill"), upgrade: optional(oneOf(true)) }),
  expertise: object({ ...finite, kind: oneOf("expertise") }),
  proficiency: object({ ...finite, kind: oneOf("proficiency"), substituteFor: optional(ruleId), mastery: optional(oneOf(true)) }),
  weightedAbility: object({
    ...choiceBase, kind: oneOf("weightedAbility"), values: list(object({ value: ability, label }), 1),
    distributions: list(list(integer(1, 30), 1), 1), ceiling: optional(ceiling),
  }),
  lineage: linked("lineage"),
  variant: linked("variant"),
  catalog: linked("catalog"),
  feat: group("feat"),
  optionalFeature: group("optionalFeature"),
  spell: object({
    ...choiceBase, kind: oneOf("spell"), count, destination: optional(oneOf("book")),
    startsAs: optional(object({ name: label, source })), mode: optional(spellMode), spellGrant: optional(spellGrant), filter: object<PcCatalogSpellFilter>({
      levels: optional(list(integer(0, 9), 1)), classes: optional(list(label, 1)), sources: optional(list(source, 1)),
      schools: optional(list(oneOf(...SPELL_SCHOOLS), 1, SPELL_SCHOOLS.length)),
      names: optional(list(label, 1)), ritual: optional(oneOf(true)), ownList: optional(oneOf(true)), classList: optional(oneOf(true)),
      damageTypes: optional(list(label, 1)), known: optional(flag),
      inSpellbook: optional(oneOf(true)), castingUnit: optional(oneOf(...SPELL_CASTING_UNITS)),
    }),
  }),
  manual: object({
    ...choiceBase, kind: oneOf("manual"), text: paragraph, training: optional(object({ kind: trainingKind, count })),
    context: optional(oneOf("starting", "multiclass")),
  }),
};
const choice: Check = (value, path) => {
  if (!isRecord(value) || typeof value.kind !== "string" || !Object.hasOwn(choiceShapes, value.kind)) {
    return issue(`${path}.kind`, "Unknown choice kind.");
  }
  return choiceShapes[value.kind as PcCatalogChoiceInput["kind"]](value, path);
};

const section = object<PcCatalogSectionInput>({ title: optional(label), text: paragraph, requiresOptionIds: optional(list(optionId, 1)),
  requiresPendingKeys: optional(list(pendingKey, 1)) });
const reference = object<PcCatalogReferenceInput>({
  relation: oneOf("progression", "feature", "variant", "grant", "mention"),
  optionId, level: optional(level), grantsSubclass: optional(flag),
});
const optionFields = {
  kind: oneOf(...PC_CATALOG_KINDS), name: label, description: optional(paragraph), sections: optional(list(section)),
  source: optional(source), edition: optional(oneOf("2014", "2024")), level: optional(level), families: optional(list(label)),
  prerequisiteText: optional(paragraph), prerequisites: optional(list(section, 1)), metadata: optional(metadata),
  choices: optional(list(choice)), parentId: optional(optionId), references: optional(list(reference)),
};
const optionShape = object<PcCatalogOptionInput>(optionFields);
const replaceShape = object<PcCatalogReplaceInput>({ ...optionFields, expectedRevision: integer(1, 4_294_967_295) });
const createShape = object<PcCatalogCreateInput>({ ...optionFields, placement: optional((value, path) => {
  if (typeof value !== "object") return oneOf("global", "campaign")(value, path);
  const placement = validatePlacement(value);
  return placement.ok ? undefined : issue(path, placement.error);
}) });
const duplicateShape = object<PcCatalogDuplicateInput>({ name: optional(label), source: optional(source) });

function unique(values: readonly (string | number)[]): boolean {
  return new Set(values).size === values.length;
}

type FiniteChoice = Extract<PcCatalogChoiceInput, { values: PcCatalogValue[]; count: number }>;
const sameBranch = (a?: PcCatalogBranch, b?: PcCatalogBranch) =>
  a?.groupId === b?.groupId && a?.alternativeId === b?.alternativeId;

function checkOffers(choice: FiniteChoice, path: string): WriteIssue | undefined {
  if (choice.linkedSave && (choice.count !== 1 || choice.context === "spellcasting")) {
    return issue(`${path}.linkedSave`, "Link one ability increase to its saving throw.");
  }
  if (choice.ceiling && choice.context === "spellcasting") return issue(`${path}.ceiling`, "Only score increases have a ceiling.");
  const typed = choice.values.some(entry => entry.category !== undefined);
  if (typed && (choice.kind === "ability" || choice.context === "spellcasting" || choice.amount !== undefined)) {
    return issue(`${path}.values`, "A training or defense choice cannot also grant an ability.");
  }
  for (const [index, { value, category, rank, eligibility, item }] of choice.values.entries()) {
    const at = `${path}.values.${index}`;
    if (!category) {
      if (typed || rank || eligibility) return issue(`${at}.category`, "Specify a destination for every typed value.");
      const check = choice.kind === "ability" ? ability : choice.kind === "proficiency" ? label : skill;
      const error = check(value, `${at}.value`);
      if (error) return error;
      continue;
    }
    const key = value.slice(category.length + 1);
    if (!value.startsWith(`${category}:`) || !key || key !== key.trim()
      || (category === "skill" && skill(key, at)) || (category === "save" && ability(key, at))) {
      return issue(`${at}.value`, "Supply a category-qualified value with a valid key.");
    }
    const canRank = category === "skill" || category === "tool";
    if ((choice.kind === "skill" && category !== "skill") || (choice.kind === "expertise" && !canRank)
      || (item && category !== "tool" && category !== "weapon" && category !== "armor")) {
      return issue(`${at}.category`, "This destination conflicts with the choice or item.");
    }
    if ((rank === "expertise" && !canRank) || (choice.kind === "expertise" && rank === "proficient")
      || ((rank || eligibility) && trainingKind(category, at))) {
      return issue(`${at}.rank`, "Only training has ranks. Expertise requires a skill or tool.");
    }
    if (eligibility === "untrained" && (rank === "expertise" || choice.kind === "expertise")) {
      return issue(`${at}.eligibility`, "Expertise requires proficiency.");
    }
  }
}

function checkGroups(metadata: PcCatalogMetadata, choices: PcCatalogChoiceInput[]): WriteIssue | undefined {
  const groups = metadata.groups ?? [];
  const spells = metadata.spellGroups ?? [];
  if (!unique([...groups, ...spells].map(group => group.id))) return issue("metadata.groups", "Group IDs must be unique.");
  const branches = new Map<string, Set<string>>();
  for (const [index, group] of groups.entries()) {
    const ids = new Set(group.alternatives.map(entry => entry.id));
    if (ids.size !== group.alternatives.length) return issue(`metadata.groups.${index}.alternatives`, "Repeated alternative ID.");
    branches.set(group.id, ids);
    if (group.printed !== undefined && !ids.has(group.printed)) return issue(`metadata.groups.${index}.printed`, "Choose one of the group's alternatives.");
  }
  for (const [index, { id, except, unless, list }] of groups.entries()) {
    if (list !== undefined && !id.startsWith(`${list}-`)) return issue(`metadata.groups.${index}.list`, "A group's ID starts with its list's name.");
    if (unless !== undefined && (unless.groupId === id || !branches.get(unless.groupId)?.has(unless.alternativeId))) {
      return issue(`metadata.groups.${index}.unless`, "Choose another group's alternative.");
    }
    if (except !== undefined && (except === id || !branches.has(except))) return issue(`metadata.groups.${index}.except`, "Choose another group.");
  }
  const grantIds = new Set(choices.map(choice => choice.key));
  const fixed = new Map<string, PcCatalogProficiency>();
  const lists = {
    choices, spellGroups: spells, startingProficiencies: metadata.startingProficiencies,
    multiclassProficiencies: metadata.multiclassProficiencies, proficiencies: metadata.proficiencies,
    abilityIncreases: metadata.abilityIncreases, defenses: metadata.defenses, senseEffects: metadata.senseEffects,
    walkingSpeeds: metadata.walkingSpeeds, resources: metadata.resources, uses: metadata.uses, saveSwaps: metadata.saveSwaps,
    "spellcasting.abilityBranches": metadata.spellcasting?.abilityBranches,
  };
  for (const [key, entries] of Object.entries(lists)) {
    for (const [index, entry] of (entries ?? []).entries()) {
      const path = `${key === "choices" ? key : "metadata." + key}.${index}`;
      if ("branch" in entry && entry.branch && !branches.get(entry.branch.groupId)?.has(entry.branch.alternativeId)) {
        return issue(`${path}.branch`, "Choose a declared alternative.");
      }
      if ("grantId" in entry && entry.grantId) {
        if (grantIds.has(entry.grantId)) return issue(`${path}.grantId`, "Grant IDs and choice keys must be distinct.");
        grantIds.add(entry.grantId);
        if ("kind" in entry) fixed.set(entry.grantId, entry);
      }
      if ("value" in entry && "kind" in entry && (entry.grantId || entry.rank || entry.branch)) {
        if (entry.rank === "expertise" && entry.kind !== "skill" && entry.kind !== "tool") {
          return issue(`${path}.rank`, "Expertise requires a skill or tool.");
        }
        const check = entry.kind === "skill" ? skill : entry.kind === "save" ? ability : label;
        const error = check(entry.value, `${path}.value`);
        if (error) return error;
      }
    }
  }
  const single = {
    ...Object.fromEntries((metadata.changes ?? []).map((entry, index) => [`changes.${index}`, entry.branch])),
    ...Object.fromEntries(Object.entries(metadata.speedBranches ?? {}).map(([mode, entry]) => [`speedBranches.${mode}`, entry])),
    ...Object.fromEntries((metadata.speedBonus?.branches ?? []).map((entry, index) => [`speedBonus.branches.${index}`, entry])),
    ...Object.fromEntries(Object.entries(metadata.unarmedBranches ?? {}).map(([rule, entry]) => [`unarmedBranches.${rule}`, entry])),
  };
  for (const [path, entry] of Object.entries(single)) {
    if (entry && !branches.get(entry.groupId)?.has(entry.alternativeId)) return issue(`metadata.${path}`, "Choose a declared alternative.");
  }
  const replaced = new Set<string>();
  for (const [index, choice] of choices.entries()) {
    if (choice.kind !== "proficiency" || !choice.substituteFor) continue;
    const primary = fixed.get(choice.substituteFor);
    if (!primary || primary.rank === "expertise" || replaced.has(choice.substituteFor)
      || !sameBranch(primary.branch, choice.branch) || choice.count !== 1
      || choice.values.some(entry => entry.category !== primary.kind || entry.rank === "expertise"
        || entry.eligibility !== "untrained" || pcTrainingIdentity(primary.kind, entry.value.slice(primary.kind.length + 1)) === pcFixedIdentity(primary))) {
      return issue(`choices.${index}.substituteFor`, "Offer one untrained substitute for a matching fixed proficiency in this branch.");
    }
    replaced.add(choice.substituteFor);
  }
}

function checkSpells(metadata: PcCatalogMetadata, choices: PcCatalogChoiceInput[]): WriteIssue | undefined {
  const unlocks = metadata.spellcasting?.fixedUnlocks ?? [];
  if (!unique(unlocks.map(({ level, spellLevel }) => `${level}:${spellLevel}`))) {
    return issue("metadata.spellcasting.fixedUnlocks", "Combine picks for the same class and spell level.");
  }
  const groups = new Map<string, PcCatalogSpellGroup>();
  for (const [index, group] of (metadata.spellGroups ?? []).entries()) {
    if (group.abilityChoiceKey) {
      const pick = choices.find(choice => choice.key === group.abilityChoiceKey);
      const casts = pick?.kind === "ability" && pick.count === 1
        && (pick.context === "spellcasting" ? sameBranch(group.branch, pick.branch) : !pick.branch);
      // An invocation's own ability is what it casts with for its class, and elsewhere until its question is answered.
      if ((group.ability && group.abilityChoiceKey !== PC_INVOCATION_ABILITY) || !casts) {
        return issue(`metadata.spellGroups.${index}.abilityChoiceKey`, "Use one casting ability choice from this branch, the option's own ability increase or a fixed ability.");
      }
    }
    groups.set(group.id, group);
  }
  for (const [index, list] of (metadata.spellLists ?? []).entries()) {
    if (!groups.has(list.groupId)) return issue(`metadata.spellLists.${index}.groupId`, "Use an existing spell group.");
    if (!list.classes && !list.sources) return issue(`metadata.spellLists.${index}`, "Specify a class or source to expand the list.");
  }
  const sharedUses = new Map<string, number>();
  const buckets = new Map<string, string>();
  const sharing = new Map<string, string>();
  const check = ({ spellGrant, mode, level }: Pick<PcCatalogSuggestion, "spellGrant" | "mode" | "level">, path: string, branch?: PcCatalogBranch) => {
    if (!spellGrant) return;
    const { groupId, daily, terms, withSlot, levelBasis } = spellGrant;
    const group = groups.get(groupId);
    if (!group || (branch && !sameBranch(group.branch, branch))) return issue(path, "Use a spell group from this branch.");
    if (!mode || (mode === "expanded" && (daily || withSlot !== undefined || spellGrant.castLevel !== undefined || spellGrant.castTerms))) return issue(path, "Supply a mode. List expansions cannot grant casts.");
    if (levelBasis && !level && !(levelBasis === "classLevel" && terms?.kind === "resource")) return issue(path, "A level basis requires a level gate.");
    if (levelBasis === "slotLevel" && (mode === "expanded" || (level && level > 9))) {
      return issue(path, "Only grants can require a spell slot of rank 1 to 9.");
    }
    if (spellGrant.castTerms && (!terms || withSlot)) return issue(path, "Only a cast that the grant pays for alone can have terms of its own.");
    if (terms) {
      // A slot spent beside the use needs the use. Every other payment stands alone.
      if (terms.kind === "pactSlot" ? daily?.per !== "spell" : daily) return issue(path, "Use a daily allowance per spell with a Pact Magic slot, and with no other payment.");
      if (withSlot === undefined || (mode !== "innate" && mode !== "prepared")) {
        return issue(path, "Use explicit slot permission and one payment on an innate or prepared grant.");
      }
      if (terms.kind === "atWill") return;
      if (terms.kind !== "limited") {
        if (withSlot || mode !== "innate") return issue(path, "This payment requires an innate grant without slots.");
      } else {
        const scope = JSON.stringify([groupId, mode, levelBasis, level]);
        const bucket = terms.per === "group" ? terms.bucketId : "";
        if (sharing.has(scope) && sharing.get(scope) !== bucket) return issue(path, "Use consistent sharing within a spell list.");
        sharing.set(scope, bucket);
        if (terms.per === "group") {
          const key = pcSpellAllowanceKey(terms);
          if (buckets.has(bucket) && buckets.get(bucket) !== key) return issue(path, "Shared spell allowances disagree.");
          buckets.set(bucket, key);
        }
      }
    }
    const list = pcSharedDailyListKey({ spellGrant, mode, level });
    if (daily && list !== undefined) {
      if (sharedUses.has(list) && sharedUses.get(list) !== daily.uses) return issue(path, "Shared daily counts disagree.");
      sharedUses.set(list, daily.uses);
    }
  };
  for (const [index, suggestion] of (metadata.spellSuggestions ?? []).entries()) {
    const error = check(suggestion, `metadata.spellSuggestions.${index}.spellGrant`);
    if (error) return error;
  }
  for (const [index, choice] of choices.entries()) {
    if (choice.kind !== "spell") continue;
    const error = check(choice, `choices.${index}.spellGrant`, choice.branch);
    if (error) return error;
  }
}

function checkRules({ kind, metadata = {}, choices = [] }: PcCatalogOptionInput): WriteIssue | undefined {
  const sizes = metadata.sizeByLevel;
  if (sizes && (kind !== "species" || sizes[0].level !== 1 || sizes.some((entry, i) => i > 0 && entry.level <= sizes[i - 1].level))) {
    return issue("metadata.sizeByLevel", "Give a species sizes in increasing level order starting at level 1.");
  }
  if (!unique(metadata.armorFormulas?.map(entry => entry.id) ?? [])) {
    return issue("metadata.armorFormulas", "Give each armor formula once.");
  }
  for (const [index, entry] of (metadata.armorFormulas ?? []).entries()) {
    const known = pcArmorFormula(entry.id);
    // The MPMM Tortle was stored as unable to wear armor before its definition was corrected.
    const armor = entry.id === PC_ARMOR_FORMULAS.tortle.id && entry.armor === "cannotWear" ? "any" : entry.armor;
    if (!known || entry.label !== known.label || entry.base !== known.base || entry.abilities.join() !== known.abilities.join()
      || entry.maximumAbilityBonus !== known.maximumAbilityBonus || armor !== known.armor || entry.shield !== known.shield) {
      return issue(`metadata.armorFormulas.${index}`, "Use the definition of a known armor formula.");
    }
  }
  const restricted = metadata.speedRestrictions?.map(entry => entry.mode) ?? [];
  if (!unique(restricted) || restricted.some(mode => metadata.speeds?.[mode] === undefined)) {
    return issue("metadata.speedRestrictions", "Restrict a speed the option gives, once.");
  }
  if (!unique(metadata.speedBonus?.modes ?? [])) return issue("metadata.speedBonus.modes", "Name each speed once.");
  if (!unique(metadata.weaponRules ?? [])) return issue("metadata.weaponRules", "Name each weapon rule once.");
  if (!unique(metadata.unarmedRules ?? [])) return issue("metadata.unarmedRules", "Name each unarmed rule once.");
  if (Object.keys(metadata.unarmedBranches ?? {}).some(rule => !metadata.unarmedRules?.some(given => given === rule))) {
    return issue("metadata.unarmedBranches", "Name an unarmed rule the option gives.");
  }
  if (Object.keys(metadata.speedBranches ?? {}).some(mode => metadata.speeds?.[mode] === undefined)) {
    return issue("metadata.speedBranches", "Name a speed the option gives.");
  }
  // Two alternatives can each give the same speed. Everything else gives it once.
  const relations = metadata.walkingSpeeds ?? [];
  const always = new Set(relations.filter(entry => !entry.branch).map(entry => entry.mode));
  if (!unique(relations.map(({ mode, branch }) => JSON.stringify([mode, branch?.groupId, branch?.alternativeId])))
    || relations.some(({ mode, branch }) => (branch && always.has(mode)) || metadata.speeds?.[mode] !== undefined)) {
    return issue("metadata.walkingSpeeds", "Give a speed one fixed or walking-relative value.");
  }
  if (metadata.replacesParentGrants && (kind !== "lineage" || !unique(metadata.replacesParentGrants))) {
    return issue("metadata.replacesParentGrants", "Only a lineage replaces distinct parent grants.");
  }
  if (metadata.replacesClassFeatures && kind !== "subclass") {
    return issue("metadata.replacesClassFeatures", "Only a subclass replaces class features.");
  }
  if (metadata.owes && (kind !== "background" || !unique(metadata.owes))) {
    return issue("metadata.owes", "Only a background owes distinct parts.");
  }
  if (metadata.grantedPackages && (kind !== "background" || !unique(metadata.grantedPackages))) {
    return issue("metadata.grantedPackages", "Only a background limits its feat to distinct packages.");
  }
  if (!unique(metadata.consumes?.map(entry => entry.resourceKey) ?? [])) {
    return issue("metadata.consumes", "Link a resource only once.");
  }
  return checkGroups(metadata, choices) ?? checkSpells(metadata, choices);
}

function checkAward(kind: PcCatalogOptionInput["kind"], choice: PcCatalogChoiceInput, path: string): WriteIssue | undefined {
  if (choice.kind === "proficiency" && choice.mastery) {
    if (kind !== "class" && kind !== "subclass" && kind !== "feat") {
      return issue(`${path}.mastery`, "Only classes, subclasses and feats offer weapon mastery.");
    }
    if (choice.context || choice.amount !== undefined || choice.substituteFor || choice.branch) {
      return issue(`${path}.mastery`, "Offer mastery separately from training and other grants.");
    }
    for (const [index, entry] of choice.values.entries()) {
      if (entry.category || entry.rank || entry.eligibility || entry.item || entry.value !== `weapon:${pcTrainingKey(entry.label)}`) {
        return issue(`${path}.values.${index}`, "Use the weapon key of the kind's name without training or an item link.");
      }
    }
    return ruleId(choice.key, `${path}.key`);
  }
  if (choice.kind !== "spell") return;
  const { schools, levels, classes, known } = choice.filter;
  if (schools && !unique(schools)) return issue(`${path}.filter.schools`, "List each school once.");
  if (choice.destination !== "book") return;
  if (kind !== "subclass" || !choice.level || choice.mode || choice.spellGrant || choice.branch || known !== undefined) {
    return issue(`${path}.destination`, "Give a subclass book award a level and no ordinary spell grant.");
  }
  if (!schools || classes?.length !== 1 || classes[0] !== "Wizard") {
    return issue(`${path}.filter`, "Choose Wizard spells from a school.");
  }
  const maximum = Math.ceil(choice.level / 2);
  if (!levels || !unique(levels) || levels.some(rank => rank < 1 || rank > maximum)) {
    return issue(`${path}.filter.levels`, "List distinct leveled spell ranks available at this Wizard level.");
  }
  return ruleId(choice.key, `${path}.key`);
}

function checkChoices({ kind, choices = [] }: PcCatalogOptionInput): WriteIssue | undefined {
  if (!unique(choices.map(choice => choice.key))) return issue("choices", "Choice keys must be unique.");
  for (const [index, choice] of choices.entries()) {
    const path = `choices.${index}`;
    const awardIssue = checkAward(kind, choice, path);
    if (awardIssue) return awardIssue;
    if ("values" in choice && !unique(choice.values.map(value => value.value))) {
      return issue(`${path}.values`, "Choice values must be unique.");
    }
    if ("optionIds" in choice && (!unique(choice.optionIds) || !unique(choice.pendingKeys ?? [])
      || choice.count > choice.optionIds.length + (choice.pendingKeys?.length ?? 0))) {
      return issue(`${path}.optionIds`, "Supply enough distinct options for the choice count.");
    }
    if ("values" in choice && "count" in choice && choice.count > choice.values.length) {
      return issue(`${path}.count`, "The choice count exceeds the number of values.");
    }
    if ("values" in choice && "count" in choice) {
      const error = checkOffers(choice, path);
      if (error) return error;
    }
    if (choice.kind === "weightedAbility" && choice.distributions.some(weights => weights.length > choice.values.length)) {
      return issue(`${path}.distributions`, "A distribution needs one distinct ability for each weight.");
    }
  }
}

function validateOption<T extends PcCatalogOptionInput>(value: unknown, shape: Check, textless = false): WriteValidation<T> {
  const shapeIssue = shape(value, "");
  if (shapeIssue) return { ok: false, issues: [shapeIssue] };
  const input = value as T;
  // An imported option may have no text, only links: its unchanged authoring copy names an empty list.
  if (!input.description && !input.sections?.length && !(textless && input.sections)) {
    return { ok: false, issues: [issue("description", "Supply a description or a section.")] };
  }
  const sectionLength = [...input.sections ?? [], ...input.prerequisites ?? []]
    .reduce((length, section) => length + (section.title?.length ?? 0) + section.text.length, 0);
  if (sectionLength + (input.description?.length ?? 0) + (input.prerequisiteText?.length ?? 0) > PC_CATALOG_LIMITS.text) {
    return { ok: false, issues: [issue("description", `Use at most ${PC_CATALOG_LIMITS.text} characters across the description and sections.`)] };
  }
  const resourceKeys = input.metadata?.resources?.map(resource => resource.key) ?? [];
  const duplicate = resourceKeys.findIndex((key, index) => resourceKeys.indexOf(key) !== index);
  if (duplicate !== -1) return { ok: false, issues: [issue(`metadata.resources.${duplicate}.key`, "Resource keys must be unique.")] };
  const choiceIssue = checkChoices(input) ?? checkRules(input);
  return choiceIssue ? { ok: false, issues: [choiceIssue] } : { ok: true, value: input };
}

export function validatePcCatalogCreate(value: unknown): WriteValidation<PcCatalogCreateInput> {
  const result = validateOption<PcCatalogCreateInput>(value, createShape);
  if (!result.ok || typeof result.value.placement !== "object") return result;
  // Keep the checked placement, which lists each campaign once.
  const placement = validatePlacement(result.value.placement);
  return placement.ok ? { ok: true, value: { ...result.value, placement: placement.value } } : { ok: false, issues: [issue("placement", placement.error)] };
}
export const validatePcCatalogOption = (value: unknown): WriteValidation<PcCatalogOptionInput> => validateOption(value, optionShape, true);

export const validatePcCatalogReplace = (value: unknown): WriteValidation<PcCatalogReplaceInput> => validateOption(value, replaceShape, true);

export function validatePcCatalogDuplicate(value: unknown): WriteValidation<PcCatalogDuplicateInput> {
  const error = duplicateShape(value, "");
  return error ? { ok: false, issues: [error] } : { ok: true, value: value as PcCatalogDuplicateInput };
}

const resolveShape = object<OptionResolveRequest>({
  refs: list(object<OptionRef>({ name: text(PC_CATALOG_LIMITS.name), source: optional(text(PC_CATALOG_LIMITS.source)), kind: optional(oneOf(...PC_CATALOG_KINDS)) })),
});

/** At most OPTION_RESOLVE_LIMIT references, the limit of every list here. */
export function validateOptionResolve(value: unknown): WriteValidation<OptionResolveRequest> {
  const error = resolveShape(value, "");
  return error ? { ok: false, issues: [error] } : { ok: true, value: value as OptionResolveRequest };
}

export function validatePcCatalogVisibility(value: unknown): WriteValidation<PcCatalogVisibilityInput> {
  // Without a scope the flag applies where the request reads, so it must be a plain true or false.
  if (isRecord(value) && value.scope === undefined && typeof value.hidden === "boolean") return { ok: true, value: { hidden: value.hidden } };
  const change = validateVisibilityInput(value);
  return change.ok ? change : { ok: false, issues: [issue("", change.error)] };
}

export function validatePcCatalogCampaigns(value: unknown): WriteValidation<PcCatalogCampaigns> {
  const change = validateCampaignsInput(value);
  return change.ok ? change : { ok: false, issues: [issue("campaignIds", change.error)] };
}
