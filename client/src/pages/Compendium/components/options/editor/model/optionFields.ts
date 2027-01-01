import type {
  PcCatalogChoiceInput, PcCatalogEquipmentSuggestion, PcCatalogKind, PcCatalogProficiency, PcCatalogResource, PcCatalogSectionInput,
  PcCatalogSpellcasting, PcCatalogSuggestion, PcCatalogTextSuggestion,
} from "shared/DTO/pcCatalog/types.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { pcFixedIdentity, pcTrainingIdentity } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { findTermCode, sourceOptions, termOptions } from "../../../../api/query/libraryVocabulary.js";
import { PARENT_KINDS, PROGRESSION_KINDS } from "../../../pcSheet/features/OptionAuthoringForm.js";
import { ABILITY_NAMES, ABILITY_ORDER, SKILL_ORDER, skillName } from "../../../pcSheet/play/AbilitiesAndSkills.js";
import { fail, type FieldOption, type FieldParse, type FieldSpec, type TokenListSpec } from "../../../sheetEditor/fieldSpec.js";
import type { FiniteChoice } from "./choices.js";
import { newRowKey, type OptionDraft, type OptionModes, type RowList } from "./optionDraft.js";
import { capitalize } from "src/utils/text.js";

export type OptionField = FieldSpec<OptionDraft, OptionModes>;
export type OptionTokens = TokenListSpec<OptionDraft, OptionModes>;
type Parse = FieldParse<OptionDraft, OptionModes>;

// ---- Which rules a kind shows ----

export const SUPERIORITY_DICE = "superiority-dice";

const RULE_FIELDS = [
  "hitDie", "primaryAbilities", "savingThrows", "subclassEntryLevel", "startingProficiencies", "multiclassProficiencies", "proficiencies",
  "abilityIncreases", "sizes", "speeds", "senses", "equipmentSuggestions", "spellcasting", "spellSuggestions", "resources", "featureDice", "changes", "consumes", "uses",
] as const;
export type RuleField = typeof RULE_FIELDS[number];

const FEATURE_RULES: readonly RuleField[] = ["proficiencies", "abilityIncreases", "speeds", "senses", "spellSuggestions", "changes", "resources", "uses"];
const KIND_RULES: Record<PcCatalogKind, readonly RuleField[]> = {
  class: ["hitDie", "primaryAbilities", "savingThrows", "subclassEntryLevel", "startingProficiencies", "multiclassProficiencies", "equipmentSuggestions", "spellcasting", "resources"],
  subclass: ["proficiencies", "spellcasting", "spellSuggestions", "resources"],
  classFeature: [...FEATURE_RULES, "featureDice", "consumes"],
  subclassFeature: [...FEATURE_RULES, "featureDice", "consumes"],
  optionalFeature: [...FEATURE_RULES, "consumes"],
  feat: [...FEATURE_RULES, "spellcasting"],
  species: [...FEATURE_RULES, "sizes", "spellcasting"],
  lineage: [...FEATURE_RULES, "sizes"],
  background: ["proficiencies", "abilityIncreases", "equipmentSuggestions", "spellSuggestions", "resources"],
};

const holdsValue = (value: unknown): boolean =>
  value !== undefined && (typeof value !== "object" || value === null || Object.keys(value).length > 0);

/** Include stored rules outside their usual kinds, except the feature-only cost shortcut. */
export const ruleFields = (draft: OptionDraft): RuleField[] => RULE_FIELDS.filter(field =>
  KIND_RULES[draft.kind].includes(field) || (field !== "consumes" && holdsValue(draft[field])) || (field === "spellcasting" && draft.spellcastingAbility !== undefined));

// ---- Reaching one value inside the draft ----

/** One value inside the draft: pure, so a field's typed text can be applied after the field unmounts. */
export type Lens<T> = {
  /** Undefined once the value is gone (a removed entry). */
  get: (draft: OptionDraft, modes: OptionModes) => T | undefined;
  set: (value: T, draft: OptionDraft, modes: OptionModes) => Partial<OptionDraft>;
};

type Keyed = { choices: PcCatalogChoiceInput; resources: PcCatalogResource; uses: FeatureUse };
/** A choice, resource or use by its own key, wherever it is in the list. */
export const entryLens = <L extends keyof Keyed>(list: L, key: string): Lens<Keyed[L]> => ({
  get: draft => (draft[list] as Keyed[L][] | undefined)?.find(entry => entry.key === key),
  set: (value, draft) => ({ [list]: (draft[list] as Keyed[L][]).map(entry => entry.key === key ? value : entry) }),
});

type Rows = {
  sections: PcCatalogSectionInput; prerequisites: PcCatalogSectionInput; spellSuggestions: PcCatalogSuggestion;
  equipmentSuggestions: PcCatalogEquipmentSuggestion;
};
/** A text or suggestion row by the key the modes give it. */
export const rowLens = <L extends RowList>(list: L, key: string): Lens<Rows[L]> => ({
  get: (draft, modes) => (draft[list] as Rows[L][] | undefined)?.[modes[list].indexOf(key)],
  set: (value, draft, modes) => ({ [list]: (draft[list] as Rows[L][]).map((row, index) => index === modes[list].indexOf(key) ? value : row) }),
});

/**
 * A suggestion row as the shape it holds: a spell or item link, or equipment text. The caller reads the
 * row first; an edit keeps the row's shape, so the lens stays right for it.
 */
export const suggestionLens = <S extends PcCatalogSuggestion | PcCatalogTextSuggestion>(list: "spellSuggestions" | "equipmentSuggestions", key: string): Lens<S> =>
  rowLens(list, key) as unknown as Lens<S>;

export const addRow = <L extends RowList>(list: L, row: Rows[L], draft: OptionDraft, modes: OptionModes): { patch: Partial<OptionDraft>; modes: Partial<OptionModes>; key: string } => {
  const key = newRowKey();
  return { patch: { [list]: [...draft[list] ?? [], row] }, modes: { [list]: [...modes[list], key] }, key };
};

export const removeRow = (list: RowList, key: string, draft: OptionDraft, modes: OptionModes): { patch: Partial<OptionDraft>; modes: Partial<OptionModes> } => {
  const at = modes[list].indexOf(key);
  const rows = (draft[list] ?? []).filter((_, index) => index !== at);
  // Only `sections` is a required list; an emptied optional one is left out of the body.
  return {
    patch: { [list]: rows.length > 0 || list === "sections" ? rows : undefined },
    modes: { [list]: modes[list].filter(entry => entry !== key) },
  };
};

export const moveRow = (list: RowList, key: string, by: -1 | 1, draft: OptionDraft, modes: OptionModes): { patch: Partial<OptionDraft>; modes: Partial<OptionModes> } => {
  const at = modes[list].indexOf(key);
  const swap = <T,>(rows: readonly T[]): T[] => {
    const next = [...rows];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    return next;
  };
  return { patch: { [list]: swap<unknown>(draft[list] ?? []) }, modes: { [list]: swap(modes[list]) } };
};

/** The spellcasting block. A change also drops the older ability field, which the block replaces. */
export const spellcastingLens: Lens<PcCatalogSpellcasting> = {
  get: draft => draft.spellcasting,
  set: (value, draft) => ({
    spellcasting: value.ability === undefined && draft.spellcastingAbility !== undefined && draft.spellcasting?.ability === undefined
      ? { ...value, ability: draft.spellcastingAbility as PcAbility } : value,
    spellcastingAbility: undefined,
  }),
};

/** `value` with one field changed; undefined removes it. */
export const withField = <T extends object, K extends keyof T>(value: T, key: K, next: T[K] | undefined): T => {
  const copy = { ...value };
  if (next === undefined) delete copy[key];
  else copy[key] = next;
  return copy;
};

// ---- Field specs ----

type Extra = Pick<OptionField, "id" | "label"> & Partial<Pick<OptionField, "placeholder" | "suggestions" | "inputMode">>;

export function lensField<T>(lens: Lens<T>, extra: Extra, read: (value: T) => string, parse: (text: string, value: T) => T | { error: string }): OptionField {
  return {
    ...extra,
    read: (draft, modes) => {
      const value = lens.get(draft, modes);
      return value === undefined ? "" : read(value);
    },
    parse: (text, draft, modes): Parse => {
      const value = lens.get(draft, modes);
      if (value === undefined) return fail("This entry was removed.");
      const next = parse(text.trim(), value);
      return typeof next === "object" && next !== null && "error" in next ? fail(next.error as string) : { ok: true, patch: lens.set(next as T, draft, modes) };
    },
  };
}

const tooLong = (text: string, max: number) => text.length > max ? `Use at most ${max} characters.` : undefined;

/** A short text. An emptied optional one is removed; an emptied required one is refused. */
export function textField<T extends object>(lens: Lens<T>, key: keyof T, extra: Extra, { required = false, max = PC_CATALOG_LIMITS.name as number } = {}): OptionField {
  return lensField(lens, extra, value => (value[key] as string | undefined) ?? "", (text, value) => {
    const problem = tooLong(text, max) ?? (required && !text ? `Enter a ${extra.label.toLowerCase()}.` : undefined);
    return problem ? { error: problem } : withField(value, key, (text || undefined) as T[keyof T] | undefined);
  });
}

export const parseWhole = (text: string, min: number, max: number): number | { error: string } =>
  /^[+-]?\d+$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : { error: `Enter a whole number from ${min} to ${max}.` };

/** A whole number. An emptied optional one is removed. */
export function numberField<T extends object>(lens: Lens<T>, key: keyof T, extra: Extra, { min, max, required = false }: { min: number; max: number; required?: boolean }): OptionField {
  return lensField(lens, { inputMode: "numeric", ...extra }, value => String(value[key] ?? ""), (text, value) => {
    if (!text && !required) return withField(value, key, undefined);
    const parsed = parseWhole(text, min, max);
    return typeof parsed === "number" ? withField(value, key, parsed as T[keyof T]) : parsed;
  });
}

/** One of the draft's own optional numbers; clearing it patches it to undefined. */
const ownNumber = (key: "level" | "subclassEntryLevel"): Lens<{ [field: string]: number | undefined }> =>
  ({ get: draft => ({ [key]: draft[key] }), set: value => ({ [key]: value[key] }) });

export const NAME: OptionField = {
  id: "name", label: "Name", placeholder: "Name",
  read: draft => draft.name,
  parse: text => {
    const problem = tooLong(text.trim(), PC_CATALOG_LIMITS.name);
    return problem ? fail(problem) : { ok: true, patch: { name: text.trim() } };
  },
};
export const sourceField = (): OptionField => ({
  id: "source", label: "Source", placeholder: "homebrew", suggestions: sourceOptions(), listAllOnFocus: true,
  read: draft => draft.source,
  parse: text => {
    const problem = tooLong(text.trim(), PC_CATALOG_LIMITS.source);
    return problem ? fail(problem) : { ok: true, patch: { source: text.trim() || "homebrew" } };
  },
});
export const LEVEL = numberField(ownNumber("level"), "level", { id: "level", label: "Level", placeholder: "any" }, { min: 1, max: PC_CATALOG_LIMITS.level });
export const SUBCLASS_ENTRY_LEVEL = numberField(ownNumber("subclassEntryLevel"), "subclassEntryLevel", { id: "subclassEntryLevel", label: "Subclass level", placeholder: "none" }, { min: 1, max: PC_CATALOG_LIMITS.level });
export const HIT_DIE_COUNT = numberField<NonNullable<OptionDraft["hitDie"]>>(
  { get: draft => draft.hitDie, set: hitDie => ({ hitDie }) }, "count", { id: "hitDie.count", label: "Hit dice per level" }, { min: 1, max: 20, required: true });

export const SPEEDS = ["walk", "climb", "swim", "fly", "burrow"] as const;
export const SENSES = ["darkvision", "blindsight", "tremorsense", "truesight"] as const;
/** One distance of `speeds` or `senses`. Clearing the last one removes the map. */
export const distanceField = (map: "speeds" | "senses", mode: string): OptionField => numberField<Record<string, number>>(
  { get: draft => draft[map] ?? {}, set: value => ({ [map]: Object.keys(value).length > 0 ? value : undefined }) },
  mode, { id: `${map}.${mode}`, label: capitalize(mode), placeholder: "–" }, { min: 0, max: 999 });

// ---- Token lists ----

const signed = (value: number) => value < 0 ? `−${-value}` : `+${value}`;

type TokenOptions = Pick<OptionTokens, "id" | "label" | "noun"> & Partial<Pick<OptionTokens, "suggestions" | "check" | "normalize">> & { max?: number };

/** A list of objects shown as tokens. An entry whose token is unchanged stays exactly as stored. */
export function tokenField<T>({ max = PC_CATALOG_LIMITS.name, check, ...options }: TokenOptions, { read, write, format, parse }: {
  read: (draft: OptionDraft) => readonly T[];
  write: (entries: T[], draft: OptionDraft, origins: ReadonlyArray<number | undefined>) => Partial<OptionDraft>;
  format: (entry: T) => string;
  parse: (token: string, original: T | undefined, draft: OptionDraft) => T | undefined;
}): OptionTokens {
  return {
    ...options,
    read: draft => read(draft).map(format),
    check: (token, draft, index) => tooLong(token, max) ?? check?.(token, draft, index)
      ?? (index === undefined && read(draft).length >= PC_CATALOG_LIMITS.entries ? `At most ${PC_CATALOG_LIMITS.entries} entries.` : undefined),
    write: (tokens, draft, _modes, origins = [...tokens.keys()]) => {
      const stored = read(draft);
      const entries: T[] = [];
      for (const [index, token] of tokens.entries()) {
        const at = origins[index];
        const original = at === undefined ? undefined : stored[at];
        const entry = original !== undefined && format(original) === token ? original : parse(token, original, draft);
        if (entry === undefined) return fail(`This ${options.noun} has fixed rules. Remove it and add a new one to change what it grants.`);
        entries.push(entry);
      }
      return { ok: true, patch: write(entries, draft, origins) };
    },
  };
}

const orAbsent = <T,>(entries: T[]): T[] | undefined => entries.length > 0 ? entries : undefined;
const text = { format: (entry: string) => entry, parse: (token: string) => token };

/** A list of texts inside a lens value; an emptied list is removed unless it is `required`. */
export function textTokens<T extends object>(lens: Lens<T>, modes: OptionModes, key: keyof T, options: TokenOptions, required = false): OptionTokens {
  return tokenField(options, {
    ...text,
    read: draft => (lens.get(draft, modes)?.[key] as string[] | undefined) ?? [],
    write: (entries, draft) => {
      const value = lens.get(draft, modes);
      return value ? lens.set(withField(value, key, (required ? entries : orAbsent(entries)) as T[keyof T] | undefined), draft, modes) : {};
    },
  });
}

const familyOptions = () => termOptions("featureFamily");
/** A family is its vocabulary code; its label or another casing is stored as the code. */
export const familyTokenOptions = (): Pick<OptionTokens, "suggestions" | "normalize"> => ({
  suggestions: familyOptions().map(({ value, label }) => ({ value, label: label === value ? value : `${label} (${value})` })),
  normalize: token => findTermCode("featureFamily", token)
    ?? familyOptions().find(option => option.label.toLowerCase() === token.toLowerCase())?.value ?? token,
});
export const familyTokens = (): OptionTokens => tokenField({ id: "families", label: "Families", noun: "family", ...familyTokenOptions() }, {
  ...text, read: draft => draft.families ?? [], write: entries => ({ families: orAbsent(entries) }),
});
export const sizeTokens = (): OptionTokens => tokenField({
  id: "sizes", label: "Sizes", noun: "size",
  suggestions: termOptions("creatureSize").map(({ label }) => ({ value: label, label })),
}, { ...text, read: draft => draft.sizes ?? [], write: entries => ({ sizes: orAbsent(entries) }) });

export const ABILITY_OPTIONS: FieldOption[] = ABILITY_ORDER.map(value => ({ value, label: ABILITY_NAMES[value] }));
const SKILL_OPTIONS: FieldOption[] = SKILL_ORDER.map(value => ({ value: skillName(value), label: skillName(value) }));
/** "STR", "str", "Strength" → "str". */
const abilityKey = (text: string): PcAbility | undefined =>
  ABILITY_ORDER.find(key => key === text.trim().toLowerCase() || ABILITY_NAMES[key].toLowerCase() === text.trim().toLowerCase());
const skillKey = (text: string) => SKILL_ORDER.find(key => key === text.trim().toLowerCase());
export const skillTokenOptions: Pick<TokenOptions, "suggestions" | "check" | "normalize"> = {
  suggestions: SKILL_OPTIONS,
  check: token => skillKey(token) ? undefined : "Choose one of the 18 skills.",
  normalize: token => skillName(skillKey(token) ?? "arcana"),
};

const INCREASE = /^([a-z]+)\s*([+−-]?)\s*(\d{1,2})$/i;
const parseIncrease = (token: string) => {
  const match = INCREASE.exec(token.trim());
  const ability = match && abilityKey(match[1]);
  const amount = Number(match?.[3]) * (match?.[2] === "-" || match?.[2] === "−" ? -1 : 1);
  return ability && amount !== 0 && Math.abs(amount) <= 30 ? { ability, amount } : undefined;
};
const formatIncrease = ({ ability, amount }: { ability: string; amount: number }) => `${ability.toUpperCase()} ${signed(amount)}`;
export const ABILITY_INCREASES: OptionTokens = tokenField<NonNullable<OptionDraft["abilityIncreases"]>[number]>({
  id: "abilityIncreases", label: "Ability increases", noun: "ability increase",
  suggestions: ABILITY_ORDER.flatMap(ability => [1, 2].map(amount => ({ value: formatIncrease({ ability, amount }), label: formatIncrease({ ability, amount }) }))),
  check: token => parseIncrease(token) ? undefined : "Write an ability and an amount, such as STR +1.",
  normalize: token => formatIncrease(parseIncrease(token) ?? { ability: "str", amount: 1 }),
}, {
  read: draft => draft.abilityIncreases ?? [], write: entries => ({ abilityIncreases: orAbsent(entries) }),
  format: formatIncrease,
  parse: (token, original) => {
    const next = parseIncrease(token);
    if (!original) return next;
    if (next?.ability === original.ability) return { ...original, amount: next.amount };
    return original.grantId || original.branch || original.ceiling ? undefined : next;
  },
});

export type ProficiencyList = "startingProficiencies" | "multiclassProficiencies" | "proficiencies";
export const PROFICIENCY_KINDS: ReadonlyArray<{ kind: PcCatalogProficiency["kind"]; label: string; noun: string }> = [
  { kind: "armor", label: "Armor", noun: "armor proficiency" },
  { kind: "weapon", label: "Weapons", noun: "weapon proficiency" },
  { kind: "tool", label: "Tools", noun: "tool proficiency" },
  { kind: "skill", label: "Skills", noun: "skill proficiency" },
  { kind: "language", label: "Languages", noun: "language" },
  { kind: "save", label: "Saves", noun: "saving throw proficiency" },
];
const COMMON_PROFICIENCIES: Partial<Record<PcCatalogProficiency["kind"], string[]>> = {
  armor: ["Light Armor", "Medium Armor", "Heavy Armor", "Shields"],
  weapon: ["Simple Weapons", "Martial Weapons"],
};

/** The "instead of" choice asked about a fixed skill or tool (`substituteFor`), which its new name or removal takes along. */
const substituteOf = (draft: OptionDraft, { grantId, kind }: PcCatalogProficiency): FiniteChoice | undefined =>
  grantId && (kind === "skill" || kind === "tool")
    ? draft.choices.find((choice): choice is FiniteChoice => choice.kind === "proficiency" && choice.substituteFor === grantId)
    : undefined;

/** The choice for the fixed value's new name: its label says it, and it offers the old value where it offered the new one. */
function renamedSubstitute(choice: FiniteChoice, was: PcCatalogProficiency, now: PcCatalogProficiency): FiniteChoice {
  const [before, after] = [was, now].map(pcFixedIdentity);
  const values = before === after ? choice.values : choice.values.map(value =>
    pcTrainingIdentity(was.kind, value.value.slice(was.kind.length + 1)) === after ? { ...value, value: before, label: was.label } : value);
  return { ...choice, label: choice.label.replace(was.label, now.label), values };
}

/** One kind's entries of a proficiency list. The other kinds' entries keep their places. */
export function proficiencyTokens(list: ProficiencyList, kind: PcCatalogProficiency["kind"], prefix = ""): OptionTokens {
  const meta = PROFICIENCY_KINDS.find(entry => entry.kind === kind) ?? PROFICIENCY_KINDS[0];
  const own = (draft: OptionDraft) => (draft[list] ?? []).filter(entry => entry.kind === kind);
  return tokenField<PcCatalogProficiency>({
    id: `${list}.${kind}`, label: meta.label, noun: `${prefix}${meta.noun}`,
    suggestions: COMMON_PROFICIENCIES[kind]?.map(value => ({ value, label: value })),
    ...(kind === "skill" ? skillTokenOptions : {}),
    ...(kind === "save" ? {
      suggestions: ABILITY_ORDER.map(ability => ({ value: ABILITY_NAMES[ability], label: ABILITY_NAMES[ability] })),
      check: token => abilityKey(token) ? undefined : "Choose one of the six abilities.",
      normalize: token => ABILITY_NAMES[abilityKey(token) ?? "str"],
    } : {}),
  }, {
    read: own,
    write: (entries, draft, origins) => {
      // A renamed entry takes its old place; a removed one leaves; an added one goes last.
      let index = 0;
      const queue = [...entries];
      const kept = (draft[list] ?? []).flatMap(entry => {
        if (entry.kind !== kind) return [entry];
        if (!origins.includes(index++)) return [];
        const next = queue.shift();
        return next ? [next] : [];
      });
      const now = new Map(entries.flatMap(entry => entry.grantId ? [[entry.grantId, entry] as const] : []));
      const choices = own(draft).reduce((choices, was) => {
        const asked = substituteOf(draft, was);
        const next = was.grantId ? now.get(was.grantId) : undefined;
        if (!asked || next === was) return choices;
        return choices.flatMap(choice => choice !== asked ? [choice] : next ? [renamedSubstitute(asked, was, next)] : []);
      }, draft.choices);
      return { [list]: orAbsent([...kept, ...queue]), ...(choices !== draft.choices ? { choices } : {}) };
    },
    format: entry => entry.label,
    parse: (label, original, draft) => {
      const value = (kind === "save" ? abilityKey(label) : undefined) ?? label.toLowerCase();
      // Imported labels can differ from their stored value (e.g. "Light Armor" for "light").
      if (original && (original.value.toLowerCase() === value || original.label.toLowerCase() === label.toLowerCase())) {
        return { ...original, label };
      }
      // A granted value's other rules stay with it. One asked about "instead of" can take another name.
      if (original && !original.rank && substituteOf(draft, original)) return { ...original, value, label };
      return original?.grantId || original?.branch || original?.rank ? undefined : { kind, value, label };
    },
  });
}

/** A key for a new entry, from its label: "Rune Power" → "rune-power", then "rune-power-2". */
export const newEntryKey = (label: string, taken: ReadonlyArray<{ key: string }>, fallback: string): string => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 100).replace(/^-|-$/g, "") || fallback;
  let key = base;
  for (let index = 2; taken.some(entry => entry.key === key); index += 1) key = `${base}-${index}`;
  return key;
};

/** A stable key per link: its relation and target, numbered when the same link repeats (a feature gained at several levels). */
export const referenceKeys = (references: OptionDraft["references"]): string[] => {
  const seen = new Map<string, number>();
  return references.map(({ relation, optionId }) => {
    const key = `${relation}:${optionId}`;
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return `${key}#${occurrence}`;
  });
};
export const referenceLens = (key: string): Lens<OptionDraft["references"][number]> => ({
  get: draft => draft.references[referenceKeys(draft.references).indexOf(key)],
  set: (value, draft) => {
    const at = referenceKeys(draft.references).indexOf(key);
    return { references: draft.references.map((reference, index) => index === at ? value : reference) };
  },
});

/**
 * Another kind. A parent of a kind the new one cannot belong to is dropped, as are features by level
 * when the feature kind changes: the server would refuse both. A stored parent this view cannot show
 * (no `parentKind`) stays while the new kind takes a parent.
 */
export function kindPatch(kind: PcCatalogKind, draft: OptionDraft, parentKind: PcCatalogKind | undefined): Partial<OptionDraft> {
  const parents = PARENT_KINDS[kind];
  return {
    kind,
    ...(!parents || (parentKind && !parents.includes(parentKind)) ? { parentId: undefined } : {}),
    ...(PROGRESSION_KINDS[kind] === PROGRESSION_KINDS[draft.kind] ? {} : { references: draft.references.filter(({ relation }) => relation !== "progression") }),
  };
}
