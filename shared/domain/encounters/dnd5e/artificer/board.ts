import type { ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { sheetReactionIssue } from "../pcReactionConditions.js";

/** Reactions taken by the inventor. Deflect Attack and Channel Magic belong to the companions. */
export function artificerReactionName(action: ArtificerAction) {
  switch (action.type) {
    case "guardianPull": return "Perfected Armor · Guardian";
    case "sharpener": return "Mind Sharpener";
    case "repel": return "Repulsion Shield";
    case "dazzle": return "Dazzling Weapon";
    case "companion":
      if (action.operation === "detonate") return "Detonate";
      if (action.operation === "transfer") return "Life Transfer";
  }
}

export function artificerReactionIssue(sheet: PcSheet, onBoard: boolean) {
  const issue = sheetReactionIssue(sheet);
  const { authority } = sheet.context;
  if (issue || authority.kind === "persistent") return issue;
  if (authority.kind === "live" && authority.combat.reactionUsed) return "Your reaction is already spent.";
  if (authority.kind !== "live" || !onBoard) return "Use this reaction from My Sheet on the live board.";
}

/** Only these actions can accompany a change to the bound combatant. */
export function artificerBoardAction(action: ArtificerAction) {
  return action.type === "defensiveField" || !!artificerReactionName(action);
}
