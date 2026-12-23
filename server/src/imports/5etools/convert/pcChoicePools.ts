import type { PcCatalogEdition, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { UpstreamRecord } from "./copy.js";
import { asArray, isRecord, uniqueBy } from "./primitives.js";
import type { SourceFilter } from "./source-filter.js";

const classic = new Set([
  "PHB", "DMG", "MM", "AAG", "TCE", "MPMM", "GGR", "AI", "SCAG", "TOA", "MOT", "EGW", "BGDIA",
  "WBTW", "GOS", "SATO", "BGG", "DSOTDQ", "SCC", "BMT", "XGE", "PSK", "ERLW", "PSI", "PSX", "PSZ", "VGM", "PSA", "PSD", "VRGR", "OGA", "LR", "TTP",
]);
// EFA (Eberron: Forge of the Artificer) prints 2024 rules (15-R10).
const modern = new Set(["XPHB", "XDMG", "XMM", "FRHOF", "RHW", "EFA"]);
const text = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;

export function editionOf(record: UpstreamRecord, source: string): PcCatalogEdition | undefined {
  const edition = text(record.edition)?.toLowerCase();
  if (edition === "one" || edition === "2024") return "2024";
  if (edition === "classic" || edition === "2014") return "2014";
  const book = source.toUpperCase();
  if (classic.has(book)) return "2014";
  if (modern.has(book)) return "2024";
  return undefined;
}

type Editions<T> = Record<PcCatalogEdition, T>;
type ToolPoolKey = "anyMusicalInstrument" | "anyArtisansTool" | "anyGamingSet";
/** What an `any…` tool key picks from, per edition of the option that has it; `kit` only feeds tool `any`. */
export type ToolPools = Record<ToolPoolKey | "kit", Editions<PcCatalogValue[]>>;
/** Those tools, and the weapons of the Player's Handbook of each edition. */
export type ChoicePools = ToolPools & { weapon: Editions<PcCatalogValue[]> };

const TOOL_TYPES = new Map<string, keyof ToolPools>([
  ["INS", "anyMusicalInstrument"], ["AT", "anyArtisansTool"], ["GS", "anyGamingSet"], ["T", "kit"],
]);
const isToolPoolKey = (value: string): value is ToolPoolKey => value === "anyMusicalInstrument" || value === "anyArtisansTool" || value === "anyGamingSet";
/** Languages a player may take: 2024 Player's Handbook "Standard" and "Rare", 2014 "Standard" and "Exotic". */
export const STANDARD_LANGUAGES: Editions<string[]> = {
  "2024": ["Common", "Common Sign Language", "Draconic", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"],
  "2014": ["Common", "Dwarvish", "Elvish", "Giant", "Gnomish", "Goblin", "Halfling", "Orc"],
};
const RARE_LANGUAGES: Editions<string[]> = {
  "2024": ["Abyssal", "Celestial", "Deep Speech", "Druidic", "Infernal", "Primordial", "Sylvan", "Thieves' Cant", "Undercommon"],
  "2014": ["Abyssal", "Celestial", "Deep Speech", "Draconic", "Infernal", "Primordial", "Sylvan", "Undercommon"],
};
const nameKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Magic items copied from a mundane one that keep its type and no rarity, so no other field tells them apart (LLK p15). */
const MAGIC_COPIES = new Set(["Enchanted Three-Dragon Ante Set|LLK"]);

/** Reference-only PHB names can fill a 2014 proficiency list, never an inventory link. */
export function toolPools(itemFiles: unknown[], filter: SourceFilter): ChoicePools {
  const empty = (): Editions<PcCatalogValue[]> => ({ "2024": [], "2014": [] });
  const pools: ChoicePools = { anyMusicalInstrument: empty(), anyArtisansTool: empty(), anyGamingSet: empty(), kit: empty(), weapon: empty() };
  for (const file of itemFiles) {
    if (!isRecord(file)) continue;
    for (const item of [...asArray(file.baseitem), ...asArray(file.item)]) {
      if (!isRecord(item)) continue;
      const name = text(item.name);
      const source = text(item.source);
      const rarity = text(item.rarity);
      if (!name || !source || (rarity && rarity !== "none") || MAGIC_COPIES.has(`${name}|${source}`)) continue;
      // Upstream's unsuffixed tool types are classic. Modern tools use e.g. INS|XPHB.
      const [type, printing] = (text(item.type) ?? "").split("|");
      const book = source.toUpperCase();
      // The weapons table alone: a staff that is a spellcasting focus also has a weapon's numbers upstream.
      if (text(item.weaponCategory) && (type === "M" || type === "R") && (book === "PHB" || book === "XPHB")) {
        pools.weapon[book === "PHB" ? "2014" : "2024"].push({
          category: "weapon", value: `weapon:${nameKey(name)}`, label: name, ...(filter.reject({ ...item, source }) ? {} : { item: { name, source } }),
        });
        continue;
      }
      const edition = printing === "XPHB" ? "2024" : printing === undefined ? "2014" : undefined;
      const key = TOOL_TYPES.get(type);
      if (!edition || !key) continue;
      const selected = !filter.reject({ ...item, source });
      const classicReference = edition === "2014" && (source.toUpperCase() === "PHB" || filter.keepsSource(source));
      if (!selected && !classicReference) continue;
      pools[key][edition].push({
        category: "tool", value: `tool:${nameKey(name)}`, label: name,
        ...(selected ? { item: { name, source } } : {}),
      });
    }
  }
  for (const pool of Object.values(pools)) {
    for (const edition of ["2024", "2014"] as const) pool[edition] = uniqueBy(pool[edition], value => value.value);
  }
  return pools;
}

export function poolFor(kind: string, value: string, { row, pools: { weapon, ...pools } }: { row: { edition?: PcCatalogEdition }; pools: ChoicePools }): PcCatalogValue[] | undefined {
  const edition = row.edition ?? "2024";
  if (kind === "tool") {
    if (value === "any") return uniqueBy(Object.values(pools).flatMap(pool => pool[edition]), item => item.value);
    return isToolPoolKey(value) ? pools[value][edition] : undefined;
  }
  if (kind === "weapon") return value === "any" ? weapon[edition] : undefined;
  if (kind !== "language") return undefined;
  const names = value === "anyStandard" ? STANDARD_LANGUAGES[edition]
    : value === "any" ? [...STANDARD_LANGUAGES[edition], ...RARE_LANGUAGES[edition]]
    : value === "anyExotic" && edition === "2014" ? RARE_LANGUAGES[edition] : undefined;
  return names?.map(label => ({ category: "language", value: `language:${nameKey(label)}`, label }));
}
