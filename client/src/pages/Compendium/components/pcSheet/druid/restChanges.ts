import type { PcPlayState, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { druidForm } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { guardianPool } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { unusedInnervate } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";

/** Describe the planner's actual result, including awards a non-Druid can hold. */
export function druidRestChanges(sheet: PcSheet, play: PcPlayState, rest: PcRest) {
  const changes: { label: string; ends: string }[] = [];
  const prior = sheet.play.druid;
  const next = play.druid;
  const long = rest.kind === "long" && rest.completed;
  if (long && rest.druidLand) changes.push({ label: "Circle of the Land", ends: rest.druidLand });
  if (long && next?.omen) changes.push({ label: "Cosmic Omen", ends: next.omen === "weal" ? "Weal (+1d6)" : "Woe (−1d6)" });
  const slots = unusedInnervate(sheet.play).length - unusedInnervate(play).length;
  if (slots > 0) changes.push({ label: "Innervate ends", ends: `${slots} unused level 4 slot${slots === 1 ? "" : "s"}` });
  if (long && rest.dawn) {
    // The usual pool comparison already shows a worn, attuned Hide.
    const stowed = sheet.inventory.items.some(row => {
      if (!row.rules?.feralGuardian) return false;
      const pool = guardianPool(row, sheet.play);
      return !pool.current && guardianPool(row, play).current && !sheet.calculated.pools.some(entry => entry.id === pool.id);
    });
    if (stowed) changes.push({ label: "Feral Guardian", ends: "Polymorph ready at dawn" });
  }
  if (!prior) return changes;
  if (prior.familiar && !next?.familiar) changes.push({ label: "Wild Companion leaves", ends: prior.familiar.beast.name });
  if (prior.called && !next?.called) changes.push({ label: "Spirit leaves", ends: druidCalls[prior.called.kind].name });
  const { shape } = prior;
  if (shape && !next?.shape) {
    const label = shape.form === "guardian" ? "Polymorph ends" : shape.form === "fluid" ? "Shapechanger ends" : "Wild Shape ends";
    const form = druidForm(prior);
    changes.push({ label, ends: typeof form === "object" ? form.name : form === "cat" ? "Cat Form" : form === "bear" ? "Bear Form" : "Beast" });
  }
  const effects = [
    prior.spiritHp && !next?.spiritHp && "Wildfire Spirit",
    prior.summons && !next?.summons && "Faithful Summons",
    prior.omen && !next?.omen && "Cosmic Omen",
  ].filter(Boolean);
  if (effects.length) changes.push({ label: effects.length === 1 ? "Effect ends" : "Effects end", ends: effects.join(" · ") });
  return changes;
}
