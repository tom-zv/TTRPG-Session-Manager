import { asArray, asNumber, asString, isRecord } from "./primitives.js";
import type { UpstreamRecord } from "./copy.js";

// Printed facts that no stored field holds, as labelled lines after an item's prose. Units follow the
// 5etools renderer (js/render.js). A fact the prose already states is not repeated.

/** A pack that holds one kind of item: how the book sells a single piece of ammunition. */
export interface ItemBundle {
  quantity: number;
  valueCp: number;
}

// Type codes whose category ("tool", "vehicle", "treasure", "gear", "ammunition") says less than the book.
const PRECISE_TYPES: Readonly<Record<string, string>> = {
  AF: "firearm ammunition", AIR: "vehicle (air)", SHP: "vehicle (water)", SPC: "vehicle (space)", VEH: "vehicle (land)",
  $A: "art object", $C: "coinage", $G: "gemstone", TB: "trade bar", TG: "trade good",
  AT: "artisan's tools", INS: "instrument", GS: "gaming set",
  SCF: "spellcasting focus", FD: "food and drink", TAH: "tack and harness", EXP: "explosive",
};

// Wording that already tells the reader the type.
const TYPE_STATED: Readonly<Record<string, RegExp>> = {
  SCF: /\b(?:spellcasting|arcane|druidic) focus\b|\bholy symbol\b/i,
  INS: /\binstrument\b/i,
  GS: /\bgaming set\b/i,
  AT: /\bartisan's tools\b/i,
};

const POISON_STATED: Readonly<Record<string, RegExp>> = {
  ingested: /\bingest/i,
  inhaled: /\binhal/i,
  contact: /\bcontact (?:with|poison)\b/i,
  injury: /\binjury\b/i,
};

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const VULGAR: Readonly<Record<number, string>> = { 0.25: "¼", 0.5: "½", 0.75: "¾" };
const VEHICLE_DEFAULT_SOURCE = "GoS";
const DECK_DEFAULT_SOURCE = "DMG";

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const line = (label: string, text: string) => `**${label}.** ${text.replace(/\.$/, "")}.`;
const joinOr = (values: string[]) => values.length <= 2 ? values.join(" or ") : `${values.slice(0, -1).join(", ")}, or ${values.at(-1)}`;
const plural = (name: string, count: number) => count === 1 || name.endsWith("s") ? name : `${name}s`;
const count = (value: unknown): number | undefined => asNumber(value);
const typeCode = (record: UpstreamRecord) => (asString(record.type) ?? "").split("|")[0].trim().toUpperCase();

/** 4.5 -> "4½". */
function fraction(value: number): string {
  const glyph = VULGAR[value % 1];
  return glyph ? `${Math.floor(value) || ""}${glyph}` : String(value);
}

const money = (valueCp: number) => valueCp % 100 === 0 ? `${valueCp / 100} gp` : `${valueCp} cp`;

/** Whether the prose says the number with its unit, or as "holds up to six". */
function states(prose: string, value: number, unit: string): boolean {
  const amount = NUMBER_WORDS[value] ? `(?:${value}|${NUMBER_WORDS[value]})` : String(value).replace(".", "\\.");
  return new RegExp(String.raw`(?<![\d,.])${amount} ${unit}`, "i").test(prose);
}

/** The label a property carries: "Ammunition (energy cell)", "Reload (2 shots)". */
export function propertyDetail(name: string, record: UpstreamRecord): string | undefined {
  if (name === "Ammunition") return asString(record.ammoType)?.split("|")[0] || undefined;
  if (name === "Reload") {
    const shots = count(record.reload);
    return shots === undefined ? undefined : `${shots} ${plural("shot", shots)}`;
  }
  return undefined;
}

function transport(record: UpstreamRecord, prose: string): string | undefined {
  const mount = typeCode(record) === "MNT";
  const parts: string[] = [];
  const add = (value: unknown, unit: string, text: (amount: number) => string) => {
    const amount = count(value);
    if (amount !== undefined && !(unit && states(prose, amount, unit))) parts.push(text(amount));
  };
  if (mount) add(record.speed, "feet", value => `speed ${value} ft.`);
  add(record.vehSpeed, "mph", value => `speed ${fraction(value)} mph`);
  add(record.crew, "crew", value => `crew ${value}`);
  const minimum = count(record.crewMin);
  const maximum = count(record.crewMax);
  if (minimum !== undefined && maximum !== undefined) parts.push(`crew ${minimum} to ${maximum}`);
  add(record.vehAc, "", value => `AC ${value}`);
  add(record.vehHp, "hit points", value => `hit points ${value}`);
  add(record.vehDmgThresh, "", value => `damage threshold ${value}`);
  add(record.carryingCapacity, "pounds", value => `carrying capacity ${value} lb.`);
  add(record.capCargo, "tons? of cargo", value => `cargo ${value} ${value === 1 ? "ton" : "tons"}`);
  add(record.capPassenger, "(?:passengers?|Medium creatures)", value => `passengers ${value}`);
  add(record.travelCost, "", value => `travel cost ${money(value)} per mile per passenger`);
  add(record.shippingCost, "", value => `shipping cost ${money(value)} per 100 lb. per mile`);
  return parts.length ? line(mount ? "Mount" : "Vehicle", sentence(parts.join(", "))) : undefined;
}

// Weight and volume are added only where the prose gives none in any unit; item counts where it lacks one.
function capacity(record: UpstreamRecord, prose: string): string | undefined {
  const holds = isRecord(record.containerCapacity) ? record.containerCapacity : undefined;
  if (!holds) return undefined;
  const parts: string[] = [];
  const weight = asArray(holds.weight).map(String);
  if (weight.length && !/\b(?:pounds?|ounces?|lb)\b/i.test(prose)) parts.push(`${weight.join(", ")} lb.`);
  const volume = asArray(holds.volume).map(String);
  if (volume.length && !/\b(?:cubic (?:foot|feet)|gallons?|pints?)\b/i.test(prose)) parts.push(`${volume.join(", ")} cubic feet`);
  const alternatives = asArray(holds.item).filter(isRecord).map(Object.entries);
  const stated = alternatives.every(entries => entries.every(([, amount]) => new RegExp(String.raw`\b${String(amount)}\b`).test(prose)));
  if (!stated) {
    parts.push(joinOr(alternatives.flatMap(entries => entries.map(([uid, amount]) =>
      `${String(amount)} ${plural(uid.split("|")[0], Number(amount))}`))));
  }
  return parts.length ? line("Capacity", parts.join(", or ")) : undefined;
}

function dimensions(record: UpstreamRecord): string | undefined {
  const bar = isRecord(record.barDimensions) ? record.barDimensions : {};
  const parts = ([["l", "long"], ["w", "wide"], ["h", "thick"]] as const).flatMap(([key, word]) => {
    const inches = count(bar[key]);
    return inches === undefined ? [] : [`${fraction(inches)} in. ${word}`];
  });
  return parts.length ? line("Dimensions", parts.join(" × ")) : undefined;
}

function poison(record: UpstreamRecord, prose: string): string | undefined {
  const types = asArray(record.poisonTypes).map(asString).filter((type): type is string => Boolean(type));
  if (!types.length || types.every(type => POISON_STATED[type]?.test(prose))) return undefined;
  return line("Poison type", sentence(joinOr(types)));
}

const SPELLCASTING_CLASSES = 9;

/** Classes that can use the item as their spellcasting focus. */
function focus(record: UpstreamRecord, prose: string): string | undefined {
  const classes = asArray(record.focus).map(asString).filter((name): name is string => Boolean(name));
  if (!classes.length) return undefined;
  // The prose may name a class for another reason, so it must also call the item a focus.
  if (TYPE_STATED.SCF.test(prose) && classes.every(name => new RegExp(String.raw`\b${name}s?\b`, "i").test(prose))) return undefined;
  // "a focus for all your spells" already covers every class.
  if (classes.length >= SPELLCASTING_CLASSES && /\bfocus for (?:all )?your spells\b/i.test(prose)) return undefined;
  return line("Spellcasting focus for", classes.join(", "));
}

// "Futuristic firearm ammunition": the era, "firearm", and a type the category does not name.
function subtype(record: UpstreamRecord, prose: string): string | undefined {
  const code = typeCode(record);
  const type = PRECISE_TYPES[code];
  const said = (word: string) => new RegExp(String.raw`\b${word.replace(/[()]/g, "\\$&")}(?![a-z])`, "i").test(prose);
  // A focus line already says what a focus is for.
  const typeSaid = type !== undefined && (said(type) || TYPE_STATED[code]?.test(prose) === true
    || (code === "SCF" && Array.isArray(record.focus)));
  const words = [
    asString(record.age),
    record.firearm === true && !type?.startsWith("firearm") ? "firearm" : undefined,
  ].filter((word): word is string => Boolean(word) && !said(word ?? ""));
  if (type && !typeSaid) words.push(type);
  return words.length ? line("Type", sentence(words.join(" "))) : undefined;
}

// Rarity "none" with a price band: a mundane item the book prices like a magic item of that rarity.
function priceBand(record: UpstreamRecord): string | undefined {
  const band = asString(record.valueRarity);
  if (!band || record.value !== undefined || (asString(record.rarity) ?? "none") !== "none") return undefined;
  return line("Price band", sentence(band));
}

function sale(bundle: ItemBundle | undefined): string | undefined {
  return bundle && line("Sold as", `${bundle.quantity} for ${money(bundle.valueCp)}`);
}

// Pack contents with no item entry of their own, which the contents list cannot hold, unless the prose counts them.
function looseContents(record: UpstreamRecord, prose: string): string | undefined {
  const parts = asArray(record.packContents).flatMap(content => {
    if (!isRecord(content) || content.item !== undefined) return [];
    const name = asString(content.special);
    const quantity = count(content.quantity) ?? 1;
    return name && !states(prose, quantity, plural(name, quantity)) ? [`${quantity} ${plural(name, quantity)}`] : [];
  });
  return parts.length ? line("Also in the pack", parts.join(", ")) : undefined;
}

const MINOR_WORDS = new Set(["a", "an", "and", "of", "the"]);
const titleCase = (name: string) => name.split(" ")
  .map((word, index) => index && MINOR_WORDS.has(word) ? word : word.replace(/[a-z]/, letter => letter.toUpperCase()))
  .join(" ");

/** "bombard|aag" -> "Bombard (AAG)", as plain words: neither a vehicle nor a card list has a viewer. */
function related(record: UpstreamRecord, key: "seeAlsoVehicle" | "seeAlsoDeck", label: string, fallback: string): string | undefined {
  const own = asString(record.source) ?? "";
  const names = asArray(record[key]).flatMap(value => {
    const [name = "", source = ""] = (asString(value) ?? "").split("|");
    if (!name) return [];
    const book = !source ? fallback : source.toLowerCase() === own.toLowerCase() ? own : source.toUpperCase();
    return [`${titleCase(name)} (${book})`];
  });
  return names.length ? line(label, names.join(", ")) : undefined;
}

export type PrintedFact = "transport" | "capacity" | "dimensions" | "poisonType" | "focus" | "subtype"
  | "priceBand" | "bundle" | "looseContents" | "vehicle" | "deck";

/** The lines an item gets after its prose, in reading order. */
export function printedFacts(record: UpstreamRecord, prose: string, bundle?: ItemBundle): Partial<Record<PrintedFact, string>> {
  const facts: Record<PrintedFact, string | undefined> = {
    transport: transport(record, prose),
    capacity: capacity(record, prose),
    dimensions: dimensions(record),
    poisonType: poison(record, prose),
    focus: focus(record, prose),
    subtype: subtype(record, prose),
    priceBand: priceBand(record),
    bundle: sale(bundle),
    looseContents: looseContents(record, prose),
    vehicle: related(record, "seeAlsoVehicle", "Vehicle stat block", VEHICLE_DEFAULT_SOURCE),
    deck: related(record, "seeAlsoDeck", "Deck", DECK_DEFAULT_SOURCE),
  };
  return Object.fromEntries(Object.entries(facts).filter(([, text]) => text !== undefined));
}
