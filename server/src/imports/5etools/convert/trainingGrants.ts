import type { PcCatalogEdition, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { resolveCopies, type UpstreamRecord } from "./copy.js";
import { asArray, isRecord, uniqueBy } from "./primitives.js";
import type { SourceFilter } from "./source-filter.js";

// ─── Training values the converter reads from item files and rules text ──────
// Weapon filters (`fromFilter`), the literal "other" language and the item lists the tool pools read.
// Eligibility stays with pcChoicePools (edition, reference-only classic values, selected links); this
// file adds weapons on the same terms and never keeps a second list of tools.

const text = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;

/**
 * The item files with each item's `_copy` resolved within its own file, so a named item copied from a
 * magic one (Horn of the Endless Maze from Horn of Valhalla) carries the rarity it is printed with. An
 * item whose copy cannot be resolved keeps its own fields.
 */
export function resolvedItemFiles(itemFiles: unknown[]): unknown[] {
  return itemFiles.map(file => {
    if (!isRecord(file)) return file;
    const resolve = (list: unknown) => {
      const items = asArray(list).filter(isRecord);
      if (!items.some(item => item._copy !== undefined)) return items;
      const key = (item: UpstreamRecord) => `${text(item.name)?.toLowerCase()}|${text(item.source)?.toLowerCase()}`;
      const { records } = resolveCopies(items, key);
      return items.map((item, index) => records[index] ?? item);
    };
    return { ...file, ...(file.baseitem ? { baseitem: resolve(file.baseitem) } : {}), ...(file.item ? { item: resolve(file.item) } : {}) };
  });
}

// ─── Weapons ──────────────────────────────────────────────────────────────────

interface Weapon {
  name: string;
  source: string;
  range?: "melee" | "ranged";
  category: "simple" | "martial";
  properties: string[];
  firearm: boolean;
  /** Set when the source filter keeps the item, so the value can link it. */
  linked: boolean;
}

export type WeaponPools = Record<PcCatalogEdition, Weapon[]>;

const PROPERTY_CODES: Readonly<Record<string, string>> = {
  ammunition: "A", finesse: "F", heavy: "H", light: "L", loading: "LD", reach: "R", special: "S", thrown: "T", "two-handed": "2H", versatile: "V",
};

/**
 * Mundane weapons by the edition of the option that names them: a modern option reads the 2024 printing
 * (type `M|XPHB`), a classic one the unsuffixed printing. As for tools, a classic weapon the filter rejects
 * stays a label without a link when it is PHB or a reprint of a kept source.
 */
export function weaponPools(itemFiles: unknown[], filter: SourceFilter): WeaponPools {
  const pools: WeaponPools = { "2024": [], "2014": [] };
  for (const file of itemFiles) {
    if (!isRecord(file)) continue;
    for (const item of asArray(file.baseitem)) {
      if (!isRecord(item)) continue;
      const name = text(item.name);
      const source = text(item.source);
      const category = text(item.weaponCategory)?.toLowerCase();
      const rarity = text(item.rarity);
      if (!name || !source || (category !== "simple" && category !== "martial") || (rarity && rarity !== "none")) continue;
      const printing = (text(item.type) ?? "").split("|")[1];
      const edition = printing === "XPHB" ? "2024" : printing === undefined ? "2014" : undefined;
      if (!edition) continue;
      const linked = !filter.reject({ ...item, source });
      if (!linked && !(edition === "2014" && (source.toUpperCase() === "PHB" || filter.keepsSource(source)))) continue;
      const properties = asArray(item.property).flatMap(entry => {
        const uid = isRecord(entry) ? text(entry.uid) : text(entry);
        return uid ? [uid.split("|")[0].toUpperCase()] : [];
      });
      const type = text(item.type)?.split("|")[0];
      const range = type === "M" ? "melee" : type === "R" ? "ranged" : undefined;
      pools[edition].push({ name, source, category, properties, firearm: item.firearm === true, linked, range });
    }
  }
  for (const edition of ["2024", "2014"] as const) pools[edition] = uniqueBy(pools[edition], weapon => pcTrainingKey(weapon.name));
  return pools;
}

export interface WeaponFilter {
  categories: ReadonlySet<"simple" | "martial">;
  /** Any of these (`;` within one clause is OR). Empty: any properties. */
  properties: readonly string[];
}

/**
 * A 5etools item filter over weapons (`type=martial weapon|property=finesse;light`). Clauses separated by
 * `|` all apply; values separated by `;` within one clause are alternatives. Undefined for any key or value
 * this reader does not know, so an unknown filter stays a manual choice.
 */
export function parseWeaponFilter(expression: string): WeaponFilter | undefined {
  let categories = new Set<"simple" | "martial">(["simple", "martial"]);
  let properties: string[] = [];
  for (const clause of expression.split("|")) {
    const [key, value, extra] = clause.split("=");
    if (!key || !value || extra !== undefined) return undefined;
    const values = value.split(";").map(part => part.trim().toLowerCase()).filter(Boolean);
    if (!values.length) return undefined;
    switch (key.trim().toLowerCase()) {
      case "type": {
        const named = new Set<"simple" | "martial">();
        for (const type of values) {
          if (type === "martial weapon") named.add("martial");
          else if (type === "simple weapon") named.add("simple");
          else if (type === "mundane weapon") ["simple", "martial"].forEach(entry => named.add(entry as "simple" | "martial"));
          else return undefined;
        }
        categories = new Set([...categories].filter(entry => named.has(entry)));
        break;
      }
      case "property": {
        const codes = values.map(name => PROPERTY_CODES[name]);
        if (codes.some(code => code === undefined)) return undefined;
        properties = codes as string[];
        break;
      }
      case "miscellaneous":
        // Base weapons are mundane already.
        if (!values.every(entry => entry === "mundane")) return undefined;
        break;
      default:
        return undefined;
    }
  }
  return { categories, properties };
}

/**
 * The weapons a filter names in an edition, as typed values (`weapon:scimitar`). Firearms are an optional
 * rule: no filter names them, so none is granted or offered (design §2, opt-in).
 */
export function weaponsMatching(pools: WeaponPools, edition: PcCatalogEdition, filter: WeaponFilter): PcCatalogValue[] {
  return pools[edition]
    .filter(weapon => !weapon.firearm && filter.categories.has(weapon.category)
      && (filter.properties.length === 0 || filter.properties.some(code => weapon.properties.includes(code))))
    .map(weapon => ({
      category: "weapon", value: `weapon:${pcTrainingKey(weapon.name)}`, label: weapon.name,
      ...(weapon.linked ? { item: { name: weapon.name, source: weapon.source } } : {}),
    }));
}

// ─── The literal "other" language ─────────────────────────────────────────────

const SPEAKS = /\bspeak, read, and write ([^.]+)\./i;
/** A background's "Languages:" list item ("Languages: Choose one of Elvish, Giant, or Kraul"). */
const LANGUAGE_ITEM = /^Languages?:\s*(?:choose (?:one|two|three|four) of\s+)?([^.]+)/i;
const NOT_A_NAME = /\b(?:choice|other|extra|additional|communicate|campaign|speech)\b/i;

/**
 * The languages a lineage's rules text names ("You can speak, read, and write Common and Leonin."), or
 * undefined when no sentence names them. A phrase that is a choice rather than a name is left out.
 */
export function namedLanguages(paragraphs: readonly string[]): string[] | undefined {
  const sentence = paragraphs.map(paragraph => SPEAKS.exec(paragraph)?.[1] ?? LANGUAGE_ITEM.exec(paragraph)?.[1]).find(Boolean);
  if (!sentence) return undefined;
  return sentence.replace(/\([^)]*\)/g, " ")
    .split(/,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+/i)
    .map(part => part.replace(/^\s*your choice of\s+/i, "").trim())
    // A language's name is a proper noun: "a language of your homeland" is no name.
    .filter(part => part.length > 0 && part.length <= 40 && /^[A-Z]/.test(part) && !NOT_A_NAME.test(part));
}

/**
 * What "other" stands for: the one name the text gives that the option's other language entries do not.
 * Undefined when the text names none or several, so the converter asks instead of granting "Other".
 */
export function otherLanguage(paragraphs: readonly string[], listed: readonly string[]): string | undefined {
  const known = new Set(listed.map(pcTrainingKey));
  const names = uniqueBy((namedLanguages(paragraphs) ?? []).filter(name => !known.has(pcTrainingKey(name))), pcTrainingKey);
  return names.length === 1 ? names[0] : undefined;
}
