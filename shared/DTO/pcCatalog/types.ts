export const PC_CATALOG_KINDS = [
  "class", "subclass", "classFeature", "subclassFeature", "species", "lineage", "background", "feat", "optionalFeature",
] as const;

export type PcCatalogKind = typeof PC_CATALOG_KINDS[number];
export type PcCatalogEdition = "2014" | "2024";
export type PcCatalogOrigin = "imported" | "homebrew";

export interface PcCatalogOptionIdentity {
  id: number;
  kind: PcCatalogKind;
  name: string;
  source: string;
  origin: PcCatalogOrigin;
  edition?: PcCatalogEdition;
  level?: number;
  families?: string[];
}

export interface PcCatalogOptionSummary extends PcCatalogOptionIdentity {
  parent?: PcCatalogOptionIdentity;
  /** Included for GM administration. */
  placement?: { campaignId: number | null; hidden: boolean };
}

export interface PcCatalogSection {
  title?: string;
  text: string;
}

export type PcCatalogRelationKind = "parent" | "progression" | "feature" | "variant" | "grant" | "mention";

export interface PcCatalogReference {
  relation: PcCatalogRelationKind;
  option: PcCatalogOptionIdentity;
  level?: number;
  grantsSubclass?: boolean;
}

export interface PcCatalogValue {
  value: string;
  label: string;
}

interface PcCatalogChoiceBase {
  key: string;
  label: string;
  level?: number;
}

export interface PcCatalogSpellFilter {
  levels?: number[];
  classes?: string[];
  sources?: string[];
  damageTypes?: string[];
  known?: boolean;
}

export type PcCatalogChoice =
  | (PcCatalogChoiceBase & {
      kind: "ability" | "skill" | "proficiency";
      values: PcCatalogValue[];
      count: number;
      amount?: number;
      context?: "starting" | "multiclass" | "spellcasting";
    })
  | (PcCatalogChoiceBase & {
      kind: "weightedAbility";
      values: PcCatalogValue[];
      /** Choose a distribution and apply its ordered weights to different allowed abilities. */
      distributions: number[][];
    })
  | (PcCatalogChoiceBase & { kind: "lineage" | "variant" | "catalog"; count: number; options: PcCatalogOptionIdentity[] })
  | (PcCatalogChoiceBase & {
      kind: "feat" | "optionalFeature";
      count: number;
      filter: { families: string[]; sources?: string[] };
    })
  | (PcCatalogChoiceBase & { kind: "spell"; count: number; filter: PcCatalogSpellFilter })
  | (PcCatalogChoiceBase & { kind: "manual"; text: string });

export type PcCatalogSelection =
  | { choiceKey: string; kind: "value"; picks: PcCatalogValue[] }
  | { choiceKey: string; kind: "weightedAbility"; picks: Array<PcCatalogValue & { weight: number }> }
  | { choiceKey: string; kind: "catalog"; picks: Array<{ optionId: number; label: string }> }
  | { choiceKey: string; kind: "spell"; picks: Array<{ spellId: number; label: string }> }
  | { choiceKey: string; kind: "manual"; text: string };

export interface PcCatalogProficiency {
  kind: "skill" | "tool" | "language" | "weapon" | "armor" | "save";
  value: string;
  label: string;
  source?: string;
}

export interface PcCatalogSuggestion {
  name: string;
  source: string;
  label?: string;
  level?: number;
  quantity?: number;
  group?: string;
  mode?: "innate" | "known" | "prepared" | "expanded";
}

export interface PcCatalogMetadata {
  hitDie?: { count: number; faces: number };
  savingThrows?: string[];
  startingProficiencies?: PcCatalogProficiency[];
  multiclassProficiencies?: PcCatalogProficiency[];
  proficiencies?: PcCatalogProficiency[];
  abilityIncreases?: Array<{ ability: string; amount: number }>;
  subclassEntryLevel?: number;
  sizes?: string[];
  speeds?: Record<string, number>;
  senses?: Record<string, number>;
  spellSuggestions?: PcCatalogSuggestion[];
  equipmentSuggestions?: PcCatalogSuggestion[];
  spellcastingAbility?: string;
}

export interface PcCatalogOptionDetail extends PcCatalogOptionSummary {
  page?: number;
  sections: PcCatalogSection[];
  prerequisiteText?: string;
  metadata: PcCatalogMetadata;
  choices: PcCatalogChoice[];
  references: PcCatalogReference[];
  /**
   * GM-only, homebrew-only authoring copy. Send it unchanged as the `PUT /:id` body to keep every
   * guard, prerequisite branch, link and choice target. Player responses never include it.
   */
  authoring?: PcCatalogOptionAuthoring;
}

export type PcCatalogSnapshot = Pick<PcCatalogOptionDetail,
  "kind" | "name" | "source" | "edition" | "level" | "families" | "parent" | "sections"
  | "prerequisiteText" | "metadata" | "choices" | "references"
> & { selections: PcCatalogSelection[] };

export interface PcCatalogAssignmentQuery {
  campaignId: number;
  optionId: number;
}

export interface PcCatalogQuery {
  campaignId?: number;
  q?: string;
  kind?: PcCatalogKind;
  source?: string;
  edition?: PcCatalogEdition;
  family?: string;
  parentId?: number;
  level?: number;
  limit?: number;
  offset?: number;
}

export interface PcCatalogPage {
  rows: PcCatalogOptionSummary[];
  total: number;
  offset: number;
  limit: number;
}

type LinkedChoice = Extract<PcCatalogChoice, { options: PcCatalogOptionIdentity[] }>;

export type PcCatalogChoiceInput =
  | Exclude<PcCatalogChoice, LinkedChoice>
  | (Omit<LinkedChoice, "options"> & { optionIds: number[] });

export interface PcCatalogSectionInput extends PcCatalogSection {
  /** Hide this text when a linked option is outside the reader's visibility. */
  requiresOptionIds?: number[];
}

export interface PcCatalogReferenceInput {
  relation: Exclude<PcCatalogRelationKind, "parent">;
  optionId: number;
  level?: number;
  grantsSubclass?: boolean;
}

export interface PcCatalogOptionInput {
  kind: PcCatalogKind;
  name: string;
  /** Supply a description, at least one section, or both. */
  description?: string;
  sections?: PcCatalogSectionInput[];
  source?: string;
  edition?: PcCatalogEdition;
  level?: number;
  families?: string[];
  prerequisiteText?: string;
  prerequisites?: PcCatalogSectionInput[];
  metadata?: PcCatalogMetadata;
  choices?: PcCatalogChoiceInput[];
  parentId?: number;
  references?: PcCatalogReferenceInput[];
}

/**
 * The stored option in its write shape. The description is the first entry of `sections`, and each
 * prerequisite branch keeps its own guards. `references` lists every non-parent link in stored
 * order, including the mentions created for guards and choices, so a replacement keeps link order.
 */
export type PcCatalogOptionAuthoring = Omit<PcCatalogOptionInput, "description" | "prerequisiteText">
  & Required<Pick<PcCatalogOptionInput, "sections" | "source" | "metadata" | "choices" | "references">>;

export interface PcCatalogCreateInput extends PcCatalogOptionInput {
  /** Defaults to the current campaign if supplied, otherwise global. */
  placement?: "global" | "campaign";
}

export interface PcCatalogVisibilityInput {
  hidden: boolean;
}
