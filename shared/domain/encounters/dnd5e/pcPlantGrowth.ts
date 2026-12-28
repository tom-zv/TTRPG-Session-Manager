import type { PcPlantGrowth, PcSpellView } from "shared/DTO/pcSheets/types.js";

/** The two published Plant Growth printings offer two different casting times. Only a held
 * catalog spell or an authorized fixed grant gets the choice. */
export const pcPlantGrowth = (spell: PcSpellView) =>
  !spell.paladinCastOnly && spell.level === 3 && spell.name.trim().toLowerCase() === "plant growth"
  && /^x?phb$/i.test(spell.source ?? "") && (spell.spellId !== undefined || !!spell.binding && !!spell.rights);

/** A completed Enrichment requires concentration while casting even though its result is instantaneous. */
export const pcPlantGrowthTime = (mode?: PcPlantGrowth) => mode === "enrichment" ? "8 hours" : "1 action";
