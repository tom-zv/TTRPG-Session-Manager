import type { ProposalCommand } from "shared/DTO/actionProposals.js";
import { changeProposal, listProposals } from "src/services/encounters/dnd5e/actionProposals.js";
import { proposalChanged } from "./proposalChanges.js";
import { druidStands } from "src/services/encounters/dnd5e/history/druidHistory.js";
import { paymentOwners, sheetPayments } from "src/services/encounters/dnd5e/history/sheetPayments.js";
import type { PoolConnection } from "mysql2/promise";
import type {
  EncounterHistory, HistoryAction, HistoryCursor, HistoryEntry, HistoryResult, HistorySummary, RewindPreview, UndoneActions,
} from "shared/DTO/encounterHistory.js";
import { TURN_ADVANCED } from "shared/DTO/encounterHistory.js";
import type { PcPoolId, PcSlotPoolId } from "shared/DTO/pcSheets/types.js";
import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import type { EncounterPhase, SystemType } from "shared/domain/encounters/coreEncounter.js";
import { type EncounterSchedule, type ScheduleCommand, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { reactionUseText } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import type { UseOutcome } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { isCounter, spendLabel } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { controlsEntity, hpDisplayFor, isVisibleTo, seesSpend } from "shared/domain/encounters/dnd5e/view.js";
import { corePool, dnd5ePool, type SqlExecutor, withReadSnapshot, withTransaction } from "src/db.js";
import { HttpError, NotFoundError } from "src/api/HttpErrors.js";
import { lockCampaignMembership } from "src/api/campaigns/campaignModel.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { beastStands } from "src/services/encounters/dnd5e/history/beastHistory.js";
import { wizardStands } from "src/services/encounters/dnd5e/history/wizardHistory.js";
import { readPoolStands } from "src/api/pcSheets/pcReactionUse.js";
import { canRead } from "src/api/pcSheets/pcSheetAccess.js";
import type { UserDB } from "src/api/users/types.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import type { ActionRecord, ReviewedDamage } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { compareReversal, movesMark, recipientsOf, type ReversedPool } from "src/services/encounters/dnd5e/history/compareReversal.js";
import { recordedInput } from "src/services/encounters/dnd5e/history/recordedInput.js";
import { runMembers } from "src/services/encounters/dnd5e/history/publicNames.js";
import { templatesBroughtBack } from "src/services/encounters/dnd5e/history/commitReversal.js";
import { previewReversal, type ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";
import { isPrivate, isTrade } from "src/services/encounters/dnd5e/history/privateWork.js";
import { getSnapshot } from "../dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "../encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "../encounterService.js";
import { eventsForPlayer, recordedRoles, toCombatEventRecord } from "../stats/combatEventRecords.js";
import { movingSpell } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import combatEventsModel from "../stats/combatEventsModel.js";
import actionModel from "./actionModel.js";
import { type HistoryAccess, readAccess, readBindings } from "./actionReadModel.js";

interface Scope {
  user: Pick<UserDB, "id" | "is_gm">;
  system: SystemType;
  encounterId: number;
}

async function campaignOf({ system, encounterId }: Scope, db?: SqlExecutor): Promise<number> {
  const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
  if (!encounter || encounter.system !== system) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  return encounter.campaign_id;
}

function assertAccess({ user }: Scope, access: HistoryAccess | null, phase?: EncounterPhase): asserts access {
  if (!access?.active ||
      (!user.is_gm && (!access.member || (phase !== "ended" && !(access.current && phase === "running"))))) {
    throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  }
}

type PoolStands = NonNullable<Awaited<ReturnType<typeof readPoolStands>>>;

const viewerOf = ({ user }: Scope, campaignId: number) => ({ isGm: Boolean(user.is_gm), userId: user.id, campaignId });

/** The sheets a paid use in this run took from, where this viewer may correct that use and read the sheet. */
async function paidSheets(db: PoolConnection, scope: Scope, campaignId: number, history: readonly ActionRecord[]) {
  const { user } = scope;
  const sheets = new Map<number, PoolStands>();
  const asked = new Set(history.flatMap(action => user.is_gm || action.actorUserId === user.id ? paymentOwners(action) : []));
  for (const entityId of asked) {
    const stands = await readPoolStands(db, entityId, viewerOf(scope, campaignId));
    if (stands) sheets.set(entityId, stands);
  }
  return sheets;
}

async function loadBoard(db: PoolConnection, scope: Scope, campaignId: number, access: HistoryAccess | null, lock: boolean) {
  const { user, encounterId } = scope;
  const state = await getSnapshot(encounterId, db);
  assertAccess(scope, access, state?.phase);
  if (!state) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  const run = await actionModel.currentRun(encounterId, db);
  if (!run) return { state, context: null, events: [], sheets: new Map<number, PoolStands>() };
  // Names, visibility and dependencies of one row can rest on any other, so a page needs the whole run.
  const history = await actionModel.listAfter(run, 0, db);
  const ids = new Set(state.entityStates.map(row => row.templateId));
  for (const action of history) for (const participant of action.participants) ids.add(participant.templateId);
  const profiles = await getCombatProfiles([...ids], db);
  const context: ReversalContext = {
    ...run, state, history, viewer: { userId: user.id, isGm: Boolean(user.is_gm), isCurrentMember: access.current },
    profilesByTemplateId: new Map(profiles.map(profile => [profile.id, profile])),
    bindings: state.phase === "running" ? await readBindings(db, run, lock) : [],
    beasts: state.phase === "running" ? await beastStands(db, history) : undefined,
    wizards: state.phase === "running" ? await wizardStands(db, history) : undefined,
    druids: state.phase === "running" ? await druidStands(db, history) : undefined,
  };
  const sheets = state.phase === "running" ? await paidSheets(db, scope, campaignId, history) : new Map<number, PoolStands>();
  context.mayReadCast = entityId => sheets.has(entityId);
  context.poolOf = (entityId, poolId) => sheets.has(entityId) ? sheets.get(entityId)!.pools.get(poolId) ?? null : undefined;
  context.createdOf = (entityId, poolId) => sheets.has(entityId) ? sheets.get(entityId)!.creatable.get(poolId) ?? null : undefined;
  context.artificerOf = entityId => sheets.get(entityId)?.artificer;
  const events = (await combatEventsModel.listForHistory(encounterId, db)).map(toCombatEventRecord);
  return { state, context, events, sheets };
}

/** One committed version of the board and its run. Takes no lock, so commits never wait for it. */
async function readBoard(scope: Scope) {
  const { user, encounterId } = scope;
  const { campaignId, ...board } = await withReadSnapshot(corePool, async db => {
    const campaignId = await campaignOf(scope, db);
    return { campaignId, ...await loadBoard(db, scope, campaignId, await readAccess(db, encounterId, user.id), false) };
  });
  // The snapshot cannot see access that ended, or a past fight reopened or deleted, while it was read.
  const now = await readAccess(corePool, encounterId, user.id);
  assertAccess(scope, now, now?.phase);
  // The same for a sheet that changed hands. Its counts were read, and are not told.
  for (const entityId of board.sheets.keys()) {
    if (!await withReadSnapshot(dnd5ePool, db => canRead(db, entityId, viewerOf(scope, campaignId)))) board.sheets.delete(entityId);
  }
  return board;
}

/** The board as a commit would find it. Runs in the encounter's request queue. */
async function lockBoard(scope: Scope) {
  const { user, encounterId } = scope;
  const campaignId = await campaignOf(scope);
  return withTransaction(corePool, async db => {
    const { active, selected } = await lockCampaignAndCurrentEncounter(db, campaignId);
    const member = active && !user.is_gm && await lockCampaignMembership(db, campaignId, user.id);
    return loadBoard(db, scope, campaignId, { active, member, current: selected === encounterId }, true);
  });
}

/** What the GM called the reminder that an action was about, as it read then. */
function reminderOf(command: ScheduleCommand, { changes }: ActionRecord, schedule: EncounterSchedule): string | undefined {
  if (command.type === "create" || command.type === "edit") return command.plan.text;
  const slices = changes.flatMap(change => change.scope === "schedule" ? [change.before, change.after] : []);
  return command.type === "stop" ? slices.flatMap(slice => slice.reminders).find(row => row.id === command.id)?.text
    : [...slices.flatMap(slice => slice.due), ...schedule.due].find(row => row.id === command.dueId)?.text;
}

/** What a player asked for and the GM applied. Whom the GM added or took out, who saved and what it did are the GM's, so
 * a player's row names the caster and those the request named, and reads the same whatever happened. */
const isAnswered = ({ actionUse }: ActionRecord) => !!actionUse?.approval;
const namedBy = ({ actionUse }: ActionRecord) => actionUse?.approval ? [actionUse.request.intent.actor.instanceId, ...actionUse.approval.targets] : undefined;

const OUTCOMES: Record<string, Partial<Record<UseOutcome, string>>> = {
  attack: { landed: "Hit", critical: "Critical hit", resisted: "Miss" },
  save: { landed: "Failed", resisted: "Saved" },
  hp: { landed: "Affected", resisted: "Not affected" },
};

/**
 * What each creature rolled and took, step by step, for the GM: "Bandit: Failed, 26 · Orc: Saved, 13; Bandit: Hit, 4". One that
 * several attacks went to is there once for each, in their order.
 */
function resultsByTarget({ steps }: NonNullable<ActionRecord["actionUse"]>, nameOf: (id: number) => string): string {
  return steps.flatMap(({ test, rows, damage }) => {
    const taken = damage.flatMap(({ outcomes }) => outcomes).map(({ targetId, ...hit }) => ({ targetId, amount: hit.status === "zero" ? 0 : hit.amount }));
    const single = test === "attack";
    /** Whether an attack that missed still hurt this creature. */
    const hurtByMiss = (id: number) => taken.filter(hit => hit.targetId === id).length > rows.filter(row => row.targetId === id && row.outcome !== "resisted").length;
    const missed = new Set(single ? rows.map(row => row.targetId).filter(hurtByMiss) : []);
    const linked = rows.some(({ hit }) => hit !== undefined);
    const lines = rows.flatMap(({ targetId, outcome, hit: own }, at) => {
      // Everything a step without attacks does to one creature lands together.
      if (!single && rows.findIndex(row => row.targetId === targetId) !== at) return [];
      const next = single && !linked ? taken.findIndex(hit => hit.targetId === targetId && (outcome !== "resisted" || missed.has(targetId))) : -1;
      const hits = !single ? taken.filter(hit => hit.targetId === targetId) : linked ? taken.slice(own ?? taken.length).slice(0, 1) : next < 0 ? [] : taken.splice(next, 1);
      const parts = [test && outcome && OUTCOMES[test][outcome], ...hits.map(({ amount }) => String(amount))].filter(Boolean);
      return parts.length ? [`${nameOf(targetId)}: ${parts.join(", ")}`] : [];
    });
    return lines.length ? [lines.join(" · ")] : [];
  }).join("; ");
}

// Never format a payload, custom label, or dependency key. Even a single operation
// can include several intentions and replay-only consequences.
function describe(action: ActionRecord, gm: boolean, exact: boolean, schedule: EncounterSchedule, own: boolean, nameOf: (id: number) => string): string | null {
  if (action.reversal) return { undo: "Undid action", redo: "Redid action", rewind: "Rewound actions" }[action.reversal.kind];
  const labels = new Set<string>();
  const { actionUse } = action;
  // What a defense stopped in a use is the GM's. A player reads the damage that was dealt.
  const paired = gm && !!actionUse?.steps.some(({ damage }) => damage.length);
  const healingText = (amount: number) => exact ? `Healing ${amount}` : "Healing";
  if (actionUse) {
    if (!gm && actionUse.approval) return own ? actionUse.approval.label : "Action";
    if (gm || own) labels.add(actionUse.label);
    if ((gm || own) && "marked" in actionUse.request.intent.payment) labels.add("Already marked on sheet");
    const results = gm && resultsByTarget(actionUse, nameOf);
    // Each creature has its own part, so what healed the user does not read as the last target's.
    const healed = paired ? action.appliedEvents.flatMap(event => event.type === "heal"
      ? [`${nameOf(event.values.targetId)}: ${healingText(event.values.amount)}`] : []) : [];
    const byCreature = [results, ...healed].filter(Boolean).join(" · ");
    if (byCreature) labels.add(byCreature);
    // Whoever kept their own left no event, so the row reads the same with or without one.
    if (actionUse.grantsTempHp) labels.add("Temporary HP");
  }
  if (action.sheetUse && !actionUse) labels.add(reactionUseText(gm || own ? action.sheetUse.use : action.sheetUse.publicUse ?? action.sheetUse.use));
  let added = 0;
  const outcomes = action.reviewedDamage?.outcomes.length ? action.reviewedDamage.outcomes : undefined;
  if (outcomes) {
    if (!exact) labels.add("Damage");
    else if (outcomes.every(result => result.status === "zero")) labels.add("No damage");
    else labels.add(`Damage ${outcomes.map(result => result.status === "zero" ? 0 : result.amount).join(" / ")}`);
  }
  for (const event of action.appliedEvents) {
    switch (event.type) {
      case "damage":
        if (!outcomes && !paired) labels.add(exact ? `Damage ${event.values.amount}` : "Damage");
        break;
      case "heal": if (!paired) labels.add(healingText(event.values.amount)); break;
      case "setTempHp":
        // Only the GM's row says it was a correction. A player reads that HP changed, also with exact HP.
        if (event.values.correction) {
          labels.add(gm ? `Temporary HP corrected to ${event.values.tempHp}` : "HP updated");
          break;
        }
        if (!actionUse?.grantsTempHp || exact) labels.add(exact ? `Temporary HP ${event.values.tempHp}` : "HP updated");
        break;
      case "setCurrentHp": labels.add(exact ? `HP set to ${event.values.hp}` : "HP updated"); break;
      case "setHp": labels.add(exact ? `Maximum HP ${event.values.hp}` : "HP updated"); break;
      case "setMaxHp": labels.add(gm ? `Own maximum HP ${event.values.hp}` : "HP updated"); break;
      case "setDeathSaves": if (exact) labels.add("Death saves updated"); break;
      case "stabilize": if (exact) labels.add("Stabilized"); break;
      case "setSpend": {
        // The mark of a use is part of it, and says nothing about whose it was.
        if (actionUse || action.sheetUse || movesMark(action)) break;
        const { kind, used, targetId, on } = event.values;
        // Only the reaction of a creature is on every board.
        if (!gm && (!own || isCounter(kind)) && !seesSpend({ isGm: false, userId: undefined }, kind,
          { role: action.participants.find(row => row.instanceId === targetId)?.role ?? "creature" })) return null;
        // One mark of maybe several, so it does not say what is left.
        labels.add(on ? `${on} · ${spendLabel(kind)}` : `${spendLabel(kind)} ${used ? "marked" : "mark cleared"}`);
        break;
      }
      case "namedReaction": if (!action.sheetUse) labels.add("Reaction used"); break;
      case "setConditions": labels.add("Conditions updated"); break;
      case "effectChange":
        // A turn that only asked the GM for damage has its ordinary row, for everyone. So has the hit that felled a
        // marked creature, whose HP this reader may not be shown.
        if (event.values.kind !== "exhaustion" && (event.values.keys.dueDamage || event.values.keys.markDrops)
          && Object.entries(event.values.keys).every(([list, ids]) => list === "dueDamage" || list === "markDrops" || !ids.length)) break;
        if (event.values.kind === "moveMark") labels.add(`${event.values.resolved.applications.map(movingSpell).find(name => name) ?? "Mark"} moved (Bonus Action)`);
        else if (event.values.kind !== "settlement") labels.add("Effects updated");
        else if (!action.reviewedDamage) {
          // The GM's own bookkeeping. With a hit it adds nothing to say.
          if (!gm) return null;
          labels.add("No damage this time");
        }
        break;
      case "moveToGrave": labels.add("Moved to grave"); break;
      case "restoreFromGrave": labels.add("Restored from grave"); break;
      case "setArmorClass":
        // Players read the number of a character where it stands. A creature's is the GM's.
        if (!gm) return null;
        labels.add(event.values.ac === null ? "Armor Class worked out again" : `Armor Class ${event.values.ac} for this fight`);
        break;
      case "setInitiative": labels.add("Initiative updated"); break;
      case "addEntity": labels.add("Combatant added"); break;
      case "removeEntity": labels.add("Combatant removed"); break;
      case "startCombat": labels.add("Combat started"); break;
      case "endCombat": labels.add("Combat ended"); break;
      case "nextTurn": labels.add(TURN_ADVANCED); break;
      case "updateEncounterSettings": if (gm) labels.add("Settings updated"); break;
      case "setHidden": if (gm) labels.add("Visibility updated"); break;
      // What a turn brought up for the GM must not change its row for anyone.
      case "markSecondaryPc": case "seedPcVitals": case "remindersPlanned": case "remindersDue": case "sheetTrade": case "privateWork": break;
      case "schedule":
        if (!gm) return null;
        labels.add([event.values.type === "done" ? "Reminder done" : "Schedule updated", reminderOf(event.values, action, schedule)].filter(Boolean).join(" · "));
        break;
      default:
        if (!gm) return null;
        if (event.type === "rosterChange" && event.values.type === "add") added++;
    }
  }
  if (added) labels.add(added > 1 ? `${added} combatants added` : "Combatant added");
  return [...labels].join(", ") || (gm ? "Board updated" : null);
}

/** The name this viewer's board shows now, or showed last for a combatant that has left. */
function viewerNames({ viewer, profilesByTemplateId }: ReversalContext, run: ReturnType<typeof runMembers>) {
  return ({ instanceId, templateId, publicName, identity }: ActionRecord["participants"][number], member = run.members.get(instanceId)) => {
    const shown = run.identity(instanceId)?.name ?? identity?.name ?? publicName;
    if (!viewer.isGm) return shown;
    return member?.privateLabel || member?.displayName || profilesByTemplateId.get(templateId)?.name || shown;
  };
}

/** One row for each recorded event. Null stands for a hit that was prevented, never for a miss. */
function actionResults(action: ActionRecord, recorded: CombatEventRecord[], nameOf: ReturnType<typeof viewerNames>, gm: boolean): HistoryResult[] {
  const result = (id: number, event: CombatEventRecord | null) =>
    action.participants.filter(row => row.instanceId === id).map((row): HistoryResult => ({ instanceId: id, name: nameOf(row), event }));
  const zeros = (outcomes: ReviewedDamage["outcomes"] = []) => outcomes.flatMap(row => row.status === "zero" ? [row.targetId] : []);
  if (action.actionUse) {
    // In the order it happened. One creature can be hit several times.
    const prevented = gm ? action.actionUse.steps.flatMap(step => step.damage.flatMap(row => zeros(row.outcomes))) : [];
    return [...recorded.flatMap(event => event.targetInstanceId === null ? [] : result(event.targetInstanceId, event)), ...prevented.flatMap(id => result(id, null))];
  }
  const prevented = new Set(zeros(action.reviewedDamage?.outcomes));
  return action.participants.flatMap(({ instanceId: id }) => prevented.has(id) ? result(id, null)
    : recorded.filter(event => event.targetInstanceId === id).flatMap(event => result(id, event)));
}

/** A reversal that would be accepted now. */
type Accepted = Pick<Extract<ReturnType<typeof previewReversal>, { ok: true }>, "preview" | "targets" | "restored" | "pools" | "created" | "keptArtificer">;

/** What this viewer may read of the run. */
interface Reading {
  visible: Map<string, HistorySummary>;
  /** For a combatant as the board has it, or as a reversal would bring it back. */
  memberName: (member: DnD5eEntityState) => string;
  /** The turn an action was taken in and who took it off turn, for the GM. */
  placeOf: (action: ActionRecord) => Pick<HistoryEntry, "turn" | "offTurn">;
  /** What a reversal would leave of each pool and of the charges of each copy, one line for all its uses, also of pools it keeps. Nothing for a sheet this viewer may not read. */
  poolsOf: (accepted: Accepted) => ReversedPool[];
}

function summaries(context: ReversalContext, events: readonly CombatEventRecord[], sheets: ReadonlyMap<number, PoolStands>): Reading {
  const { state, history, viewer, profilesByTemplateId } = context;
  const visible = new Map<string, HistorySummary>();
  const schedule = scheduleOf(state);
  const run = runMembers(state, history, profilesByTemplateId, recordedRoles(events));
  // Removal must not reveal earlier activity of a combatant who last left the board out of view.
  const hidden = viewer.isGm ? new Set<number>() : run.outOfSight;
  const nameOf = viewerNames(context, run);
  const permitted = viewer.isGm ? events
    // Nothing in Activity reads a side. That of a disguised creature is the GM's.
    : eventsForPlayer(events, hidden, run.identity).map(event => ({ ...event, targetSide: null, sourceSide: null }));
  const eventsByVersion = new Map<number, CombatEventRecord[]>();
  for (const event of permitted) {
    eventsByVersion.set(event.operationVersion, [...eventsByVersion.get(event.operationVersion) ?? [], event]);
  }
  // A group that took private work along still shows what it did to the actions a player can see. Its row says no more
  // than without that work. Anything else that is kept from them keeps the whole group from them.
  const unsaid = new Set(viewer.isGm ? [] : history.filter(isPrivate).map(action => action.operationId));
  const isTold = (targets: { operationId: string }[]) => targets.some(({ operationId }) => visible.has(operationId)) &&
    targets.every(({ operationId }) => visible.has(operationId) || unsaid.has(operationId));
  const byId = new Map(history.map(action => [action.operationId, action]));
  for (const action of history) {
    if (!viewer.isGm && action.reversal && !isTold(action.reversal.targets)) continue;
    // An answered request is judged by those it named, and so is its correction. A missing row would tell of somebody else.
    const secret = !viewer.isGm && isAnswered(action);
    const covered = viewer.isGm ? [] : (action.reversal?.targets ?? [action]).map(({ operationId }) => byId.get(operationId)!);
    const named = covered.some(isAnswered) ? new Set(covered.flatMap(row => namedBy(row) ?? row.participants.map(entry => entry.instanceId))) : undefined;
    const participants = named ? action.participants.filter(row => named.has(row.instanceId)) : action.participants;
    if (participants.some(row => !isVisibleTo(viewer, row) || hidden.has(row.instanceId))) continue;
    // Even the spell's name would confirm the target was alive at zero HP and uses death saves.
    const saves = action.appliedEvents.some(event => event.type === "stabilize" || event.type === "setDeathSaves");
    const exact = viewer.isGm || action.participants.every(row => {
      if (saves && (row.identity?.disguised || run.identity(row.instanceId)?.disguised)) return false;
      const profile = profilesByTemplateId.get(row.templateId);
      return row.role && profile && hpDisplayFor(viewer, { role: row.role },
        { ...state.settings, visibility: action.visibility }) === "exact" &&
        hpDisplayFor(viewer, profile, state.settings) === "exact";
    });
    if (saves && action.actionUse && !secret && !exact) continue;
    const { operationId, version, round, createdAt, actorUserId, source, isEffective } = action;
    // What a character did with their own counters is for the GM and whoever runs them, whoever pressed it. A rewind across it is still told.
    if (isTrade(action) && !viewer.isGm) {
      const profile = action.sheetUse && profilesByTemplateId.get(action.sheetUse.entityId);
      if (!profile || !controlsEntity(viewer, profile)) {
        unsaid.add(operationId);
        continue;
      }
    }
    const own = action.actorUserId === viewer.userId || action.actionUse?.approval?.requestedBy === viewer.userId;
    const summary = describe(action, viewer.isGm, exact, schedule, own, id => {
      const row = action.participants.find(entry => entry.instanceId === id);
      return row ? nameOf(row) : "Unavailable target";
    });
    if (!summary) {
      // A creature's action marked by the GM. A rewind across it is still told.
      if (action.appliedEvents.every(event => event.type === "setSpend")) unsaid.add(operationId);
      continue;
    }
    // Whom the GM's own use left as they were is not told either.
    const affected = secret ? new Set(action.actionUse!.approval!.targets)
      : recipientsOf(viewer.isGm || action.source === "player" ? action : { ...action, ...(action.actionUse && { actionUse: { ...action.actionUse, targets: [] } }) });
    const recorded = eventsByVersion.get(action.version) ?? [];
    const results = exact && !secret ? actionResults(action, recorded, nameOf, viewer.isGm).filter(row => viewer.isGm || !row.event?.isVoided) : [];
    visible.set(operationId, {
      operationId, version, round, createdAt, actorUserId, source, isEffective, summary, results,
      ...(action.actionUse && (viewer.isGm || own) && { actionLabel: (viewer.isGm ? undefined : action.actionUse.approval?.label) ?? action.actionUse.label }),
      ...(action.sheetUse && !action.actionUse && { use: viewer.isGm || own ? action.sheetUse.use : action.sheetUse.publicUse ?? action.sheetUse.use }),
      reversal: action.reversal?.kind ?? null,
      affected: participants.filter(row => affected.has(row.instanceId))
        .map(row => ({ instanceId: row.instanceId, name: nameOf(row) })),
    });
  }
  const memberName = (member: DnD5eEntityState) => nameOf({
    instanceId: member.instanceId, templateId: member.templateId, publicName: "", role: null, hidden: member.hidden }, member);
  const placeOf = (action: ActionRecord) => {
    const slotId = action.occurrence?.slotId;
    if (!viewer.isGm || !slotId) return {};
    const [kind, id] = slotId.split(":");
    // A group keeps its members and its name on the board alone. One that is gone has neither.
    const group = kind === "group" ? state.roster?.groups.find(row => row.id === Number(id)) : undefined;
    const memberIds = group ? group.memberIds : kind === "group" ? [] : [Number(id)];
    const nameOfId = (instanceId: number) => {
      const member = run.members.get(instanceId);
      return member && memberName(member);
    };
    const name = group ? group.name : memberIds.length ? nameOfId(memberIds[0]) : undefined;
    if (!name) return {};
    const actor = action.reversal ? undefined : actingId(action, eventsByVersion.get(action.version) ?? []);
    const offTurn = actor !== undefined && !memberIds.includes(actor) ? nameOfId(actor) : undefined;
    return { turn: { id: action.occurrence!.id, name }, ...(offTurn !== undefined && { offTurn }) };
  };
  /** The reversal is accepted, so the copy holds what the newest use left, or for a Redo what the oldest found. */
  function chargesOf(targets: readonly ActionRecord[], kept: ReadonlySet<string>, redo: boolean): ReversedPool[] {
    const copies = new Map<string, ReversedPool>();
    for (const { operationId, sheetUse } of redo ? targets : [...targets].reverse()) {
      const charge = sheetUse?.artificer?.charge;
      const items = sheetUse && sheets.get(sheetUse.entityId)?.artificer.items;
      if (!items || !charge || "used" in charge || kept.has(operationId)) continue;
      const { instanceId, entityId, use } = sheetUse, { rowId, before, after } = charge, full = after.max;
      const [from, to] = redo ? [before?.current ?? full, after.current] : [after.current, before?.current ?? full];
      const key = `${entityId}/${rowId}`, label = `${items.find(item => item.rowId === rowId)?.name ?? use.name} charges`;
      copies.set(key, { instanceId, label, before: copies.get(key)?.before ?? from, after: to });
    }
    return [...copies.values()];
  }
  const poolsOf: Reading["poolsOf"] = ({ preview, targets, pools, created, keptArtificer }) => {
    // The sheet is bound to one combatant for the whole range, or the reversal is refused as a handoff.
    const owners = new Map(targets.flatMap(({ sheetUse }): [number, number][] => sheetUse ? [[sheetUse.entityId, sheetUse.instanceId]] : []));
    for (const target of targets) for (const change of target.beasts ?? []) owners.set(change.entityId, change.instanceId);
    for (const target of targets) for (const change of target.wizard ?? []) owners.set(change.entityId, change.instanceId);
    for (const target of targets) for (const change of target.druid ?? []) owners.set(change.entityId, change.instanceId);
    const labelOf = (entityId: number, poolId: PcPoolId) => targets.flatMap(sheetPayments)
      .flatMap(use => use.entityId === entityId ? use.pools : [])
      .find(fact => fact.poolId === poolId)!.label;
    const left = ({ capacity }: { capacity: number }, used: number) => Math.max(0, capacity - used);
    const changed = [...pools].flatMap(([entityId, stands]) => [...stands].flatMap(([poolId, { spent }]) => {
      const sheet = sheets.get(entityId), instanceId = owners.get(entityId);
      if (!sheet || instanceId === undefined) return [];
      // A made slot moves how many there are of its level, which can be none at all.
      const level = poolId as PcSlotPoolId, slots = sheet.creatable.get(level), count = created.get(entityId)?.get(level);
      const pool = sheet.pools.get(poolId) ?? (slots && count !== undefined ? { label: labelOf(entityId, poolId), capacity: 0, spent: slots.spent } : undefined);
      if (!pool) return [];
      const more = slots && count !== undefined ? count - slots.count : 0;
      return [{ instanceId, label: pool.label, before: left(pool, pool.spent), after: left({ capacity: pool.capacity + more }, spent) }];
    }));
    const kept = (preview.kept ?? []).flatMap(({ entityId, poolId }): ReversedPool[] => {
      const stands = sheets.get(entityId), instanceId = owners.get(entityId);
      if (!stands || instanceId === undefined) return [];
      // One that is gone from the sheet has the name it was paid under.
      const pool = stands.pools.get(poolId);
      const label = pool?.label ?? labelOf(entityId, poolId);
      const now = pool ? left(pool, pool.spent) : null;
      return [{ instanceId, label, before: now, after: now, kept: true }];
    });
    return [...changed, ...chargesOf(targets, keptArtificer, preview.kind === "redo"), ...kept];
  };
  return { visible, memberName, placeOf, poolsOf };
}

/** The one combatant an action was made by, as far as its results or the effects it wrote tell. */
function actingId(action: ActionRecord, events: readonly CombatEventRecord[]): number | undefined {
  // A cure changes another caster’s effect. Its remaining recipients still name that caster.
  if (!events.length && action.actionUse) return action.actionUse.request.intent.actor.instanceId;
  const actors = new Set(events.map(event => event.actor?.instanceId ?? (event.correctedFrom ? event.correctedFrom.instanceId : event.sourceInstanceId)));
  if (!events.length) {
    for (const change of action.changes) {
      if (change.scope === "effects") for (const { source } of change.after.applications) actors.add(typeof source === "number" ? source : null);
    }
  }
  return actors.size === 1 ? [...actors][0] ?? undefined : undefined;
}

/** A row as a page or a read of its own gives it. */
const entryOf = (context: ReversalContext, action: ActionRecord, reading: Reading, told = context.viewer.isGm): HistoryEntry =>
  ({ ...reading.visible.get(action.operationId)!, ...reading.placeOf(action), correction: correction(context, action, reading, told) });

/** The consequences of a reversal that would be accepted now. */
function consequences({ state, history, viewer, profilesByTemplateId }: ReversalContext,
  accepted: Accepted, { memberName, poolsOf }: Reading) {
  const { targets, restored } = accepted;
  return compareReversal({ before: state, after: restored, targets, history, viewer, profiles: profilesByTemplateId,
    pools: poolsOf(accepted), nameOf: memberName });
}

/** `told` adds what it would change. The GM is always told. */
function correction(context: ReversalContext, action: ActionRecord, reading: Reading, told: boolean): HistoryEntry["correction"] {
  const { state, viewer } = context;
  const { visible } = reading;
  if (action.reversal || state.phase !== "running" ||
      (!viewer.isGm && (action.source !== "player" || action.actorUserId !== viewer.userId))) return null;
  const result = previewReversal(context, action.isEffective ? "undo" : "redo", action.operationId);
  // Never pass on the whole result. It holds the actions and the board after them.
  if (viewer.isGm) return result.ok ? { ok: true, preview: result.preview, ...consequences(context, result, reading) } : result;
  if (result.ok) {
    if (result.preview.targets.some(target => target.expectedLastReversalId && !visible.has(target.expectedLastReversalId))) {
      // What stood behind this row is kept from them. It has no correction, and that is all they are told.
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, preview: result.preview, ...(told && consequences(context, result, reading)) };
  }
  // Naming an answered request would tell that it reached somebody it did not name, or what it left of them.
  const secret = context.history.some(row => row.operationId === result.blockerId && isAnswered(row));
  const blocker = result.reason === "dependency" && result.blockerId && !secret ? visible.get(result.blockerId) : undefined;
  if (blocker) return { ...result, ...(told && { blocker }) };
  // Only reached with the right to read the sheet, so it says nothing they cannot see there.
  if (result.reason === "resource") return { ok: false, reason: "resource" };
  return { ok: false, reason: "unavailable" };
}

/** Counted and named from what the viewer may see alone, so that neither tells of an action that is kept from them. */
function undoneActions(context: ReversalContext, reading: Reading): UndoneActions {
  const { visible } = reading;
  const undone = context.history.filter(action => !action.reversal && !action.isEffective && visible.has(action.operationId));
  const standing = new Set(undone.map(action => action.lastReversalId));
  const newest = context.history.filter(({ operationId }) => standing.has(operationId)).at(-1);
  const first = newest && undone.find(action => action.lastReversalId === newest.operationId);
  return { count: undone.length, last: first ? entryOf(context, first, reading) : null };
}

/** Whether a page lists undone actions and the rows of their reversals. Neither names every row, as before the choice existed. */
export type UndoneRows = "hide" | "show";

/** `mine` chooses the list of originals: reversals are folded into the rows they changed, which stay in place, and an
 * eligible correction says what it changes. True leaves only what the viewer submitted, whoever it was credited to. */
async function getHistory(scope: Scope, limit: number, cursor?: HistoryCursor, undone?: UndoneRows, mine?: boolean): Promise<EncounterHistory> {
  const { state, context, events, sheets } = await readBoard(scope);
  const runId = context?.runId ?? null;
  if (cursor && cursor.runId !== runId) throw new HttpError(409, "Encounter history has changed");
  const page: EncounterHistory = {
    encounterId: scope.encounterId, runId, version: state.version, phase: state.phase, entries: [], nextCursor: null,
    ...(undone && { undone: { count: 0, last: null } }),
  };
  if (!context) return page;
  const reading = summaries(context, events, sheets);
  if (undone) page.undone = undoneActions(context, reading);
  for (let i = context.history.length - 1; i >= 0; i--) {
    const action = context.history[i];
    if (cursor && action.version >= cursor.beforeVersion) continue;
    if (undone === "hide" && (action.reversal || !action.isEffective)) continue;
    if (mine !== undefined && action.reversal) continue;
    if (mine && action.actorUserId !== scope.user.id && action.actionUse?.approval?.requestedBy !== scope.user.id) continue;
    if (!reading.visible.has(action.operationId)) continue;
    if (page.entries.length === limit) {
      page.nextCursor = { runId: context.runId, beforeVersion: page.entries[limit - 1].version };
      break;
    }
    page.entries.push(entryOf(context, action, reading, scope.user.is_gm || mine !== undefined));
  }
  return page;
}

/** What one grouped reversal covers, in the order it happened: a rewind to before this action, or its Redo with
 * everything that was undone together. */
async function previewGroup(scope: Scope, operationId: string, kind: "rewind" | "redo"): Promise<RewindPreview> {
  return encounterRequestQueue.enqueue(scope.encounterId, async () => {
    if (!scope.user.is_gm) throw new HttpError(403, "GM access required");
    const { context, events, sheets } = await lockBoard(scope);
    if (!context) return { ok: false, reason: "stale" };
    const result = previewReversal(context, kind, operationId);
    if (!result.ok) return result;
    const reading = summaries(context, events, sheets);
    return { ok: true, preview: result.preview, ...consequences(context, result, reading),
      actions: result.preview.targets.map(target => reading.visible.get(target.operationId)!) };
  });
}

/** One action as it stands, whatever a page lists, with what was entered for it. */
async function getAction(scope: Scope, operationId: string): Promise<HistoryAction> {
  if (!scope.user.is_gm) throw new HttpError(403, "GM access required");
  const { state, context, events, sheets } = await readBoard(scope);
  const action = context?.history.find(row => row.operationId === operationId);
  if (!context || !action) throw new NotFoundError("This action is not in the current fight");
  const reading = summaries(context, events, sheets);
  let entry = entryOf(context, action, reading);
  // A commit also refuses to put back a creature whose template is gone, which no later press can change. Asked for
  // this one action alone, never for each row of a page.
  if (entry.correction?.ok && !await actionModel.canRestoreTemplates(
    await campaignOf(scope), templatesBroughtBack(context.history, entry.correction.preview), corePool)) {
    entry = { ...entry, correction: { ok: false, reason: "unavailable" } };
  }
  return {
    encounterId: scope.encounterId, runId: context.runId, version: state.version, lastReversalId: action.lastReversalId,
    entry,
    input: recordedInput(action),
  };
}

async function getUseReceipt(scope: Scope, runId: string, useId: string): Promise<import("shared/DTO/encounterHistory.js").ActionUseReceipt> {
  const { encounterId, user } = scope;
  return encounterRequestQueue.enqueue(encounterId, async () => {
    await campaignOf(scope);
    const access = await readAccess(corePool, encounterId, user.id);
    assertAccess(scope, access, access?.phase);
    if (access.runId !== runId) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    const action = await actionModel.findUse({ encounterId, runId }, useId, corePool);
    if (!action || (action.actorUserId !== user.id && action.actionUse?.approval?.requestedBy !== user.id)) return { saved: false };
    const { operationId, version, isEffective } = action;
    const approval = action.actionUse?.approval;
    return { saved: true, operationId, version, isEffective,
      ...(approval?.requestedBy === user.id && approval.amountsChanged && { amountsChanged: true }) };
  });
}

async function getProposals(scope: Scope, runId: string) {
  const { encounterId, user } = scope;
  return withReadSnapshot(corePool, async db => {
    const campaignId = await campaignOf(scope, db);
    const access = await readAccess(db, encounterId, user.id);
    assertAccess(scope, access, access?.phase);
    if (access.runId !== runId || access.phase !== "running" || !access.current) return { proposals: [] };
    return listProposals(db, { encounterId, runId }, viewerOf(scope, campaignId));
  });
}

async function updateProposals(scope: Scope, runId: string, command: ProposalCommand) {
  const { encounterId, user } = scope;
  const run = { encounterId, runId };
  return encounterRequestQueue.enqueue(encounterId, async () => {
    const campaignId = await campaignOf(scope);
    const viewer = viewerOf(scope, campaignId);
    const result = await withTransaction(corePool, async db => {
      const { active, selected } = await lockCampaignAndCurrentEncounter(db, campaignId);
      if (!active || selected !== encounterId || (!user.is_gm && !await lockCampaignMembership(db, campaignId, user.id))) {
        throw new NotFoundError(ENCOUNTER_NOT_FOUND);
      }
      const state = await getSnapshot(encounterId, db);
      if (state?.phase !== "running" || (await actionModel.currentRun(encounterId, db))?.runId !== runId) {
        throw new HttpError(409, "Reopen this encounter before sending an action.");
      }
      const requester = await changeProposal(db, run, state, viewer, command);
      return { requester, list: await listProposals(db, run, viewer) };
    });
    proposalChanged(encounterId, result.requester);
    return result.list;
  });
}

export default { getProposals, updateProposals, getHistory, previewGroup, getAction, getUseReceipt };
