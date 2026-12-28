import { activeGear } from "../pcDruid/projection.js";
import { ELIXIRS, type ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import { requireAction, type Workshop } from "./draft.js";
import { category, elixirDice, elixirEffect, firearmEligible, planName, wornArcaneArmor } from "./rules.js";

type Specialty = Extract<ArtificerAction, { type: "elixir" | "drink" | "armor" | "firearm" | "defensiveField" | "endEffect"
  | "maps" | "haven" | "portal" }>;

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
      state.last = `${effect} added to Gear · ${text}.`;
      break;
    }
    case "drink": {
      const vial = draft.row(action.rowId).copy?.artificer;
      requireAction(vial?.kind === "elixir" && owner.has("Experimental Elixir"), "Choose an unconsumed Experimental Elixir.");
      const { effect } = vial;
      draft.remove(action.rowId);
      state.last = `${effect} · ${elixirEffect(effect, owner.level, casting.int)}.`;
      if (effect === "Healing") {
        const count = elixirDice(owner.level);
        requireAction(action.healing && action.healing >= count && action.healing <= count * 8, `Enter the ${count}d8 roll before adding Intelligence.`);
        const hp = Math.max(0, action.healing + casting.int);
        state.last = `Healing elixir · Restore ${hp} HP.`;
        if (action.self) draft.heal(hp);
      } else if (action.self) state.effects = [...new Set([...state.effects ?? [], effect])];
      break;
    }
    case "armor": {
      const armor = draft.row(action.rowId);
      requireAction(owner.has("Arcane Armor") && activeGear(sheet).includes(armor) && armor.equipped && category(armor)?.endsWith(" armor"), "Wear a suit of armor and hold Smith’s Tools.");
      state.armor = action.rowId;
      state.last = `${armor.name} is now your Arcane Armor.`;
      break;
    }
    case "firearm": {
      const item = draft.row(action.rowId);
      draft.requireLongRest(state.carved);
      requireAction(owner.has("Arcane Firearm") && firearmEligible(item), "Choose a Rod, Staff, Wand or Martial Ranged weapon.");
      state.firearm = action.rowId;
      state.carved = true;
      state.last = `Carved ${item.name}. Use it as a focus for +1d8 on one Artificer spell damage roll.`;
      break;
    }
    case "defensiveField": {
      requireAction(owner.model === "Guardian" && wornArcaneArmor(owner, state, activeGear(sheet)), "Wear your Guardian armor.");
      requireAction(sheet.vitals.currentHp * 2 <= sheet.vitals.maxHp && sheet.vitals.currentHp > 0, "Defensive Field needs you to be Bloodied and able to act.");
      state.last = `Defensive Field · ${owner.level} temporary HP until you doff your armor.`;
      if (draft.raiseField(owner.level, action.tempHp)) state.field = owner.level;
      else if (action.tempHp === "keep") state.last = `Kept your ${sheet.vitals.tempHp} temporary HP.`;
      break;
    }
    case "endEffect":
      if (action.effect === "Giant Stature") delete state.stature;
      else if (action.effect === "Perfected Flight") delete state.flight;
      else state.effects = state.effects?.filter(effect => effect !== action.effect);
      state.last = `${action.effect} ended.`;
      break;
    case "maps": {
      draft.requireLongRest(state.mapped);
      const holders = action.holders.map(name => planName(name) === "you" ? "You" : name.trim());
      const limit = Math.max(2, 1 + casting.int);
      requireAction(owner.has("Adventurer's Atlas") && holders.every(Boolean) && holders.length >= 2 && holders.length <= limit
        && new Set(holders.map(planName)).size === holders.length, `Touch 2–${limit} different map holders. Use “You” for yourself.`);
      state.maps = holders;
      state.mapped = true;
      state.last = `${holders.length} maps created. Each holder adds 1d4 to Initiative.`;
      break;
    }
    case "haven": {
      requireAction(owner.has("Superior Atlas") && state.maps?.includes(action.holder), "Choose a current holder of your map.");
      const self = action.holder === "You";
      requireAction(!self || !draft.persistent || sheet.vitals.currentHp === 0, "Use your map when reduced to 0 HP.");
      state.maps = state.maps?.filter(name => name !== action.holder);
      state.last = `${action.holder} · Set HP to ${2 * owner.level} and teleport within 5 ft. of the Cartographer or another holder. Map destroyed.`;
      if (self) draft.heal(2 * owner.level, true);
      break;
    }
    case "portal": {
      const speed = sheet.calculated.speeds.walk ?? 0;
      requireAction(owner.has("Mapping Magic") && speed > 0 && (!action.holder || state.maps?.includes(action.holder)), "Portal Jump requires movement and a valid destination.");
      state.last = `Spend ${Math.floor(speed / 2)} ft. of movement. Teleport ${action.holder ? `within 5 ft. of ${action.holder} (holder within 30 ft.)` : "up to 10 ft."} to a visible empty space.`;
      break;
    }
  }
}
