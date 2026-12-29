import type { RecordedInput } from "shared/DTO/encounterHistory.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { ActionRecord } from "./actionRecord.js";

type Value = Pick<Extract<RecordedInput, { amount: number }>, "type" | "amount"> & { source: Extract<RecordedInput, { amount: number }>["targets"][number]["source"] };

/** One recipient's share of a batch. Null when the record does not say what was asked for. */
function valueOf(event: DnD5eEncounterEvent): Value | null {
  switch (event.type) {
    case "damage": case "heal":
      return event.values.source ? { type: event.type, amount: event.values.amount, source: event.values.source } : null;
    case "setTempHp":
      if (event.values.correction) return { type: "correctTempHp", amount: event.values.tempHp, source: null };
      return event.values.source ? { type: "setTempHp", amount: event.values.tempHp, source: event.values.source } : null;
    case "setCurrentHp": return { type: "setCurrentHp", amount: event.values.hp, source: null };
    default: return null;
  }
}

/**
 * What the GM or a player entered for an action, to open it as a draft again. A reviewed hit kept its request.
 * Any other HP change is read back from its events, which only works for one kind of change with one value.
 * The server's own consequences, such as a burial, follow anew from whatever is sent next.
 */
export function recordedInput(action: ActionRecord): RecordedInput | null {
  if (action.reversal || action.actionUse) return null;
  if (action.reviewedDamage) {
    // Reopening a hit never repeats consent to spend a character's Focus or exposes their revisions.
    const request = structuredClone(action.reviewedDamage.command);
    for (const row of request.recipients) if ("mastery" in row) delete row.mastery;
    return { type: "damage", request };
  }
  const asked = action.appliedEvents.filter(event => event.type !== "moveToGrave" &&
    !(event.type === "effectChange" && (event.values.kind === "hit" || event.values.kind === "placement")));
  const [first] = asked.map(valueOf);
  if (!first) return null;
  const targets = [];
  for (const event of asked) {
    const value = valueOf(event);
    if (!value || value.type !== first.type || value.amount !== first.amount || !("targetId" in event.values)) return null;
    const { targetId } = event.values;
    const recipient = action.participants.find(row => row.instanceId === targetId);
    if (!recipient) return null;
    targets.push({ recipient: { instanceId: recipient.instanceId, templateId: recipient.templateId }, source: value.source });
  }
  return { type: first.type, amount: first.amount, targets };
}
