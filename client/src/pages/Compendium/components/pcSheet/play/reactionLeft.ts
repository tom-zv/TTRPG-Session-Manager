import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { castPoolId } from "shared/domain/encounters/dnd5e/pcCastCandidates.js";
import { castUnavailable, pcCastChoices } from "./CastPopover.js";

/** `none`: nothing is left to pay with. */
export type ReactionLeft = { text: string; none: boolean };

function left(sheet: PcSheet, entry: ActionEntry): ReactionLeft | undefined {
  const spell = entrySpell(sheet, entry);
  if (spell) {
    if (spell.level === 0) return undefined;
    if (pcCastChoices(sheet, spell.sourceId, spell.id).length === 0) {
      return { text: spell.binding || spell.withSlot === false ? castUnavailable(sheet, spell) : "No slots", none: true };
    }
    const pool = sheet.calculated.pools.find(candidate => candidate.id === castPoolId(spell));
    if (!pool || pool.unlimited || pool.current === 0) return undefined;
    return { text: `${pool.current} ${spell.binding ? "left" : "free"}`, none: false };
  }
  if (entry.kind === "spell") return undefined;
  const pools = (entry.feature?.poolIds ?? []).flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id && !pool.unlimited));
  if (pools.length === 0) return undefined;
  const none = pools.every(pool => pool.current === 0);
  return { text: none ? "None left" : pools.map(pool => `${pool.current} left`).join(" · "), none };
}

/** What each named reaction of this sheet has left now, by Play key. A reaction without a limit has no entry. */
export function reactionsLeft(sheet: PcSheet, castingTime?: (spell: PcSpellView) => string | undefined): ReadonlyMap<string, ReactionLeft> {
  const entries = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), castingTime);
  return new Map(entries.filter(isNamedReaction).flatMap(entry => {
    const state = left(sheet, entry);
    return state ? [[entry.key, state] as const] : [];
  }));
}
