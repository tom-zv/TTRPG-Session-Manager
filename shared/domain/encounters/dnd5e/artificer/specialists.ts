import { activeGear } from "../pcDruid/projection.js";
import { ELIXIRS, type ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import { requireAction, type Workshop } from "./draft.js";
import { category, elixirDice, elixirEffect, firearmEligible, planName } from "./rules.js";

type Specialty = Extract<ArtificerAction, { type: "elixir" | "drink" | "armor" | "firearm" | "maps" }>;

export function specialistAction(draft: Workshop, action: Specialty) {
  const { owner, state, casting, sheet } = draft;
  switch (action.type) {
    case "elixir": {
      if (action.slot) {
        requireAction(!action.roll && owner.has("Experimental Elixir"), "Choose the extra elixir’s effect without rolling.");
        draft.slot(action.slot);
      } else {
        draft.requireLongRest();
        requireAction(action.roll && (action.roll === 6 || ELIXIRS[action.roll - 1] === action.effect), "Match the effect to your d6 result. On a 6, choose any effect.");
        draft.use("experimental-elixir");
      }
      const { effect } = action;
      const text = elixirEffect(effect, owner.level, casting.int);
      draft.add({ name: `Experimental Elixir · ${effect}`, notes: text, copy: { artificer: { kind: "elixir", effect } } });
      break;
    }
    case "drink": {
      const vial = draft.row(action.rowId).copy?.artificer;
      requireAction(vial?.kind === "elixir" && owner.has("Experimental Elixir"), "Choose an unconsumed Experimental Elixir.");
      const { effect } = vial;
      draft.remove(action.rowId);
      if (effect === "Healing") {
        const count = elixirDice(owner.level);
        requireAction(action.healing && action.healing >= count && action.healing <= count * 8, `Enter the ${count}d8 roll before adding Intelligence.`);
        if (action.self) draft.heal(action.healing + casting.int);
      }
      break;
    }
    case "armor": {
      const armor = draft.row(action.rowId);
      requireAction(owner.has("Arcane Armor") && activeGear(sheet).includes(armor) && armor.equipped && category(armor)?.endsWith(" armor"), "Wear a suit of armor and hold Smith’s Tools.");
      state.armor = action.rowId;
      break;
    }
    case "firearm": {
      const item = draft.row(action.rowId);
      draft.requireLongRest(state.carved);
      requireAction(owner.has("Arcane Firearm") && firearmEligible(item), "Choose a Rod, Staff, Wand or Martial Ranged weapon.");
      state.firearm = action.rowId;
      state.carved = true;
      break;
    }
    case "maps": {
      draft.requireLongRest(state.mapped);
      const holders = action.holders.map(name => planName(name) === "you" ? "You" : name.trim());
      const limit = Math.max(2, 1 + casting.int);
      requireAction(owner.has("Adventurer's Atlas") && holders.every(Boolean) && holders.length >= 2 && holders.length <= limit
        && new Set(holders.map(planName)).size === holders.length, `Touch 2–${limit} different map holders. Use “You” for yourself.`);
      state.maps = holders;
      state.mapped = true;
      break;
    }
  }
}
