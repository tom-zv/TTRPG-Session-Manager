import type { PcSpell } from "shared/DTO/pcSheets/types.js";

const spirits = ["Summon Aberration", "Summon Beast", "Summon Celestial", "Summon Construct",
  "Summon Elemental", "Summon Fey", "Summon Fiend"];
/** AU PDF 20 asks for a spirit with its own stat block.
 * XPHB PDF 322–328, TCE 110–114, FTD 23–24 and AU 47–48. */
const spells: Record<string, string[]> = {
  XPHB: [...spirits, "Summon Dragon"], TCE: [...spirits, "Summon Shadowspawn"],
  FTD: ["Summon Draconic Spirit"], AU: ["Summon Dinosaur", "Summon Plant"],
};

export function summonsSpirit({ magic, source, name }: PcSpell) {
  return magic?.school === "conjuration" && !!source && !!spells[source]?.includes(name);
}
