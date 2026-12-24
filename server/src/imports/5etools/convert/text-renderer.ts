import { ABILITY_NAMES } from "./constants.js";
import { asArray, asNumber, asString, isRecord } from "./primitives.js";
import type { PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import type { RuleKind } from "shared/DTO/dnd5eLibrary/types.js";
import { fitsReferenceTag, formatReferenceTag, formatTableRow, type ReferenceToken } from "shared/domain/dnd5e/richText.js";

/** The stored rule a tag ("condition", "action", …) with this body opens, or undefined when it stays words. */
export type RuleLookup = (tag: string, body: string) => { kind: RuleKind; name: string; source: string } | undefined;

/** The stored creature a mention opens, by the body of its tag, or undefined when it stays words. */
export type CreatureLookup = (body: string) => { name: string; source: string } | undefined;

/** The stored option a mention opens, by its tag ("feat", "classfeature", …) and body, or undefined when it stays words. */
export type OptionLookup = (tag: string, body: string) => { key: string; kind: PcCatalogKind; name: string; source: string } | undefined;

/** What the mentions of descriptive text open. A kind without a lookup stays words. */
export interface TextLinks {
  rule?: RuleLookup;
  creature?: CreatureLookup;
  option?: OptionLookup;
}

export interface RenderOptions {
  // Tags written back in canonical form instead of rendered, e.g. ["spell"] -> "{@spell Fireball|XPHB}".
  keepTags?: readonly string[];
  // Tags around other tags resolve too. Only option text asks for it: stored spell and item text stays as it is.
  nested?: boolean;
  // Rule, condition, creature and option tags become links to the printing these find, around the words they would
  // read as. Only descriptive text asks for it: names, lead-ins, triggers and rule fields stay words.
  links?: TextLinks;
}

// Descriptive text: spell and item references stay tags so the app can link them.
export const DESCRIPTION_TEXT_OPTIONS: RenderOptions = { keepTags: ["spell", "item"] };

// The source a kept tag means when it names none, as the 5etools renderer reads it: "{@item potion
// of healing}" is the DMG printing. A spell without a source stays unqualified (resolveSpell decides).
const DEFAULT_TAG_SOURCES: Readonly<Record<string, string>> = { item: "DMG" };

// The pipe part holding a tag's display text, where it is not the third.
const DISPLAY_PARTS: Readonly<Record<string, number>> = {
  card: 3, // name|set|source|display
  deity: 3, // name|pantheon|source|display
  quickref: 4, // name|source|chapter|section|display
  subclass: 4, // name|class|classSource|source|display
  classfeature: 5, // name|class|classSource|level|source|display
  subclassfeature: 7, // name|class|classSource|subclass|subclassSource|level|source|display
};

const ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"];

const TAG = /\{@([a-zA-Z0-9]+)(?: ([^{}]*?))?\}/g;
// Holds a kept tag while the tags around it resolve, as a tag cannot be matched with braces inside it.
const HELD = /\uE000(\d+)\uE000/g;

// Innermost first, until none is left: "{@note see {@spell Light}}" reads "see {@spell Light}".
function resolveTags(value: string, { keepTags = [], nested = false, links }: RenderOptions): string {
  const held: string[] = [];
  const restore = (text: string): string => text.replace(HELD, (_match, index: string) => restore(held[Number(index)] ?? ""));
  let text = value;
  let previous: string;
  do {
    previous = text;
    text = text.replace(TAG, (_match, tag: string, body = "") => {
      const kept = keepTags.includes(tag.toLowerCase()) ? keepTag(tag, body) : links && linkTag(tag, body, links);
      return kept === undefined ? renderTag(tag, body) : `\uE000${held.push(kept) - 1}\uE000`;
    });
  } while (nested && text !== previous);
  return restore(text);
}

export function render5eToolsText(value: string, options: RenderOptions = {}): string {
  const text = value
    .replace(/\{@h\}/gi, "Hit: ")
    .replace(/\{@recharge(?: ([^}]+))?\}/gi, (_match, recharge: string | undefined) => {
      const min = recharge?.trim();
      return `(Recharge ${min ? `${min}-6` : "6"})`;
    });
  return resolveTags(text, options)
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:)])/g, "$1")
    .replace(/\(\s+/g, "(")
    .trim();
}

export function renderEntryList(value: unknown, options: RenderOptions = {}): string[] {
  return asArray(value)
    .map(entry => renderEntry(entry, options))
    .filter(entry => entry.length > 0);
}

export function renderEntry(value: unknown, options: RenderOptions = {}): string {
  if (typeof value === "string") return render5eToolsText(value, options);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(entry => renderEntry(entry, options)).filter(Boolean).join("\n");
  if (!isRecord(value)) return "";

  const name = asString(value.name);
  const prefix = name ? `${render5eToolsText(name)}. ` : "";

  if (value.entries !== undefined) return `${prefix}${renderEntryList(value.entries, options).join("\n")}`.trim();
  if (value.entry !== undefined) return `${prefix}${renderEntry(value.entry, options)}`.trim();
  if (value.items !== undefined) return `${prefix}${renderEntryList(value.items, options).join("\n")}`.trim();
  if (value.rows !== undefined) return `${prefix}${renderRows(value.rows, options)}`.trim();
  if (value.caption !== undefined) return render5eToolsText(String(value.caption), options);

  return "";
}

export interface BlockOptions {
  // Tags kept in running text, and in the bold lead-ins, which the reader prints as plain strings.
  text: RenderOptions;
  label: RenderOptions;
  warnings: string[];
  // Option text only, as above: a table's footnotes, lead-ins without a doubled "Name:.", and lists
  // or tables inside a list item kept as blocks.
  complete?: boolean;
  // Items and spells: a list item holding a list or table stays in its list up to that block, so the
  // list keeps its printed length. Option text leaves the list instead.
  keepListLead?: boolean;
  // The text standing for an embedded stat block; without one its name is kept and a warning raised.
  statblock?: (entry: Record<string, unknown>) => string | undefined;
}

// Entry types that only group what they hold.
const GROUP_TYPES = new Set(["entries", "section", "inset", "options"]);

// 5etools entries -> rich text blocks (shared/domain/dnd5e/richText.ts), separated by a blank line.
export function renderEntryBlocks(value: unknown, options: BlockOptions): string {
  return (Array.isArray(value) ? value : [value]).flatMap(entry => entryBlocks(entry, options)).filter(Boolean).join("\n\n");
}

function entryBlocks(entry: unknown, options: BlockOptions): string[] {
  if (typeof entry === "string") return [render5eToolsText(entry, options.text)];
  if (typeof entry === "number") return [String(entry)];
  if (Array.isArray(entry)) return entry.flatMap(child => entryBlocks(child, options));
  if (!isRecord(entry)) return [];

  const type = asString(entry.type);
  if (type === undefined ? entry.entries !== undefined : GROUP_TYPES.has(type)) return namedBlocks(entry, options);
  switch (type) {
    case "list":
      return listBlocks(entry, options);
    case "item":
      return options.complete && isStructuredItem(entry) ? namedBlocks(entry, options) : [listItemText(entry, options)];
    case "table":
      return [renderTable(entry, options), ...(options.complete ? asArray(entry.footnotes).flatMap(note => entryBlocks(note, options)) : [])];
    case "abilityDc":
      return [`${asString(entry.name) ?? "Spell"} save DC = 8 + your proficiency bonus + ${abilityModifier(entry)}`];
    case "abilityAttackMod":
      return [`${asString(entry.name) ?? "Spell"} attack modifier = your proficiency bonus + ${abilityModifier(entry)}`];
    case "quote":
      if (options.complete) {
        const by = asString(entry.by);
        return [...namedBlocks(entry, options), ...(by ? [`— ${render5eToolsText(by, options.text)}`] : [])];
      }
      return looseBlocks(entry, type, options);
    case "statblock": {
      const text = options.statblock?.(entry);
      if (text) return [text];
      options.warnings.push(`Stat block "${asString(entry.name) ?? "unknown"}" kept as its name.`);
      return [`Stat block: ${render5eToolsText(asString(entry.name) ?? "unknown")}`];
    }
    default:
      return looseBlocks(entry, type, options);
  }
}

function looseBlocks(entry: Record<string, unknown>, type: string | undefined, options: BlockOptions): string[] {
  const text = (renderEntry(entry, options.text) || looseWords(entry, options.text)).replace(/\s*\n\s*/g, " ");
  if (type !== undefined) options.warnings.push(`Unhandled entry type "${type}" rendered as plain text.`);
  return text ? [text] : [];
}

// A named group leads with its name, in the first paragraph when that is one.
function namedBlocks(entry: Record<string, unknown>, options: BlockOptions): string[] {
  const children = asArray(entry.entries ?? entry.entry).flatMap(child => entryBlocks(child, options)).filter(Boolean);
  const name = asString(entry.name);
  if (!name) return children;
  const lead = `**${leadName(name, options)}.**`;
  const [first, ...rest] = children;
  return first !== undefined && !isStructuredBlock(first) ? [`${lead} ${first}`, ...rest] : [lead, ...children];
}

const leadName = (name: string, options: BlockOptions) => {
  const text = render5eToolsText(name, options.label);
  return options.complete ? text.replace(/[.:]$/, "") : text;
};

// A list, a table (with or without its caption line) or a paragraph that already has a lead-in.
const isStructuredBlock = (block: string) => block.startsWith("- ") || block.startsWith("|") || block.startsWith("**") || block.includes("\n");

const isStructuredEntry = (child: unknown): boolean => isRecord(child) && (child.type === "list" || child.type === "table");

const isStructuredItem = (item: unknown): boolean => isRecord(item)
  && asArray(item.entries ?? item.entry).some(isStructuredEntry);

// The text format has no nested blocks: nested lists join their parent, and an item holding a list or
// table stands between the list's halves.
function listBlocks(list: Record<string, unknown>, options: BlockOptions): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length) blocks.push(lines.join("\n"));
    lines = [];
  };
  const add = (item: unknown) => {
    if (isRecord(item) && item.type === "list") {
      asArray(item.items).forEach(add);
    } else if (options.keepListLead && isRecord(item) && item.type !== "table" && isStructuredItem(item)) {
      const children = asArray(item.entries ?? item.entry);
      const from = children.findIndex(isStructuredEntry);
      const text = listItemText({ ...item, entry: undefined, entries: children.slice(0, from) }, options);
      if (text) lines.push(`- ${text}`);
      flush();
      blocks.push(...children.slice(from).flatMap(child => entryBlocks(child, options)));
    } else if (isRecord(item) && (item.type === "table" || (options.complete && isStructuredItem(item)))) {
      flush();
      blocks.push(...entryBlocks(item, options));
    } else {
      const text = listItemText(item, options);
      if (text) lines.push(`- ${text}`);
    }
  };
  asArray(list.items).forEach(add);
  flush();
  return blocks;
}

function listItemText(item: unknown, options: BlockOptions): string {
  if (typeof item === "string") return render5eToolsText(item, options.text);
  if (!isRecord(item)) return "";
  const name = asString(item.name);
  const body = asArray(item.entries ?? item.entry)
    .map(child => typeof child === "string" ? render5eToolsText(child, options.text) : renderEntry(child, options.text))
    .join(" ")
    .replace(/\s*\n\s*/g, " ");
  return name ? `**${render5eToolsText(name, options.label).replace(/[.:]$/, "")}.** ${body}`.trim() : body;
}

function renderTable(table: Record<string, unknown>, options: BlockOptions): string {
  const rows = asArray(table.rows)
    .map(row => asArray(isRecord(row) ? row.row : row).map(cell => renderCell(cell, options)));
  const columnCount = Math.max(asArray(table.colLabels).length, ...rows.map(row => row.length));
  const labels = asArray(table.colLabels).map(label => render5eToolsText(asString(label) ?? "", options.text));
  const header = labels.length > 0 ? labels : Array.from({ length: columnCount }, () => "");
  const caption = asString(table.caption);

  return [
    ...(caption ? [render5eToolsText(caption, options.text)] : []),
    formatTableRow(header),
    ...rows.map(formatTableRow),
  ].join("\n");
}

// Cells are strings, or {type: "cell", roll: {exact} | {min, max}} for dice tables.
function renderCell(cell: unknown, options: BlockOptions): string {
  const flat = (text: string) => text.replace(/\s*\n\s*/g, " ");
  if (isRecord(cell) && cell.entry !== undefined) return flat(renderEntry(cell.entry, options.text));
  if (isRecord(cell) && isRecord(cell.roll)) {
    const exact = asNumber(cell.roll.exact);
    if (exact !== undefined) return String(exact);
    return `${asNumber(cell.roll.min) ?? ""}-${asNumber(cell.roll.max) ?? ""}`;
  }
  return flat(typeof cell === "string" ? render5eToolsText(cell, options.text) : renderEntry(cell, options.text));
}

function abilityModifier(entry: Record<string, unknown>): string {
  const names = asArray(entry.attributes).flatMap(value => {
    const code = asString(value);
    return code ? [code === "spellcasting" ? "spellcasting ability" : ABILITY_NAMES[code] ?? code] : [];
  });
  return `your ${names.join(" or ") || "spellcasting ability"} modifier`;
}

// The words of a record no case knows, so an unknown shape never reads as nothing.
function looseWords(value: unknown, options: RenderOptions): string {
  if (typeof value === "string") return render5eToolsText(value, options);
  const children = Array.isArray(value) ? value : isRecord(value) ? Object.entries(value).flatMap(([key, child]) => key === "type" ? [] : [child]) : [];
  return children.map(child => looseWords(child, options)).filter(Boolean).join(" ");
}

export function combineNotes(...notes: Array<string | undefined>): string | undefined {
  const combined = notes
    .filter((note): note is string => Boolean(note))
    .map(note => render5eToolsText(note))
    .join(" ");

  return combined || undefined;
}

// "{@spell fireball|xphb|Fireball}" -> "{@spell fireball|xphb|Fireball}"; "{@spell Fireball||Fireball}" -> "{@spell Fireball}";
// "{@item longsword||sword}" -> "{@item longsword|DMG|sword}"
function keepTag(tag: string, body: string): string {
  const kind = tag.toLowerCase();
  const [name = "", authoredSource = "", display = ""] = body.split("|").map(part => part.trim());
  if (!name) return "";
  const source = authoredSource || (DEFAULT_TAG_SOURCES[kind] ?? "");
  const parts = [name];
  const hasDisplay = display !== "" && display !== name;
  if (source || hasDisplay) parts.push(source);
  if (hasDisplay) parts.push(display);
  return `{@${kind} ${parts.join("|")}}`;
}

// "{@action Dodge}" -> "{@rule Dodge|XPHB|action}"; "{@condition Prone|XPHB}" -> "{@condition prone|XPHB|Prone}",
// as a condition is named by its vocabulary code; "{@creature goblin||goblins}" -> "{@creature Goblin Warrior|XMM|goblins}";
// "{@feat tough||Tough feat}" -> "{@option Tough|XPHB|feat|Tough feat}".
function linkTag(tag: string, body: string, { rule, creature, option }: TextLinks): string | undefined {
  const type = tag.toLowerCase();
  const target = linkTarget(type, body, { rule, creature, option });
  const words = target && renderTag(tag, body);
  // Words that hold a kept tag, or a character of the format, cannot stand inside another tag.
  if (!target || !words || /\uE000/.test(words) || !fitsReferenceTag(words + target.name)) return undefined;
  return formatReferenceTag(words === target.name ? target : { ...target, display: words });
}

function linkTarget(tag: string, body: string, { rule, creature, option }: TextLinks): ReferenceToken | undefined {
  if (tag === "creature") {
    const target = creature?.(body);
    return target && { type: "creature", ...target };
  }
  const opened = rule?.(tag, body);
  if (opened) {
    const { kind, name, source } = opened;
    return kind === "condition" ? { type: "condition", name: name.toLowerCase(), source } : { type: "rule", kind, name, source };
  }
  const named = option?.(tag, body);
  return named && { type: "option", kind: named.kind, name: named.name, source: named.source };
}

function renderTag(tag: string, body: string): string {
  switch (tag.toLowerCase()) {
    case "hit":
      // The source text supplies any "to hit" wording ("{@hit 9}, reach 5 ft." / "{@hit 9} to hit with spell attacks").
      return body.startsWith("+") || body.startsWith("-") ? body : `+${body}`;
    case "hityourspellattack":
      // {@hitYourSpellAttack} or {@hitYourSpellAttack display}, for summons that use the caster's bonus
      return pipePart(body, 0) || "your spell attack modifier";
    case "dc":
      return `DC ${body}`;
    case "dcyourspellsave":
      return pipePart(body, 0) || "your spell save DC";
    case "damage":
    case "dice":
      return pipePart(body, 0);
    case "scaledice":
    case "scaledamage":
      // {@scaledamage 8d6|3-9|1d6}: base dice | slot levels | amount added per level
      return pipePart(body, 2) || pipePart(body, 0);
    case "chance":
      // {@chance 25|||Random reading!|Regular reading}
      return `${pipePart(body, 0)} percent`;
    case "skillcheck":
      return renderSkillCheckTag(body);
    case "adventure":
    case "book":
    case "filter":
      // {@book display|source|chapter|section}, {@adventure ...} alike, {@filter display|page|filters...}
      return pipePart(body, 0);
    case "atk":
      return renderAttackTag(body, "Attack:");
    case "atkr":
      return renderAttackTag(body, "Attack Roll:");
    case "hom":
      return "Hit or Miss: ";
    case "acttrigger":
      return "Trigger:";
    case "actresponse":
      // {@actResponse d} runs straight into the saving throw that follows it
      return body.includes("d") ? "Response\u2014" : "Response:";
    case "actsave":
      return `${ABILITY_NAMES[body.trim().toLowerCase()] ?? body} Saving Throw:`;
    case "actsavefail":
      // {@actSaveFail 2} -> "Second Failure:"
      return body ? `${ORDINALS[Number(body) - 1] ?? body} Failure:` : "Failure:";
    case "actsavefailby":
      return `Failure by ${pipePart(body, 0)} or More:`;
    case "actsavesuccess":
      return "Success:";
    case "actsavesuccessorfail":
      return "Failure or Success:";
    default:
      // Mostly {@tag name|source|display}; DISPLAY_PARTS lists the tags with more parts before the display text.
      return pipePart(body, DISPLAY_PARTS[tag.toLowerCase()] ?? 2) || pipePart(body, 0);
  }
}

const ATTACK_RANGES: Readonly<Record<string, string>> = { m: "Melee", r: "Ranged", g: "Magical", a: "Area" };
const ATTACK_KINDS: Readonly<Record<string, string>> = { w: "Weapon", s: "Spell", p: "Power" };

// Attack tags as 5etools renders them: "mw" -> "Melee Weapon Attack:", "ms,rs" -> "Melee or Ranged Spell
// Attack:". A letter shared by several groups is kept only in the last.
function renderAttackTag(body: string, suffix: "Attack:" | "Attack Roll:"): string {
  const groups = body.toLowerCase().split(",").map(group => group.trim()).filter(Boolean).map(group => [...group]);
  const seen = new Set(groups.at(-1));
  for (let i = groups.length - 2; i >= 0; i--) {
    groups[i] = (groups[i] ?? []).filter(letter => {
      const unseen = !seen.has(letter);
      seen.add(letter);
      return unseen;
    });
  }

  const words = groups.map(letters => {
    const range = Object.keys(ATTACK_RANGES).find(key => letters.includes(key));
    const kind = Object.keys(ATTACK_KINDS).find(key => letters.includes(key));
    return [range && ATTACK_RANGES[range], kind && ATTACK_KINDS[kind]].filter(Boolean).join(" ");
  });
  const label = words.filter(Boolean).join(" or ");
  return label ? `${label} ${suffix}` : suffix;
}

// {@skillCheck animal_handling 5} or {@skillCheck animal_handling 5|display}: shows the modifier, "+5".
function renderSkillCheckTag(body: string): string {
  const display = pipePart(body, 1);
  if (display) return display;
  const modifier = pipePart(body, 0).split(" ").slice(1).join(" ");
  const value = Number(modifier);
  return modifier && !Number.isNaN(value) ? `${value < 0 ? "" : "+"}${value}` : modifier;
}

function pipePart(value: string, index: number): string {
  return value.split("|")[index]?.trim() ?? "";
}

function renderRows(value: unknown, options: RenderOptions): string {
  return asArray(value)
    .map(row => Array.isArray(row) ? row.map(cell => renderEntry(cell, options)).join(" | ") : renderEntry(row, options))
    .filter(Boolean)
    .join("\n");
}
