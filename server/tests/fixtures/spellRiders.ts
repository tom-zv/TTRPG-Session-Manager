import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { buildPack } from "src/imports/5etools/encounterEffects/spells.js";

/** A saved cast with a renamed display, retaining the reviewed clock and the server's attribution. */
export function withRider(state: DnD5eEncounterState, name: SpellRider, source = 0, instanceId = 1) {
  const key = {
    bladeWard: "blade-ward", armsOfHadar: "arms-of-hadar", blindnessDeafness: "blindness-deafness", chillTouch: "chill-touch",
    colorSpray: "color-spray", rayOfSickness: "ray-of-sickness",
    viciousMockery: "vicious-mockery", guidingBolt: "guiding-bolt", shockingGrasp: "shocking-grasp", hex: "hex", deathWard: "death-ward",
  }[name];
  const { preset } = buildPack([]).effects.find(row => row.key === key)!;
  const board = rosterState(state);
  const effects = changeEffects(normalizeEffects(board), board, {
    type: "apply", source, targets: [{ instanceId }], preset: { ...preset, name: "Curse" }, cast: { name, printing: "revised" },
    ...(name === "blindnessDeafness" && { variantKey: "blinded" }),
  }, { sourceDC: 13 });
  if (!effects) throw new Error("Missing spell rider");
  return { ...board, effects };
}
