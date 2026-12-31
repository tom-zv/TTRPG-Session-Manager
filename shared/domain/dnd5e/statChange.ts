import { BUILT_IN_VOCABULARY } from "../../DTO/dnd5eLibrary/types.js";
import { isStandardCondition } from "./effects/conditionRules.js";

export const DEFENSE_MODES = ["resist", "immune", "vulnerable", "conditionImmune"] as const;

/** A defense that something gives its bearer. `value` is a damage type, or with `conditionImmune` a condition. */
export interface DefenseChange {
  kind: "defense";
  mode: typeof DEFENSE_MODES[number];
  value: string;
}

/** What an effect changes about the creature it is on, for as long as it counts there. */
export type StatChange = DefenseChange;

export const DAMAGE_TYPE_NAMES: readonly string[] = BUILT_IN_VOCABULARY.damageType;

const keys = ["kind", "mode", "value"];

/** Rows of the built-in damage types and conditions, each once. */
export function validStatChanges(input: unknown): input is StatChange[] {
  if (!Array.isArray(input)) return false;
  const seen = new Set<string>();
  return Array.from(input as unknown[]).every(row => {
    if (typeof row !== "object" || row === null || !Object.keys(row).every(key => keys.includes(key))) return false;
    const { kind, mode, value } = row as Partial<Record<keyof DefenseChange, unknown>>;
    if (kind !== "defense" || !DEFENSE_MODES.some(known => known === mode)) return false;
    if (mode === "conditionImmune" ? !isStandardCondition(value) : !DAMAGE_TYPE_NAMES.some(type => type === value)) return false;
    const key = `${String(mode)}:${String(value)}`;
    return !seen.has(key) && !!seen.add(key);
  });
}

const WORDS: Record<DefenseChange["mode"], string> = {
  resist: "Resistance to", immune: "Immunity to", vulnerable: "Vulnerability to", conditionImmune: "Immunity to",
};
const and = new Intl.ListFormat("en", { type: "conjunction" });
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function damageText(values: readonly string[]) {
  const others = DAMAGE_TYPE_NAMES.filter(type => !values.includes(type));
  if (!others.length) return "all damage";
  if (others.length <= 4) return `all damage except ${and.format(others.map(capitalize))}`;
  return `${and.format(values.map(capitalize))} damage`;
}

/** One phrase for each kind of change: "Resistance to Cold and Fire damage", "Immunity to Frightened". */
export function statChangeTexts(changes: readonly StatChange[] = []): string[] {
  return DEFENSE_MODES.flatMap(mode => {
    const values = changes.filter(row => row.mode === mode).map(row => row.value);
    if (!values.length) return [];
    return `${WORDS[mode]} ${mode === "conditionImmune" ? and.format(values.map(capitalize)) : damageText(values)}`;
  });
}
