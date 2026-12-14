import type { PcCatalogChoice, PcCatalogProficiency, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SKILL_ABILITIES } from "./pcSheet.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

// ─── Training identities ──────────────────────────────────────────────────────
// One rule for what a finite training value is (design §2): its destination (skill, tool, weapon, armor,
// language or save) and a stable key, whether the catalog stores it as a typed answer (`tool:smith-s-tools`)
// or as a fixed proficiency's unprefixed value ("smith's tools"). The converter writes these IDs and
// acquisition, removal and substitution compare them, never labels alone.

export type PcTrainingCategory = PcCatalogProficiency["kind"];
export type PcTrainingList = keyof PcBuild["training"];

const CATEGORIES: readonly PcTrainingCategory[] = ["skill", "tool", "language", "weapon", "armor", "save"];
/** The build list a non-skill, non-save training destination writes to. */
export const PC_TRAINING_LISTS = { tool: "tools", weapon: "weapons", armor: "armor", language: "languages" } as const satisfies Record<string, PcTrainingList>;

export const isPcTrainingCategory = (value: unknown): value is PcTrainingCategory => CATEGORIES.includes(value as PcTrainingCategory);

/** A name as a key: lower case, every run of other characters one hyphen ("Smith's Tools" → "smith-s-tools"). */
export const pcTrainingKey = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export const pcSkillOf = (value: string | undefined): PcSkill | undefined => {
  const name = value?.trim().toLowerCase().replace(/[-_]+/g, " ");
  return (Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).find(skill => skill === name);
};
const ABILITY_NAMES: Readonly<Record<string, PcAbility>> = {
  strength: "str", dexterity: "dex", constitution: "con", intelligence: "int", wisdom: "wis", charisma: "cha",
};
/** A saving throw by its exact code (`wis`) or ability name (`Wisdom`), never a word that merely starts like one ("wish"). */
export const pcSaveOf = (value: string | undefined): PcAbility | undefined => {
  const name = value?.trim().toLowerCase() ?? "";
  return ABILITY_KEYS.find(key => key === name) ?? ABILITY_NAMES[name];
};

/** The stable `category:key` of a value in a category: skills keep their names, saves their ability keys. */
export function pcTrainingIdentity(category: PcTrainingCategory, value: string): string {
  if (category === "skill") return `skill:${pcSkillOf(value) ?? pcTrainingKey(value)}`;
  if (category === "save") return `save:${pcSaveOf(value) ?? pcTrainingKey(value)}`;
  return `${category}:${pcTrainingKey(value)}`;
}

/** A typed answer's destination and key, or undefined for a legacy (untyped) value. */
export function pcTypedTraining(value: Pick<PcCatalogValue, "value" | "category">): { category: PcTrainingCategory; key: string } | undefined {
  const { category } = value;
  if (!isPcTrainingCategory(category) || !value.value.startsWith(`${category}:`)) return undefined;
  const key = value.value.slice(category.length + 1);
  return key ? { category, key } : undefined;
}

/** A fixed proficiency's identity, from its value (or its label when the value is blank). */
export const pcFixedIdentity = (proficiency: Pick<PcCatalogProficiency, "kind" | "value" | "label">): string =>
  pcTrainingIdentity(proficiency.kind, proficiency.value || proficiency.label);

/** The identity of a finite value of a choice: its own typed ID, else the choice's destination and the value. */
export function pcValueIdentity(value: Pick<PcCatalogValue, "value" | "category" | "label">, fallback?: PcTrainingCategory): string | undefined {
  const typed = pcTypedTraining(value);
  if (typed) return pcTrainingIdentity(typed.category, typed.key);
  return fallback ? pcTrainingIdentity(fallback, value.value || value.label) : undefined;
}

/** The identity of a held training entry as the sheet stores it (a name in one of the lists). */
export const pcHeldIdentity = (list: PcTrainingList, name: string): string => {
  const category = (Object.entries(PC_TRAINING_LISTS) as [PcTrainingCategory, PcTrainingList][]).find(([, entry]) => entry === list)![0];
  return pcTrainingIdentity(category, name);
};

/** Whether the build holds this training at proficiency or better (a skill, a save or a name in a list). */
export function pcHoldsTraining(build: PcBuild, category: PcTrainingCategory, key: string): boolean {
  if (category === "skill") {
    const skill = pcSkillOf(key);
    return skill !== undefined && ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? "");
  }
  if (category === "save") {
    const ability = pcSaveOf(key);
    return ability !== undefined && ["proficient", "expertise"].includes(build.saves[ability]?.rank ?? "");
  }
  const identity = pcTrainingIdentity(category, key);
  return build.training[PC_TRAINING_LISTS[category]].some(name => pcTrainingIdentity(category, name) === identity);
}

/** Whether the build holds Expertise in this skill or tool. */
export function pcHoldsExpertise(build: PcBuild, category: PcTrainingCategory, key: string): boolean {
  if (category === "skill") {
    const skill = pcSkillOf(key);
    return skill !== undefined && build.skills[skill]?.rank === "expertise";
  }
  if (category !== "tool") return false;
  const identity = pcTrainingIdentity("tool", key);
  return (build.toolExpertise ?? []).some(name => pcTrainingIdentity("tool", name) === identity);
}

/**
 * The destination a choice's untyped values write to. A typed value names its own; an older proficiency
 * choice names its kind only in its key or label, and tools are the usual ones.
 */
export function pcLegacyChoiceCategory(choice: PcCatalogChoice): PcTrainingCategory | undefined {
  if (choice.kind === "skill" || choice.kind === "expertise") return "skill";
  if (choice.kind !== "proficiency") return undefined;
  const named = /armor|weapon|language|save/i.exec(`${choice.key} ${choice.label}`)?.[0].toLowerCase();
  return (named ?? "tool") as PcTrainingCategory;
}

/** A trimmed typed fallback answer, or undefined when it cannot be training (blank, too long, or no such skill or save). */
export function pcTypedFallback(category: PcTrainingCategory, text: string, maxLength: number): string | undefined {
  const value = text.trim().replace(/\s+/g, " ");
  if (!value || value.length > maxLength) return undefined;
  if (category === "skill") return pcSkillOf(value);
  if (category === "save") return pcSaveOf(value);
  return value;
}
