import type { PcCatalogChoiceInput, PcCatalogKind, PcCatalogReferenceInput, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { ABILITY_NAMES, ABILITY_ORDER, SKILL_ORDER, skillName } from "../../../pcSheet/play/AbilitiesAndSkills.js";
import { newEntryKey } from "./optionFields.js";

type ChoiceOf<K extends PcCatalogChoiceInput["kind"]> = Extract<PcCatalogChoiceInput, { kind: K }>;
/** Abilities, skills or other proficiencies to pick from. */
export type FiniteChoice = ChoiceOf<"ability" | "skill" | "proficiency" | "expertise">;
export type WeightedChoice = ChoiceOf<"weightedAbility">;
export type LinkedChoice = Extract<PcCatalogChoiceInput, { optionIds: number[] }>;
export type FamilyChoice = ChoiceOf<"feat" | "optionalFeature">;
export type SpellChoice = ChoiceOf<"spell">;

export const CHOICE_KIND_LABELS: Record<PcCatalogChoiceInput["kind"], string> = {
  ability: "Ability", skill: "Skill", expertise: "Expertise", proficiency: "Proficiency", weightedAbility: "Ability scores (split)", lineage: "Lineage",
  variant: "Variant", catalog: "Listed options", feat: "Feat", optionalFeature: "Optional feature", spell: "Spell", manual: "Free text",
};

/** What a linked choice may list. */
export const LINKED_KINDS: Partial<Record<PcCatalogChoiceInput["kind"], readonly PcCatalogKind[]>> = { lineage: ["lineage"] };

const offeredIds = (choices: readonly PcCatalogChoiceInput[]): Set<number> =>
  new Set(choices.flatMap(choice => "optionIds" in choice ? choice.optionIds : []));

/**
 * The links without the `feature` and `grant` links of options a choice stopped offering. An imported
 * choice's targets are also such links, and one left behind would give the option to everyone.
 * An option another choice still offers keeps its link, and so does one the stored option did not
 * offer in a choice.
 */
export function withoutDroppedOffers(
  references: readonly PcCatalogReferenceInput[], before: readonly PcCatalogChoiceInput[], after: readonly PcCatalogChoiceInput[],
  stored: readonly PcCatalogChoiceInput[],
): PcCatalogReferenceInput[] {
  const kept = offeredIds(after);
  const storedIds = offeredIds(stored);
  // Only an option the stored choices offered has a link made for the choice. One this draft added
  // to a choice may be an always-given feature, and its link stays.
  const dropped = new Set([...offeredIds(before)].filter(id => !kept.has(id) && storedIds.has(id)));
  return references.filter(({ relation, optionId }) => !((relation === "feature" || relation === "grant") && dropped.has(optionId)));
}

const abilities = (): PcCatalogValue[] => ABILITY_ORDER.map(value => ({ value, label: ABILITY_NAMES[value] }));
export const allSkills = (): PcCatalogValue[] => SKILL_ORDER.map(value => ({ value, label: skillName(value) }));

type Start<C> = C extends PcCatalogChoiceInput ? Omit<C, "key"> : never;
/**
 * The choices that can be added, each with a usable start. Training is sorted into armor, weapons,
 * languages or tools by the words in the choice's key and label, so each has its own entry.
 */
export const NEW_CHOICES: ReadonlyArray<{ value: string; label: string; start: () => Start<PcCatalogChoiceInput> }> = [
  { value: "skill", label: "Skills", start: () => ({ kind: "skill", label: "Skills", count: 2, values: allSkills() }) },
  { value: "expertise", label: "Expertise in skills", start: () => ({ kind: "expertise", label: "Expertise", count: 2, values: allSkills() }) },
  { value: "tool", label: "Tools", start: () => ({ kind: "proficiency", label: "Tools", count: 1, values: [] }) },
  { value: "language", label: "Languages", start: () => ({ kind: "proficiency", label: "Languages", count: 1, values: [] }) },
  { value: "weapon", label: "Weapons", start: () => ({ kind: "proficiency", label: "Weapons", count: 1, values: [] }) },
  { value: "mastery", label: "Weapon mastery", start: () => ({ kind: "proficiency", mastery: true, label: "Weapon mastery", count: 1, values: [] }) },
  { value: "armor", label: "Armor", start: () => ({ kind: "proficiency", label: "Armor", count: 1, values: [] }) },
  { value: "ability", label: "Ability increase", start: () => ({ kind: "ability", label: "Ability increase", count: 1, amount: 1, values: abilities() }) },
  { value: "weightedAbility", label: "Ability scores, split (+2/+1 or +1/+1/+1)", start: () => ({ kind: "weightedAbility", label: "Ability scores", values: abilities(), distributions: [[2, 1], [1, 1, 1]] }) },
  { value: "castingAbility", label: "Spellcasting ability", start: () => ({ kind: "ability", label: "Spellcasting ability", count: 1, context: "spellcasting", values: abilities().slice(3) }) },
  { value: "spell", label: "Spells", start: () => ({ kind: "spell", label: "Spells", count: 1, filter: {} }) },
  { value: "feat", label: "Feats by family", start: () => ({ kind: "feat", label: "Feat", count: 1, filter: { families: [] } }) },
  { value: "optionalFeature", label: "Optional features by family", start: () => ({ kind: "optionalFeature", label: "Optional feature", count: 1, filter: { families: [] } }) },
  { value: "lineage", label: "Lineages", start: () => ({ kind: "lineage", label: "Lineage", count: 1, optionIds: [] }) },
  { value: "variant", label: "Variants", start: () => ({ kind: "variant", label: "Variant", count: 1, optionIds: [] }) },
  { value: "catalog", label: "Listed options", start: () => ({ kind: "catalog", label: "Option", count: 1, optionIds: [] }) },
  { value: "manual", label: "Free text", start: () => ({ kind: "manual", label: "Choice", text: "" }) },
];

/** A new choice with its own key. The key never changes: characters store their answer under it. */
export function newChoice(value: string, stored: readonly PcCatalogChoiceInput[]): PcCatalogChoiceInput | undefined {
  const start = NEW_CHOICES.find(entry => entry.value === value)?.start();
  return start && { ...start, key: newEntryKey(start.label, stored, "choice") } as PcCatalogChoiceInput;
}

/** "2/1, 1/1/1" as weight splits, or undefined. */
export function parseDistributions(text: string): number[][] | undefined {
  const splits = text.split(/[,;]|\bor\b/).map(part => part.trim()).filter(Boolean)
    .map(part => part.split("/").map(weight => /^\+?\d{1,2}$/.test(weight.trim()) ? Number(weight) : 0));
  return splits.length > 0 && splits.every(split => split.every(weight => weight >= 1 && weight <= 30)) ? splits : undefined;
}
export const formatDistributions = (distributions: readonly number[][]): string => distributions.map(split => split.join("/")).join(", ");
