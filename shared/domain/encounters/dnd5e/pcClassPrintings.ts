import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
import { artificerPrinting, holdsArtificer } from "./artificer/rules.js";
import { PC_DRUID_MARK } from "./pcDruid/rules.js";
import { holdsMonk, monkPrinting } from "./pcMonk/grants.js";
import { PALADIN_MARK } from "./pcPaladin/traits.js";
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

/** An acquired mark survives losing catalog access. A name or book alone never identifies a printing. */
export const classPrintings: readonly ClassPrinting[] = [
  { names: ["Artificer"], printing: artificerPrinting, holds: holdsArtificer },
  {
    names: ["Paladin", "Death Knight"], printing: paladinPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark === PALADIN_MARK + "paladin" || mark === PALADIN_MARK + "deathKnight")
      || (!!linked && linked.id === origin.catalogId && paladinPrinting(linked)),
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
