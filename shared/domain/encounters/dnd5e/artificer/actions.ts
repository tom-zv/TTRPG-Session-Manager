import type { ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOptions } from "../pcResources.js";
import { ArtificerConflict, requireAction, Workshop, type ActionPlan } from "./draft.js";
import { artificerReactionIssue, artificerReactionName } from "./board.js";
import { useArmor } from "./armor.js";
import { specialistAction } from "./specialists.js";
import { craftAction } from "./crafting.js";
import { spellAction } from "./spellcraft.js";
import { companionAction } from "./companions.js";
import { itemPower, type SpendCharge } from "./itemPowers.js";
import { toolAction } from "./tools.js";
import { gearAction } from "./gear.js";
import { artificerOf } from "./rules.js";

export function planArtificer(sheet: PcSheet, action: ArtificerAction, options: PcCommandOptions, spendCharge: SpendCharge): ActionPlan {
  try {
    const owner = artificerOf(sheet.build);
    requireAction(owner, "This action requires the Eberron Artificer.");
    const reaction = !!artificerReactionName(action);
    if (reaction) {
      const issue = artificerReactionIssue(sheet, !!options.artificerLive);
      if (issue) throw new ArtificerConflict(issue, sheet.context.authority.kind === "persistent" ? "eligibility" : "liveAuthority");
    }
    const draft = new Workshop(sheet, owner, options, reaction && !!options.artificerLive);
    switch (action.type) {
      case "sharpener": case "repel": case "dazzle": {
        const error = itemPower(draft, action, spendCharge);
        if (error) return error;
        break;
      }
      case "shapeTool": case "borrowCantrip":
        toolAction(draft, action);
        break;
      case "tinker": case "replicate": case "transmute": case "drain":
      case "charge": case "refuel": case "cheatDeath": case "death": case "day":
        gearAction(draft, action);
        break;
      case "store": case "useStored": case "swapCantrip": case "prepare":
        spellAction(draft, action);
        break;
      case "createCompanion": case "companion":
        companionAction(draft, action);
        break;
      case "armorAbility": case "guardianPull":
        useArmor(draft, action);
        break;
      case "elixir": case "drink": case "armor": case "firearm": case "maps":
        specialistAction(draft, action);
        break;
      case "craft": case "work": case "abandon":
        craftAction(draft, action);
        break;
      default: throw new ArtificerConflict("Choose an available Artificer action.", "eligibility");
    }
    return draft.finish();
  } catch (error) {
    if (!(error instanceof ArtificerConflict)) throw error;
    return { ok: false, issue: { kind: "conflict", reason: error.reason, message: error.message } };
  }
}
