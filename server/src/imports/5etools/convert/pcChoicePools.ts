import type { PcCatalogEdition, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { UpstreamRecord } from "./copy.js";
import { asArray, isRecord, uniqueBy } from "./primitives.js";
import type { SourceFilter } from "./source-filter.js";

const classic = new Set([
  "PHB", "DMG", "MM", "AAG", "TCE", "MPMM", "GGR", "AI", "SCAG", "TOA", "MOT", "EGW", "BGDIA",
  "WBTW", "GOS", "SATO", "BGG", "DSOTDQ", "SCC", "BMT", "XGE", "PSK", "ERLW", "PSI", "PSX", "PSZ", "VGM", "PSA", "PSD", "VRGR", "OGA", "LR", "TTP", "MTF",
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

/** The books that print the rules of an edition, for a query over records that store none (see editionOf). */
export const booksOfEdition = (edition: PcCatalogEdition): string[] => [...edition === "2014" ? classic : modern];

type Editions<T> = Record<PcCatalogEdition, T>;
type ToolPoolKey = "anyMusicalInstrument" | "anyArtisansTool" | "anyGamingSet";
/** What an `any…` tool key picks from, per edition of the option that has it; `kit` and `vehicle` only feed tool `any`. */
export type ToolPools = Record<ToolPoolKey | "kit" | "vehicle", Editions<PcCatalogValue[]>>;
/** Those tools, the weapons of the Player's Handbook of each edition and the values of the tools the 2014 one prints. */
export type ChoicePools = ToolPools & { weapon: Editions<PcCatalogValue[]>; handbookTools: ReadonlySet<string> };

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
/**
 * The tools table of the 2014 Player's Handbook ends in "Vehicles (land or water)" (PHB p154), which upstream has as no
 * item. Each is a proficiency of its own (XGE, Tool Proficiencies), named as the fixed grants are. The 2024 tools have none.
 */
const HANDBOOK_VEHICLES: readonly PcCatalogValue[] = [
  { category: "tool", value: "tool:vehicles-land", label: "Vehicles (Land)" },
  { category: "tool", value: "tool:vehicles-water", label: "Vehicles (Water)" },
];
const nameKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Magic items copied from a mundane one that keep its type and no rarity, so no other field tells them apart (LLK p15). */
const MAGIC_COPIES = new Set(["Enchanted Three-Dragon Ante Set|LLK"]);

/** Reference-only PHB names can fill a 2014 proficiency list, never an inventory link. */
export function toolPools(itemFiles: unknown[], filter: SourceFilter): ChoicePools {
  const empty = (): Editions<PcCatalogValue[]> => ({ "2024": [], "2014": [] });
  const handbookTools = new Set(HANDBOOK_VEHICLES.map(({ value }) => value));
  const pools: ChoicePools = {
    anyMusicalInstrument: empty(), anyArtisansTool: empty(), anyGamingSet: empty(), kit: empty(), vehicle: { "2024": [], "2014": [...HANDBOOK_VEHICLES] },
    weapon: empty(), handbookTools,
  };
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
      if (book === "PHB" && edition === "2014") handbookTools.add(`tool:${nameKey(name)}`);
      const selected = !filter.reject({ ...item, source });
      const classicReference = edition === "2014" && (source.toUpperCase() === "PHB" || filter.keepsSource(source));
      if (!selected && !classicReference) continue;
      pools[key][edition].push({
        category: "tool", value: `tool:${nameKey(name)}`, label: name,
        ...(selected ? { item: { name, source } } : {}),
      });
    }
  }
  for (const pool of [pools.anyMusicalInstrument, pools.anyArtisansTool, pools.anyGamingSet, pools.kit, pools.weapon]) {
    for (const edition of ["2024", "2014"] as const) pool[edition] = uniqueBy(pool[edition], value => value.value);
  }
  return pools;
}

export function poolFor(kind: string, value: string, { row, pools: { weapon, handbookTools: _handbook, ...pools } }: { row: { edition?: PcCatalogEdition }; pools: ChoicePools }): PcCatalogValue[] | undefined {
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
