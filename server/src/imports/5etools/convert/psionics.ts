import type { UpstreamRecord } from "./copy.js";
import { asArray, isRecord } from "./primitives.js";

/**
 * The Mystic's psionic talents and disciplines (psionics.json). The site keeps them apart from its optional features
 * and states what a Mystic knows only in the class table's columns and in each order's text. Here each record becomes
 * an optional feature of one of two families, and those columns and texts become the picks.
 */
export const PSIONIC_FAMILIES = { T: "PSI:T", D: "PSI:D" } as const;

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const records = (value: unknown): UpstreamRecord[] => asArray(value).filter(isRecord);

const familyOf = (record: UpstreamRecord): string | undefined =>
  record.type === "T" || record.type === "D" ? PSIONIC_FAMILIES[record.type] : undefined;

/** An effect's heading as printed: "Brute Strike (1–7 psi)", "Invoke Fear (5 psi; conc., 10 min.)". */
function effectName(mode: UpstreamRecord): string {
  const { cost, concentration } = mode;
  const parts: string[] = [];
  if (isRecord(cost)) parts.push(`${String(cost.min)}${cost.max === cost.min ? "" : `–${String(cost.max)}`} psi`);
  if (isRecord(concentration)) parts.push(`conc., ${String(concentration.duration)} ${text(concentration.unit)}.`);
  return `${text(mode.name)}${parts.length ? ` (${parts.join("; ")})` : ""}`;
}

const effect = (mode: UpstreamRecord): UpstreamRecord =>
  ({ type: "entries", name: effectName(mode), entries: [...asArray(mode.entries), ...records(mode.submodes).map(effect)] });

/** The record as an optional feature: its text in printed order, with the focus and effects under their own headings. */
export function psionicOption(record: UpstreamRecord): UpstreamRecord {
  const { focus, modes, ...rest } = record;
  delete rest.type;
  const family = familyOf(record);
  const order = text(record.order);
  return {
    ...rest, edition: "classic", featureType: family ? [family] : [],
    entries: [
      `{@i ${family === PSIONIC_FAMILIES.D ? `${order ? `${order} ` : ""}Discipline` : "Psionic Talent"}}`,
      ...asArray(record.entries),
      ...(text(focus) ? [{ type: "entries", name: "Psychic Focus", entries: [focus] }] : []),
      ...records(modes).map(effect),
    ],
  };
}

const KNOWN_COLUMN = /^\{@filter [^|{}]*\|psionics\|type=([TD])\}$/;

/** What the class table's Talents Known and Disciplines Known columns give, as optional-feature progressions. */
export function psionicProgressions(classRecord: UpstreamRecord): UpstreamRecord[] {
  return records(classRecord.classTableGroups).flatMap(group => asArray(group.colLabels).flatMap((label, column) => {
    const type = KNOWN_COLUMN.exec(text(label))?.[1];
    if (type !== "T" && type !== "D") return [];
    return [{
      name: type === "T" ? "Psionic talents" : "Psionic disciplines",
      featureType: [PSIONIC_FAMILIES[type]],
      progression: asArray(group.rows).map(row => asArray(row)[column]),
    }];
  }));
}

const COUNT_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3 };

/** An order's Bonus Disciplines: how many, and the order whose list they come from. `count` is absent when the text states none. */
export function bonusDisciplines(featureEntries: unknown): { count?: number; order: string } | undefined {
  const printed = asArray(featureEntries).filter(entry => typeof entry === "string").join(" ");
  const order = /\{@filter [^|{}]*\|psionics\|type=D\|order=([^|{}]+)\}/.exec(printed)?.[1].trim();
  if (!order) return undefined;
  const word = /\b(\w+) additional psionic disciplines?\b/i.exec(printed)?.[1].toLowerCase();
  return { count: word === undefined ? undefined : COUNT_WORDS[word], order };
}
