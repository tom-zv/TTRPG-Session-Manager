import type {
  PcCatalogChoiceInput, PcCatalogEquipmentSuggestion, PcCatalogFeatureValue, PcCatalogKind, PcCatalogMetadata, PcCatalogOptionInput, PcCatalogSectionInput,
} from "shared/DTO/pcCatalog/types.js";

/** Every metadata field the editor knows. They sit beside the option's own fields in the draft. */
const METADATA_KEYS = [
  "paladin",
  "hitDie", "savingThrows", "startingProficiencies", "multiclassProficiencies", "proficiencies", "abilityIncreases",
  "subclassEntryLevel", "sizes", "speeds", "speedBranches", "senses", "spellSuggestions", "spellLists", "equipmentSuggestions", "spellcastingAbility",
  "spellcasting", "spellChanges", "repeatable", "resources", "tableColumns", "poolRules", "primaryAbilities", "groups", "replacesParentGrants", "replacesClassFeatures", "defenses", "senseEffects",
  "walkingSpeeds", "speedRestrictions", "speedBonus", "saveSwaps", "weaponRules", "unarmedRules", "unarmedBranches", "unarmoredMovementByLevel", "jackOfAllTrades", "toolExpertise", "attunementLimit", "arcaneRecovery",
  "consumes", "spellGroups", "hitPointBonus", "armorFormulas", "changes", "mediumArmorDexterity", "sizeByLevel", "featureDice", "featureValues", "uses", "attacksByLevel", "featSpellSlot", "spellUse", "itemPick", "pactWeaponAttacks", "slotConversion", "useRestores", "pactRecovery", "owes", "grantedPackages",
  "multiclassRequirements", "requiredSpecies", "wizardRule", "warcraftRule", "spellRecall", "psionicSorcery", "monkRule", "fighterUse",
] as const satisfies readonly (keyof PcCatalogMetadata)[];
// Fails to compile when the contract gains a metadata field this editor does not carry.
type MissingMetadataKey = Exclude<keyof PcCatalogMetadata, typeof METADATA_KEYS[number]>;
const allKeysListed: [MissingMetadataKey] extends [never] ? true : never = true;
void allKeysListed;

/**
 * The option being edited, flat: the write body with its metadata fields at the top level. A value
 * stays in the contract's own shape (text that is not valid yet lives in its field, not here), so an
 * untouched draft writes back exactly what was stored. Absent stays absent and empty stays empty.
 */
export interface OptionDraft extends Omit<PcCatalogOptionInput, "description" | "prerequisiteText" | "metadata" | "sections" | "choices" | "references">,
  PcCatalogMetadata {
  source: string;
  sections: PcCatalogSectionInput[];
  choices: PcCatalogChoiceInput[];
  references: NonNullable<PcCatalogOptionInput["references"]>;
  /** Stored metadata the editor has no field for; it goes back unchanged. */
  extraMetadata: Record<string, unknown>;
}

/** Lists whose entries have no key of their own. */
export const ROW_LISTS = ["sections", "prerequisites", "spellSuggestions", "equipmentSuggestions"] as const;
export type RowList = typeof ROW_LISTS[number];
/** A stable identity per row of those lists, beside the draft: a field and its typed text follow their row when rows move. */
export type OptionModes = Record<RowList, string[]>;

let nextRow = 0;
export const newRowKey = (): string => `row-${nextRow += 1}`;

/** The modes a draft starts with: one key per stored row. */
export const optionModes = (draft: OptionDraft): OptionModes => {
  const keys = (list: RowList) => (draft[list] ?? []).map(newRowKey);
  return {
    sections: keys("sections"), prerequisites: keys("prerequisites"),
    spellSuggestions: keys("spellSuggestions"), equipmentSuggestions: keys("equipmentSuggestions"),
  };
};

const isKnownMetadata = (key: string) => METADATA_KEYS.some(known => known === key);

/** The draft of a stored option's `authoring` copy (or of any write body without a `description`). */
export function inputToDraft({ metadata = {}, sections = [], choices = [], references = [], source = "homebrew", ...input }: Omit<PcCatalogOptionInput, "description" | "prerequisiteText">): OptionDraft {
  const entries = Object.entries(metadata);
  return structuredClone({
    ...input,
    ...Object.fromEntries(entries.filter(([key]) => isKnownMetadata(key))),
    source, sections, choices, references,
    extraMetadata: Object.fromEntries(entries.filter(([key]) => !isKnownMetadata(key))),
  });
}

export const blankOptionDraft = (kind: PcCatalogKind = "feat"): OptionDraft =>
  ({ kind, name: "", source: "homebrew", sections: [{ text: "" }], choices: [], references: [], extraMetadata: {} });

/**
 * Whether a row goes into the write body. A blank row was added and never filled. A title without
 * text is kept, so the missing text is reported and not lost.
 */
export const isFilledRow = (row: PcCatalogSectionInput | PcCatalogEquipmentSuggestion): boolean =>
  "name" in row ? row.name.trim() !== ""
  : "kind" in row ? row.label.trim() !== ""
  : row.text.trim() !== "" || (row.title ?? "").trim() !== "";

const filled = <Row extends PcCatalogSectionInput | PcCatalogEquipmentSuggestion>(rows: Row[]): Row[] => rows.filter(isFilledRow);

/** Whether a number of the feature's card goes into the write body. A DC or an attack bonus needs an ability. */
export const isFilledValue = (value: PcCatalogFeatureValue): boolean => !("abilities" in value) || value.abilities.length > 0;

/** The write body. Blank rows and absent fields stay out of it, and so do the armor rule and the alternative of a speed that was cleared. */
export function draftToInput({ extraMetadata, ...draft }: OptionDraft): PcCatalogOptionInput {
  const { sections, prerequisites, spellSuggestions, equipmentSuggestions, speeds, speedRestrictions, speedBranches, featureValues } = draft;
  const branched = Object.entries(speedBranches ?? {}).filter(([mode]) => speeds?.[mode] !== undefined);
  const restricted = speedRestrictions?.filter(({ mode }) => speeds?.[mode] !== undefined);
  const fields = {
    ...draft,
    sections: filled(sections),
    prerequisites: prerequisites?.some(isFilledRow) ? filled(prerequisites) : undefined,
    spellSuggestions: spellSuggestions && filled(spellSuggestions),
    equipmentSuggestions: equipmentSuggestions && filled(equipmentSuggestions),
    featureValues: featureValues?.some(isFilledValue) ? featureValues.filter(isFilledValue) : undefined,
    speedRestrictions: restricted?.length ? restricted : undefined,
    speedBranches: branched.length ? Object.fromEntries(branched) : undefined,
  };
  const metadata: Record<string, unknown> = { ...extraMetadata };
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) (isKnownMetadata(key) ? metadata : input)[key] = value;
  }
  return { ...input, metadata } as unknown as PcCatalogOptionInput;
}

/** The same body without the metadata this client does not know, for the shared validator. */
export const knownInput = (draft: OptionDraft): PcCatalogOptionInput => draftToInput({ ...draft, extraMetadata: {} });
