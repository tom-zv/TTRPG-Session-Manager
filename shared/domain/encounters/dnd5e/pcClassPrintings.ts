import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcClass } from "shared/DTO/pcSheets/types.js";
import { artificerPrinting, holdsArtificer } from "./artificer/rules.js";
import { PC_DRUID_MARK } from "./pcDruid/rules.js";
import { holdsMonk, monkPrinting } from "./pcMonk/grants.js";
import { PALADIN_MARK } from "./pcPaladin/traits.js";
import { demonHunterOption, demonHunterSubclass } from "./pcSubclasses.js";
import { isWizard } from "./pcWizard/features.js";

interface ClassPrinting {
  /** Catalog names, including aliases, that can refer to this progression. */
  names: readonly string[];
  printing(row: PcCatalogOptionIdentity): boolean;
  holds(entry: PcClass, linked?: PcCatalogOptionIdentity | null): boolean;
}

export const FIGHTER_MARK = PC_EFFECT_MARK + "fighter=";
export const BARBARIAN_MARK = PC_EFFECT_MARK + "barbarian=";
export const RANGER_MARK = PC_EFFECT_MARK + "ranger=";
const DEMON_HUNTER_SUBCLASS = RANGER_MARK + "Demon Hunter subclass";

export const demonHunterPrinting = (row?: PcCatalogOptionIdentity | null) =>
  row?.kind === "class" && demonHunterOption(row);

/** A class with no separate rule mark records the source on acquisition and Update. */
function revised(base: string, copies: string[], mark: string | ((entry: PcClass, names: string[]) => boolean),
  extra?: ClassPrinting["printing"]) {
  const names = [...new Set([base, ...copies])];
  const matches = (name: string, source?: string) =>
    source === "XPHB" && name === base || source === "WoW" && copies.includes(name);
  const printing = (row: PcCatalogOptionIdentity) => extra?.(row) || row.kind === "class" && row.origin === "imported"
    && matches(row.name, row.source);
  const holds = (entry: PcClass, linked?: PcCatalogOptionIdentity | null) =>
    (typeof mark === "string" ? !!entry.origin.applied?.some(value => value === mark + "XPHB" || value === mark + "WoW") : mark(entry, names))
    || (!!linked && linked.id === entry.origin.catalogId && printing(linked));
  return { base, copies, names, matches, printing, holds, prefix: typeof mark === "string" ? mark : undefined };
}

// WoW pp16–17, 34–36. The book alone cannot tell the two Ranger variants apart.
const ranger = revised("Ranger", ["Hunter", "Demon Hunter"],
  (entry, names) => names.some(name => entry.origin.applied?.includes(RANGER_MARK + name)), demonHunterPrinting);

/** Reviewed class copies only. Borrowing subclasses does not make two classes the same. */
const revisedPrintings = [
  revised("Barbarian", ["Shaman"], BARBARIAN_MARK), // WoW p58
  revised("Cleric", ["Priest"], PC_EFFECT_MARK + "cleric="),
  revised("Druid", ["Druid"], ({ origin }) =>
    !!origin.applied?.some(mark => mark === PC_DRUID_MARK + "XPHB" || mark === PC_DRUID_MARK + "WoW")),
  revised("Fighter", ["Warrior"], FIGHTER_MARK), // WoW p65
  revised("Monk", ["Monk"], entry => holdsMonk(entry), monkPrinting), // Also covers the PHB Monk.
  // WoW pp11–13. Death Knight takes a fixed oath at creation.
  revised("Paladin", ["Paladin", "Death Knight"], ({ origin }) =>
    !!origin.applied?.some(mark => mark === PALADIN_MARK + "paladin" || mark === PALADIN_MARK + "deathKnight")),
  ranger,
  revised("Rogue", ["Rogue"], PC_EFFECT_MARK + "rogue="), // WoW p55
  revised("Sorcerer", ["Evoker"], PC_EFFECT_MARK + "sorcerer="),
  revised("Warlock", ["Warlock"], PC_EFFECT_MARK + "warlock="),
  revised("Wizard", ["Mage"], entry => isWizard(entry)), // WoW p38
];

/** The class picker and save both need a resolved printing or its saved mark. */
export const classPrintings: readonly ClassPrinting[] = [
  { names: ["Artificer"], printing: artificerPrinting, holds: holdsArtificer },
  ...revisedPrintings,
];

/** Import keys are lower-case. Call only with a resolved class identity, never a subclass. */
export function warcraftBase(name: string) {
  const key = name.trim().toLowerCase();
  return revisedPrintings.find(row => row.copies.some(copy => copy.toLowerCase() === key))?.base;
}

/** Only the reviewed, case-sensitive catalog names can offer equipment. */
export function startingClassName(name: string, source?: string) {
  if (source === "EFA" && name === "Artificer" || source === "XPHB" && name === "Bard") return name;
  return revisedPrintings.find(row => row.matches(name, source))?.base;
}

export const classMarkPrefixes = revisedPrintings.flatMap(row => row.prefix ?? []);

export function classMarks(option: PcCatalogOptionDetail): string[] {
  if (option.kind !== "class") return [];
  const prefix = revisedPrintings.find(row => row.prefix && row.printing(option))?.prefix;
  return prefix ? [prefix + option.source] : [];
}

export const rangerMarks = (option: PcCatalogOptionDetail): string[] =>
  demonHunterSubclass(option) ? [DEMON_HUNTER_SUBCLASS] : ranger.printing(option) ? [RANGER_MARK + (demonHunterPrinting(option) ? "Demon Hunter" : option.name)] : [];

export const holdsDemonHunter = (entry: PcClass, linked?: PcCatalogOptionIdentity | null) =>
  entry.origin.applied?.includes(RANGER_MARK + "Demon Hunter")
  || (linked?.id === entry.origin.catalogId && demonHunterPrinting(linked));

/** Checked on the proposed grant and on its saved scaling, including after a level Undo. */
export function pcClassPoolReady(entry: PcClass | undefined, key: string | undefined, fromClassLevel?: number,
  level = entry?.level, option?: PcCatalogOptionIdentity): boolean {
  // Older catalogs and held counters predate fromClassLevel. Ranger loans on old heroes never earn the direct subclass's pool.
  const fragments = key === "soul-fragments" && (option ? demonHunterPrinting(option) : entry && holdsDemonHunter(entry));
  if ((level ?? 0) < (fromClassLevel ?? (fragments ? 3 : 0))) return false;
  if (!fragments) return true;
  const subclass = entry?.subclass;
  // Before the mark, an old link has its book and a new fixed link can carry just its ID.
  return !!subclass?.applied?.includes(DEMON_HUNTER_SUBCLASS) || subclass?.book === "WoW"
    || (subclass?.book === undefined && subclass?.catalogId !== undefined);
}
