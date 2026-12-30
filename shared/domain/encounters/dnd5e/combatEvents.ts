import type {
  AttributionSummary, CombatantStatsRow, CombatEventCredit, CombatEventGroup, CombatEventRecord, CombatEventSource, CombatSide, CombatSideTotals,
} from "shared/DTO/combatStats.js";
import { actorAt, creditAt, type CreditBoard, groupAt, isPooled, uncredited } from "./combat/credit.js";
import { rosterState } from "./combat/rosterReplay.js";
import type { RosterMember, RosterState } from "./combat/rosterTypes.js";
import { currentSlot, turnSlots } from "./combat/turnSlots.js";
import type { DnD5eEncounterState } from "./encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "./entity.js";
import { isEntityEvent, type DnD5eEncounterEvent, type EntityEvent } from "./events/types.js";
import type { RecordedIdentity } from "./publicIdentity.js";
import { usesDeathSaves } from "./settings.js";
import { controlsEntity, type EncounterViewer, isInPlay } from "./view.js";

type CombatEventProfile = Pick<DnD5eEntityDetails, "name" | "role" | "settings" | "controllerUserIds">;

interface CombatEventContext {
  campaignId: number;
  operationVersion: number;
  recordedBy: EncounterViewer;
  profilesByTemplateId: ReadonlyMap<number, CombatEventProfile>;
  /** The combatant named as the source, when the event itself withholds credit from it. */
  actorId?: number;
}

export type DerivedCombatEvent = Omit<CombatEventRecord, "id" | "isVoided" | "createdAt" | "targetRole"> &
  { targetRole: NonNullable<CombatEventRecord["targetRole"]> };

type CombatEffect = Pick<DerivedCombatEvent, "eventType"> & Partial<Pick<DerivedCombatEvent,
  "rawAmount" | "effectiveAmount" | "tempHpAbsorbed" | "overkillAmount" | "causedDown" | "causedKill" | "deathSaveOutcome"
>>;

function deriveEffects(
  event: EntityEvent,
  before: DnD5eEntityState,
  after: DnD5eEntityState,
  profile: CombatEventProfile | undefined,
): CombatEffect[] {
  const reachedZero = before.currentHp > 0 && after.currentHp === 0;
  const recoveredHp = before.currentHp === 0 && after.currentHp > 0;

  switch (event.type) {
    case "damage": {
      const { amount: rawAmount } = event.values;
      const tempHpAbsorbed = before.tempHp - after.tempHp;
      const effectiveAmount = before.currentHp - after.currentHp;
      const downed = reachedZero && profile !== undefined && usesDeathSaves(profile);
      return [{
        eventType: "damage",
        rawAmount,
        tempHpAbsorbed,
        effectiveAmount,
        overkillAmount: Math.max(0, rawAmount - tempHpAbsorbed - effectiveAmount),
        causedDown: downed,
        causedKill: reachedZero && !downed,
      }];
    }
    case "heal": {
      const { amount: rawAmount } = event.values;
      const effectiveAmount = after.currentHp - before.currentHp;
      const effects: CombatEffect[] = [{
        eventType: "heal",
        rawAmount,
        effectiveAmount,
        overkillAmount: Math.max(0, rawAmount - effectiveAmount),
      }];
      if (recoveredHp) effects.push({ eventType: "revived" });
      return effects;
    }
    case "setTempHp":
      return !event.values.correction && after.tempHp > before.tempHp
        ? [{ eventType: "temp_hp", rawAmount: after.tempHp, effectiveAmount: after.tempHp - before.tempHp }]
        : [];
    case "setHp":
    case "setCurrentHp":
      if (reachedZero) {
        if (profile && usesDeathSaves(profile)) return [{ eventType: "downed" }];
        // Only a death that names its killer is a finishing blow. A correction of the credit later adds none.
        return [{ eventType: "killed", ...(event.type === "setCurrentHp" && event.values.source && { causedKill: true }) }];
      }
      return recoveredHp ? [{ eventType: "revived" }] : [];
    case "setDeathSaves": {
      const effects: CombatEffect[] = [];
      for (let count = before.deathSaveSuccesses; count < after.deathSaveSuccesses; count++) {
        effects.push({ eventType: "death_save", deathSaveOutcome: "success" });
      }
      for (let count = before.deathSaveFailures; count < after.deathSaveFailures; count++) {
        effects.push({ eventType: "death_save", deathSaveOutcome: "failure" });
      }
      if (before.deathSaveFailures < 3 && after.deathSaveFailures === 3) {
        effects.push({ eventType: "killed" });
      }
      return effects;
    }
    case "restoreFromGrave":
      return before.inGrave && !after.inGrave && after.currentHp > 0 ? [{ eventType: "revived" }] : [];
    default:
      return [];
  }
}

/** The credit columns of a record. A correction replaces all of them together. */
export function sourceFields(credit: CombatEventCredit) {
  return {
    sourceKind: credit.kind, sourceInstanceId: credit.instanceId, sourceEntityId: credit.entityId,
    sourceName: credit.name, sourceRole: credit.role, sourceSide: credit.side, sourceGroup: credit.group,
  };
}

export function creditOf(event: ReturnType<typeof sourceFields>): CombatEventCredit {
  return {
    kind: event.sourceKind, instanceId: event.sourceInstanceId, entityId: event.sourceEntityId,
    name: event.sourceName, role: event.sourceRole, side: event.sourceSide, group: event.sourceGroup,
  };
}

/** A stale selection, or one the player does not control, loses credit without affecting the
 * already authorized HP change. */
function eligibleCredit(board: CreditBoard, source: CombatEventSource | undefined, context: CombatEventContext) {
  const { recordedBy, profilesByTemplateId } = context;
  const credit = source && creditAt(board, source, profilesByTemplateId);
  if (!source || !credit) return uncredited("unknown");
  if (source.kind === "environment" || source.kind === "unknown") return credit;
  const ids = source.kind === "combatant" ? [source.instanceId] : credit.group!.memberIds;
  const candidates = board.members.filter(member => ids.includes(member.instanceId));
  const controlled = candidates.every(({ templateId }) => {
    const profile = profilesByTemplateId.get(templateId);
    return profile && controlsEntity(recordedBy, profile);
  });
  // Without a named member any of the group could have acted, so one of them has to be able to.
  const available = candidates.some(member => recordedBy.isGm
    ? source.kind === "combatant" || !member.inReserve : isInPlay(member));
  return controlled && available ? credit : uncredited("unknown");
}

/** Which of the round's turns is being played. An extra turn and a shared turn count once each. */
function turnPosition(state: RosterState): number {
  const current = currentSlot(state);
  return current ? turnSlots(state).findIndex(slot => slot.id === current.id) : state.currentTurn;
}

/** Derive rows for one applied event using the two snapshots around that reducer step. */
export function deriveCombatEventsFromStep(
  beforeState: DnD5eEncounterState,
  afterState: DnD5eEncounterState,
  event: DnD5eEncounterEvent,
  context: CombatEventContext,
): DerivedCombatEvent[] {
  if (beforeState.phase !== "running" || !isEntityEvent(event)) return [];

  const before = beforeState.entityStates.find(entity => entity.instanceId === event.values.targetId);
  const after = afterState.entityStates.find(entity => entity.instanceId === event.values.targetId);
  if (!before || !after) return [];

  const targetProfile = context.profilesByTemplateId.get(before.templateId);
  const effects = deriveEffects(event, before, after, targetProfile);
  if (effects.length === 0) return [];
  if (!targetProfile) throw new Error(`Missing combat profile for target template ${before.templateId}`);

  const source = event.type === "damage" || event.type === "heal" || event.type === "setTempHp" || event.type === "setCurrentHp"
    ? event.values.source
    : undefined;
  const rostered = rosterState(beforeState);
  const { entityStates: members, roster } = rostered;
  const board = { members, groups: roster.groups };
  const credit = eligibleCredit(board, source, context);
  const actorId = context.actorId ?? (source?.kind === "combatant" ? source.instanceId : undefined);
  const actor = actorId === undefined ? null : actorAt(board, actorId, context.profilesByTemplateId);

  const turnIndex = turnPosition(rostered);

  return effects.map(effect => ({
    encounterId: beforeState.id,
    campaignId: context.campaignId,
    operationVersion: context.operationVersion,
    roundNum: beforeState.currentRound,
    turnIndex,
    recordedByUserId: context.recordedBy.userId ?? null,
    targetInstanceId: before.instanceId,
    targetEntityId: before.templateId,
    targetName: before.displayName ?? targetProfile.name,
    targetRole: targetProfile.role,
    targetSide: actorAt(board, before.instanceId, context.profilesByTemplateId)!.side,
    targetGroup: groupAt(board, before.instanceId, context.profilesByTemplateId),
    ...sourceFields(credit),
    actor,
    correctedFrom: null,
    rawAmount: 0,
    effectiveAmount: 0,
    tempHpAbsorbed: 0,
    overkillAmount: 0,
    causedDown: false,
    causedKill: false,
    deathSaveOutcome: null,
    ...effect,
  }));
}

type Identity = Pick<CombatantStatsRow, "instanceId" | "entityId" | "name" | "role"> & {
  side: CombatEventRecord["targetSide"];
  group: CombatEventGroup | null;
};

/** A PC without a recorded side fights for the party. For anyone else that stays unknown. */
const statSide = ({ role, side }: Pick<Identity, "role" | "side">): CombatSide => side ?? (role === "pc" ? "party" : "unknown");

const emptyStats = () => ({
  damageDealt: 0, overkillDamage: 0, biggestHit: 0, hitsLanded: 0, finishingBlows: 0,
  damageTaken: 0, tempHpAbsorbed: 0, hitsTaken: 0,
  healingDone: 0, overhealing: 0, healingReceived: 0, tempHpGranted: 0,
  revivesGiven: 0, timesDowned: 0, deathSavesPassed: 0, deathSavesFailed: 0, deaths: 0,
});

/**
 * Encounter mode expects rows from one encounter and shows a pooled group once, with its members inside.
 * Campaign mode merges copies of one template across encounters. Without a template a shared name proves
 * nothing, so each combatant of each encounter stays apart. In both, whoever changed side has a row on each side,
 * holding what was recorded there.
 * `unnumbered` gives a combatant's name without its copy number. A campaign row takes it once it holds more than
 * one combatant.
 */
export function aggregateCombatEvents(
  events: readonly CombatEventRecord[],
  mode: "encounter" | "campaign",
  unnumbered?: (encounterId: number, instanceId: number) => string | undefined,
): CombatantStatsRow[] {
  const rows = new Map<string, CombatantStatsRow>();
  const membersByKey = new Map<string, CombatantStatsRow>();
  const encountersByKey = new Map<string, Set<number>>();
  const firstByKey = new Map<string, { combatant: string; name: string }>();

  function open(index: Map<string, CombatantStatsRow>, id: string, side: CombatSide, identity: Pick<Identity, "instanceId" | "entityId" | "name" | "role">) {
    const key = `${side}:${id}`;
    let row = index.get(key);
    if (!row) {
      const { instanceId, entityId, name, role } = identity;
      row = { key, side, instanceId, entityId, name, role, ...emptyStats() };
      index.set(key, row);
    }
    return row;
  }

  /** Every row this contribution counts on: one, or a pooled group and the member inside it. */
  function rowsFor(identity: Identity, encounterId: number): CombatantStatsRow[] {
    const { instanceId, entityId, name, role, group } = identity;
    const side = statSide(identity);
    if (mode === "campaign") {
      const unnamed = group && instanceId === null;
      const id = entityId !== null ? `ent:${entityId}` : unnamed ? `group:${encounterId}:${group.id}` : `inst:${encounterId}:${instanceId}`;
      const row = open(rows, id, side, { instanceId: null, entityId, name: (unnamed && group.publicName) || name, role });
      const combatant = `${encounterId}:${instanceId}`;
      const first = firstByKey.get(row.key) ??
        { combatant, name: (instanceId !== null && unnumbered?.(encounterId, instanceId)) || row.name };
      firstByKey.set(row.key, first);
      if (first.combatant !== combatant) row.name = first.name;
      const encounters = encountersByKey.get(row.key) ?? new Set<number>();
      encounters.add(encounterId);
      encountersByKey.set(row.key, encounters);
      row.encountersParticipated = encounters.size;
      return [row];
    }
    if (!isPooled(group, role)) return [open(rows, `inst:${instanceId}`, side, identity)];
    const pool = open(rows, `group:${group.id}`, side, { instanceId: null, entityId: group.templateId, name: group.name, role });
    if (pool.role !== role) pool.role = null;
    pool.groupId = group.id;
    pool.members ??= [];
    const member = open(membersByKey, `group:${group.id}:${instanceId ?? "unknown"}`, side,
      instanceId === null ? { ...identity, name: "Member unknown" } : identity);
    if (!pool.members.includes(member)) {
      // Keep the remainder last.
      const last = pool.members.at(-1)?.instanceId === null ? pool.members.length - 1 : pool.members.length;
      pool.members.splice(last, 0, member);
    }
    return [pool, member];
  }

  for (const event of events) {
    if (event.isVoided) continue;
    const targets = rowsFor({
      instanceId: event.targetInstanceId, entityId: event.targetEntityId, name: event.targetName,
      role: event.targetRole, side: event.targetSide, group: event.targetGroup,
    }, event.encounterId);
    const credited = (event.sourceKind === "combatant" && event.sourceInstanceId !== null) ||
      (event.sourceKind === "group" && event.sourceGroup !== null);
    const sources = credited && event.sourceName !== null ? rowsFor({
      instanceId: event.sourceInstanceId, entityId: event.sourceEntityId, name: event.sourceName,
      role: event.sourceRole, side: event.sourceSide, group: event.sourceGroup,
    }, event.encounterId) : [];
    for (const target of targets) addReceived(target, event);
    for (const source of sources) addDealt(source, event);
  }

  return [...rows.values()];
}

function addReceived(row: CombatantStatsRow, event: CombatEventRecord) {
  switch (event.eventType) {
    case "damage":
      row.damageTaken += event.effectiveAmount;
      row.tempHpAbsorbed += event.tempHpAbsorbed;
      row.hitsTaken++;
      if (event.causedDown) row.timesDowned++;
      if (event.causedKill) row.deaths++;
      break;
    case "heal":
      row.healingReceived += event.effectiveAmount;
      break;
    case "downed":
      row.timesDowned++;
      break;
    case "killed":
      row.deaths++;
      break;
    case "death_save":
      if (event.deathSaveOutcome === "success") row.deathSavesPassed++;
      if (event.deathSaveOutcome === "failure") row.deathSavesFailed++;
      break;
  }
}

function addDealt(row: CombatantStatsRow, event: CombatEventRecord) {
  switch (event.eventType) {
    case "damage":
      row.damageDealt += event.effectiveAmount;
      row.overkillDamage += event.overkillAmount;
      row.biggestHit = Math.max(row.biggestHit, event.effectiveAmount);
      row.hitsLanded++;
      if (event.causedKill) row.finishingBlows++;
      break;
    case "heal":
      row.healingDone += event.effectiveAmount;
      row.overhealing += event.overkillAmount;
      break;
    case "temp_hp":
      row.tempHpGranted += event.effectiveAmount;
      break;
    case "killed":
      if (event.causedKill) row.finishingBlows++;
      break;
    case "revived":
      row.revivesGiven++;
      break;
  }
}

/** The keys of the campaign rows for the PCs players could see on the board when the fight ended, whether or not
 * anything was recorded for them. */
export function pcRowsAtEnd({ finalIdentities, entityStates }: { finalIdentities: Record<number, RecordedIdentity>; entityStates: readonly RosterMember[] }) {
  return entityStates.flatMap(member => {
    const identity = finalIdentities[member.instanceId];
    if (identity?.role !== "pc") return [];
    const { templateId } = member;
    const pc = actorAt({ members: [member], groups: [] }, member.instanceId, new Map([[templateId, { name: identity.name, role: "pc" as const }]]));
    return pc ? [`${statSide(pc)}:ent:${templateId}`] : [];
  });
}

/** Counts the fights a PC of the campaign's totals only stood in, and gives each such fight a row of zeros for it.
 * Someone nothing was ever recorded for gets no row. */
export function countFightsStoodIn(totals: readonly CombatantStatsRow[], fights: readonly { combatants: CombatantStatsRow[]; pcsAtEnd: readonly string[] }[]) {
  for (const { combatants, pcsAtEnd } of fights) {
    for (const key of pcsAtEnd) {
      const total = totals.find(row => row.key === key);
      if (!total || combatants.some(row => row.key === key)) continue;
      combatants.push({ ...total, ...emptyStats(), encountersParticipated: 1 });
      total.encountersParticipated = (total.encountersParticipated ?? 0) + 1;
    }
  }
}

/** Sums top-level rows only, so a pooled group counts once. */
export function sumBySide(rows: readonly CombatantStatsRow[]): Record<CombatSide, CombatSideTotals> {
  const zero = (): CombatSideTotals => ({ damageDealt: 0, damageTaken: 0, healingDone: 0, timesDowned: 0, deaths: 0 });
  const totals = { party: zero(), ally: zero(), neutral: zero(), enemy: zero(), unknown: zero() };
  for (const { side, damageDealt, damageTaken, healingDone, timesDowned, deaths } of rows) {
    const total = totals[side];
    total.damageDealt += damageDealt;
    total.damageTaken += damageTaken;
    total.healingDone += healingDone;
    total.timesDowned += timesDowned;
    total.deaths += deaths;
  }
  return totals;
}

export function computeAttributionSummary(events: readonly CombatEventRecord[]): AttributionSummary {
  let totalDamageEvents = 0;
  let attributedDamageEvents = 0;
  let environmentDamageEvents = 0;
  for (const event of events) {
    if (event.isVoided || event.eventType !== "damage") continue;
    totalDamageEvents++;
    if (event.sourceKind === "combatant" || event.sourceKind === "group") attributedDamageEvents++;
    if (event.sourceKind === "environment") environmentDamageEvents++;
  }
  const covered = attributedDamageEvents + environmentDamageEvents;
  return {
    totalDamageEvents,
    attributedDamageEvents,
    environmentDamageEvents,
    unattributedDamageEvents: totalDamageEvents - covered,
    coveragePercent: totalDamageEvents === 0 ? 100 : covered / totalDamageEvents * 100,
  };
}
