import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { checkPcCatalogResource, checkPcSpellcasting } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { validateCampaignsInput, validatePlacement, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import type { OptionRef, OptionResolveRequest } from "shared/domain/dnd5e/references.js";
import type { WriteIssue, WriteValidation } from "shared/domain/writeValidation.js";
import {
  PC_CATALOG_KINDS, type PcCatalogCampaigns, type PcCatalogChoiceInput, type PcCatalogCreateInput, type PcCatalogDuplicateInput, type PcCatalogMetadata,
  type PcCatalogOptionInput, type PcCatalogProficiency, type PcCatalogReferenceInput,
  type PcCatalogSectionInput, type PcCatalogSpellFilter, type PcCatalogSuggestion, type PcCatalogTextSuggestion, type PcCatalogVisibilityInput,
} from "./types.js";

export const PC_CATALOG_LIMITS = {
  id: 2_147_483_647, name: 255, source: 32, text: 16_000, level: 20, entries: 100,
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

const list = (check: Check, min = 0): Check => (value, path) => {
  if (!Array.isArray(value) || value.length < min || value.length > PC_CATALOG_LIMITS.entries) {
    return issue(path, `Expected ${min} to ${PC_CATALOG_LIMITS.entries} entries.`);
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
const skill = oneOf(...Object.keys(PC_SKILL_ABILITIES));
const flag = oneOf(true, false);
const count = integer(1, PC_CATALOG_LIMITS.entries);
const distance = integer(0, 999);

const proficiency = object<PcCatalogProficiency>({
  kind: oneOf("skill", "tool", "language", "weapon", "armor", "save"),
  value: label, label, source: optional(source),
});
const suggestion = object<PcCatalogSuggestion>({
  name: label, source, label: optional(label), level: optional(integer(0, 20)), quantity: optional(integer(1, 999)),
  group: optional(label), mode: optional(oneOf("innate", "known", "prepared", "expanded")),
});
const textSuggestion = object<PcCatalogTextSuggestion>({
  kind: oneOf("text"), label, quantity: optional(integer(1, 999)), group: optional(label),
});
/** An item by name and source, or text that names none (`kind: "text"`). */
const equipmentSuggestion: Check = (value, path) => isRecord(value) && Object.hasOwn(value, "kind")
  ? textSuggestion(value, path) : suggestion(value, path);
const metadata = object<PcCatalogMetadata>({
  hitDie: optional(object({ count: integer(1, 20), faces: oneOf(...PC_HIT_DICE) })),
  savingThrows: optional(list(ability)),
  startingProficiencies: optional(list(proficiency)),
  multiclassProficiencies: optional(list(proficiency)),
  proficiencies: optional(list(proficiency)),
  abilityIncreases: optional(list(object({ ability, amount: integer(-30, 30) }))),
  subclassEntryLevel: optional(level),
  sizes: optional(list(label)),
  speeds: optional(object({ walk: optional(distance), climb: optional(distance), swim: optional(distance),
    fly: optional(distance), burrow: optional(distance) })),
  senses: optional(object({ darkvision: optional(distance), blindsight: optional(distance),
    tremorsense: optional(distance), truesight: optional(distance) })),
  spellSuggestions: optional(list(suggestion)),
  equipmentSuggestions: optional(list(equipmentSuggestion)),
  spellcastingAbility: optional(ability),
  spellcasting: optional(checkPcSpellcasting),
  resources: optional(list(checkPcCatalogResource)),
  primaryAbilities: optional(list(ability)),
});

const choiceBase = { key: label, label, level: optional(level) };
const finite = (kind: "ability" | "skill" | "proficiency" | "expertise", value: Check) =>
  object({ ...choiceBase, kind: oneOf(kind), count, values: list(object({ value, label, item: optional(object({ name: label, source: optional(source) })) }), 1),
    amount: optional(integer(1, 30)), context: optional(oneOf("starting", "multiclass", "spellcasting")) });
const linked = (kind: "lineage" | "variant" | "catalog") =>
  object({ ...choiceBase, kind: oneOf(kind), count, optionIds: list(optionId), pendingKeys: optional(list(pendingKey, 1)) });
const group = (kind: "feat" | "optionalFeature") => object({
  ...choiceBase, kind: oneOf(kind), count, filter: object({ families: list(label), sources: optional(list(source, 1)) }),
});
const choiceShapes: Record<PcCatalogChoiceInput["kind"], Check> = {
  ability: finite("ability", ability),
  skill: finite("skill", skill),
  expertise: finite("expertise", skill),
  proficiency: finite("proficiency", label),
  weightedAbility: object({
    ...choiceBase, kind: oneOf("weightedAbility"), values: list(object({ value: ability, label }), 1),
    distributions: list(list(integer(1, 30), 1), 1),
  }),
  lineage: linked("lineage"),
  variant: linked("variant"),
  catalog: linked("catalog"),
  feat: group("feat"),
  optionalFeature: group("optionalFeature"),
  spell: object({
    ...choiceBase, kind: oneOf("spell"), count, filter: object<PcCatalogSpellFilter>({
      levels: optional(list(integer(0, 9), 1)), classes: optional(list(label, 1)), sources: optional(list(source, 1)),
      damageTypes: optional(list(label, 1)), known: optional(flag),
    }),
  }),
  manual: object({ ...choiceBase, kind: oneOf("manual"), text: paragraph }),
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
const createShape = object<PcCatalogCreateInput>({ ...optionFields, placement: optional((value, path) => {
  if (typeof value !== "object") return oneOf("global", "campaign")(value, path);
  const placement = validatePlacement(value);
  return placement.ok ? undefined : issue(path, placement.error);
}) });
const duplicateShape = object<PcCatalogDuplicateInput>({ name: optional(label), source: optional(source) });

function unique(values: readonly (string | number)[]): boolean {
  return new Set(values).size === values.length;
}

function checkChoices(choices: PcCatalogChoiceInput[]): WriteIssue | undefined {
  if (!unique(choices.map(choice => choice.key))) return issue("choices", "Choice keys must be unique.");
  for (const [index, choice] of choices.entries()) {
    const path = `choices.${index}`;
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
  const choiceIssue = checkChoices(input.choices ?? []);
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
