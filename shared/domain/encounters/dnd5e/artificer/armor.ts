import { activeGear } from "../pcDruid/projection.js";
import type { ArmorModel, ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcAttack, PcBuild, PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { requireAction, type Workshop } from "./draft.js";
import { artificerOf, wornArcaneArmor } from "./rules.js";

export const modelWeapon = {
  Dreadnaught: "unarmed:forceDemolisher", Guardian: "unarmed:thunderPulse", Infiltrator: "unarmed:lightningLauncher",
} as const satisfies Record<ArmorModel, string>;

const hitEffect = (model: "Guardian" | "Infiltrator") => model === "Guardian"
  ? "Disadvantage on attacks against anyone except you" : "Dim Light for 5 ft. and Disadvantage on attacks against you";

/** Apply a chosen ability before the normal attack calculation, without changing shared weapon or legacy rules. */
export function modelAttacks(build: PcBuild, play: PcPlayState, rows: readonly PcInventoryRow[], attacks: PcAttack[]): PcAttack[] {
  const state = play.artificer;
  const owner = state?.armor && artificerOf(build);
  if (!owner || !owner.model || state?.classId !== owner.id || !wornArcaneArmor(owner, state, rows)) return attacks;
  const model = owner.model;
  const perfected = owner.has("Perfected Armor");
  return attacks.map(attack => {
    if (attack.id !== modelWeapon[model] || attack.roll.kind !== "attack") return attack;
    const usual = model === "Infiltrator" ? "dex" : "str";
    const ability = state.armorAbility === "int" ? "int" : state.armorAbility === "usual" ? usual : attack.roll.ability;
    const line = { ...attack, roll: { ...attack.roll, ability }, damage: attack.damage.map(part => ({ ...part, ability })) };
    if (model === "Dreadnaught") {
      line.range = "10 ft.";
      line.notes = "On a hit, push a smaller creature straight away or pull it toward you up to 10 ft.";
    } else if (model === "Guardian") {
      line.notes = `On a hit · ${hitEffect(model)} until your next turn.`;
    } else {
      line.notes = "On a hit, add 1d6 Lightning once on each of your turns."
        + (perfected ? ` On Lightning damage · ${hitEffect(model)} until your next turn.` : "");
    }
    return line;
  });
}

type ArmorAction = Extract<ArtificerAction, { type: "armorAbility" | "guardianPull" }>;

export function useArmor(draft: Workshop, action: ArmorAction) {
  const { owner, state, sheet } = draft;
  const { model } = owner;
  requireAction(model && wornArcaneArmor(owner, state, activeGear(sheet)), "Wear your Arcane Armor and select a model.");
  switch (action.type) {
    case "armorAbility":
      state.armorAbility = action.ability;
      break;
    case "guardianPull":
      requireAction(model === "Guardian" && owner.has("Perfected Armor"), "Wear your Perfected Guardian armor.");
      draft.use("guardian");
      break;
  }
}
