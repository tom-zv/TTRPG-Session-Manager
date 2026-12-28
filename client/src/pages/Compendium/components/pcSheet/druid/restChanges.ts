import type { PcPlayState, PcRest, PcSheet } from "shared/DTO/pcSheets/types.js";
import { druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { guardianPool } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { unusedInnervate } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import { remainingDruidTime } from "./DruidTime.js";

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
  if (prior.call && !next?.call) changes.push({ label: "Concentration ends", ends: druidCalls[prior.call.kind].name });
  const guardian = prior.shape?.form === "guardian";
  const shape = guardian ? prior.covered : prior.shape;
  if (guardian && next?.shape?.form !== "guardian") changes.push({ label: "Polymorph ends", ends: sheet.calculated.druidForm?.name ?? "Beast" });
  if (shape && !next?.shape) {
    const label = shape.form === "fluid" ? "Shapechanger ends" : "Wild Shape ends";
    const name = typeof shape.form === "number" ? prior.known[shape.form]?.name
      : shape.form === "cat" ? "Cat Form" : shape.form === "bear" ? "Bear Form" : prior.fluid?.beast.name;
    changes.push({ label, ends: name ?? "Beast" });
  } else if (shape && next?.shape && shape.hours !== next.shape.hours) {
    const rounds = next.clocks?.find(clock => clock.effect === "shape")?.rounds ?? next.shape.hours * 600;
    changes.push({ label: guardian ? "Wild Shape resumes" : "Wild Shape remaining", ends: remainingDruidTime(rounds) });
  }
  const effects = [
    prior.tree && !next?.tree && "Tree of Life",
    shape?.spell === "prowl" && !next?.shape?.spell && "Feral Prowl",
    shape?.spell === "roar" && !next?.shape?.spell && "Roar of Ursoc",
    prior.constellation && !next?.constellation && "Starry Form",
    prior.sea && !next?.sea && "Wrath of the Sea",
    prior.sanctuary && !next?.sanctuary && "Nature’s Sanctuary",
    prior.totem && !next?.totem && "Spirit Totem",
    prior.symbiosis && !next?.symbiosis && "Symbiotic Entity",
    prior.zombies && !next?.zombies && "Fungal Infestation",
    prior.spiritHp && !next?.spiritHp && "Wildfire Spirit",
    prior.summons && !prior.summonsExpired && !next?.summons && "Faithful Summons",
    prior.omen && !next?.omen && "Cosmic Omen",
    prior.strikes?.wrath && !next?.strikes?.wrath && "Wrath",
    prior.strikes?.moonfire && !next?.strikes?.moonfire && "Moonfire",
    prior.strikes?.starfall && !next?.strikes?.starfall && "Starfall",
  ].filter(Boolean);
  if (effects.length) changes.push({ label: effects.length === 1 ? "Effect ends" : "Effects end", ends: effects.join(" · ") });
  return changes;
}
