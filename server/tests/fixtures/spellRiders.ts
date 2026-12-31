import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { castSpell } from "./bookSpells.js";

/** A saved cast with a renamed display, retaining the reviewed clock and the server's attribution. */
export function withRider(state: DnD5eEncounterState, name: SpellRider, source = 0, instanceId = 1) {
  const spell = {
    bladeWard: "Blade Ward", armsOfHadar: "Arms of Hadar", chillTouch: "Chill Touch",
    viciousMockery: "Vicious Mockery", guidingBolt: "Guiding Bolt", shockingGrasp: "Shocking Grasp", hex: "Hex", deathWard: "Death Ward",
  }[name];
  const board = rosterState(state);
  const effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source, targets: [{ instanceId }], preset: { ...castSpell(spell)!, name: "Curse" }, cast: { name, printing: "revised" },
  }, { sourceDC: 13 });
  if (!effects) throw new Error("Missing spell rider");
  return { ...board, effects };
}
