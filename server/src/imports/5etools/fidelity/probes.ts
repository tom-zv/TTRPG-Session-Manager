/**
 * A probe reads one fact out of a converted record. The reviewed answer files store a probe and the
 * value a faithful conversion gives it, so the intended answer never comes from converter output.
 * Long values are stored as hashes: a phrase is `<words>.<hash>`, a short value `#<hash>`.
 */
import { parseInlineTags, parseRichTextBlocks, stripInlineTags, type InlineToken, type RichTextBlock } from "shared/domain/dnd5e/richText.js";
import { KIND_BY_TAG } from "../convert/pc-catalog-converter.js";
import { RULE_TAGS } from "../convert/rules-converter.js";
import { xpForCr } from "shared/domain/encounters/dnd5e/combat/budgetRules.js";
import { asRecord, records, str, type Json, type Kind } from "./corpus.js";

/** FNV-1a. Phrase search hashes every window of a record's words, so it has to be cheap. */
export function hash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export const norm = (value: unknown): string => stripInlineTags(String(value ?? "")).toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[–—−]/g, "-").replace(/[^a-z0-9+\-'½¼¾×÷%]+/g, " ")
  .replace(/(?<=[a-z])-|-(?=[a-z])/g, " ").replace(/(?<![a-z0-9])[-'](?![a-z0-9])/g, " ").replace(/\s+/g, " ").trim();
export const words = (value: unknown): string[] => norm(value).split(" ").filter(Boolean);
export const phrase = (value: unknown): string => {
  const list = words(value);
  return `${list.length}.${hash(list.join(" "))}`;
};

export interface Entry {
  section: string;
  name: string;
  text: string;
}

/** The records a tag's target replaces, by the raw files' `reprintedAs`. */
export type Predecessors = (tag: string, name: string, source: string) => Array<{ name: string; source: string }>;

export interface View {
  /** Without it, a reference moved to a reprint reads as another printing. */
  predecessors?: Predecessors;
  out: Json;
  /** Every printed string, in reading order. */
  blocks: string[];
  entries: Entry[];
  words: string[];
  windows: Map<number, string[]>;
  parsed?: RichTextBlock[];
}

const SKIPPED = new Set(["tags", "upstream", "importKey", "key", "memberKey", "familyKey", "baseKey", "references", "sort_order", "warnings", "target"]);

function strings(value: unknown, into: string[]): void {
  if (typeof value === "string" || typeof value === "number") into.push(String(value));
  else if (Array.isArray(value)) for (const entry of value) strings(entry, into);
  else for (const [key, entry] of Object.entries(asRecord(value))) if (!SKIPPED.has(key)) strings(entry, into);
}

function spellNames(block: Json): string {
  if (block.hide_spell_list === true) return "";
  const groups = [...records(block.levels), ...records(block.frequency_groups)];
  return groups.map(group => records(group.spells).map(spell => `${str(spell.name)} ${str(spell.note)}`).join(", ")).join("; ");
}

export function view(kind: Kind, out: Json): View {
  const entries: Entry[] = [
    ...records(out.traits).map(entry => ({ section: "trait", name: str(entry.name), text: str(entry.description) })),
    ...records(out.actions).map(entry => ({ section: str(entry.action_type), name: str(entry.name), text: str(entry.description) })),
    ...records(out.spellcasting).map(block => ({
      section: str(block.display_as) || "trait", name: str(block.name),
      text: [...(Array.isArray(block.descriptions) ? block.descriptions.map(String) : []), spellNames(block)].join("\n"),
    })),
    ...records(asRecord(out.content).sections).map(entry => ({ section: "section", name: str(entry.title), text: str(entry.text) })),
  ];
  const blocks: string[] = [];
  if (kind === "creature") {
    for (const entry of entries) blocks.push(entry.name, entry.text);
    for (const [key, value] of Object.entries(out)) if (!["traits", "actions", "spellcasting", "tags"].includes(key)) strings(value, blocks);
  } else if (kind === "option") {
    blocks.push(str(out.name));
    for (const entry of entries) blocks.push(entry.name, entry.text);
    strings(asRecord(out.content).prerequisites, blocks);
    strings(asRecord(out.content).metadata, blocks);
    strings(asRecord(out.content).choices, blocks);
  } else strings(out, blocks);
  return { out, blocks, entries, words: blocks.flatMap(words), windows: new Map() };
}

/** Whether the phrases appear in this order, starting the search at word `from`; the word after them, or -1. */
function after(subject: View, fragments: string, from: number): number {
  let at = from;
  for (const fragment of fragments.split("+")) {
    const [length, wanted] = fragment.split(".");
    const size = Number(length);
    let windows = subject.windows.get(size);
    if (!windows) {
      windows = [];
      for (let i = 0; i + size <= subject.words.length; i++) windows.push(hash(subject.words.slice(i, i + size).join(" ")));
      subject.windows.set(size, windows);
    }
    const found = windows.indexOf(wanted, at);
    if (found < 0) return -1;
    at = found + size;
  }
  return at;
}
const phrases = (subject: View, fragments: string) => after(subject, fragments, 0) >= 0;

/** How many times the phrases appear, one after another. */
function occurrences(subject: View, fragments: string): number {
  let count = 0;
  for (let at = after(subject, fragments, 0); at >= 0; at = after(subject, fragments, at)) count++;
  return count;
}

const hasPhrase = (text: string, fragment: string) => phrases({ words: words(text), windows: new Map() } as unknown as View, fragment);
const DEFAULT_SOURCES: Record<string, string> = { item: "dmg", creature: "mm" };
export const effectiveSource = (tag: string, written: unknown): string => String(written || DEFAULT_SOURCES[tag] || "phb").toLowerCase();
/** Whether a stored reference is what upstream writes as this tag: a rule and an option are stored with their kind. */
const writtenAs = (token: InlineToken, tag: string): token is Exclude<InlineToken, { type: "text" }> =>
  token.type === "rule" ? (RULE_TAGS[tag] ?? (tag === "quickref" ? "term" : undefined)) === token.kind
    : token.type === "option" ? KIND_BY_TAG.get(tag) === token.kind : token.type === tag;
const textBlocks = (subject: View): RichTextBlock[] => subject.parsed ??= subject.blocks.flatMap(block => block.split("\n\n").flatMap(parseRichTextBlocks));
const tables = (subject: View) => textBlocks(subject).flatMap(block => block.type === "table" ? [block] : []);
const cells = (row: readonly string[]) => hash(row.map(norm).join("|"));

const bold = (text: string) => Array.from(text.matchAll(/\*\*(.*?)\.?\*\*/g), match => match[1]);

/** Headings the reader prints: section titles and bold lead-ins. */
function headings(subject: View): string[] {
  const found = subject.entries.length && subject.entries[0].section === "section"
    ? [str(subject.out.name), ...subject.entries.flatMap(entry => [...(entry.name ? [entry.name] : []), ...bold(entry.text)])]
    : bold(subject.blocks.join("\n\n"));
  if (subject.out.higher_levels) found.push(subject.out.level ? "Using a Higher-Level Spell Slot" : "Cantrip Upgrade");
  return found.map(norm);
}

const at = (value: unknown, path: string): unknown => path.split(".").reduce((node, key) => asRecord(node)[key] ?? (Array.isArray(node) ? node[Number(key)] : undefined), value);
const show = (value: unknown): string => value === undefined || value === null || value === "" ? "(none)"
  : Array.isArray(value) ? value.map(show).join(", ")
    : typeof value === "object" ? JSON.stringify(value) : norm(value) || String(value);
const modifier = (score: number) => Math.floor((score - 10) / 2);
const signed = (value: number) => value >= 0 ? `+${value}` : String(value);
/** The line the reader shows in place of a stat's number, where the book prints more than the number. */
const printedLine = (out: Json, stat: string) => stripInlineTags(str(asRecord(out.printed_details)[stat]));
/** One mode of a printed speed line, without its name and unit: "Fly 30 ft. (hover)" is "30 hover". */
function printedSpeed(line: string, mode: string): string {
  const modeOf = (part: string) => /^(?:[A-Z][a-z]+ or )?[A-Z][a-z]+(?= )/.exec(part)?.[0].toLowerCase() ?? "walk";
  return norm(line.split(/[,;] (?![^(]*\))/).filter(part => modeOf(part).split(" or ").includes(mode))
    .map(part => part.replace(/^[^\d]*/, "").replace(" ft.", "")).join(", "));
}
/** The number that stands before the qualifier in a printed AC: 16 in "11 (16 with barkskin)". */
function qualifiedAc(out: Json, fragment: string): string | undefined {
  const line = words(printedLine(out, "ac"));
  const size = Number(fragment.split(".")[0]);
  const start = line.findIndex((_word, i) => phrase(line.slice(i, i + size).join(" ")) === fragment);
  return start < 0 ? undefined : line.slice(0, start).filter(word => /^\d+$/.test(word)).at(-1);
}
const tagsOf = (out: Json, type: string) => records(out.tags).filter(tag => tag.tag_type === type).map(tag => str(tag.tag));

const DERIVED: Record<string, (out: Json, arg: string) => string> = {
  kind: out => out.level ? `level ${String(out.level)} ${norm(out.school)}` : `${norm(out.school)} cantrip`,
  casting: out => norm(`${[out.casting_time, out.casting_trigger].filter(Boolean).join(", ")}${out.ritual ? " or ritual" : ""}`.replace(/^1 (?=bonus action|reaction|action)/i, "")),
  // Material prose never stands in for a component flag.
  components: out => norm(`${["v", "s", "m"].filter(c => out[`comp_${c}`]).join(" ")}${
    out.material ? `${out.comp_m ? "" : " material without m"} ${String(out.material)}` : ""}`),
  classes: out => norm(tagsOf(out, "class").sort().join(" ")),
  cost: out => `${Number(out.material_cost_cp) / 100} ${out.material_consumed ? "consumed" : "kept"}`,
  tag: (out, type) => norm(tagsOf(out, type).join(" ")),
  tags: (out, types) => types.split(",").map(type => `${type} ${norm(tagsOf(out, type).sort().join(" "))}`).join("; "),
  cite: out => norm(`${String(out.source)} ${String(out.page)}`),
  attunement: out => out.requiresAttunement ? norm(`requires attunement ${String(out.attunementNote ?? "")}`) : "(none)",
  damage: out => norm(`${str(asRecord(asRecord(out.details).damage).dice)} ${str(asRecord(asRecord(out.details).damage).type)}`),
  versatile: out => norm(`${str(asRecord(asRecord(out.details).damage).versatileDice)} ${str(asRecord(asRecord(out.details).damage).type)}`),
  recharge: out => norm(`${String(asRecord(out.details).rechargeAmount)} ${String(asRecord(out.details).recharge)}`),
  count: (out, path) => String((at(out, path) as unknown[] | undefined)?.length ?? 0),
  xp: out => `xp ${String(/XP (\d+(?:,\d{3})*)/.exec(printedLine(out, "cr"))?.[1].replace(",", "") ?? out.xp ?? xpForCr(out.cr as Parameters<typeof xpForCr>[0]) ?? "(none)")}`,
  ac: out => norm(printedLine(out, "ac") || out.ac),
  size: out => norm(printedLine(out, "size") || out.size),
  speed: (out, mode) => printedSpeed(printedLine(out, "speed"), mode) || show(at(out, `speeds.${mode}`)),
  initiative: out => {
    if (printedLine(out, "initiative")) return norm(printedLine(out, "initiative"));
    const value = modifier(Number(asRecord(out.ability_scores).dex));
    return norm(`${signed(value)} (${10 + value})`);
  },
  save: (out, ability) => String(asRecord(out.saves)[ability] ?? signed(modifier(Number(asRecord(out.ability_scores)[ability])))),
};

/** One line of printed text, with the headings it stands under. */
export interface Segment {
  keys: string[];
  paragraph: number;
  text: string;
}

/** A heading as a scope key. A trailing parenthesis such as "(Recharge 5-6)" may be left off. */
export const headingKeys = (name: string): string[] => [...new Set([name, name.replace(/\s*\([^()]*\)\s*$/, "")].map(norm).filter(Boolean).map(hash))];

/**
 * The record's text line by line. A line stands under its entry (trait, action, spellcasting block or
 * section), the bold lead-in or table caption that opened its passage, and a numbered label above it.
 */
export function segments(subject: View): Segment[] {
  const found: Segment[] = [];
  let paragraph = 0;
  const add = (text: string, outer: string[]) => {
    let lead: string[] = [];
    // A numbered label also covers the unnumbered lines that follow it.
    let item: string[] = [];
    for (const block of text.split("\n\n")) {
      const lines = block.split("\n");
      const opening = /^\*\*(.+?)\.?\*\*/.exec(lines[0]) ?? (lines.length > 1 && !/^[|-]/.test(lines[0]) && lines[1].startsWith("|") ? /^(?:\*\*)?(.+?)(?:\*\*)?$/.exec(lines[0]) : null);
      if (opening) [lead, item] = [headingKeys(opening[1]), []];
      paragraph++;
      for (const line of lines) {
        const label = /^(?:- )?(?:\d+(?:[-–]\d+)?[.:] )?(?:\*\*)?([^.:*|]{2,60})[.:]/.exec(line);
        const numbered = /^(\d+\. [^.:*|]{2,60})[.:]/.exec(line);
        if (numbered) item = [...(label ? headingKeys(label[1]) : []), ...headingKeys(numbered[1])];
        found.push({ keys: [...outer, ...lead, ...(label ? headingKeys(label[1]) : []), ...item], paragraph, text: line });
      }
    }
  };
  const inEntries = new Set<string>();
  for (const entry of subject.entries) {
    const keys = headingKeys(entry.name);
    add(entry.name, keys);
    add(entry.text, keys);
    inEntries.add(entry.name).add(entry.text);
  }
  for (const block of subject.blocks) {
    if (!inEntries.has(block)) add(block, block === subject.out.higher_levels ? headingKeys("higher levels") : []);
  }
  return found;
}

/** The part of a record under all of these headings. */
export function scoped(subject: View, keys: string[]): View {
  const paragraphs = new Map<number, string[]>();
  for (const segment of segments(subject)) {
    if (!keys.every(key => segment.keys.includes(key))) continue;
    paragraphs.set(segment.paragraph, [...paragraphs.get(segment.paragraph) ?? [], segment.text]);
  }
  const blocks = [...paragraphs.values()].map(lines => lines.join("\n"));
  return { out: subject.out, blocks, entries: [], words: blocks.flatMap(words), windows: new Map() };
}

/** `op:argument`; anything after "~" is a label for readers. */
export function evaluate(subject: View, probe: string): string {
  const body = probe.split("~")[0];
  const [op, ...rest] = body.split(":");
  const arg = rest.join(":");
  const yes = (value: boolean) => value ? "yes" : "no";
  // The inner probe, read only under the named headings.
  if (op === "in") return evaluate(scoped(subject, rest[0].split("/")), rest.slice(1).join(":"));
  if (op === "v") return show(at(subject.out, arg));
  if (op === "d") return DERIVED[rest[0]](subject.out, rest.slice(1).join(":"));
  if (op === "t") return yes(phrases(subject, arg));
  // The phrases stand in the line shown in place of this stat's number.
  if (op === "pl") return yes(rest[1].split("+").every(fragment => hasPhrase(printedLine(subject.out, rest[0]), fragment)));
  if (op === "has") {
    const list = at(subject.out, rest[0]);
    return yes(Array.isArray(list) && list.some(entry => phrase(typeof entry === "object" ? Object.values(asRecord(entry)).join(" ") : entry) === rest[1]));
  }
  if (op === "e") return yes(subject.entries.some(entry => (!rest[0] || entry.section === rest[0]) && phrase(entry.name) === rest[1]));
  if (op === "o") {
    const names = subject.entries.filter(entry => !rest[0] || entry.section === rest[0]).map(entry => hash(norm(entry.name)));
    let from = 0;
    return yes(rest[1].split("+").every(name => (from = names.indexOf(name, from) + 1) > 0));
  }
  if (op === "h") return yes(headings(subject).map(hash).join("+") === arg);
  if (op === "hs") {
    const found = headings(subject).map(hash);
    let from = 0;
    return yes(arg.split("+").every(name => (from = found.indexOf(name, from) + 1) > 0));
  }
  // An inline or listed reference, with the printed source; an unwritten source means the tag's default.
  if (op === "r") {
    const [tag, name, source, label] = rest;
    const printed = (written: unknown) => effectiveSource(tag, written);
    const wanted = printed(source);
    const tokens = subject.blocks.flatMap(parseInlineTags);
    const named = tokens.flatMap(token => writtenAs(token, tag) && phrase(token.name) === name
      // The quick reference is no book: its label opens the glossary entry of that name.
      ? [tag === "quickref" ? wanted : printed(token.source)] : []);
    // A reference moved off a left-out record still stands for that printing.
    for (const token of tokens) {
      if (!writtenAs(token, tag) || !subject.predecessors) continue;
      for (const old of subject.predecessors(tag, token.name, printed(token.source))) {
        if (phrase(old.name) === name) named.push(old.source);
      }
    }
    if (tag === "spell") {
      for (const block of records(subject.out.spellcasting)) {
        for (const group of [...records(block.levels), ...records(block.frequency_groups)]) {
          named.push(...records(group.spells).filter(spell => phrase(spell.name) === name).map(spell => printed(spell.source)));
        }
      }
    }
    if (tag === "item") {
      for (const relation of records(subject.out.relations)) {
        const [member, written] = str(relation.memberRef).split("|");
        if (phrase(member) === name) named.push(printed(written));
      }
    }
    if (named.includes(wanted)) return "link";
    if (named.length) return "other printing";
    return label && phrases(subject, label) ? "words only" : "absent";
  }
  // Headings, entry names and table captions, in one printed order.
  if (op === "hc") {
    const names = new Set(subject.entries.map(entry => hash(norm(entry.name))));
    const lines = segments(subject);
    const found = lines.flatMap((line, i) => {
      const lead = /^\*\*(.+?)\.?\*\*/.exec(line.text);
      if (lead) return [hash(norm(lead[1]))];
      const own = hash(norm(line.text));
      const next = lines[i + 1];
      const caption = !/^[|-]/.test(line.text) && next?.paragraph === line.paragraph && next.text.startsWith("|");
      return caption || names.has(own) ? [own] : [];
    });
    let from = 0;
    return yes(arg.split("+").every(name => (from = found.indexOf(name, from) + 1) > 0));
  }
  // Sections appear in this order.
  if (op === "so") {
    const order = [...new Set(subject.entries.map(entry => entry.section))];
    let from = 0;
    return yes(arg.split("+").every(section => (from = order.indexOf(section, from) + 1) > 0));
  }
  if (op === "ln") {
    return yes(textBlocks(subject).some(block => block.type === "list" && block.items.length === Number(arg))
      || subject.entries.some(entry => entry.text.split("\n").filter(Boolean).length >= Number(arg)));
  }
  if (op === "slots") {
    const [level, slots] = rest.map(Number);
    return yes(records(subject.out.spellcasting).some(block => records(block.levels).some(group => group.level === level && group.slots === slots)));
  }
  if (op === "ix") {
    return yes(textBlocks(subject).some(block => block.type === "list" && !!block.items[Number(rest[0]) - 1]
      && hasPhrase(Object.values(block.items[Number(rest[0]) - 1]).join(" "), rest[1])));
  }
  // Two facts of one statement: a property's name and the range printed with it.
  if (op === "wr") {
    const [property, range] = rest;
    const listed = at(subject.out, "details.properties");
    return yes(Array.isArray(listed) && listed.some(entry => phrase(entry) === property) && str(at(subject.out, "details.range")) === range);
  }
  // How many lists have exactly this many items, and tables this many rows.
  if (op === "lc") return String(textBlocks(subject).filter(block => block.type === "list" && block.items.length === Number(arg)).length);
  if (op === "tk") return String(tables(subject).filter(table => table.rows.length === Number(arg)).length);
  if (op === "n") return String(occurrences(subject, arg));
  // A spell listed under a frequency ("daily", "will") with its count, or under a slot level.
  if (op === "sc" || op === "sl") {
    const [first, second, spell, name] = rest;
    return yes(records(subject.out.spellcasting).some(block => (!name || phrase(block.name) === name) && records(op === "sc" ? block.frequency_groups : block.levels).some(group => {
      // "3e" is three each; "1-3" is slots of level 3 that also cast from level 1. An empty slot count matches any.
      const same = op === "sc" ? group.frequency === first && `${String(group.count ?? "")}${group.each ? "e" : ""}` === second
        : (group.lower_level === undefined ? String(group.level) : `${String(group.lower_level)}-${String(group.level)}`) === first
          && (!second || String(group.slots) === second);
      return same && (!spell || records(group.spells).some(entry => phrase(entry.name) === spell));
    })));
  }
  // A spellcasting block by name, with its save DC, attack bonus and ability.
  if (op === "sb") {
    const [name, dc, attack, ability] = rest;
    return yes(records(subject.out.spellcasting).some(block => phrase(block.name) === name
      && (!dc || String(block.save_dc) === dc) && (!attack || String(block.spell_attack_bonus) === attack)
      && (!ability || block.ability === ability)));
  }
  // A defense that applies under a printed condition.
  if (op === "dq") {
    const [list, key, value, condition] = rest;
    return yes(records(subject.out[list]).some(entry => norm(entry[key]) === value && hasPhrase(Object.values(entry).join(" "), condition)));
  }
  // Each clause ("kind=defense,value=petrified") has a structured item effect that matches all of it.
  if (op === "ef") {
    const effects = records(asRecord(subject.out.details).effects);
    return yes(arg.split(";").every(clause => effects.some(effect => clause.split(",").every(pair => {
      const [path, wanted] = pair.split("=");
      return norm(at(effect, path)) === norm(wanted);
    }))));
  }
  // A stored relationship to another option, by its name.
  if (op === "rf") {
    const [name, label] = rest;
    const linked = records(subject.out.references).some(reference => phrase(str(asRecord(reference.target).key).replace(/^\w+:/, "").split("|")[0]) === name);
    return linked ? "link" : phrases(subject, label) ? "words only" : "absent";
  }
  if (op === "tc") return yes(tables(subject).some(table => cells(table.header) === arg));
  if (op === "tn") return yes(tables(subject).some(table => cells(table.header) === rest[0] && table.rows.length === Number(rest[1])
    && (!rest[2] || cells(table.rows[0]) === rest[2]) && (!rest[3] || cells(table.rows.at(-1)!) === rest[3])));
  if (op === "tr") return yes(tables(subject).some(table => table.rows.some(row => cells(row) === arg)));
  if (op === "tt") return yes(tables(subject).some(table => hash(norm(table.caption)) === arg));
  if (op === "li") return yes(textBlocks(subject).some(block => block.type === "list" && block.items.length === Number(rest[0])
    && (!rest[1] || hasPhrase(Object.values(block.items[0]).join(" "), rest[1]))));
  // A value followed by whether the words that qualify it are printed anywhere in the record.
  if (op === "ac") return `${qualifiedAc(subject.out, arg) ?? show(subject.out.ac)}${arg ? ` ${phrases(subject, arg) ? "with" : "without"} its qualifier` : ""}`;
  if (op === "sec") return yes(subject.entries.some(entry => entry.section === arg));
  if (op === "hd") return yes(headings(subject).some(name => hash(name) === arg) || subject.entries.some(entry => hash(norm(entry.name)) === arg));
  if (op === "tl") return yes(tables(subject).some(table => table.rows.length === Number(arg)));
  // A listed defense, and whether its printed qualifier is among the conditions.
  if (op === "def") {
    const [list, key, value, qualifier] = rest;
    const found = records(subject.out[list]).filter(entry => norm(entry[key]) === value);
    if (!found.length) return "no";
    return !qualifier || found.some(entry => words(Object.values(entry).join(" ")).includes(qualifier)) ? "yes" : "unqualified";
  }
  if (op === "m") {
    return yes(records(subject.out.relations).some(relation => Number(relation.quantity ?? 1) === Number(rest[0])
      && phrase(str(relation.memberRef).split("|")[0]) === rest[1]));
  }
  // No selector reads this row; the digest on its record's line pins the output.
  if (op === "pin") return "with the record";
  throw new Error(`Unknown probe: ${probe}`);
}
