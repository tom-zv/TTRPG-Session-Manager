import type { PcSheet } from "shared/DTO/pcSheets/types.js";

// XPHB pp. 369, 371, 372, 376–377. These conditions prevent reactions even if implied conditions are hidden.
const incapacitating = ["Incapacitated", "Stunned", "Unconscious", "Paralyzed", "Petrified"];

function incapacitatingCondition(name: string) {
  const normalized = name.trim().toLowerCase();
  return incapacitating.find(label => label.toLowerCase() === normalized);
}

export function isIncapacitatingCondition({ name }: { name: string }) {
  return incapacitatingCondition(name) !== undefined;
}

/** Some features also stop at zero HP, maximum exhaustion or death.
 * Play state alone has no HP, so only check it when supplied. */
export function pcIncapacitated(
  vitals: { currentHp?: number; exhaustion: number; conditions: readonly { name: string }[] },
  live: readonly { name: string }[] = [],
) {
  const preventsAction = (condition: { name: string }) =>
    isIncapacitatingCondition(condition) || condition.name.trim().toLowerCase() === "dead";
  return (vitals.currentHp !== undefined && vitals.currentHp <= 0) || vitals.exhaustion >= 6
    || vitals.conditions.some(preventsAction) || live.some(preventsAction);
}

export function reactionConditionIssue(conditions?: readonly { name: string }[] | null) {
  for (const condition of conditions ?? []) {
    const blocking = incapacitatingCondition(condition.name);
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
