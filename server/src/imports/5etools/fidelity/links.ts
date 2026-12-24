/**
 * Which references in converted output open a record, following the app's own lookup rules. Broken
 * and older-printing links are listed one by one; the rest are covered by a digest per book.
 */
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import { itemAliasKey } from "shared/domain/dnd5e/item.js";
import { parseInlineTags } from "shared/domain/dnd5e/richText.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import { buildRulesImportPlan } from "../convert/rules-converter.js";
import { asRecord, filterOf, KINDS, low, rawRecords, records, ruleRecords, str, type Corpus, type Json, type Kind } from "./corpus.js";
import { digest, groupBy } from "./digest.js";
import type { Files } from "./inputs.js";
import type { Predecessors } from "./probes.js";
import { emptyTally, STATE_CODES, type Finding, type Tally } from "./report.js";

export interface Link {
  kind: Kind;
  record: string;
  book: string;
  field: string;
  name: string;
  source: string;
  /** ok, broken, wrong edition or ambiguous. */
  status: string;
  opens: string;
}

interface Target {
  id: string;
  name: string;
  source: string;
  out: Json;
  raw: Json;
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const eachString = (value: unknown, visit: (text: string) => void): void => {
  if (typeof value === "string") visit(value);
  else if (value && typeof value === "object") for (const entry of Object.values(value)) eachString(entry, visit);
};
const reprintOf = (raw: Json): string[] => list(raw.reprintedAs).map(entry => typeof entry === "string" ? entry : str(asRecord(entry).uid)).filter(Boolean);

/**
 * For each kept spell, item, creature and core rule, the left-out records it alone replaces, read from the raw files. A record
 * with two kept replacements has none: a link on either of them is not proved to stand for it.
 */
export function findPredecessors(files: Files): Predecessors {
  const filter = filterOf("default");
  const found = new Map<string, Array<{ name: string; source: string }>>();
  const collect = (kind: string, byKey: ReadonlyMap<string, Json>, leftOut: (record: Json) => boolean, nameOf = (uid: string) => uid.split("|")[0]!) => {
    const reprints = (record: Json): string[] => list(record.reprintedAs)
      .flatMap(entry => typeof entry === "string" ? entry : (asRecord(entry).tag ?? kind) === kind ? str(asRecord(entry).uid) : [])
      .map(low).filter(uid => byKey.has(uid));
    for (const [start, record] of byKey) {
      if (!leftOut(record)) continue;
      const reached = new Set(reprints(record));
      for (const uid of reached) if (leftOut(byKey.get(uid)!)) reprints(byKey.get(uid)!).forEach(next => reached.add(next));
      const kept = [...reached].filter(uid => !leftOut(byKey.get(uid)!));
      if (kept.length !== 1) continue;
      const source = (uid: string) => uid.split("|")[1]!;
      const key = `${low(kind)}|${low(nameOf(kept[0]!))}|${source(kept[0]!)}`;
      found.set(key, [...found.get(key) ?? [], { name: nameOf(start), source: source(start) }]);
    }
  };
  for (const kind of ["spell", "item"] as const) {
    collect(kind, new Map(rawRecords(files, kind).filter(entry => ["spell", "item", "itemGroup", "baseitem", "magicvariant"].includes(entry.key))
      .map(entry => [low(entry.id), entry.record])), record => !!filter.reject(record));
  }
  for (const [tag, key] of [["class", "class"], ["feat", "feat"], ["race", "race"], ["background", "background"], ["optfeature", "optionalfeature"]] as const) {
    collect(tag, new Map(rawRecords(files, "option").filter(entry => entry.key === key).map(entry => [low(entry.id), entry.record])), record => !!filter.reject(record));
  }
  collect("creature", new Map(rawRecords(files, "creature").map(entry => [low(entry.id), entry.record])), record => !!filter.reject(record));
  for (const [tag, rules] of groupBy(ruleRecords(files), rule => rule.tag)) {
    const byKey = new Map(rules.map(rule => [low(`${rule.code}|${rule.source}`), rule]));
    const glossary = new Set(rules.filter(rule => rule.glossary).map(rule => rule.raw));
    collect(tag, new Map([...byKey].map(([key, rule]) => [key, rule.raw])), record => !glossary.has(record) || !!filter.reject(record),
      uid => byKey.get(uid)!.name);
    // Upstream mentions an item property by its abbreviation, and the link by its name.
    for (const rule of rules) {
      if (rule.code === rule.name || filter.reject(rule.raw)) continue;
      const key = [tag, rule.name, rule.source].map(low).join("|");
      found.set(key, [...found.get(key) ?? [], { name: low(rule.code), source: low(rule.source) }]);
    }
  }
  return (tag, name, source) => found.get(`${tag}|${low(name)}|${low(source)}`) ?? [];
}

export function findLinks(files: Files, corpus: Corpus): Link[] {
  // 2024 books: a record says edition "one", or every core-book tag in the book names an X source.
  const books = new Map<string, { one: boolean; x: number; old: number }>();
  for (const kind of KINDS) {
    for (const { record } of rawRecords(files, kind)) {
      const source = low(str(record.source) || str(asRecord(record.inherits).source));
      const book = books.get(source) ?? { one: false, x: 0, old: 0 };
      if (record.edition === "one") book.one = true;
      eachString(record, text => {
        for (const match of text.matchAll(/\|(x?)(phb|dmg|mm)\b/gi)) book[match[1] ? "x" : "old"]++;
      });
      books.set(source, book);
    }
  }
  const is2024 = (source: string) => {
    const book = books.get(low(source));
    return ["xphb", "xdmg", "xmm"].includes(low(source)) || !!book && (book.one || (book.x > 0 && book.old === 0));
  };

  const targets = Object.fromEntries(KINDS.map(kind => [kind, corpus[kind].default.rows.map(row =>
    ({ id: row.id, name: str(row.out.name), source: str(row.out.source), out: row.out, raw: row.raw }))])) as Record<Kind, Target[]>;
  const groupBy = (rows: Target[], keys: (row: Target) => string[]) => {
    const map = new Map<string, Target[]>();
    for (const row of rows) for (const key of keys(row)) map.set(key, [...map.get(key) ?? [], row]);
    return map;
  };
  const names = Object.fromEntries(KINDS.map(kind => [kind, groupBy(targets[kind], row => [low(row.name)])])) as Record<Kind, Map<string, Target[]>>;

  // The client's spell index is ordered by level, then name.
  const spells = targets.spell.map((row, i) => ({ ...row, key: row.id, id: i + 1, level: Number(row.out.level),
    aliases: records(row.out.tags).filter(tag => tag.tag_type === "alias").map(tag => str(tag.tag)) }))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  const spellLookup = buildSpellLookup(spells as unknown as Parameters<typeof buildSpellLookup>[0]);
  const spellById = new Map(spells.map(row => [row.key, row]));
  const itemByName = groupBy(targets.item, row => [itemAliasKey(row.name)]);
  const itemByAlias = groupBy(targets.item, row => list(row.out.aliases).map(alias => itemAliasKey(String(alias))));
  const itemById = new Map(targets.item.map(row => [row.id, row]));
  const optionById = new Map(targets.option.map(row => [row.id, row]));

  // The glossary the same selection stores, which rule mentions open.
  const rules = new Map(buildRulesImportPlan(ruleRecords(files), filterOf("default")).rows
    .map(rule => [[rule.kind, rule.name, rule.source].map(low).join("|"), rule]));

  const links: Link[] = [];
  const label = (target: Pick<Target, "name" | "source">) => `${target.name}|${target.source}`;
  const emit = (link: Omit<Link, "source" | "status" | "opens">, source: unknown, status: string, opens: string) =>
    links.push({ ...link, source: str(source), status, opens });

  /** The app's own lookup: the records that fit and the one that opens. An option mention says which kind of option it means. */
  function find(kind: Kind, name: string, source: string, optionKind?: string): { open?: Target; fits: Target[] } {
    if (kind === "spell") {
      const resolved = resolveSpell(spellLookup, { name, ...(source ? { source } : {}) }) as { key?: string } | undefined | null;
      const open = resolved ? spellById.get(resolved.key ?? "") as unknown as Target & { key: string } | undefined : undefined;
      const target = open && { ...open, id: (open as unknown as { key: string }).key };
      const fits = (names.spell.get(low(name)) ?? []).filter(row => !source || low(row.source) === low(source));
      return { open: target, fits: fits.length ? fits : target ? [target] : [] };
    }
    const inSource = (row: Target) => (!source || low(row.source) === low(source)) && (!optionKind || row.out.kind === optionKind);
    if (kind === "item") {
      let fits = (itemByName.get(itemAliasKey(name)) ?? []).filter(inSource);
      if (!fits.length) fits = (itemByAlias.get(itemAliasKey(name)) ?? []).filter(inSource);
      fits = [...new Set(fits)];
      return { open: fits.length === 1 ? fits[0] : undefined, fits };
    }
    const fits = (names[kind].get(low(name)) ?? []).filter(inSource);
    return { open: fits.length === 1 ? fits[0] : undefined, fits };
  }

  /** Whether a newer printing exists that the reader should have got. */
  const olderPrinting = (kind: Kind, recordBook: string, target: Target) => !is2024(target.source) && (
    (names[kind].get(low(target.name)) ?? []).some(row => row.out.kind === target.out.kind && is2024(row.source))
    || reprintOf(target.raw).some(uid => !!uid.split("|")[1] && is2024(uid.split("|")[1]))
    || is2024(recordBook));

  type From = { kind: Kind; record: string; book: string };
  function byName(kind: Kind, from: From, field: string, name: string, source: string | undefined, optionKind?: string): void {
    const { open, fits } = find(kind, name, source ?? "", optionKind);
    const link = { ...from, field, name };
    if (!fits.length) return void emit(link, source, "broken", "");
    if (fits.length > 1) return void emit(link, source, "ambiguous", open ? label(open) : "");
    emit(link, source, olderPrinting(kind, from.book, open!) ? "wrong edition" : "ok", label(open!));
  }

  function tags(from: From, field: string, text: unknown): void {
    if (typeof text !== "string" || !text.includes("{@")) return;
    for (const token of parseInlineTags(text)) {
      if (token.type === "rule" || (token.type === "condition" && token.source)) {
        const kind = token.type === "rule" ? token.kind : "condition";
        const rule = rules.get([kind, token.name, token.source ?? ""].map(low).join("|"));
        const older = rule && !is2024(rule.source) && [...rules.values()].some(other => other.kind === kind && low(other.name) === low(token.name) && is2024(other.source));
        emit({ ...from, field: `${field} {@${token.type}}`, name: token.name }, token.source, !rule ? "broken" : older ? "wrong edition" : "ok",
          rule ? `${kind} ${label(rule)}` : "");
      } else if (token.type === "condition") {
        const known = BUILT_IN_VOCABULARY.condition.some(name => low(name) === low(token.name));
        emit({ ...from, field: `${field} {@condition}`, name: token.name }, token.source, known ? "ok" : "broken", known ? token.name : "");
      } else if (token.type !== "text") byName(token.type as Kind, from, `${field} {@${token.type}}`, token.name, token.source, token.type === "option" ? token.kind : undefined);
    }
  }
  /** Fields the reader prints as plain text, where a tag shows its braces. */
  const braces = (from: From, field: string, value: unknown) => {
    for (const match of String(value ?? "").matchAll(/\{@(\w+) ([^{}|]*)\|?([^{}|]*)/g)) {
      emit({ ...from, field, name: match[2] }, match[3], "broken", "raw braces");
    }
  };

  for (const row of targets.spell) {
    for (const field of ["description", "higher_levels", "casting_trigger"]) tags({ kind: "spell", record: row.id, book: row.source }, field, row.out[field]);
  }
  for (const row of targets.creature) {
    const from: From = { kind: "creature", record: row.id, book: row.source };
    for (const field of ["traits", "actions"]) for (const entry of records(row.out[field])) tags(from, field, entry.description);
    for (const line of list(row.out.legendary_header)) tags(from, "legendary_header", line);
    for (const line of ["gear", "summonedBy"]) tags(from, line, asRecord(row.out.printed_details)[line]);
    for (const block of records(row.out.spellcasting)) {
      for (const text of list(block.descriptions)) tags(from, "spellcasting.descriptions", text);
      for (const group of [...records(block.levels), ...records(block.frequency_groups)]) {
        for (const spell of records(group.spells)) {
          byName("spell", from, "spellcasting list", str(spell.name), str(spell.source) || undefined);
          if (/\{@spell /.test(str(spell.note))) emit({ ...from, field: "spellcasting note", name: str(spell.name) }, spell.source, "broken", "raw tag in a note");
        }
      }
    }
    braces(from, "skills.special", asRecord(row.out.skills).special);
  }
  for (const row of targets.item) {
    const from: From = { kind: "item", record: row.id, book: row.source };
    const details = asRecord(row.out.details);
    tags(from, "description", details.description);
    braces(from, "attunementNote", row.out.attunementNote);
    for (const spell of records(details.spells)) byName("spell", from, "details.spells", str(spell.name), str(spell.source) || undefined);
    for (const effect of records(details.effects)) {
      if (effect.kind === "spell") byName("spell", from, "details.effects spell", str(effect.name), str(effect.source) || undefined);
    }
    // Relations were resolved to stored keys by the importer.
    const related = (field: string, ref: string, key: string) => {
      const [name, source = ""] = ref.split("|").map(part => part.trim());
      const target = key ? itemById.get(key) : undefined;
      const link = { ...from, field, name };
      if (!target) emit(link, source, "broken", "");
      else emit(link, source, olderPrinting("item", row.source, target) ? "wrong edition" : "ok", label(target));
    };
    for (const relation of records(row.out.relations)) related(str(relation.relation), str(relation.memberRef), str(relation.memberKey));
    for (const [field, key] of [["baseKey", str(row.out.baseKey)], ["familyKey", str(row.out.familyKey)]]) {
      if (key) related(field, key.slice(key.indexOf(":") + 1), key);
    }
  }
  for (const issue of corpus.item.default.issues) {
    const from: From = { kind: "item", record: issue.id, book: issue.id.split("|").at(-1) ?? "" };
    const dropped = /Base item (\S+?):(.*)\|(\S+) is left out/.exec(issue.message);
    if (dropped) emit({ ...from, field: "baseKey dropped", name: dropped[2] }, dropped[3], "broken", "");
    else if (/not found|more than one record/.test(issue.message) && /Base item/.test(issue.message)) {
      emit({ ...from, field: "baseKey", name: issue.message }, "", "broken", "");
    }
  }
  for (const row of targets.option) {
    const from: From = { kind: "option", record: row.id, book: row.source };
    const content = asRecord(row.out.content);
    const metadata = asRecord(content.metadata);
    for (const suggestion of records(metadata.spellSuggestions)) {
      const name = str(suggestion.name);
      const source = str(suggestion.source);
      // A character grant falls back from a left-out 2014 spell to its one 2024 namesake.
      const newer = (names.spell.get(low(name)) ?? []).filter(target => low(target.source) === "xphb");
      const exact = resolveSpell(spellLookup, { name, ...(source ? { source } : {}) });
      if (!exact && low(source) === "phb" && newer.length === 1) emit({ ...from, field: "spellSuggestions", name }, source, "ok", label(newer[0]));
      else byName("spell", from, "spellSuggestions", name, source || undefined);
    }
    for (const choice of records(content.choices)) {
      for (const name of list(asRecord(choice.filter).names)) byName("spell", from, "choice filter.names", String(name), undefined);
      for (const value of records(choice.values)) {
        const item = asRecord(value.item);
        if (value.item) byName("item", from, "choice value item", str(item.name), str(item.source) || undefined);
      }
    }
    for (const suggestion of records(metadata.equipmentSuggestions)) {
      if (suggestion.name) byName("item", from, "equipmentSuggestions", str(suggestion.name), str(suggestion.source) || undefined);
    }
    for (const section of [...records(content.sections), ...records(content.prerequisites)]) tags(from, "sections", section.text);
    for (const reference of records(row.out.references)) {
      const { kind, key } = asRecord(reference.target) as { kind: string; key: string };
      const parts = key.slice(key.indexOf(":") + 1).split("|");
      const link = { ...from, field: `link ${String(reference.relation)}`, name: parts[0] };
      const target = optionById.get(key);
      if (target && target.out.kind === kind) emit(link, parts.at(-1), !is2024(target.source) && is2024(row.source) ? "wrong edition" : "ok", key);
      else emit(link, parts.at(-1), "broken", "");
    }
  }
  return links;
}

/** A listed link: every broken or older-printing one, and any a later change settled. */
export interface LinkAnswer {
  record: string;
  field: string;
  name: string;
  source: string;
  status: string;
  opens: string;
  state: string;
  count: number;
  cause: string;
}

export interface LinkData {
  listed: LinkAnswer[];
  /** Book → occurrences and digest of every other link in it. */
  books: Map<string, { count: number; digest: string }>;
}

export const linkKey = (link: Pick<Link, "record" | "field" | "name" | "source">) => [link.record, link.field, link.name, link.source].join("\t");

export function parseLinks(text: string): LinkData {
  const data: LinkData = { listed: [], books: new Map() };
  let record = "";
  for (const line of text.split("\n").filter(Boolean)) {
    if (line.startsWith("@")) record = line.slice(1);
    else if (line.startsWith("=")) {
      const [book, count, hash] = line.slice(1).split("\t");
      data.books.set(book, { count: Number(count), digest: hash });
    } else {
      const [state, field, name, source, status, opens, count, cause = ""] = line.split("\t");
      if (!record || !STATE_CODES[state]) throw new Error(`Malformed link under "${record}": ${line}`);
      data.listed.push({ record, state, field, name, source, status, opens, count: Number(count), cause });
    }
  }
  return data;
}

/** Digest of the links a book has beyond the listed ones. */
export function bookDigests(links: Link[], listed: ReadonlySet<string>): LinkData["books"] {
  const books = groupBy(links.filter(link => !listed.has(linkKey(link))), link => link.book);
  return new Map([...books].map(([book, rows]) =>
    [book, { count: rows.length, digest: digest(rows.map(link => `${linkKey(link)}\t${link.status}\t${link.opens}`).sort()) }]));
}

export function checkLinks(kind: Kind, links: Link[], data: LinkData): { findings: Finding[]; tally: Tally } {
  const findings: Finding[] = [];
  const tally = emptyTally();
  const file = `data/links.${kind}.tsv`;
  const found = groupBy(links, linkKey);
  const listed = new Set<string>();
  const books = new Map(links.map(link => [link.record, link.book]));
  const describe = (status: string, opens: string, count: number) => `${count} x ${status}${opens ? ` -> ${opens}` : ""}`;
  for (const answer of data.listed) {
    const key = linkKey(answer);
    listed.add(key);
    tally[STATE_CODES[answer.state]] += answer.count;
    const now = found.get(key) ?? [];
    const [first] = now;
    if (first && now.length === answer.count && now.every(link => link.status === answer.status && link.opens === answer.opens)) continue;
    const fixed = first && answer.state === "L" && now.every(link => link.status === "ok");
    findings.push({
      kind: `${kind} link`, book: books.get(answer.record) ?? "-", record: answer.record, at: `${answer.field} ${answer.name}|${answer.source}`,
      expected: describe(answer.status, answer.opens, answer.count),
      actual: first ? describe(first.status, first.opens, now.length) : "no such link",
      advice: fixed ? `the link resolves now: if that is the intended printing, in ${file} under @${answer.record} change this line's state to S, its status to ok and its target to ${first.opens}`
        : answer.state === "S" ? "a reviewed correct link changed" : `${STATE_CODES[answer.state]} (${answer.cause}) changed in a new way; review ${file}`,
    });
  }
  const rest = links.filter(link => !listed.has(linkKey(link)));
  tally.settled += rest.length;
  const unlisted = rest.filter(link => link.status !== "ok");
  for (const link of unlisted) {
    findings.push({ kind: `${kind} link`, book: link.book, record: link.record, at: `${link.field} ${link.name}|${link.source}`,
      expected: "a link that opens", actual: describe(link.status, link.opens, 1), advice: `a new ${link.status} link` });
  }
  const now = bookDigests(rest.filter(link => link.status === "ok"), new Set());
  const bad = new Set(unlisted.map(link => link.book));
  for (const book of new Set([...data.books.keys(), ...now.keys()])) {
    const expected = data.books.get(book);
    const actual = now.get(book);
    if (bad.has(book) || (expected?.digest === actual?.digest && expected?.count === actual?.count)) continue;
    findings.push({ kind: `${kind} link`, book, record: "(all other links)", at: "digest", expected: expected ? `${expected.count} links ${expected.digest}` : "none",
      actual: actual ? `${actual.count} links ${actual.digest}` : "none",
      advice: `a working link was added, removed or retargeted in this book; after review replace its "=" line in ${file}` });
  }
  return { findings, tally };
}
