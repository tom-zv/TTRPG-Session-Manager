import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass } from "shared/DTO/pcSheets/types.js";
import { artificerPrinting, holdsArtificer } from "./artificer/rules.js";
import { PC_DRUID_MARK } from "./pcDruid/rules.js";
import { holdsMonk, monkPrinting } from "./pcMonk/grants.js";

interface ClassPrinting {
  /** Catalog names, including aliases, that can refer to this progression. */
  names: readonly string[];
  printing(row: PcCatalogOptionIdentity): boolean;
  holds(entry: PcClass, linked?: PcCatalogOptionIdentity | null): boolean;
}

const druidPrinting = (row: PcCatalogOptionIdentity) => row.kind === "class" && row.origin === "imported"
  && row.name === "Druid" && (row.source === "XPHB" || row.source === "WoW");

/** An acquired mark survives losing catalog access. A name or book alone never identifies a printing. */
export const classPrintings: readonly ClassPrinting[] = [
  { names: ["Artificer"], printing: artificerPrinting, holds: holdsArtificer },
  { names: ["Monk"], printing: monkPrinting, holds: holdsMonk },
  {
    names: ["Druid"], printing: druidPrinting,
    holds: ({ origin }, linked) => !!origin.applied?.some(mark => mark === PC_DRUID_MARK + "XPHB" || mark === PC_DRUID_MARK + "WoW")
      || (!!linked && linked.id === origin.catalogId && druidPrinting(linked)),
  },
];
