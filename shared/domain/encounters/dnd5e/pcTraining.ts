import type { PcCatalogChoice, PcCatalogProficiency, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcInventoryRow, PcSkill } from "shared/DTO/pcSheets/types.js";
import { pcItemPickToolExpertise } from "./pcItemPicks.js";
import { PC_LIMITS, PC_SKILL_ABILITIES, pcEffectMark } from "./pcSheet.js";
import { pcEffectOwners } from "./pcVitals.js";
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

/** The longest training key. A key is a selection ID (at most `PC_LIMITS.localId`) and part of plan and mark keys, so it stays well under it. */
export const PC_TRAINING_KEY_MAX = 64;
/** A hash suffix is always this wide, so "head" + "#" + hash reads back one way. A name with no letters or numbers has the hash alone. */
const HASH_WIDTH = 11;
const HASHED_KEY = new RegExp(`^(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?)?#[0-9a-z]{${HASH_WIDTH}}$`, "u");

/** A 53-bit hash (two 32-bit FNV/murmur-style mixes) of a string, in base 36. */
function hashOf(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(HASH_WIDTH, "0");
}

/**
 * A name as a key: lower case, every run of other characters one hyphen ("Smith's Tools" → "smith-s-tools"). A name made of
 * ASCII letters and digits keeps that key. A name with letters from another script keeps them ("חליל" → "חליל", so two such
 * names never collapse to an empty key), and a key longer than `PC_TRAINING_KEY_MAX` is cut and ended by a hash of the whole
 * name, so two long names with one start stay distinct. A key passes through unchanged, so a key of a stored pick is stable.
 */
export function pcTrainingKey(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= PC_TRAINING_KEY_MAX && HASHED_KEY.test(trimmed)) return trimmed;
  const ascii = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const wide = /\P{ASCII}/u.test(trimmed.replace(/[^\p{L}\p{N}]+/gu, ""));
  if (!trimmed) return "";
  if (!wide && ascii && ascii.length <= PC_TRAINING_KEY_MAX) return ascii;
  const full = trimmed.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  if (!full) return `#${hashOf(trimmed.normalize("NFC").toLowerCase())}`;
  if (full.length <= PC_TRAINING_KEY_MAX) return full;
  const hash = hashOf(full);
  const room = PC_TRAINING_KEY_MAX - hash.length - 1;
  const head = [...full].reduce<string[]>((kept, char) => (kept.join("").length + char.length <= room ? [...kept, char] : kept), []).join("").replace(/-+$/g, "");
  return `${head}#${hash}`;
}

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

/**
 * The identity a typed pick's label names when it is not the one its key names. The sheet's list holds the label, so a
 * pick stored under an ID the label does not spell (an older catalog's `tool:anyartisanstool`, "Any Artisans Tool") is
 * released by this one too.
 */
export function pcPickLabelIdentity({ key, label }: { key: string; label: string }): string | undefined {
  const typed = /^(tool|language|weapon|armor):(.+)$/.exec(key);
  if (!typed) return undefined;
  const category = typed[1] as PcTrainingCategory;
  const identity = pcTrainingIdentity(category, label);
  return identity === pcTrainingIdentity(category, typed[2]) ? undefined : identity;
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

/**
 * The tools of the character's list a check doubles Proficiency Bonus for: the ones raised by name, or every one of them
 * while a held owner (`effect.toolExpertise`) or a carried item's rune says so.
 */
export function pcExpertTools(build: PcBuild, rows: readonly PcInventoryRow[]): Set<string> {
  const all = pcItemPickToolExpertise(build, rows) || pcEffectOwners(build).some(({ origin }) => origin.applied?.includes(pcEffectMark("toolExpertise", "all")));
  const raised = new Set(build.toolExpertise?.map(name => pcTrainingIdentity("tool", name)));
  return new Set(build.training.tools.filter(name => all || raised.has(pcTrainingIdentity("tool", name))));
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
 * choice names its kind only in its key or label, and tools are the usual ones. A weapon mastery choice
 * (`mastery: true`, catalog-effects-gaps 06) has none: its `weapon:` values are answers, never training.
 */
export function pcLegacyChoiceCategory(choice: PcCatalogChoice): PcTrainingCategory | undefined {
  if (choice.kind === "skill" || choice.kind === "expertise") return "skill";
  if (choice.kind !== "proficiency" || choice.mastery) return undefined;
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

// ─── Typed fallback answers ───────────────────────────────────────────────────

/** The lines of a typed answer: trimmed, inner whitespace collapsed, blanks left out. */
export const pcTypedLines = (text: string | undefined): string[] =>
  (text ?? "").split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).filter(Boolean);

/**
 * What typed fallback lines hold as training (design §2): each line that is a real value of its destination, once per
 * canonical identity (`Horn` and `horn` are one tool, `Wisdom` and `wis` one save), the first spelling kept, and at most
 * `count` of them. The quota applies after validating and distinguishing, so a repeat or an invalid line never uses it up.
 * `value` is what the destination stores (a skill's or save's own name), `key` the stable key (`pcTrainingKey` of its destination value), the key of its pick and plan line.
 * `invalid` are the lines that are no value of the destination.
 */
export function pcTypedAnswer(category: PcTrainingCategory, lines: readonly string[], count: number): { entries: { text: string; value: string; key: string }[]; invalid: string[] } {
  const entries: { text: string; value: string; key: string; identity: string }[] = [];
  const invalid: string[] = [];
  for (const raw of lines) {
    const text = raw.trim().replace(/\s+/g, " ");
    const value = pcTypedFallback(category, text, PC_LIMITS.label);
    if (value === undefined) {
      if (text) invalid.push(text);
      continue;
    }
    const identity = pcTrainingIdentity(category, value);
    if (!entries.some(entry => entry.identity === identity)) entries.push({ text, value, key: pcTrainingKey(value), identity });
  }
  return { entries: entries.slice(0, count).map(({ text, value, key }) => ({ text, value, key })), invalid };
}

/** What a typed answer line must be, for the destination (the server's wording). */
export const pcTypedMessage = (category: PcTrainingCategory): string =>
  category === "skill" ? "Type a skill's name." : category === "save" ? "Type an ability's name." : `Type the ${category}'s name.`;
