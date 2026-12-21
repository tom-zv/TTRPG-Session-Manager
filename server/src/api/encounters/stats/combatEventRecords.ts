import type { CombatEventGroup, CombatEventRecord } from "shared/DTO/combatStats.js";
import { creditOf, sourceFields } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { uncredited } from "shared/domain/encounters/dnd5e/combat/credit.js";
import type { CombatEventDbRow } from "./combatEventsModel.js";

export function toCombatEventRecord(row: CombatEventDbRow): CombatEventRecord {
  return {
    id: row.id,
    encounterId: row.encounter_id,
    campaignId: row.campaign_id,
    operationVersion: row.operation_version,
    roundNum: row.round_num,
    turnIndex: row.turn_index,
    eventType: row.event_type,
    targetInstanceId: row.target_instance_id,
    targetEntityId: row.target_entity_id,
    targetName: row.target_name,
    targetRole: row.target_role,
    targetSide: row.target_side,
    targetGroup: row.target_group,
    sourceKind: row.source_kind,
    sourceInstanceId: row.source_instance_id,
    sourceEntityId: row.source_entity_id,
    sourceName: row.source_name,
    sourceRole: row.source_role,
    sourceSide: row.source_side,
    sourceGroup: row.source_group,
    actor: row.actor,
    correctedFrom: row.corrected_from,
    recordedByUserId: row.recorded_by_user_id,
    rawAmount: row.raw_amount,
    effectiveAmount: row.effective_amount,
    tempHpAbsorbed: row.temp_hp_absorbed,
    overkillAmount: row.overkill_amount,
    causedDown: row.caused_down,
    causedKill: row.caused_kill,
    deathSaveOutcome: row.death_save_outcome,
    isVoided: row.is_voided,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * What a player may read of one encounter's events. Pass all of them, not one page or action, and filter
 * before counting, naming or adding anything up. `hidden` holds the instances out of the player's sight.
 * - An event that targets a hidden combatant is left out. A hit from one reads as unattributed, so a
 *   visible combatant's damage taken stays whole.
 * - A group is shown under the name its members share at the table, never the GM's. If any recorded
 *   member is hidden or has a name of its own, the group is not mentioned anywhere: a known visible
 *   member gets individual credit and a hit without one is unattributed.
 * - A combatant goes by its name on the player's board (`nameOf`). The recorded one can be a copy number
 *   that counts hidden copies, or a name from before a reveal.
 * - The named attacker and the credit before a correction are the GM's.
 */
export function eventsForPlayer(events: readonly CombatEventRecord[], hidden: ReadonlySet<number>,
  nameOf: (instanceId: number) => string | undefined): CombatEventRecord[] {
  // With no board or record left to ask, drop a trailing number: it may count hidden copies.
  const publicName = (id: number, recorded: string) => nameOf(id) ?? recorded.replace(/ \d+$/, "");
  const isHidden = (id: number | null) => id !== null && hidden.has(id);
  const secret = new Set<number>();
  for (const event of events) {
    for (const group of [event.targetGroup, event.sourceGroup]) {
      if (group && (group.publicName === null || group.memberIds.some(isHidden))) secret.add(group.id);
    }
  }
  const shown = (group: CombatEventGroup | null) =>
    group?.pooled && group.publicName !== null && !secret.has(group.id)
      ? { ...group, name: group.publicName, memberIds: [] } : null;

  return events.filter(event => !isHidden(event.targetInstanceId)).map(event => {
    const credit = creditOf(event);
    const group = shown(credit.group);
    const unsafe = isHidden(credit.instanceId) || (credit.kind === "group" && !group && credit.instanceId === null);
    const projected = unsafe ? uncredited("unknown") : {
      ...credit, group,
      kind: credit.kind === "group" && !group ? "combatant" as const : credit.kind,
      name: credit.instanceId !== null && credit.name !== null ? publicName(credit.instanceId, credit.name)
        : group ? group.name : credit.name,
    };
    return {
      ...event, targetName: publicName(event.targetInstanceId, event.targetName),
      targetGroup: shown(event.targetGroup), ...sourceFields(projected), actor: null, correctedFrom: null,
    };
  });
}
