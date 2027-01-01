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

const druidPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && row.name === "Druid" && (row.source === "XPHB" || row.source === "WoW");

// WoW p38 tells a Mage to use the revised Wizard class.
const wizardPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && ((row.name === "Wizard" && row.source === "XPHB") || (row.name === "Mage" && row.source === "WoW"));

// WoW pp11–13. Death Knight is the Paladin progression with its oath fixed at creation.
const paladinPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && ((row.name === "Paladin" && (row.source === "XPHB" || row.source === "WoW"))
    || row.name === "Death Knight" && row.source === "WoW");

// WoW p65: the Warrior is the revised Fighter under another name.
const fighterPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && ((row.name === "Fighter" && row.source === "XPHB") || (row.name === "Warrior" && row.source === "WoW"));

export const FIGHTER_MARK = PC_EFFECT_MARK + "fighter=";

/** Neither class has another rule of its own to be recognised by once the catalog link is hidden. */
export const fighterMarks = (option: PcCatalogOptionDetail): string[] =>
  fighterPrinting(option) ? [FIGHTER_MARK + option.source] : [];

// WoW p55 directs the player to the revised Rogue.
const roguePrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && row.name === "Rogue" && (row.source === "XPHB" || row.source === "WoW");

export const ROGUE_MARK = PC_EFFECT_MARK + "rogue=";
export const rogueMarks = (option: PcCatalogOptionDetail): string[] =>
  roguePrinting(option) ? [ROGUE_MARK + option.source] : [];

// WoW p58: the Shaman follows the revised Barbarian progression.
const barbarianPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && ((row.name === "Barbarian" && row.source === "XPHB") || (row.name === "Shaman" && row.source === "WoW"));

/** Its book still tells a Shaman from a Barbarian once the link is hidden. */
export const BARBARIAN_MARK = PC_EFFECT_MARK + "barbarian=";
export const barbarianMarks = (option: PcCatalogOptionDetail): string[] =>
  barbarianPrinting(option) ? [BARBARIAN_MARK + option.source] : [];

// WoW pp16–17, 34–36. Both variants follow the revised Ranger, but the book alone cannot tell them apart.
const rangerNames = ["Ranger", "Hunter", "Demon Hunter"];
export const demonHunterPrinting = (row?: PcCatalogOptionIdentity | null) =>
  row?.kind === "class" && demonHunterOption(row);

const rangerPrinting = (row: PcCatalogOptionIdentity) => demonHunterPrinting(row)
  || row.kind === "class" && row.origin === "imported"
    && (row.name === "Ranger" && row.source === "XPHB" || row.name === "Hunter" && row.source === "WoW");

export const RANGER_MARK = PC_EFFECT_MARK + "ranger=";
const DEMON_HUNTER_SUBCLASS = RANGER_MARK + "Demon Hunter subclass";
export const rangerMarks = (option: PcCatalogOptionDetail): string[] =>
  demonHunterSubclass(option) ? [DEMON_HUNTER_SUBCLASS] : rangerPrinting(option) ? [RANGER_MARK + (demonHunterPrinting(option) ? "Demon Hunter" : option.name)] : [];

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

/** An acquired mark survives losing catalog access. A name or book alone never identifies a printing. */
export const classPrintings: readonly ClassPrinting[] = [
  { names: ["Artificer"], printing: artificerPrinting, holds: holdsArtificer },
  {
    names: ["Paladin", "Death Knight"], printing: paladinPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark === PALADIN_MARK + "paladin" || mark === PALADIN_MARK + "deathKnight")
      || (!!linked && linked.id === origin.catalogId && paladinPrinting(linked)),
  },
  {
    names: ["Fighter", "Warrior"], printing: fighterPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark.startsWith(FIGHTER_MARK))
      || (!!linked && linked.id === origin.catalogId && fighterPrinting(linked)),
  },
  {
    names: ["Rogue"], printing: roguePrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark.startsWith(ROGUE_MARK))
      || (!!linked && linked.id === origin.catalogId && roguePrinting(linked)),
  },
  {
    names: ["Barbarian", "Shaman"], printing: barbarianPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark.startsWith(BARBARIAN_MARK))
      || (!!linked && linked.id === origin.catalogId && barbarianPrinting(linked)),
  },
  {
    names: rangerNames, printing: rangerPrinting,
    holds: ({ origin }, linked) => rangerNames.some(name => origin.applied?.includes(RANGER_MARK + name))
      || (!!linked && linked.id === origin.catalogId && rangerPrinting(linked)),
  },
  { names: ["Monk"], printing: monkPrinting, holds: holdsMonk },
  {
    names: ["Wizard", "Mage"], printing: wizardPrinting,
    holds: (entry, linked) => isWizard(entry) || (!!linked && linked.id === entry.origin.catalogId && wizardPrinting(linked)),
  },
  {
    names: ["Druid"], printing: druidPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark === PC_DRUID_MARK + "XPHB" || mark === PC_DRUID_MARK + "WoW")
      || (!!linked && linked.id === origin.catalogId && druidPrinting(linked)),
  },
];
