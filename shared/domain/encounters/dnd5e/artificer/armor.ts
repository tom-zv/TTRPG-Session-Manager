import { activeGear } from "../pcDruid/projection.js";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import type { ArmorModel, ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcAttack, PcBuild, PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { requireAction, type Workshop } from "./draft.js";
import { artificerOf, wornArcaneArmor } from "./rules.js";

export const modelWeapon = {
  Dreadnaught: "unarmed:forceDemolisher", Guardian: "unarmed:thunderPulse", Infiltrator: "unarmed:lightningLauncher",
} as const satisfies Record<ArmorModel, string>;

export const hitEffect = (model: "Guardian" | "Infiltrator") => model === "Guardian"
  ? "Disadvantage on attacks against anyone except you" : "Dim Light for 5 ft. and Disadvantage on attacks against you";

export function smallerTargets(size: string) {
  const sizes = BUILT_IN_VOCABULARY.creatureSize;
  return sizes.slice(0, Math.max(0, sizes.findIndex(entry => entry === size.toLowerCase())));
}

export function canGrow(current: string, size: "Large" | "Huge") {
  return smallerTargets(size).some(allowed => allowed === current.toLowerCase());
}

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

type ArmorAction = Extract<ArtificerAction, { type: "armorAbility" | "demolish" | "armorHit" | "guardianPull" | "armorPower" }>;

export function useArmor(draft: Workshop, action: ArmorAction) {
  const { owner, state, sheet, casting } = draft;
  const model = owner.model;
  const perfected = owner.has("Perfected Armor");
  requireAction(model && wornArcaneArmor(owner, state, activeGear(sheet)), "Wear your Arcane Armor and select a model.");
  switch (action.type) {
    case "armorAbility": {
      state.armorAbility = action.ability;
      const usual = model === "Infiltrator" ? "Dexterity" : "Strength";
      const label = action.ability === "int" ? "Intelligence" : action.ability === "usual" ? usual : "the higher modifier";
      state.last = `Use ${label} for this weapon’s attacks and damage.`;
      break;
    }
    case "demolish":
      requireAction(model === "Dreadnaught" && smallerTargets(sheet.calculated.size).includes(action.size),
        "Force Demolisher can only move a creature smaller than you.");
      state.last = action.direction === "push"
        ? `Force Demolisher · Push ${action.target} ${action.distance} ft. straight away from you.`
        : `Force Demolisher · Pull ${action.target} ${action.distance} ft. toward you.`;
      break;
    case "armorHit": {
      requireAction(model === action.model && (model === "Guardian" || perfected), "This armor cannot apply that effect.");
      const previous = state.struck?.model === model ? state.struck.targets : [];
      state.struck = { model, targets: [...new Set([...previous, action.target])] };
      state.last = `${action.target} · ${hitEffect(model)} until the start of your next turn.`;
      break;
    }
    case "guardianPull": {
      requireAction(model === "Guardian" && perfected, "Wear your Perfected Guardian armor.");
      const { target, save, distance, within5 } = action;
      const failed = save !== undefined && save < casting.dc;
      requireAction((failed || distance === undefined) && (!within5 || (distance && distance > 0)), "Only a failed save allows a pull.");
      draft.use("guardian");
      const result = save === undefined ? "On failure, pull up to 25 ft. A pull to within 5 ft. allows a melee weapon attack."
        : !failed ? "Saved." : distance === undefined ? "Pull up to 25 ft." : !distance ? "No movement."
          : `Pull ${distance} ft. toward you.${within5 ? " You may make a melee weapon attack now." : ""}`;
      state.last = `${target} · Strength${save !== undefined ? " " + save + " vs" : ""} DC ${casting.dc} · ${result}`;
      break;
    }
    case "armorPower": {
      requireAction(model === action.model, "Wear the matching Arcane Armor model.");
      if (model === "Dreadnaught") {
        requireAction(action.size && (action.size !== "Huge" || perfected), "Choose an available size, or keep your size if space is tight.");
        requireAction(action.size === "unchanged" || canGrow(sheet.calculated.size, action.size), "Giant Stature can only increase your size.");
        draft.use("giant-stature");
        state.stature = action.size;
        state.last = `Giant Stature · ${action.size} · +${perfected ? 10 : 5} ft. reach for 1 minute.${perfected ? " Advantage on Strength checks and saves." : ""}`;
      } else {
        requireAction(perfected && !action.size, "Requires Perfected Infiltrator armor.");
        draft.use("infiltrator");
        state.flight = true;
        state.last = `Fly ${(sheet.calculated.speeds.walk ?? 0) * 2} ft. until the end of your turn.`;
      }
      break;
    }
  }
}
