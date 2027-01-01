import { isTextSuggestion, type PcCatalogEquipmentSuggestion, type PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcStartingPackage } from "shared/DTO/pcSheets/startingGear.js";
import type { PcBuildOrigin, PcCoin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { startingClassName } from "../pcClassPrintings.js";
import { ARTISAN_TOOLS, GAMING_SETS, MUSICAL_INSTRUMENTS } from "../pcTools.js";

export type StartingPart = "firstClass" | "background";
export interface StartingOwner {
  part: StartingPart;
  origin: PcBuildOrigin;
  option: PcCatalogOptionDetail;
}

export interface StartingItem {
  name: string;
  quantity: number;
  link?: { name: string; source: string };
}

export interface StartingQuestion {
  key: string;
  label: string;
  values: { key: string; label: string }[];
  selected?: string;
}

export interface StartingBundle {
  questions: StartingQuestion[];
  items: StartingItem[];
  coins: Partial<Record<PcCoin, number>>;
  blocked?: string;
}

export const emptyBundle = (): StartingBundle => ({ questions: [], items: [], coins: {} });
export const startingParts = ["firstClass", "background"] as const;

export const hasStartingPackage = (name: string, source?: string) =>
  startingClassName(name, source) !== undefined;

export function startingOrigin(sheet: PcSheet, part: StartingPart) {
  const { build } = sheet;
  if (part === "background") return build.background;
  const first = build.levels?.find(record => record.level === 1)?.classId ?? build.startingClassId ?? build.classes[0]?.id;
  return build.classes.find(entry => entry.id === first && entry.level === 1)?.origin;
}

/** A receipt stays with the character when a saved owner changes. Never offer another award for a second class. */
export function startingOwner(sheet: PcSheet, part: StartingPart, option?: PcCatalogOptionDetail): StartingOwner | undefined {
  const origin = startingOrigin(sheet, part);
  if (!origin || !option || sheet.calculated.level > 1 || sheet.play.startingGear?.[part] || origin.catalogId !== option.id
    || option.origin !== "imported" || !option.metadata.equipmentSuggestions?.length
    || option.kind !== (part === "firstClass" ? "class" : "background")) return;
  if (part === "firstClass" && !hasStartingPackage(option.name, option.source)) return;
  return { part, origin, option };
}

export const canTakeTrinket = (sheet: PcSheet) => sheet.calculated.level <= 1 && !sheet.play.startingGear?.trinket
  && !!(sheet.build.background || sheet.build.species || sheet.build.classes.length);

const normal = (name: string) => name.trim().replaceAll("’", "'").toLowerCase();
const title = (text: string) => text.replace(/\b([a-z])/g, (letter, _initial, at: number) =>
  at && /['’]/.test(text[at - 1]) || at && /^(?:of|and|or|the)\b/i.test(text.slice(at)) ? letter : letter.toUpperCase());

function money(entry: PcCatalogEquipmentSuggestion) {
  if (!isTextSuggestion(entry) || entry.rollLabel || !/^(?:\d+ (?:GP|SP|CP) ?)+$/.test(entry.label)) return;
  const coins: Partial<Record<PcCoin, number>> = {};
  for (const match of entry.label.matchAll(/(\d+) (GP|SP|CP)/g)) coins[match[2].toLowerCase() as PcCoin] = Number(match[1]);
  return coins;
}

export function addCoins(target: StartingBundle["coins"], extra: StartingBundle["coins"]) {
  for (const coin of Object.keys(extra) as PcCoin[]) target[coin] = (target[coin] ?? 0) + (extra[coin] ?? 0);
}

export function coinLabel(coins: StartingBundle["coins"]) {
  return Object.entries(coins).filter(([, count]) => count).map(([coin, count]) => `${count} ${coin.toUpperCase()}`).join(" ");
}

export const itemLabel = (item: StartingItem) => item.quantity === 1 ? item.name : `${item.quantity} × ${item.name}`;

const label = (entry: PcCatalogEquipmentSuggestion) =>
  entry.displayName ?? (isTextSuggestion(entry) ? entry.label : entry.label ?? title(entry.name));

// A saved proficiency can point at a supplement even when the package comes from the core rulebook.
// FRHoF p. 132 supersedes the earlier Yarting. The Shawm is also a core instrument.
const instruments = new Map([
  ...["Bandore", "Cittern", "Yarting"].map(name => [name, "FRHoF"] as const),
  ...["Birdpipes", "Glaur", "Hand Drum", "Longhorn", "Songhorn", "Tantan", "Thelarr", "Tocken", "Wargong", "Zulkoon"]
    .map(name => [name, "SCAG"] as const),
]);

function tools(owner: StartingOwner, name: string) {
  const tag = normal(name);
  const artisan = tag.includes("artisan's tool");
  const music = tag.includes("musical instrument");
  const gaming = tag.includes("gaming set");
  if (!artisan && !music && !gaming) return;
  const candidates = [...artisan ? ARTISAN_TOOLS : [], ...music ? [...MUSICAL_INSTRUMENTS, ...instruments.keys()] : [], ...gaming ? GAMING_SETS : []];
  // XPHB p. 59 lets the Bard choose an instrument independently of its tool proficiencies.
  if (music && owner.part === "firstClass" && owner.option.source === "XPHB" && owner.option.name === "Bard") return candidates;
  // Older packages can give any tool of the specified kind. The 2024 Wayfarer and Circus Trouper also say "any".
  if (tag.includes("(any)") || (owner.option.source === "XPHB" && owner.option.name === "Wayfarer")
    || (owner.option.edition !== "2024" && !/same|matching/.test(tag))) return candidates;
  const selected = owner.origin.custom?.tools ?? owner.origin.choices?.flatMap(answer => answer.selections.map(row => row.label)) ?? [];
  return candidates.filter(choice => selected.some(name => normal(name) === normal(choice)));
}

function addItem(owner: StartingOwner, entry: PcCatalogEquipmentSuggestion, index: number, bundle: StartingBundle,
  ask: (key: string, name: string, alternatives: string[]) => string | undefined) {
  const { option } = owner;
  const coins = money(entry);
  if (coins) return addCoins(bundle.coins, coins);
  const direct = !isTextSuggestion(entry);
  const key = normal(direct ? entry.name : entry.label);
  const source = direct ? entry.source : option.edition === "2024" ? "XPHB" : "PHB";
  const take = (name: string, quantity = entry.quantity ?? 1, link?: string) =>
    bundle.items.push({ name, quantity, ...(link && { link: { name: link, source: direct ? source : instruments.get(link) ?? source } }) });
  const choose = (prompt: string, options: string[]) => {
    if (options.length === 0) {
      bundle.blocked = `Choose the ${option.name} tool proficiency in Build first.`;
      return;
    }
    const chosen = options.length === 1 ? options[0] : ask("item-" + index, prompt, options);
    if (chosen) take(chosen, entry.quantity, chosen);
  };
  const offered = !direct && tools(owner, label(entry));
  if (offered) return choose(label(entry), offered);
  if (!direct) {
    if (key === "spellbook") return take("Spellbook", 1, "Spellbook");
    return take(label(entry));
  }
  // The printed core trait tables specify the kind of focus and the weapon. Keep the weapon's rules.
  if (owner.part === "firstClass") {
    const base = startingClassName(option.name, option.source);
    if (base === "Druid" && key === "druidic focus") return take("Druidic Focus (Quarterstaff)", 1, "Quarterstaff");
    if (base === "Wizard" && key === "quarterstaff") return take("Arcane Focus (Quarterstaff)", 1, "Quarterstaff");
    if (base === "Sorcerer" && key === "crystal") return take("Arcane Focus (Crystal)", 1, "Crystal");
    if (base === "Warlock" && key === "orb") return take("Arcane Focus (Orb)", 1, "Orb");
    if (base === "Warlock" && key === "book") return take("Book (occult lore)", 1, "Book");
  }
  // Give ammunition on rows the player can spend one projectile at a time.
  if (option.edition === "2024" && (key === "arrows (20)" || key === "bolts (20)")) {
    const kind = key.startsWith("arrows") ? "Arrow" : "Bolt";
    return take(kind, 20 * (entry.quantity ?? 1), kind);
  }
  if (key === "holy symbol" && option.edition === "2024") {
    const specific = ["Amulet", "Emblem", "Reliquary"].filter(type => normal(label(entry)).includes(normal(type)));
    return choose("Holy Symbol", specific.length ? specific : ["Amulet", "Emblem", "Reliquary"]);
  }
  if (key === "arcane focus" && option.source === "FRHoF" && option.name === "Spellfire Initiate") {
    return choose("Arcane Focus", ["Crystal", "Wand"]);
  }
  // XPHB pp. 182–184 and FRHoF's Mulhorandi Tomb Raider. Some import rows omit a unit or place it in the caption.
  if (option.source === "XPHB" && key === "book") {
    if (option.name === "Acolyte") return take("Book (prayers)", 1, "Book");
    if (option.name === "Hermit") return take("Book (philosophy)", 1, "Book");
    if (option.name === "Sage") return take("Book (history)", 1, "Book");
  }
  if (option.source === "XPHB" && option.name === "Scribe" && (key === "oil" || key === "parchment")) {
    return take(title(key), key === "oil" ? 3 : 12, key);
  }
  if (option.source === "FRHoF" && option.name === "Mulhorandi Tomb Raider" && key === "waterskin" && entry.displayName === "Waterskin 26 GP") {
    addCoins(bundle.coins, { gp: 26 });
    return take("Waterskin", 1, key);
  }
  const units = entry.displayName?.match(/\((\d+) (?:sheets?|flasks?|days' worth)\)/i);
  const qty = entry.quantity ?? (units ? Number(units[1]) : 1);
  const plural = normal(entry.displayName ?? "");
  const display = units || (qty > 1 && (plural === key + "s" || plural === key + "es")) ? title(key) : label(entry);
  take(display, qty, entry.name);
}

export function goldAlternative(owner: StartingOwner) {
  const list = owner.option.metadata.equipmentSuggestions ?? [];
  if (owner.option.edition !== "2024") return;
  const alternative = list.filter(entry => entry.group?.toUpperCase() === "B");
  return alternative.length === 1 ? money(alternative[0]) : undefined;
}

/** Evaluate each ordinal independently. Legacy packs can have multiple a/b questions interleaved with common equipment. */
export function startingBundle(owner: StartingOwner, choice: PcStartingPackage["choice"], answers: PcStartingPackage["answers"] = []) {
  const bundle = emptyBundle();
  if (choice === "manual") return bundle;
  const gold = goldAlternative(owner);
  if (choice === "gold") {
    if (gold) bundle.coins = gold;
    else bundle.blocked = "This package has no fixed gold alternative.";
    return bundle;
  }
  const ask = (key: string, label: string, values: StartingQuestion["values"]) => {
    const selected = values.find(row => row.key === answers.find(answer => answer.key === key)?.value)?.key;
    bundle.questions.push({ key, label, values, selected });
    return selected;
  };
  const list = owner.option.metadata.equipmentSuggestions ?? [];
  const packs = new Map<number, Map<string, string[]>>();
  for (const entry of list) {
    if (!entry.group || gold) continue;
    const pack = entry.pack ?? 0;
    const choices = packs.get(pack) ?? new Map<string, string[]>();
    choices.set(entry.group, [...choices.get(entry.group) ?? [], itemLabel({ name: label(entry), quantity: entry.quantity ?? 1 })]);
    packs.set(pack, choices);
  }
  const groups = new Map<number, string | undefined>();
  for (const [pack, values] of packs) {
    const selected = values.size === 1 ? [...values.keys()][0] : ask("pack-" + pack, "Equipment choice", [...values].map(([key, entries]) => ({
      key, label: entries.join(", "),
    })));
    groups.set(pack, selected);
  }
  for (const [i, entry] of list.entries()) {
    if (entry.group && (gold ? entry.group.toUpperCase() !== "A" : groups.get(entry.pack ?? 0) !== entry.group)) continue;
    if (entry.rollLabel) {
      bundle.blocked = "Record this rolled package manually in Gear.";
      continue;
    }
    addItem(owner, entry, i, bundle, (key, label, names) => ask(key, label, names.map(name => ({ key: name, label: name }))));
  }
  return bundle;
}
