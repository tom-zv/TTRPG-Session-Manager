import type { CombatEventGroup, CombatEventRecord } from "shared/DTO/combatStats.js";
import type { PublicIdentity } from "shared/domain/encounters/dnd5e/publicIdentity.js";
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

const UNNAMED = "Unknown combatant";

/** The role each combatant had whenever the fight recorded it, also as the one who acted or had the credit before a
 * correction. Undefined without a record or when they disagree. */
export function recordedRoles(events: readonly CombatEventRecord[]) {
  const roles = new Map<number, Set<NonNullable<CombatEventRecord["targetRole"]>>>();
  for (const { targetInstanceId, targetRole, sourceInstanceId, sourceRole, correctedFrom, actor } of events) {
    for (const [id, role] of [[targetInstanceId, targetRole], [sourceInstanceId, sourceRole],
      [correctedFrom?.instanceId, correctedFrom?.role], [actor?.instanceId, actor?.role]] as const) {
      if (id != null && role != null) roles.set(id, (roles.get(id) ?? new Set()).add(role));
    }
  }
  return (instanceId: number) => {
    const [role, ...others] = roles.get(instanceId) ?? [];
    return others.length ? undefined : role;
  };
}

/**
 * What a player may read of one encounter's events. Pass all of them, not one page or action, and filter
 * before counting, naming or adding anything up. `hidden` holds the instances out of the player's sight.
 * - An event that targets a hidden combatant is left out. A hit from one reads as unattributed, so a
 *   visible combatant's damage taken stays whole.
 * - A group is shown under the name its members share at the table, never the GM's. If any recorded
 *   member is hidden, disguised or has a name of its own, the group is not mentioned anywhere: a known visible
 *   member gets individual credit and a hit without one is unattributed.
 * - A combatant goes by its last public name (`identityOf`). The name in the event is the GM's attribution: it
 *   can count hidden copies or tell what a disguised one is.
 * - A disguised one loses its template and role, so no total, key or link joins it to the creature it is. One in
 *   `namedAsCreature` keeps them: it already goes by its creature's name, and a row of its own would set it apart.
 * - Without any identity left only someone recorded as a PC throughout keeps their name. Anyone else is unnamed.
 * - The named attacker and the credit before a correction are the GM's.
 * `evidence` also holds the voided events when those were left out of `events`: they still tell who was a PC.
 */
export function eventsForPlayer(events: readonly CombatEventRecord[], hidden: ReadonlySet<number>,
  identityOf: (instanceId: number) => PublicIdentity | undefined,
  { evidence = events, namedAsCreature = new Set() }: { evidence?: readonly CombatEventRecord[]; namedAsCreature?: ReadonlySet<number> } = {},
): CombatEventRecord[] {
  const roleOf = recordedRoles(evidence);
  const wasPc = (id: number) => roleOf(id) === "pc";
  const publicName = (id: number, recorded: string) => identityOf(id)?.name ?? (wasPc(id) ? recorded.replace(/ \d+$/, "") : UNNAMED);
  const isDisguised = (id: number) => identityOf(id)?.disguised ?? !wasPc(id);
  const isUnlinked = (id: number) => isDisguised(id) && !namedAsCreature.has(id);
  const isHidden = (id: number | null) => id !== null && hidden.has(id);
  const secret = new Set<number>();
  for (const event of events) {
    for (const group of [event.targetGroup, event.sourceGroup]) {
      if (group && (group.publicName === null || group.memberIds.some(id => isHidden(id) || isDisguised(id)))) secret.add(group.id);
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
      ...(credit.instanceId !== null && isUnlinked(credit.instanceId) && { entityId: null, role: null }),
    };
    return {
      ...event, targetName: publicName(event.targetInstanceId, event.targetName),
      ...(isUnlinked(event.targetInstanceId) && { targetEntityId: null, targetRole: null }),
      targetGroup: shown(event.targetGroup), ...sourceFields(projected), actor: null, correctedFrom: null,
    };
  });
}
