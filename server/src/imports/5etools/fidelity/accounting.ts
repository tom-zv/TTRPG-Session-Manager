/**
 * Which records upstream has, which the two source selections keep, and why the rest are left out.
 * Identities are worked out here from the raw files and compared with what the converters report,
 * so a record the converters silently drop or invent is a finding.
 */
import { resolveCopies, ITEM_COPY_PROFILE, type UpstreamRecord } from "../convert/copy.js";
import { asRecord, filterOf, kindFiles, KINDS, low, nameOf, rawRecords, RECORD_KEYS, records, sourceOf, str, type Corpus, type Json } from "./corpus.js";
import { digest, groupBy } from "./digest.js";
import type { Files } from "./inputs.js";
import type { Finding } from "./report.js";

export const METRICS = ["raw", "copies", "book", "reprinted", "other", "merged", "generated", "converted"] as const;
type Metric = typeof METRICS[number];
export type Counts = Record<Metric, number>;

export interface Identity {
  kind: string;
  book: string;
  id: string;
  /** Digest of the upstream record; empty for records the import generates. */
  raw: string;
  /** "kept", or why the default selection leaves it out. */
  outcome: string;
  /** The same for the run that leaves nothing out on purpose; "kept" when absent. */
  inclusive?: string;
}

export interface Accounting {
  identities: Identity[];
  /** By "kind\tkey\tsource". */
  groups: Map<string, Counts>;
  collisions: Record<string, number>;
  findings: Finding[];
}

const uid = (record: Json) => low(`${nameOf(record)}|${sourceOf(record)}`);
const compact = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
const array = (value: unknown): unknown[] => value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
const category = (reason: string) => reason.startsWith("excluded source") ? "book" : reason.startsWith("reprinted as ") ? "reprinted" : "other";

const ITEM_KINDS: Record<string, string> = { item: "named", baseitem: "base", magicvariant: "family", itemGroup: "group" };
const OPTION_KINDS: Record<string, string> = { race: "species", subrace: "lineage", optionalfeature: "optionalFeature", psionic: "optionalFeature" };

/** Whether a base item meets one of a generic variant's rules. */
function meets(base: Json, test: unknown, every: boolean): boolean {
  if (!test) return false;
  const results = Object.entries(asRecord(test)).map(([key, value]) => value && typeof value === "object" && !Array.isArray(value)
    ? meets(asRecord(base[key]), value, every)
    : array(base[key]).some(entry => array(value).includes(entry)));
  return every ? results.every(Boolean) : results.some(Boolean);
}

/** An option's key from its raw record, the same shape the catalog stores. */
function optionKey(kind: string, row: Json): string {
  const key = (...parts: unknown[]) => `${kind}:${parts.map(part => compact(String(part ?? "")).replace(/%/g, "%25").replace(/\|/g, "%7C")).join("|")}`;
  const name = str(row.name) || str(row.raceName);
  const source = str(row.source);
  if (kind === "subclass") return key(row.shortName, row.className, row.classSource, source);
  if (kind === "classFeature") return key(name, row.className, row.classSource, row.level, source);
  if (kind === "subclassFeature") {
    return key(name, row.className, row.classSource, row.subclassShortName, row.subclassSource, row.level, source);
  }
  if (kind === "lineage") {
    const copy = asRecord(row._copy);
    return key(name, row.raceName ?? copy.raceName, row.raceSource ?? copy.raceSource, source);
  }
  return key(name, source);
}

interface OptionVersion {
  id: string;
  key: string;
  source: string;
}

/** The choices an option's `_versions` expand into, as the catalog names them. */
function optionVersions(kind: string, key: string, row: Json): OptionVersion[] {
  return array(row._versions).map(asRecord).flatMap(version => {
    const template = version._abstract ? asRecord(version._abstract) : undefined;
    return (template ? records(version._implementations) : [version]).map(implementation => {
      const variables = asRecord(implementation._variables);
      const name = str(implementation.name) || str(template?.name).replace(/\{\{(\w+)\}\}/g, (all, variable) => String(variables[variable] ?? all));
      const source = str(implementation.source) || str(template?.source) || str(row.source);
      const versionKind = kind === "species" || kind === "lineage" ? "lineage" : kind;
      const parent = kind === "lineage"
        ? { raceName: row.raceName ?? asRecord(row._copy).raceName, raceSource: row.raceSource ?? asRecord(row._copy).raceSource }
        : { raceName: row.name, raceSource: row.source };
      return { id: optionKey(versionKind, { ...row, ...parent, name, source }), key: `${key}._versions`, source };
    });
  });
}

export function account(files: Files, corpus: Corpus): Accounting {
  const result: Accounting = { identities: [], groups: new Map(), collisions: {}, findings: [] };
  const filter = filterOf("default");
  const group = (kind: string, key: string, source: string): Counts => {
    const id = `${kind}\t${key}\t${source}`;
    let counts = result.groups.get(id);
    if (!counts) result.groups.set(id, counts = Object.fromEntries(METRICS.map(metric => [metric, 0])) as Counts);
    return counts;
  };
  const fail = (kind: string, book: string, record: string, at: string, expected: string, actual: string) =>
    result.findings.push({ kind, book, record, at, expected, actual });

  for (const kind of KINDS) {
    const conversion = corpus[kind];
    const converted = new Set(conversion.default.rows.map(row => row.id));
    const everything = new Set(conversion.all.rows.map(row => row.id));
    const excluded = groupBy(conversion.all.excluded, entry => entry.id);
    // What the run that keeps everything does with a record: "kept", the reason it leaves it out, or both.
    const inclusiveOutcome = (id: string) => [...(everything.has(id) ? ["kept"] : []),
      ...new Set((excluded.get(id) ?? []).map(entry => category(entry.reason)))].join("+") || "absent";
    const byId = new Map<string, { id: string; book: string; outcome: string; group: Counts; row: Identity }>();
    const add = (key: string, id: string, source: string, record: Json | undefined, reason: string | undefined, generated = false) => {
      const counts = group(kind, key, source);
      counts[generated ? "generated" : "raw"]++;
      if (!generated && record?._copy) counts.copies++;
      if (byId.has(id)) {
        counts.merged++;
        return;
      }
      const outcome = reason === undefined ? "kept" : category(reason);
      if (outcome !== "kept") counts[outcome as Metric]++;
      const identity = { kind, book: source, id, raw: record ? digest(record, 6) : "", outcome };
      byId.set(id, { id, book: source, outcome, group: counts, row: identity });
      if (key !== "specific") result.identities.push(identity);
    };

    if (kind === "item") {
      const families: Array<[Json, string | undefined]> = [];
      const bases: Array<[Json, string | undefined]> = [];
      for (const [key, prefix] of Object.entries(ITEM_KINDS)) {
        const raw = rawRecords(files, kind).filter(entry => entry.key === key).map(entry => entry.record);
        const resolved = resolveCopies(structuredClone(raw), uid);
        resolved.failures.forEach(failure => fail(kind, sourceOf(raw[failure.index]), nameOf(raw[failure.index]), "_copy", "resolved", failure.error));
        raw.forEach((original, index) => {
          const record: UpstreamRecord = resolved.records[index] ?? original;
          const reason = filter.reject({ ...original, source: sourceOf(record) });
          add(key, `${prefix}:${uid(record)}`, sourceOf(record), original, reason);
          if (prefix === "family") families.push([record, reason]);
          if (prefix === "base") bases.push([record, reason]);
        });
      }
      // Generated pairs are listed per family: how many, and a digest of which bases with what outcome.
      for (const [variant, variantReason] of families) {
        const pairs: string[] = [];
        for (const [base, baseReason] of bases) {
          if (!records(variant.requires).some(rule => meets(base, rule, true)) || meets(base, variant.excludes, false)) continue;
          if (base.packContents !== undefined || (base.edition === "classic" && variant.edition !== "classic")
            || (base.edition === "one" && variant.edition === "classic")) continue;
          const id = `specific:${uid(variant)}>${uid(base)}`;
          const reason = variantReason ?? baseReason;
          add("specific", id, sourceOf(variant), undefined, reason, true);
          pairs.push(`${uid(base)} ${reason === undefined ? "kept" : category(reason)} ${inclusiveOutcome(id)}`);
        }
        if (pairs.length) {
          result.identities.push({ kind, book: sourceOf(variant), id: `specific:${uid(variant)}>*`, raw: digest(pairs.sort(), 6), outcome: `${pairs.length} pairs` });
        }
      }
    } else if (kind === "option") {
      const reasons = new Map(conversion.default.excluded.map(entry => [entry.id, entry.reason]));
      const known = new Set([...everything, ...conversion.all.excluded.map(entry => entry.id)]);
      const resolvedAll: Array<{ kind: string; key: string; id: string; record: Json; original: Json }> = [];
      for (const key of RECORD_KEYS.option) {
        const optionKind = OPTION_KINDS[key] ?? key;
        const raw = rawRecords(files, kind).filter(entry => entry.key === key).map(entry => entry.record);
        const resolved = resolveCopies(structuredClone(raw), record => optionKey(optionKind, record), ITEM_COPY_PROFILE);
        raw.forEach((original, index) => {
          const record = resolved.records[index] ?? original;
          const full = optionKey(optionKind, record);
          // A feature every class shares is stored once, under its name and source.
          const shared = `${optionKind}:${compact(nameOf(record))}|${compact(str(record.source))}`;
          const id = !known.has(full) && optionKind === "classFeature" && known.has(shared) ? shared : full;
          resolvedAll.push({ kind: optionKind, key, id, record, original });
        });
      }
      for (const { key, id, original, record } of resolvedAll) add(key, id, str(record.source), original, reasons.get(id));
      for (const { kind: optionKind, key, record } of resolvedAll) {
        for (const version of optionVersions(optionKind, key, record)) add(version.key, version.id, version.source, undefined, reasons.get(version.id), true);
      }
      for (const id of known) if (!byId.has(id)) fail(kind, id.split("|").at(-1)!, id, "identity", "an upstream record", "converted without one");
    } else {
      for (const { key, record, id } of rawRecords(files, kind)) add(key, id, sourceOf(record), record, filter.reject(record));
    }

    for (const id of converted) {
      const identity = byId.get(id);
      if (identity) identity.group.converted++;
      else fail(kind, id.split("|").at(-1)!, id, "identity", "an upstream record", "converted without one");
    }
    for (const identity of byId.values()) {
      if (identity.outcome === "kept" && !converted.has(identity.id)) fail(kind, identity.book, identity.id, "default selection", "converted", "absent");
      if (identity.outcome !== "kept" && converted.has(identity.id)) fail(kind, identity.book, identity.id, "default selection", `left out (${identity.outcome})`, "converted");
      identity.row.inclusive = inclusiveOutcome(identity.id);
    }
    // The inclusive run may not invent a record either.
    for (const id of new Set([...everything, ...excluded.keys()])) {
      if (!byId.has(id)) fail(kind, id.split("|").at(-1)!, id, "inclusive selection", "an upstream record", "selected without one");
    }
    const collide = (label: string, keys: string[]) => {
      const seen = new Map<string, number>();
      for (const value of keys) seen.set(value, (seen.get(value) ?? 0) + 1);
      result.collisions[label] = (result.collisions[label] ?? 0) + [...seen.values()].filter(count => count > 1).length;
    };
    collide("kept names", conversion.default.rows.map(row => low(`${str(row.out.name)}|${str(row.out.source)}`)));
    collide("all names", conversion.all.rows.map(row => low(`${str(row.out.name)}|${str(row.out.source)}`)));
    collide("kept keys", conversion.default.rows.map(row => row.id));
    collide("all keys", conversion.all.rows.map(row => kind === "spell" ? low(row.id) : row.id));
    collide("raw names", rawRecords(files, kind).filter(entry => !["itemProperty", "itemType", "itemTypeAdditionalEntries", "itemEntry", "itemMastery"].includes(entry.key))
      .map(entry => uid(entry.record)));
  }

  const versions = rawRecords(files, "creature").flatMap(({ record }) => array(record._versions).map(asRecord)
    .flatMap(version => (version._implementations ? records(version._implementations) : [version]).map(row => ({ record, row }))));
  for (const { record, row } of versions) {
    const source = str(row.source) || sourceOf(record);
    const counts = group("creature", "monster._versions", source);
    counts.generated++;
    counts.other++;
    result.identities.push({ kind: "creature", book: source, raw: "", outcome: "other",
      id: `version:${uid(record)}>${str(row.name) || JSON.stringify(row._variables)}` });
  }

  // Everything else in the inputs: lookups, templates and the files no import turns into records.
  const byFile = new Map(KINDS.flatMap(kind => kindFiles(files, kind).map(file => [file, kind] as const)).reverse());
  for (const [file, data] of files) {
    if (file.endsWith("/index.json") || file.startsWith("generated/")) continue;
    const kind = byFile.get(file);
    for (const [key, value] of Object.entries(asRecord(data))) {
      if (!Array.isArray(value)) continue;
      const isRecords = kind && RECORD_KEYS[kind].includes(key) && !(kind === "option" && file.startsWith("items"))
        && !["itemProperty", "itemType", "itemTypeAdditionalEntries", "itemEntry", "itemMastery"].includes(key);
      if (isRecords) continue;
      // Files no import turns into records are pinned whole by the manifest; one line per array names a change.
      if (!kind && records(value).length) {
        result.identities.push({ kind: "outside", book: "-", id: `${file}#${key}`, raw: digest(value, 6), outcome: `${records(value).length} rows` });
      }
      for (const row of records(value)) {
        const name = kind ? kind : "outside";
        const counts = group(name, kind ? key : `${file}#${key}`, sourceOf(row));
        counts.raw++;
        counts.other++;
        if (row._copy) counts.copies++;
        if (kind) result.identities.push({ kind, book: sourceOf(row), id: `support:${file}#${key}:${nameOf(row) || str(row.id)}`, raw: digest(row, 6), outcome: "other" });
      }
    }
  }
  for (const [id, counts] of result.groups) {
    const difference = counts.raw + counts.generated - counts.book - counts.reprinted - counts.other - counts.merged - counts.converted;
    const [kind, key, source] = id.split("\t");
    if (difference) fail(kind, source, key, "balance", "0 records unexplained", String(difference));
  }
  return result;
}

export function parseCounts(text: string): { groups: Map<string, Counts>; known: Set<string> } {
  const groups = new Map<string, Counts>();
  const known = new Set<string>();
  for (const line of text.split("\n").filter(Boolean)) {
    const [kind, key, source, state, ...values] = line.split("\t");
    const id = `${kind}\t${key}\t${source}`;
    groups.set(id, Object.fromEntries(METRICS.map((metric, i) => [metric, Number(values[i])])) as Counts);
    if (state === "L") known.add(id);
  }
  return { groups, known };
}

export function compareCounts(actual: Map<string, Counts>, reviewed: Map<string, Counts>): Finding[] {
  const findings: Finding[] = [];
  const show = (counts: Counts | undefined) => counts ? METRICS.filter(metric => counts[metric]).map(metric => `${metric} ${counts[metric]}`).join(" ") : "none";
  for (const id of new Set([...reviewed.keys(), ...actual.keys()])) {
    const expected = reviewed.get(id);
    const found = actual.get(id);
    if (expected && found && METRICS.every(metric => expected[metric] === found[metric])) continue;
    const [kind, record, book] = id.split("\t");
    findings.push({ kind, book, record, at: "counts", expected: show(expected), actual: show(found), advice: "after review, edit this group in data/counts.tsv" });
  }
  return findings;
}

/** One "[BOOK]" line, then its records: identity (without a trailing "|BOOK"), upstream digest, outcome unless kept. */
export function formatIdentities(identities: Identity[]): string[] {
  return [...groupBy(identities, identity => identity.book)].flatMap(([book, list]) => [`[${book}]`, ...list.map(({ id, raw, outcome, inclusive = "kept" }) =>
    [id.endsWith(`|${book}`) ? id.slice(0, -book.length) : id, raw, outcome === "kept" ? "" : outcome, inclusive === "kept" ? "" : inclusive].join("\t").replace(/\t+$/, ""))]);
}

export function parseIdentities(kind: string, text: string): Identity[] {
  let book = "";
  return text.split("\n").filter(Boolean).flatMap(line => {
    const header = /^\[([^\t]*)\]$/.exec(line);
    if (header) {
      book = header[1];
      return [];
    }
    const [id, raw = "", outcome = "", inclusive = ""] = line.split("\t");
    return [{ kind, id: id.endsWith("|") ? `${id}${book}` : id, book, raw, outcome: outcome || "kept", inclusive: inclusive || "kept" }];
  });
}

export function compareIdentities(actual: Identity[], reviewed: Identity[]): Finding[] {
  const findings: Finding[] = [];
  // A kind can list the same support identity twice; number the repeats.
  const index = (identities: Identity[]) => {
    const map = new Map<string, Identity>();
    for (const identity of identities) {
      let key = `${identity.kind}\t${identity.id}\t${identity.book}`;
      while (map.has(key)) key += "+";
      map.set(key, identity);
    }
    return map;
  };
  const advice = (kind: string) => `after review, edit data/records.${kind}.tsv`;
  const expected = index(reviewed);
  const found = index(actual);
  for (const [key, identity] of expected) {
    const now = found.get(key);
    const { kind, book, id: record } = identity;
    if (!now) findings.push({ kind, book, record, at: "identity", expected: "present", actual: "gone", advice: advice(kind) });
    else {
      if (now.raw !== identity.raw) findings.push({ kind, book, record, at: "upstream record", expected: identity.raw, actual: now.raw, advice: advice(kind) });
      if (now.outcome !== identity.outcome) findings.push({ kind, book, record, at: "selection", expected: identity.outcome, actual: now.outcome, advice: advice(kind) });
      const [was, is] = [identity.inclusive ?? "kept", now.inclusive ?? "kept"];
      if (was !== is) findings.push({ kind, book, record, at: "inclusive selection", expected: was, actual: is, advice: advice(kind) });
    }
  }
  for (const [key, { kind, book, id: record }] of found) {
    if (!expected.has(key)) findings.push({ kind, book, record, at: "identity", expected: "not listed", actual: "new record", advice: advice(kind) });
  }
  return findings;
}
