import type { PcSheet } from "shared/DTO/pcSheets/types.js";

// XPHB pp. 369, 371, 372, 376–377. These conditions prevent reactions even if implied conditions are hidden.
const incapacitating = ["Incapacitated", "Stunned", "Unconscious", "Paralyzed", "Petrified"];

export function reactionConditionIssue(conditions?: readonly { name: string }[] | null) {
  for (const condition of conditions ?? []) {
    const name = condition.name.trim().toLowerCase();
    const blocking = incapacitating.find(label => label.toLowerCase() === name);
    if (blocking) return `${blocking} prevents reactions.`;
  }
  return undefined;
}

/** An authoritative sheet splits lasting conditions from those that belong only to this combat. */
export function sheetReactionIssue(sheet: PcSheet) {
  const { authority } = sheet.context;
  return reactionConditionIssue(sheet.vitals.conditions)
    ?? (authority.kind === "live" ? reactionConditionIssue(authority.combat.conditions) : undefined);
}
