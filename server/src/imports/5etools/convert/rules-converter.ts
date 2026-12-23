import { RULE_KINDS, RULE_LIMITS, type RuleKind } from "shared/DTO/dnd5eLibrary/types.js";
import { ABILITY_NAMES } from "./constants.js";
import { asArray, asNumber, asString, isRecord } from "./primitives.js";
import { countReasons, type SourceFilter } from "./source-filter.js";
import { renderEntryBlocks } from "./text-renderer.js";

// The printed core rules -> rows for dnd5e.rules_glossary, and the records a rule mention can name.
// Pure: a dry run and a real import build the same rows.

/** The upstream file and array of each kind, the tag that mentions it and the books the glossary takes it from. */
const KINDS: Readonly<Record<RuleKind, { file: string; list: string; tag: string; books: readonly string[] }>> = {
  condition: { file: "conditionsdiseases.json", list: "condition", tag: "condition", books: ["PHB", "XPHB"] },
  status: { file: "conditionsdiseases.json", list: "status", tag: "status", books: ["PHB", "XPHB"] },
  action: { file: "actions.json", list: "action", tag: "action", books: ["PHB", "XPHB"] },
  skill: { file: "skills.json", list: "skill", tag: "skill", books: ["PHB", "XPHB"] },
  sense: { file: "senses.json", list: "sense", tag: "sense", books: ["PHB", "MM", "XPHB"] },
  hazard: { file: "trapshazards.json", list: "hazard", tag: "hazard", books: ["XPHB"] },
  itemProperty: { file: "items-base.json", list: "itemProperty", tag: "itemProperty", books: ["PHB", "XPHB", "DMG", "XDMG"] },
  itemMastery: { file: "items-base.json", list: "itemMastery", tag: "itemMastery", books: ["XPHB"] },
  term: { file: "variantrules.json", list: "variantrule", tag: "variantrule", books: ["XPHB"] },
};

/** Every file the glossary and the rule links are read from, under data/. */
export const RULE_FILES: readonly string[] = [...new Set(Object.values(KINDS).map(kind => kind.file))];

/** Lower-case tag -> the kind it mentions. */
export const RULE_TAGS: Readonly<Record<string, RuleKind | undefined>> =
  Object.fromEntries(RULE_KINDS.map(kind => [KINDS[kind].tag.toLowerCase(), kind]));

/** One upstream record of a rule kind, from any book. */
export interface RuleRecord {
  kind: RuleKind;
  /** The tag upstream mentions it with. */
  tag: string;
  /** What mentions and reprints call it: an item property's abbreviation, otherwise the name. */
  code: string;
  name: string;
  source: string;
  /** Whether it is one of the core rules the glossary holds, before the source selection. */
  glossary: boolean;
  raw: Record<string, unknown>;
}

export interface RuleRow {
  kind: RuleKind;
  name: string;
  source: string;
  detail: string | null;
  page: number | null;
  body: string;
}

export interface RulesImportPlan {
  rows: RuleRow[];
  /** Why the selection leaves out the others of the core rules, grouped as the other imports print it. */
  excluded: Array<[reason: string, count: number]>;
  warnings: string[];
}

// The 2014 "special" property is a mark on two weapons, with no text of its own.
const isTextless = (kind: RuleKind, record: Record<string, unknown>) =>
  kind === "itemProperty" && record.abbreviation === "S" && record.source === "PHB";

const entriesOf = (record: Record<string, unknown>): unknown[] => asArray(record.entries ?? record.entriesTemplate);

/**
 * The records of every rule kind. Throws, naming the file and the row, when a file is not what it should
 * be: a silently shorter glossary would delete stored rules and turn links into words.
 * @param files Parsed JSON by path under data/ (RULE_FILES).
 */
export function readRuleRecords(files: ReadonlyMap<string, unknown>): RuleRecord[] {
  return RULE_KINDS.flatMap(kind => {
    const { file, list, tag, books } = KINDS[kind];
    const json = files.get(file);
    const rows = isRecord(json) ? json[list] : undefined;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${file} has no "${list}" records.`);
    return rows.map((raw: unknown, index): RuleRecord => {
      const at = `${file} ${list}[${index}]`;
      if (!isRecord(raw)) throw new Error(`${at} is not an object.`);
      const code = kind === "itemProperty" ? asString(raw.abbreviation) : asString(raw.name);
      const first = entriesOf(raw)[0];
      const name = asString(raw.name) ?? (kind === "itemProperty" && isRecord(first) ? asString(first.name) : undefined) ?? code;
      const source = asString(raw.source);
      if (!code?.trim() || !name?.trim() || !source?.trim()) throw new Error(`${at} has no name or no book.`);
      const glossary = books.includes(source) && !isTextless(kind, raw) && (kind !== "term" || raw.ruleType === "C");
      return { kind, tag, code, name, source, glossary, raw };
    });
  });
}

/** An action's time ("1 action or 1 bonus action") or a skill's ability. */
function detailOf(kind: RuleKind, raw: Record<string, unknown>): string | undefined {
  if (kind === "skill") return ABILITY_NAMES[asString(raw.ability) ?? ""];
  if (kind !== "action") return undefined;
  return asArray(raw.time).flatMap(time => {
    if (typeof time === "string") return [time];
    if (!isRecord(time)) return [];
    return [`${String(time.number)} ${time.unit === "bonus" ? "bonus action" : String(time.unit)}`];
  }).join(" or ") || undefined;
}

function toRow({ kind, name, source, raw }: RuleRecord, warnings: string[]): RuleRow {
  const label = `${kind} ${name}|${source}`;
  const entries = entriesOf(raw);
  const first = entries[0];
  // A property without a name of its own is one group named like it.
  const text = kind === "itemProperty" && raw.name === undefined && isRecord(first) ? first.entries : entries;
  const rendering: string[] = [];
  // Other rules named in a body are words: a preview opens no second one.
  const body = renderEntryBlocks(text, { text: { keepTags: ["spell", "item"], nested: true }, label: {}, warnings: rendering, complete: true });
  warnings.push(...rendering.map(warning => `${label}: ${warning}`));
  if (!body.trim()) throw new Error(`${label} has no text.`);
  if (/\{@(?!(?:spell|item) )|\{[=#{]/.test(body)) warnings.push(`${label}: text has unrendered markup.`);
  const detail = detailOf(kind, raw) ?? null;
  // The limits of dnd5e.rules_glossary: a cut rule would be a wrong one.
  for (const [field, value] of [["name", name], ["source", source], ["detail", detail ?? ""]] as const) {
    if (Array.from(value).length > RULE_LIMITS[field]) throw new Error(`${label}: its ${field} is longer than ${RULE_LIMITS[field]} characters.`);
  }
  if (Buffer.byteLength(body) > 65_535) throw new Error(`${label}: its text is too long to store.`);
  const page = raw.page === undefined ? undefined : asNumber(raw.page);
  if (raw.page !== undefined && (page === undefined || !Number.isInteger(page) || page < 0 || page > 65_535)) {
    throw new Error(`${label}: page ${String(raw.page)} is not a page number.`);
  }
  return { kind, name, source, detail, page: page ?? null, body };
}

/** The glossary rows of a selection. Throws on a row without text and on one printed twice. */
export function buildRulesImportPlan(records: readonly RuleRecord[], filter: SourceFilter): RulesImportPlan {
  const warnings: string[] = [];
  const reasons: string[] = [];
  const rows = new Map<string, RuleRow>();
  for (const record of records) {
    if (!record.glossary) continue;
    const reason = filter.reject(record.raw);
    if (reason) {
      reasons.push(reason);
      continue;
    }
    const row = toRow(record, warnings);
    const key = `${row.kind}|${row.name}|${row.source}`.toLowerCase();
    if (rows.has(key)) throw new Error(`${row.kind} ${row.name}|${row.source} is listed twice.`);
    rows.set(key, row);
  }
  return { rows: [...rows.values()], excluded: countReasons(reasons), warnings };
}
