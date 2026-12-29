import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { itemDefenses } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { conditionOutcome } from "shared/domain/encounters/dnd5e/useAction/conditionOutcome.js";
import type { UseLasting } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { conditionList } from "./actionKinds.js";

/** What a GM should know before a condition lands. A note makes the immunity depend on the table. */
export function conditionImmunity(member: DnD5eEntity, conditions: readonly string[]) {
  return (member.conditionImmunities ?? []).filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => rule.conditionNote ? `Possible immunity to ${conditionList([rule.conditionName])} · ${rule.conditionNote}`
      : `Immune to ${conditionList([rule.conditionName])}`).join(" · ") || undefined;
}

/** Only the GM sees the stat block. Gear and temporary forms are rechecked privately on the server. */
export function conditionPreview(member: DnD5eEntity, conditions: UseLasting["conditions"]) {
  const { active, ruling } = conditionOutcome(conditions, itemDefenses([], member).conditionImmune);
  const label = ruling ? "Needs a ruling" : !active.length ? "Immune" :
    conditionList(active) + (member.role === "pc" ? " unless immune" : "");
  return { label, ruling };
}
