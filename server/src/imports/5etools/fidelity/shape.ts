/** Every upstream field path and inline tag, against the closed list of decisions about them. */
import { asRecord, filterOf, KINDS, low, rawRecords, type Corpus, type Json, type Kind } from "./corpus.js";
import type { Files } from "./inputs.js";
import type { Finding, State } from "./report.js";

export interface Usage {
  occurrences: number;
  records: number;
  /** The first record that uses it, for diagnostics. */
  example: string;
}

export interface Decision {
  kind: string;
  unit: "field" | "tag";
  path: string;
  /** shown, used, limit or lost. */
  route: string;
  occurrences: number;
  records: number;
  reason: string;
}

export const ROUTE_STATES: Record<string, State> = { shown: "settled", used: "settled", limit: "limit", lost: "known loss" };
export const decisionKey = (kind: string, unit: string, path: string) => `${kind}\t${unit}\t${path}`;

/** Generic path of a value: array positions vanish, counts and levels become #, entry nodes start again at their type. */
export function walk(value: unknown, visit: (path: string) => void, at = "", key = ""): void {
  if (Array.isArray(value)) {
    for (const entry of value) walk(entry, visit, at, key);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Json;
  const entry = typeof record.type === "string" && /entr|items?$|rows|footnotes|headerEntries|footerEntries|legendaryHeader|cell/i.test(key)
    ? `«${record.type}»` : undefined;
  const base = entry ?? at;
  for (const [child, nested] of Object.entries(record)) {
    const name = /^\d+e?$/.test(child) ? "#" : child;
    const path = base ? `${base}.${name}` : name;
    visit(path);
    walk(nested, visit, path, child);
  }
}

const TAG = /\{[@=#]([a-zA-Z0-9]+)((?:[^{}]|\{[^{}]*\})*)\}/g;

export function eachTag(value: unknown, visit: (tag: string) => void): void {
  const scan = (text: string) => {
    for (const match of text.matchAll(TAG)) {
      visit(match[1]);
      if (match[2].includes("{")) scan(match[2]);
    }
  };
  if (typeof value === "string") scan(value);
  else if (Array.isArray(value)) for (const entry of value) eachTag(entry, visit);
  else if (value && typeof value === "object") for (const entry of Object.values(value)) eachTag(entry, visit);
}

export interface Shapes {
  usage: Map<string, Usage>;
  /** Tag occurrences in the records the default selection keeps, before copies resolve. */
  keptTags: Map<string, number>;
}

export function scanShapes(files: Files, corpus: Corpus): Shapes {
  const usage = new Map<string, Usage & { ids: Set<string> }>();
  const keptTags = new Map<string, number>();
  const count = (key: string, id: string) => {
    let entry = usage.get(key);
    if (!entry) usage.set(key, entry = { occurrences: 0, records: 0, example: id, ids: new Set() });
    entry.occurrences++;
    entry.ids.add(id);
  };
  const filter = filterOf("default");
  for (const kind of KINDS) {
    const left = new Set(corpus[kind as Kind].default.excluded.map(entry => low(entry.id)));
    for (const { record, key } of rawRecords(files, kind)) {
      // Records without a name of their own share an identity here, as in the reviewed counts.
      const id = `${String(record.name ?? record.abbreviation)}|${String(record.source ?? asRecord(record.inherits).source ?? "")}`;
      walk(record, path => count(decisionKey(kind, "field", (kind === "item" || kind === "option") && !path.startsWith("«") ? `${key}:${path}` : path), id));
      const kept = !left.has(id.toLowerCase()) && filter.keepsSource(id.split("|").at(-1));
      eachTag(record, tag => {
        const decision = decisionKey(kind, "tag", tag);
        count(decision, id);
        if (kept) keptTags.set(decision, (keptTags.get(decision) ?? 0) + 1);
      });
    }
  }
  for (const entry of usage.values()) entry.records = entry.ids.size;
  return { usage, keptTags };
}

/** Lines: kind, unit, path, route, occurrences, records (for tags: occurrences in kept records), reason number. */
export function parseDecisions(text: string, reasons: string): Decision[] {
  const words = reasons.split("\n").filter(Boolean).map(line => line.split("\t")[1]);
  return text.split("\n").filter(Boolean).map(line => {
    const [kind, unit, path, route, occurrences, records, reason] = line.split("\t");
    if (unit !== "field" && unit !== "tag" || !ROUTE_STATES[route]) throw new Error(`Malformed decision: ${line}`);
    return { kind, unit, path, route, occurrences: Number(occurrences), records: Number(records), reason: words[Number(reason)] ?? "" };
  });
}

export function compareShapes(shapes: Shapes, decisions: Decision[]): Finding[] {
  const findings: Finding[] = [];
  const decided = new Set<string>();
  const book = (id: string) => id.split("|").at(-1) ?? "";
  for (const decision of decisions) {
    const { kind, unit, path } = decision;
    const key = decisionKey(kind, unit, path);
    decided.add(key);
    const found = shapes.usage.get(key);
    const records = unit === "tag" ? shapes.keptTags.get(key) ?? 0 : found?.records ?? 0;
    if (found?.occurrences === decision.occurrences && records === decision.records) continue;
    const second = unit === "tag" ? "in kept records" : "records";
    findings.push({
      kind, book: found ? book(found.example) : "-", record: found?.example ?? "(no record)", at: `${unit} ${path}`,
      expected: `${decision.occurrences} occurrences, ${decision.records} ${second}`,
      actual: `${found?.occurrences ?? 0} occurrences, ${records} ${second}`,
      advice: `after review, edit its line in data/decisions.${kind}.tsv`,
    });
  }
  for (const [key, found] of shapes.usage) {
    if (decided.has(key)) continue;
    const [kind, unit, path] = key.split("\t");
    findings.push({
      kind, book: book(found.example), record: found.example, at: `${unit} ${path}`, expected: "a decision about this " + unit,
      actual: `undecided, ${found.occurrences} occurrences`,
      advice: `add it to data/decisions.${kind}.tsv with shown, used, limit or lost and a reason`,
    });
  }
  return findings;
}
