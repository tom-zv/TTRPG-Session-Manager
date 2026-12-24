import {
  isTextSuggestion, type PcAbilityMinimums, type PcCatalogChoice, type PcCatalogEquipmentSuggestion, type PcCatalogLinkedOption, type PcCatalogOptionDetail,
  type PcCatalogProficiency, type PcCatalogResource, type PcCatalogSection,
} from "shared/DTO/pcCatalog/types.js";
import { fitsReferenceTag, importedAsWords, parseInlineTags, parseRichTextBlocks, stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { pcBranchChoices, pcUnavailableFeat } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { classTable } from "../editor/classTableModel.js";
import { ABILITY_WORDS, choiceLabel, choiceSummary } from "./optionFacts.js";

// What an option's Compendium page prints, and where. Pure: every name comes from the detail as this
// viewer reads it, so an option hidden from them is simply not here.

type Reference = PcCatalogOptionDetail["references"][number];

/** A line of the page: a bold label, then its words, which can hold mentions. */
export type PageLine = { key: string; label?: string; text?: string };

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The words of a name without its punctuation: "Magic Initiate (Cleric)" and "Magic Initiate – Cleric" are one feat. */
const nameWords = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}'’]+/gu, " ").trim();
const isSection = (title: string) => (section: PcCatalogSection) => section.title !== undefined && sameText(section.title, title);
const abilityWord = (ability: string) => ABILITY_WORDS[ability.trim().toLowerCase().slice(0, 3)] ?? ability;

// Choices

type AskedChoice = { line: PageLine; level?: number; choice?: PcCatalogChoice };

/** Every question the option asks, in the words of the option preview. */
function askedChoices(detail: PcCatalogOptionDetail): AskedChoice[] {
  const groups = pcBranchChoices(detail).map((group): AskedChoice => ({
    level: group.level,
    line: {
      key: group.key, label: group.label,
      ...(group.kind === "proficiency" && group.values.length > 0 ? { text: group.values.map(value => value.label).join(" or ") } : {}),
    },
  }));
  const unavailable = pcUnavailableFeat(detail);
  const choices = detail.choices.filter(choice => !choice.branch).map((choice): AskedChoice => {
    const bare = detail.kind === "species" && choice.kind === "feat" && choice.key === "custom-lineage-feat"
      && choice.count === 1 && !choice.filter.families.length && !choice.filter.sources?.length;
    return { choice, level: choice.level, line: { key: choice.key, label: choiceLabel(choice), ...(bare ? {} : { text: choiceSummary(choice) }) } };
  });
  return [...groups, ...(unavailable ? [{ line: { key: "unavailable-feat", label: unavailable } }] : []), ...choices];
}

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words that carry a list: a sentence, or a table's column with its heading before the cells. */
type Carrier = (words: string) => boolean;

/** Whether the printed text already lists all of these: in one sentence ("A, B or C") or in one column of a table. */
function textLists(text: string, labels: readonly string[], carries: Carrier = () => true): boolean {
  const all = new Set(labels.map(label => label.toLowerCase()));
  const complete = (found: readonly string[]) => new Set(found.map(entry => entry.trim().toLowerCase()).filter(entry => all.has(entry))).size === all.size;
  const word = `(?:${[...all].sort((a, b) => b.length - a.length).map(escaped).join("|")})`;
  const run = new RegExp(`\\b${word}(?:(?:\\s*[,;]\\s*(?:(?:or|and)\\s+)?|\\s+(?:or|and)\\s+)${word})*(?![\\w'’])`, "gi");
  return parseRichTextBlocks(text).some(block => {
    if (block.type === "table") return block.header.some((heading, column) => carries(heading) && complete(block.rows.map(row => row[column] ?? "")));
    const lines = block.type === "list" ? block.items : [block];
    return lines.flatMap(line => line.text.split(/(?<=[.!?])\s+/)).some(sentence => carries(sentence)
      && (sentence.match(run) ?? []).some(match => complete(match.match(new RegExp(word, "gi")) ?? [])));
  });
}

const says = (words: string, count: number) => new RegExp(`\\b(?:${count}|${COUNT_WORDS[count] ?? count})\\b`, "i").test(words);
const SEVERAL = new RegExp(`\\b(?:${COUNT_WORDS.slice(2).join("|")}|(?:choose|choice of|any) \\d+)\\b`, "i");

/**
 * Whether the text says what a finite choice asks: how many, and of what. Abilities are also listed for other
 * reasons ("Advantage on Intelligence, Wisdom, and Charisma saving throws"), so their sentence must speak of what
 * the choice gives. In doubt the choice stays: a repeated list costs less than a missing question.
 */
function answeredByText(choice: PcCatalogChoice, texts: readonly string[]): boolean {
  if (!(choice.kind === "ability" || choice.kind === "skill" || choice.kind === "proficiency") || choice.values.length < 2) return false;
  if (choice.count > 1 && !texts.some(text => says(text, choice.count))) return false;
  const subject = choice.kind !== "ability" ? undefined
    : choice.amount !== undefined ? /\bincreas/i : choice.context === "spellcasting" ? /\bspellcasting ability\b|\bDC\b.*\bmodifier\b/i : undefined;
  const carries: Carrier = words => (subject === undefined || subject.test(words))
    // One of a list the text says to take several from is another question.
    && (choice.count > 1 || says(words, 1) || !SEVERAL.test(words));
  return texts.some(text => textLists(text, choice.values.map(value => value.label), carries));
}

// A class's traits

type Training = PcCatalogProficiency["kind"];
const TRAINING: ReadonlyArray<{ kind: Training; label: string }> = [
  { kind: "skill", label: "Skills" }, { kind: "weapon", label: "Weapons" }, { kind: "tool", label: "Tools" },
  { kind: "armor", label: "Armor" }, { kind: "language", label: "Languages" }, { kind: "save", label: "Saving throws" },
];
/** A label the trait's own name already says. */
const PLAIN_TRAINING = /^choose (?:a |an |one )?(?:skill|weapon|tool|armor|language) proficienc(?:y|ies)$/i;
/** A label that says how many by itself. */
const COUNTED_LABEL = /^choose (?:a|an|one|1)\b/i;

function trainingChoiceText(choice: PcCatalogChoice): string {
  const label = "context" in choice ? choice.label : choiceLabel(choice);
  if (choice.kind !== "skill" && choice.kind !== "proficiency") return `${label}: ${choiceSummary(choice)}`;
  const values = choice.values.map(value => value.label).join(", ");
  if (choice.count === 1 && COUNTED_LABEL.test(label) && !PLAIN_TRAINING.test(label)) return `${label}: ${values}`;
  return `${PLAIN_TRAINING.test(label) ? "" : `${label}: `}Choose ${choice.count}: ${values}`;
}

const trainingOf = (choice: PcCatalogChoice): Training | undefined => {
  if (choice.kind === "skill") return "skill";
  const category = choice.kind === "proficiency" ? choice.values[0]?.category : undefined;
  return TRAINING.find(({ kind }) => kind === category)?.kind;
};

/** One row per kind of training: what is given, then what is chosen. A question of no such kind keeps its own row. */
function trainingLines(given: readonly PcCatalogProficiency[] | undefined, choices: readonly PcCatalogChoice[]): PageLine[] {
  const rows = TRAINING.flatMap(({ kind, label }): PageLine[] => {
    const parts = [
      (given ?? []).filter(entry => entry.kind === kind).map(entry => entry.label).join(", "),
      ...choices.filter(choice => trainingOf(choice) === kind).map(trainingChoiceText),
    ].filter(Boolean);
    return parts.length > 0 ? [{ key: kind, label, text: parts.join(". ") }] : [];
  });
  const rest = choices.filter(choice => trainingOf(choice) === undefined)
    .map(choice => ({ key: choice.key, label: choice.label, text: choiceSummary(choice) }));
  return [...rows, ...rest];
}

const contextOf = (choice: PcCatalogChoice | undefined) => choice && "context" in choice ? choice.context : undefined;

/** "Strength 13 or Dexterity 13": any one of the sets. */
const requirementText = (sets: readonly PcAbilityMinimums[]): string => sets
  .map(set => Object.entries(set).map(([ability, minimum]) => `${abilityWord(ability)} ${minimum}`).join(" and "))
  .filter(Boolean).join(" or ");

function primaryAbilityText({ primaryAbilities = [], multiclassRequirements = [] }: PcCatalogOptionDetail["metadata"]): string {
  // The requirements ask for the same abilities, and say whether one or all of them count.
  const all = multiclassRequirements.some(set => primaryAbilities.every(ability => set[ability] !== undefined));
  return primaryAbilities.map(abilityWord).join(all ? " and " : multiclassRequirements.length > 1 ? " or " : ", ");
}

/**
 * Text that prints alternatives in a row ("Choose A or B: (A) …; or (B) …"), one per line. Every word stays; a
 * marker inside a mention is left alone.
 */
export function alternativeLines(text: string): string[] {
  const starts = [...text.matchAll(/\(([A-Z])\)\s/g)].map(match => match.index)
    .filter(at => text.lastIndexOf("{", at) <= text.lastIndexOf("}", at));
  if (starts.length < 2) return [text];
  return [text.slice(0, starts[0]), ...starts.map((start, index) => text.slice(start, starts[index + 1]))]
    .map(line => line.trim()).filter(Boolean);
}

function equipmentEntry(entry: PcCatalogEquipmentSuggestion): string {
  const { quantity = 1 } = entry;
  // A shown name can hold the number itself ("Arrows (20)").
  const count = quantity > 1 && !new RegExp(`\\b${quantity}\\b`).test(entry.displayName ?? "") ? `${quantity} ` : "";
  if (isTextSuggestion(entry)) {
    const words = entry.displayName ?? entry.label;
    return `${count}${words}${entry.rollLabel && !words.includes(entry.rollLabel) ? ` (${entry.rollLabel})` : ""}`;
  }
  const shown = entry.displayName ?? entry.label ?? entry.name;
  const tag = [entry.name, entry.source, shown].every(fitsReferenceTag)
    ? `{@item ${entry.name}|${entry.source}${shown === entry.name ? "" : `|${shown}`}}` : shown;
  return `${count}${tag}${entry.rollLabel ? ` (${entry.rollLabel})` : ""}`;
}

/** Starting equipment a class stores as entries only (2014): one line per pack, its alternatives in a row. */
function equipmentLines(entries: readonly PcCatalogEquipmentSuggestion[]): string[] {
  const packs = Map.groupBy(entries, entry => entry.pack);
  const lines = [...packs.values()].map(pack => [...Map.groupBy(pack, entry => entry.group ?? "")]
    .map(([group, given]) => `${group ? `(${group}) ` : ""}${given.map(equipmentEntry).join(", ")}`));
  // One pack is a choice of packages, printed below each other; several are one choice each.
  return packs.size <= 1 ? lines.flat() : lines.map(alternatives => alternatives.join(" or "));
}

const EQUIPMENT = "Starting equipment";

/** A class's core traits, in the order the book prints them. */
function coreTraits(detail: PcCatalogOptionDetail, choices: readonly PcCatalogChoice[]): { rows: PageLine[]; equipment: string[] } {
  const { metadata, sections } = detail;
  const casting = metadata.spellcasting?.progression === "none" ? undefined : metadata.spellcasting?.ability ?? metadata.spellcastingAbility;
  const row = (key: string, label: string, text: string | undefined): PageLine[] => text ? [{ key, label, text }] : [];
  const printed = sections.filter(isSection(EQUIPMENT));
  return {
    rows: [
      ...row("primary", "Primary ability", primaryAbilityText(metadata)),
      ...row("hit-die", "Hit Die", metadata.hitDie && `${metadata.hitDie.count === 1 ? "" : metadata.hitDie.count}d${metadata.hitDie.faces}`),
      ...row("saves", "Saving throws", metadata.savingThrows?.map(abilityWord).join(", ")),
      ...trainingLines(metadata.startingProficiencies, choices.filter(choice => contextOf(choice) === "starting")),
      ...row("casting", "Spellcasting", casting && abilityWord(casting)),
      ...row("subclass", "Subclass", metadata.subclassEntryLevel === undefined ? undefined : `Level ${metadata.subclassEntryLevel}`),
    ],
    equipment: printed.length > 0 ? printed.flatMap(section => alternativeLines(section.text)) : equipmentLines(metadata.equipmentSuggestions ?? []),
  };
}

// The level table

export type LevelTableRow = { level: number; proficiency: string; features: PcCatalogLinkedOption[]; cells: string[] };
export type LevelTableModel = {
  /** Whether the option lists features and the Proficiency Bonus: a class does, a subclass has its own values only. */
  full: boolean;
  columns: { key: string; label: string; /** Read out in full where the heading is short. */ title?: string }[];
  rows: LevelTableRow[];
};

const EMPTY = "—";
const ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th"];
const countCell = (count: number | undefined) => count ? String(count) : EMPTY;

/** A resource's maximum at a level. One that adds an ability modifier says so: the page knows no character. */
function resourceCell({ capacity }: PcCatalogResource, computed: number, level: number, proficiency: number): string {
  if (capacity.kind === "table" && capacity.unlimitedFrom !== undefined && level >= capacity.unlimitedFrom) return "Unlimited";
  if (capacity.kind !== "formula" || !capacity.ability) return countCell(computed);
  const base = Math.floor((capacity.by === "proficiency" ? proficiency : level) * capacity.factor) + (capacity.plus ?? 0);
  const times = capacity.abilityTimes ?? 1;
  const modifier = `${times === 1 ? "" : `${times} × `}${capacity.ability.toUpperCase()}`;
  return `${base ? `${base} + ` : ""}${modifier}${capacity.minimum ? ` (minimum ${capacity.minimum})` : ""}`;
}

/** The table of a class (levels 1 to 20) or a subclass (from its first level), or none when it would print nothing. */
function levelTable(detail: PcCatalogOptionDetail): LevelTableModel | undefined {
  const { metadata } = detail;
  const full = detail.kind === "class";
  const progression = detail.references.filter(reference => reference.relation === "progression");
  const table = classTable({
    kind: detail.kind, references: [], spellcasting: metadata.spellcasting, resources: metadata.resources, subclassEntryLevel: metadata.subclassEntryLevel,
  });
  const casting = metadata.spellcasting;
  // A count that depends on an ability modifier is a sentence of the Spellcasting feature, not a column.
  const spells = casting?.countByLevel ? table.columns.spells : undefined;
  const slots = Array.from({ length: table.columns.slotLevels }, (_, index) => index);
  // A resource the rules hold under the same name is the one that follows an edit.
  const stored = (metadata.tableColumns ?? []).filter(({ label }) => !table.columns.resources.some(resource => sameText(resource.label, label)));
  const movement = metadata.unarmoredMovementByLevel;
  const columns: LevelTableModel["columns"] = [
    ...table.columns.resources.map(({ key, label }) => ({ key: `resource-${key}`, label })),
    ...stored.map(({ label }, index) => ({ key: `column-${index}`, label })),
    ...(movement ? [{ key: "movement", label: "Unarmored Movement" }] : []),
    ...(table.columns.cantrips ? [{ key: "cantrips", label: "Cantrips" }] : []),
    ...(spells ? [{ key: "spells", label: spells === "Known" ? "Spells Known" : "Prepared Spells" }] : []),
    ...(table.columns.pact ? [{ key: "pact", label: "Spell Slots" }, { key: "pact-level", label: "Slot Level" }] : []),
    ...slots.map(index => ({ key: `slot-${index}`, label: ORDINALS[index], title: `Level ${index + 1} spell slots` })),
  ];
  if (columns.length === 0 && !(full && progression.some(reference => reference.level !== undefined))) return undefined;
  const levels = progression.flatMap(reference => reference.level ?? []);
  const from = full ? 1 : metadata.subclassEntryLevel ?? detail.level ?? (levels.length > 0 ? Math.min(...levels) : 1);
  return {
    full,
    columns,
    rows: table.rows.filter(row => row.level >= from).map(row => ({
      level: row.level,
      proficiency: `+${row.proficiency}`,
      features: full ? progression.filter(reference => reference.level === row.level).map(reference => reference.option) : [],
      cells: [
        ...(metadata.resources ?? []).map((resource, index) => resourceCell(resource, row.resources[index], row.level, row.proficiency)),
        ...stored.map(({ cells }) => cells[row.level - 1] || EMPTY),
        ...(movement ? [feet(movement[Math.min(row.level, movement.length) - 1])] : []),
        ...(table.columns.cantrips ? [countCell(row.cantrips)] : []),
        ...(spells ? [countCell(row.spells)] : []),
        ...(table.columns.pact ? [countCell(row.pact?.slots), countCell(row.pact?.slots ? row.pact.slotLevel : 0)] : []),
        ...slots.map(index => countCell(row.slots[index])),
      ],
    })),
  };
}

const feet = (bonus: number | undefined) => bonus ? `+${bonus} ft.` : EMPTY;

// Features and choices by level

export type LevelGroup = {
  level: number;
  /** Each option once, at its first level, with the later ones. */
  features: { option: PcCatalogLinkedOption; later: number[] }[];
  choices: PageLine[];
};

function levelGroups(references: readonly { option: PcCatalogLinkedOption; level: number }[], choices: readonly AskedChoice[]): LevelGroup[] {
  const groups = new Map<number, LevelGroup>();
  const at = (level: number) => {
    const group = groups.get(level) ?? { level, features: [], choices: [] };
    groups.set(level, group);
    return group;
  };
  const levels = Map.groupBy(references, reference => reference.option.id);
  for (const same of levels.values()) {
    const [first, ...later] = [...new Set(same.map(reference => reference.level))].sort((a, b) => a - b);
    at(first).features.push({ option: same[0].option, later });
  }
  const printed = new Map<string, number>();
  for (const { line, level, choice } of [...choices].sort((a, b) => (a.level ?? 0) - (b.level ?? 0))) {
    if (level === undefined) continue;
    // A list asked again at a later level (Weapon Mastery at 4, 10 and 16) is printed once.
    const list = choice && "values" in choice && choice.kind !== "weightedAbility" && choice.values.length > 1
      ? JSON.stringify([choice.kind, choice.label, choice.values.map(value => value.label)]) : undefined;
    const before = list === undefined ? undefined : printed.get(list);
    if (list !== undefined && before === undefined) printed.set(list, level);
    at(level).choices.push(before !== undefined && choice && "count" in choice
      ? { ...line, text: `Choose ${choice.count} from the list at level ${before}` } : line);
  }
  return [...groups.values()].sort((a, b) => a.level - b.level);
}

// Printed text

export type PageBlock =
  | { type: "text"; section: PcCatalogSection }
  /** Short titled sections in a row, as a background prints its scores, skills and equipment. */
  | { type: "rows"; rows: PageRow[] };
export type PageRow = { label: string; lines: string[]; /** The option all of the row's words name. */ option?: PcCatalogLinkedOption };

const BACKGROUND_ROWS = /^(?:ability scores?|feat|skill proficienc(?:y|ies)|tool proficienc(?:y|ies)|languages?|equipment)$/i;

function backgroundBlocks(detail: PcCatalogOptionDetail): PageBlock[] {
  const blocks: PageBlock[] = [];
  const grants = detail.references.filter(reference => reference.relation === "grant");
  for (const section of detail.sections) {
    const parsed = parseRichTextBlocks(section.text);
    if (!section.title || !BACKGROUND_ROWS.test(section.title) || parsed.length !== 1 || parsed[0].type !== "paragraph" || parsed[0].lead !== undefined) {
      blocks.push({ type: "text", section });
      continue;
    }
    // "Magic Initiate (Cleric)": the words name the granted feat itself, while their mention names the feat without its qualification.
    const option = grants.find(grant => nameWords(grant.option.name) === nameWords(stripInlineTags(section.text)))?.option;
    const row: PageRow = { label: section.title, lines: alternativeLines(section.text), ...(option ? { option } : {}) };
    const previous = blocks.at(-1);
    if (previous?.type === "rows") previous.rows.push(row);
    else blocks.push({ type: "rows", rows: [row] });
  }
  return blocks;
}

/** The options the printed text links: each names its book and kind, as an import writes them. */
function linkedInText(blocks: readonly PageBlock[]): (option: PcCatalogLinkedOption) => boolean {
  const texts = blocks.flatMap(block => block.type === "text" ? [block.section.text] : block.rows.flatMap(row => row.option ? [] : row.lines));
  const tokens = texts.flatMap(text => parseInlineTags(text)).filter(token => token.type === "option");
  return option => tokens.some(token => sameText(token.name, option.name) && token.kind === option.kind
    && token.source !== undefined && sameText(token.source, option.source));
}

// The page

export type OptionPageModel = {
  traits?: { rows: PageLine[]; equipment: string[] };
  multiclass?: PageLine[];
  table?: LevelTableModel;
  blocks: PageBlock[];
  /** A species' type, which stands before its size and speed. */
  creatureType?: string;
  levels: LevelGroup[];
  choices: PageLine[];
  /** Lineages the option names itself. */
  lineages: PcCatalogLinkedOption[];
  seeAlso: Reference[];
};

/** The feature of the subclass's own name, which holds its introduction. */
export const ownFeature = (detail: PcCatalogOptionDetail): Reference | undefined => detail.kind !== "subclass" ? undefined
  : detail.references.filter(reference => reference.relation === "progression" && sameText(reference.option.name, detail.name))
    .sort((a, b) => (a.level ?? 0) - (b.level ?? 0))[0];

/** `own`: a subclass's own feature as this viewer reads it, once it has loaded. Its text is then printed, and the features it lists stand at its level. */
export function optionPage(detail: PcCatalogOptionDetail, own?: PcCatalogOptionDetail): OptionPageModel {
  const isClass = detail.kind === "class";
  const byLevel = isClass || detail.kind === "subclass";
  const asked = askedChoices(detail);
  const starting = isClass ? asked.flatMap(({ choice }) => choice && contextOf(choice) === "starting" ? [choice] : []) : [];
  const multiclassing = isClass ? asked.flatMap(({ choice }) => choice && contextOf(choice) === "multiclass" ? [choice] : []) : [];
  const elsewhere = new Set<PcCatalogChoice>([...starting, ...multiclassing]);

  const creatureType = detail.kind === "species" ? detail.sections.find(isSection("Creature Type")) : undefined;
  const sections = detail.sections.filter(section => section !== creatureType && !(isClass && isSection(EQUIPMENT)(section)));
  const blocks: PageBlock[] = detail.kind === "background" ? backgroundBlocks(detail) : sections.map(section => ({ type: "text", section }));

  const ownReference = own && ownFeature(detail);
  const leveled = !byLevel ? [] : [
    ...detail.references.filter(reference => reference !== ownReference && reference.relation !== "parent"),
    ...(own && ownReference ? own.references.filter(reference => reference.relation === "feature")
      .map(reference => ({ ...reference, level: reference.level ?? reference.option.level ?? ownReference.level })) : []),
  ].flatMap(({ option, level }) => level === undefined ? [] : [{ option, level }]);

  const texts = detail.sections.map(({ title, text }) => importedAsWords(stripInlineTags(title ? `${title}. ${text}` : text)))
    .concat(detail.sections.map(section => stripInlineTags(section.text)));
  const open = asked.filter(({ choice, level }) => !(choice && elsewhere.has(choice)) && !(byLevel && level !== undefined));
  const lineages = detail.kind === "species" || detail.kind === "lineage"
    ? detail.references.filter(reference => reference.relation === "variant").map(reference => reference.option) : [];
  const placedInText = linkedInText(blocks);
  const placed = new Set([
    ...leveled.map(({ option }) => option.id), ...(ownReference ? [ownReference.option.id] : []), ...lineages.map(option => option.id),
    ...blocks.flatMap(block => block.type === "rows" ? block.rows.flatMap(row => row.option?.id ?? []) : []),
    ...(detail.parent ? [detail.parent.id] : []),
  ]);
  const seen = new Set<number>();
  const seeAlso = [...detail.references].sort((a, b) => (a.level ?? 0) - (b.level ?? 0)).filter(({ option }) => {
    if (placed.has(option.id) || placedInText(option) || seen.has(option.id)) return false;
    seen.add(option.id);
    return true;
  });

  const requirements = requirementText(detail.metadata.multiclassRequirements ?? []);
  const gained = trainingLines(detail.metadata.multiclassProficiencies, multiclassing);
  return {
    ...(isClass ? { traits: coreTraits(detail, starting) } : {}),
    ...(isClass && (requirements || gained.length > 0)
      ? { multiclass: [...(requirements ? [{ key: "requires", label: "Requires", text: requirements }] : []), ...gained] } : {}),
    ...(byLevel ? { table: levelTable(detail) } : {}),
    blocks,
    ...(creatureType ? { creatureType: creatureType.text } : {}),
    levels: levelGroups(leveled, byLevel ? asked.filter(({ choice }) => !(choice && elsewhere.has(choice))) : []),
    choices: open.flatMap(({ line, choice }) => {
      if (!choice) return [line];
      // The lineages have their own list below.
      if (choice.kind === "lineage" && choice.count === 1 && choice.options.length > 0 && choice.options.every(option => lineages.some(({ id }) => id === option.id))) return [];
      if (answeredByText(choice, texts)) return [];
      // A background's scores stand in their row; what they rise by does not.
      if (choice.kind === "weightedAbility" && texts.some(text => textLists(text, choice.values.map(value => value.label)))) {
        return [{ ...line, text: choice.distributions.map(entry => entry.map(weight => `+${weight}`).join("/")).join(" or ") }];
      }
      return [line];
    }),
    lineages,
    seeAlso,
  };
}

/** Whether the option can have spells of its own on a list. An official Fighter prints none, so its page offers none. */
export function mayHaveSpellList({ kind, origin, metadata }: PcCatalogOptionDetail): boolean {
  if (kind !== "class" && kind !== "subclass") return false;
  return origin !== "imported" || Boolean(metadata.spellcastingAbility || metadata.spellLists?.length || metadata.spellGroups?.length)
    || (metadata.spellcasting !== undefined && metadata.spellcasting.progression !== "none");
}
