import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { conditionList } from "./actionKinds.js";

/** What a GM should know before a condition lands. A note makes the immunity depend on the table. */
export function conditionImmunity(member: DnD5eEntity, conditions: readonly string[]) {
  return (member.conditionImmunities ?? []).filter(rule => conditions.includes(rule.conditionName.toLowerCase() as never))
    .map(rule => rule.conditionNote ? `Possible immunity to ${conditionList([rule.conditionName])} · ${rule.conditionNote}`
      : `Immune to ${conditionList([rule.conditionName])}`).join(" · ") || undefined;
}
