import type { PcCatalogChoice, PcCatalogProficiency, PcCatalogSection, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { parseRichTextBlocks, stripInlineTags } from "shared/domain/dnd5e/richText.js";

// Whether an option's printed text already asks a finite choice: how many, and of what. The count must stand with the
// list it counts. In doubt the choice stays: a repeated list costs less than a missing question.

type ListedChoice = Extract<PcCatalogChoice, { values: PcCatalogValue[]; count: number }>;

/** A sentence with its neighbours in the section. `intro`: the words before it that ask for what it lists. */
type Sentence = { text: string; intro?: string; previous?: string; next?: string };
type Table = { headings: string[]; columns: string[][]; /** What a sentence can call it. */ names: string[]; before?: string };
type Printed = { sentences: Sentence[]; tables: Table[] };

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lower = (text: string) => text.trim().toLowerCase();

function readSection({ title, text }: PcCatalogSection): Printed {
  const sentences: Sentence[] = title ? [{ text: stripInlineTags(title) }] : [];
  const tables: Table[] = [];
  const add = (line: { lead?: string; text: string }, listIntro?: string) => {
    for (const words of [line.lead, ...line.text.split(/(?<=[.!?])\s+/)]) {
      if (!words) continue;
      const previous = sentences.at(-1);
      const intro = listIntro ?? (previous?.text.endsWith(":") ? previous.text : undefined);
      const sentence: Sentence = { text: words, ...(intro ? { intro } : {}), ...(previous ? { previous: previous.text } : {}) };
      if (previous) previous.next = words;
      sentences.push(sentence);
    }
  };
  for (const block of parseRichTextBlocks(stripInlineTags(text))) {
    const before = sentences.at(-1)?.text;
    if (block.type === "table") {
      tables.push({
        headings: block.header, columns: block.header.map((_, column) => block.rows.map(row => lower(row[column] ?? ""))),
        names: [block.caption, title].flatMap(name => name ? [stripInlineTags(name).replace(/[.:]$/, "")] : []), ...(before ? { before } : {}),
      });
    } else if (block.type === "list") for (const item of block.items) add(item, before?.endsWith(":") ? before : undefined);
    else add(block);
  }
  return { sentences, tables };
}

/** Finds where a sentence lists all of these in a row ("A, B or C"). */
function listFinder(labels: readonly string[]) {
  const all = new Set(labels.map(lower));
  const word = `(?:${[...all].sort((a, b) => b.length - a.length).map(escaped).join("|")})`;
  const run = new RegExp(`\\b${word}(?:(?:\\s*[,;]\\s*(?:(?:or|and)\\s+)?|\\s+(?:or|and)\\s+)${word})*(?![\\w'’])`, "gi");
  const complete = (found: readonly string[]) => new Set(found.map(lower).filter(entry => all.has(entry))).size === all.size;
  return {
    complete,
    find: (sentence: string) => [...sentence.matchAll(run)].find(([match]) => complete(match.match(new RegExp(word, "gi")) ?? [])),
  };
}

/** Whether the text lists all of these: in one sentence or in one column of a table. */
export function textLists(sections: readonly PcCatalogSection[], labels: readonly string[]): boolean {
  const { complete, find } = listFinder(labels);
  return sections.map(readSection).some(({ sentences, tables }) => sentences.some(({ text }) => find(text)) || tables.some(({ columns }) => columns.some(complete)));
}

// Counts

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const NUMBER = new RegExp(`\\b(?:\\d+|${COUNT_WORDS.join("|")})\\b`, "gi");
/** Several of anything. A bare digit can be a level or a distance. */
const SEVERAL = new RegExp(`\\b(?:${COUNT_WORDS.slice(2).join("|")}|(?:choose|choice of|any) (?!1\\b)\\d+|(?:one|1) or more)\\b`, "i");
const CHOOSES = "(?:choose|choice of|pick|select|any)";
const CHOOSES_SEVERAL = new RegExp(`\\b${CHOOSES} (?:any )?(?:${COUNT_WORDS.slice(2).join("|")}|(?!1\\b)\\d+)\\b`, "i");

const NOUNS: Record<string, string> = {
  skill: "skills?", language: "languages?", tool: "(?:artisan['’]s )?tools?|instruments?|gaming sets?|kits?", weapon: "weapons?", armor: "armors?",
  save: "sav(?:e|ing throw)s?", ability: "abilit(?:y|ies)|scores?", other: "cantrips?|spells?|feats?|levels?|times?|hours?|minutes?|days?|feet|creatures?|benefits?",
};
const nounsOf = (kinds: readonly string[]) => kinds.map(kind => NOUNS[kind]).join("|");

const valueOf = (number: string) => /\d/.test(number) ? Number(number) : COUNT_WORDS.indexOf(number.toLowerCase());
/** "One of two skills": the second number says how many there are. */
const POOL_SIZE = new RegExp(`\\b(?:\\d+|${COUNT_WORDS.join("|")}) (?:of|from|among) (?:(?:the|these|those|following) )*$`, "i");
/** "A, B or C, choose two." */
const CHOOSES_AFTER = new RegExp(`\\b${CHOOSES} (?:any )?(\\d+|${COUNT_WORDS.join("|")})(?: of (?:them|these|those))?\\W*$`, "i");

/** Reads how many of the choice's values a text says to take, in order: not a level, nor how many of something else. */
function countReader(choice: ListedChoice): (text: string) => number[] {
  const kinds = new Set(choice.kind === "proficiency" ? choice.values.map(value => value.category) : [choice.kind]);
  const own = Object.keys(NOUNS).filter(kind => kind !== "other" && (kinds.has(undefined) || kinds.has(kind as PcCatalogProficiency["kind"])));
  const foreign = Object.keys(NOUNS).filter(kind => !own.includes(kind));
  // The first noun soon after the number says what it counts.
  const near = "^(?: (?!(?:and|or|in|with|for)\\b)[\\w'’-]+){0,4}? ";
  const countsOwn = own.length > 0 ? new RegExp(`${near}(?:${nounsOf(own)})\\b`, "i") : undefined;
  const countsForeign = new RegExp(`${near}(?:${nounsOf(foreign)})\\b`, "i");
  return text => [...text.matchAll(NUMBER)].flatMap(({ 0: number, index }) => {
    const before = text.slice(0, index), after = text.slice(index + number.length);
    const mine = countsOwn?.exec(after)?.[0].length ?? Infinity, theirs = countsForeign.exec(after)?.[0].length ?? Infinity;
    const asks = theirs >= mine && !POOL_SIZE.test(before) && !/^ (?:or|to) /i.test(after) && !/\b(?:up to|at (?:least|most)|(?:more|less|fewer) than|(?:one|two|three|four) (?:or|to)) $/i.test(before)
      && (mine < Infinity || /^ (?:different |other |more )?(?:of|from|among)\b/i.test(after) || new RegExp(`\\b${CHOOSES} (?:any )?$`, "i").test(before));
    return asks ? [valueOf(number)] : [];
  });
}

/** Whether a sentence that lists the values asks for this many of them. */
function sentenceAsks(sentence: Sentence, at: number, list: string, count: number, read: (text: string) => number[]): boolean {
  const before = sentence.text.slice(0, at), after = sentence.text.slice(at + list.length);
  if (read(after).some(value => value !== count)) return false;
  const bare = !/\w/.test(before + after), last = CHOOSES_AFTER.exec(after)?.[1];
  const asked = read(before).at(-1) ?? read(sentence.intro ?? (bare ? sentence.previous : undefined) ?? "").at(-1) ?? (last ? valueOf(last) : undefined);
  if (asked !== undefined) return asked === count;
  // "Proficiency in A or B" asks for one without a number.
  return count === 1 && /\bor\b/i.test(list) && !SEVERAL.test(before) && !SEVERAL.test(after)
    && ![sentence.intro, sentence.previous, sentence.next].some(words => words && CHOOSES_SEVERAL.test(words));
}

/**
 * Abilities are also listed for other reasons ("Advantage on Intelligence, Wisdom, and Charisma saving throws"), so
 * their sentence must speak of what the choice gives.
 */
const subjectOf = (choice: ListedChoice) => choice.kind !== "ability" ? undefined
  : choice.amount !== undefined ? /\bincreas/i : choice.context === "spellcasting" ? /\bspellcasting ability\b|\bDC\b.*\bmodifier\b/i : undefined;

/** Asked only of a character who already has what the option gives. */
const REPLACEMENT = /\binstead\b|\bif you(?: are| have|['’]re|['’]ve)? already\b/i;

/** The questions a text asks. Each printed one answers one choice, so ask about the choices in their order. */
export function printedQuestions(sections: readonly PcCatalogSection[]): (choice: PcCatalogChoice) => boolean {
  const printed = sections.map(readSection);
  const sentences = printed.flatMap(section => section.sentences), tables = printed.flatMap(section => section.tables);
  const answered = new Set<string>();
  const take = (key: string) => !answered.has(key) && Boolean(answered.add(key));
  return choice => {
    if (!(choice.kind === "ability" || choice.kind === "skill" || choice.kind === "proficiency") || choice.values.length < 2) return false;
    const { complete, find } = listFinder(choice.values.map(value => value.label));
    const subject = subjectOf(choice), read = countReader(choice);
    const about = (words: string) => (subject === undefined || subject.test(words)) && REPLACEMENT.test(words) === (choice.substituteFor !== undefined);
    const listed = sentences.some((sentence, index) => {
      const list = about(`${sentence.intro ?? ""} ${sentence.text}`) ? find(sentence.text) : undefined;
      return list !== undefined && sentenceAsks(sentence, list.index, list[0], choice.count, read) && take(`sentence ${index}`);
    });
    return listed || tables.some((table, index) => table.columns.some((cells, column) => {
      if (!complete(cells)) return false;
      // A table asks nothing itself: its heading, the sentence before it or one that names it does.
      const naming = sentences.flatMap(({ text }) => {
        const at = table.names.map(name => text.toLowerCase().indexOf(`${name.toLowerCase()} table`)).find(found => found >= 0);
        return at === undefined ? [] : [{ text, asking: text.slice(0, at) }];
      });
      const asking = [table.headings[column], table.before ?? ""].map(text => ({ text, asking: text })).concat(naming).filter(({ text }) => about(text));
      const counts = asking.flatMap(({ asking: words }) => read(words));
      const asks = choice.count > 1 ? counts.includes(choice.count)
        : counts.every(value => value === 1) && !asking.some(({ text }) => SEVERAL.test(text)) && (counts.length > 0 || asking.some(({ text }) => /\bcho(?:ose|ice)\b/i.test(text)));
      return asks && take(`table ${index} ${choice.count}`);
    }));
  };
}
