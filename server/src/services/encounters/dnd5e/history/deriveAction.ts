import { isDeepStrictEqual } from "node:util";
import { branchOf, drainsTarget, grantsTempHp, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { isBlindnessDeafness, isRestorationCondition } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { effectAnchors } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectApplication, EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { activeConditions, endings, linked, projectEffects, recipientEffect, timingAnchors } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { isIncapacitatingCondition } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { scheduleOf, scheduleSlice } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { buriedKey, buriedTurn, countsOf, passedTurns, previousCount, roundCursor, scheduledBoundaries, type BuriedTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import type { RosterState, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot, turnOccurrence } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { deriveCombatEventsFromStep, type DerivedCombatEvent } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { isEntityEvent, type DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { playerIdentities } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { controlsEntity, isInPlay } from "shared/domain/encounters/dnd5e/view.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { PreparedDamage } from "../damageRequest.js";
import { changedIds, effectDelta, isCombatRecordingEvent, isPlacement, opensTurn, setsIncapacity } from "../dnd5eRequestExecutor.js";
import type { ActionChange, ActionParticipant, NewAction, SheetUse } from "./actionRecord.js";
import type { CompanionTurn } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { beastParts } from "./beastHistory.js";
import { anchorKeys, boundaryKeys, deathWardKey, hexKey, timingKey } from "./dependencyKeys.js";

interface ActionContext {
  beasts?: NewAction["beasts"];
  campaignId: number;
  recordedBy: { userId: number; isGm: boolean };
  profilesByTemplateId: ReadonlyMap<number, EntityCombatProfile>;
  /** The accepted review behind this operation. Its hits are already among the applied events. */
  damage?: PreparedDamage;
  actionUse?: NewAction["actionUse"];
  sheetUse?: SheetUse;
}

function changedFields<T extends object>(previous: T, next: T, skip: (keyof T)[] = []) {
  const before: Partial<T> = {};
  const after: Partial<T> = {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof T)[]);
  for (const key of keys) {
    if (skip.includes(key) || isDeepStrictEqual(previous[key], next[key])) continue;
    if (previous[key] !== undefined) before[key] = previous[key];
    if (next[key] !== undefined) after[key] = next[key];
  }
  return Object.keys(before).length || Object.keys(after).length ? { before, after } : null;
}

/** Entry by entry, so an unrelated reminder never stands in the way of a correction. */
function scheduleDelta(previous: DnD5eEncounterState, next: DnD5eEncounterState): ActionChange | null {
  const old = scheduleOf(previous), now = scheduleOf(next);
  const keys = { reminders: changedIds(old.reminders, now.reminders), due: changedIds(old.due, now.due), done: changedIds(old.done, now.done) };
  if (!Object.values(keys).some(ids => ids.length) && old.nextId === now.nextId) return null;
  return { scope: "schedule", keys, before: scheduleSlice(old, keys), after: scheduleSlice(now, keys), nextId: now.nextId };
}

function changedSlices(previous: DnD5eEncounterState, next: DnD5eEncounterState): ActionChange[] {
  const changes: ActionChange[] = [];
  const effects = previous.effects && next.effects && effectDelta(previous.effects, next.effects);
  const board = changedFields(previous, next, ["id", "system", "version", "entityStates", "turnGeneration", "effects", "schedule"]);
  if (board) changes.push({ scope: "board", ...board });
  const remaining = new Map(next.entityStates.map(entity => [entity.instanceId, entity]));
  for (const [index, before] of previous.entityStates.entries()) {
    const { instanceId } = before;
    const after = remaining.get(instanceId);
    remaining.delete(instanceId);
    if (!after) {
      changes.push({ scope: "entity", instanceId, before, after: null, index });
      continue;
    }
    // Compatibility lists and concentration are projections, never a second restore authority.
    const fields = changedFields(before, after, effects ? ["conditions", "isConcentrating"] : []);
    if (fields) changes.push({ scope: "entity", instanceId, ...fields });
  }
  for (const [instanceId, after] of remaining) changes.push({ scope: "entity", instanceId, before: null, after });
  if (effects) changes.push({ scope: "effects", ...effects });
  const schedule = scheduleDelta(previous, next);
  if (schedule) changes.push(schedule);
  return changes;
}

function linkedMembers(app: EffectApplication) {
  const ids = new Set(effectAnchors(app.snapshot));
  if (typeof app.source === "number") ids.add(app.source);
  for (const recipient of app.recipients) {
    ids.add(recipient.instanceId);
    for (const anchor of effectAnchors(recipient.overrides)) ids.add(anchor);
  }
  return ids;
}

/** Recipient rows that an effect gained or lost. */
function changedMembers(before: readonly EffectApplication[], after: readonly EffectApplication[]) {
  const rows = (apps: readonly EffectApplication[]) => new Set(apps.flatMap(app => app.recipients.map(recipient => recipient.id)));
  const old = rows(before), now = rows(after);
  return [...old].filter(id => !now.has(id)).concat([...now].filter(id => !old.has(id)));
}

function groupOf(board: RosterState, id: number) {
  return board.roster.groups.find(group => group.memberIds.includes(id));
}

/** Members of a slot, with the dead whose group still takes the turn they shared. */
function turnMembers(board: RosterState, slot: TurnSlot) {
  const group = board.roster.groups.find(item => slot.id === `group:${item.id}`);
  const dead = group?.memberIds.filter(id => board.entityStates.some(row => row.instanceId === id && row.inGrave)) ?? [];
  return [...slot.memberIds, ...dead];
}

/** Whether a member's group still takes a turn, which its dead then share. */
function sharesTurn(board: RosterState, id: number) {
  return !!groupOf(board, id)?.memberIds.some(mate =>
    board.entityStates.some(row => row.instanceId === mate && !row.inGrave && !row.inReserve));
}

/** Turns of dead members that may have passed, even when no effect was left to record it, as the keys of
 * what would have counted them. The order within a tie is unknown then, so any move that touches it counts. */
function passedDead(before: RosterState, after: RosterState) {
  const from = previousCount(before);
  const to = roundCursor(after);
  const wrapped = after.currentRound !== before.currentRound;
  if (!from || !to || (!wrapped && from.id === to.id && from.initiative === to.initiative && from.rank === to.rank)) return [];
  function crosses(start: number, end: number, count: number) {
    return wrapped ? start >= count || end <= count : start >= count && end <= count;
  }
  return after.entityStates.flatMap(({ instanceId: id, inGrave }) => {
    if (!inGrave || (sharesTurn(before, id) && sharesTurn(after, id))) return [];
    return [...countsOf(after, id)].flatMap(([key, { initiative, rank }]) => {
      if (crosses(from.rank, to.rank, rank)) return [key === id ? anchorKeys.main(id) : anchorKeys.extra(id)];
      // Only a record from before blank turns were marked can have counted this one.
      return key === id && crosses(from.initiative, to.initiative, initiative) ? [anchorKeys.numeric(id)] : [];
    });
  });
}

/** Whether later turns can count this record although no position they cross shows it. Either an
 * edit left its turn behind the cursor, so the next start counts it, or the dead member has been
 * rolled again and the board no longer holds the position it died at. */
function isDisplaced(turn: BuriedTurn, board: RosterState) {
  const member = board.entityStates.find(row => row.instanceId === turn.instanceId);
  const slot = currentSlot(board);
  if (!member || !slot) return false;
  const count = countsOf(board, turn.instanceId).get(buriedKey(turn));
  if (member.inGrave && (count?.initiative !== turn.initiative ||
    (turn.blank !== undefined && turn.blank !== (count.rank === Number.NEGATIVE_INFINITY)))) return true;
  if (member.inGrave && !sharesTurn(board, turn.instanceId)) {
    return passedTurns([turn], { board, slot, boundary: "start" }).length > 0;
  }
  // Someone who still acts has missed this round's turn. It is counted as the next round begins.
  const next = buriedTurn(board, buriedKey(turn));
  return !!next && next.round > turn.round;
}

/** Displaced turns that a starting turn would count: this round's for the dead, and the last
 * round's for everyone once it is over. Parking suspends them. */
function observeDisplaced(before: RosterState, after: RosterState, read: Set<string>) {
  const wrapped = after.currentRound !== before.currentRound;
  for (const { instanceId: id, inGrave, inReserve } of after.entityStates) {
    if (inReserve) continue;
    if (wrapped) read.add(`linkEdit:displaced:${id}:${before.currentRound}`);
    if (inGrave && !sharesTurn(after, id)) read.add(`linkEdit:displaced:${id}:${after.currentRound}`);
  }
}

function initiatives(board: RosterState, id: number) {
  return [...countsOf(board, id).values()].map(count => count.initiative);
}

/** Each concentration by application and caster, and whether it has a target in play. Zero is manual. */
function concentrations(effects: EffectsState | undefined) {
  const held = new Map<string, boolean>();
  for (const id of effects?.manualConcentration ?? []) held.set(`0:${id}`, true);
  for (const app of effects?.applications ?? []) {
    const targets = app.recipients.filter(recipient => linked(app, recipient));
    if (typeof app.source === "number" && targets.length) held.set(`${app.id}:${app.source}`, targets.some(r => !r.dormant));
  }
  return held;
}

/** What this step would have ended or counted on an effect that was no longer there. Only the
 * transition itself is read, so a hit that a grappler survives stays independent of its grapple. */
function observeEndings(event: DnD5eEncounterEvent, before: RosterState, after: RosterState, read: Set<string>) {
  const old = new Map(before.entityStates.map(row => [row.instanceId, row]));
  const stopped = (effects: EffectsState | undefined, id: number) =>
    !!effects && projectEffects(effects, id).badges.has("incapacitated");
  for (const row of after.entityStates) {
    const { instanceId: id, inGrave, currentHp } = row;
    const previous = old.get(id);
    if (!previous) continue;
    const dies = inGrave && !previous.inGrave;
    const counts = initiatives(after, id);
    if (dies) {
      read.add(`linkEdit:release:sourceDead:${id}`);
      read.add(`linkEdit:anchor:${id}`);
      // Its place in a tie comes from the records of those already dead.
      if (after.effects?.applications.some(app => timingAnchors(app).has(id))) {
        for (const other of after.entityStates) {
          if (other.inGrave && initiatives(after, other.instanceId).some(count => counts.includes(count))) read.add(`linkEdit:buried:${other.instanceId}`);
        }
      }
    }
    // A record keeps the position held at death, whatever the GM rolls later.
    if (previous.inGrave && !isDeepStrictEqual(countsOf(before, id), countsOf(after, id))) {
      read.add(`linkEdit:anchor:${id}`);
      read.add(`linkEdit:buried:${id}`);
    }
    const targeted = isEntityEvent(event) && event.values.targetId === id && (event.type === "damage" ||
      event.type === "setCurrentHp" || event.type === "setHp" || event.type === "setDeathSaves" || event.type === "setConditions");
    if ((currentHp === 0 && (dies || targeted)) || (targeted && setsIncapacity(event, after.settings.automation.impliedConditions)) ||
        (event.type === "effectChange" && stopped(after.effects, id) && !stopped(before.effects, id))) {
      read.add(`linkEdit:release:sourceIncapacitated:${id}`);
    }
  }
  for (const key of passedDead(before, after)) read.add(key);
  if (event.type === "nextTurn" || scheduledBoundaries(before, { type: "roster", after }).some(step => step.boundary === "start")) {
    observeDisplaced(before, after, read);
  }
  const current = concentrations(after.effects);
  for (const [key, active] of concentrations(before.effects)) {
    if (!current.has(key) || (active && !current.get(key))) read.add(`linkEdit:bound:${key}`);
  }
}

/** What a recipient waits for: its clock, if one runs, and the boundaries its saves and its damage are asked at. */
function recipientTiming(app: EffectApplication, recipient: EffectApplication["recipients"][number]) {
  const { overrides, dormant } = recipient;
  const clock = recipient.clock === undefined ? app.clock : recipient.clock;
  const saves = (overrides.saves ?? app.snapshot.saves).map(({ anchor, boundary }) =>
    ({ boundary, anchor: anchor === "source" ? app.source : anchor === "target" ? recipient.instanceId : anchor.instanceId }));
  const damage = app.snapshot.damageTiming;
  if (damage) saves.push({ boundary: damage.boundary, anchor: damage.anchor === "source" ? app.source : recipient.instanceId });
  return { clock: clock ? { ...clock, duration: overrides.duration ?? app.snapshot.duration } : null, saves, dormant: !!dormant };
}

type Timing = ReturnType<typeof recipientTiming>;

/** Whether a clock or save starts now or is retimed. One that is only kept or removed does not count. */
function startsTiming(old: Timing | undefined, { clock, saves, dormant }: Timing) {
  // An effect that wakes starts everything it has.
  const kept = old && (dormant || !old.dormant) ? old : undefined;
  if (clock && !isDeepStrictEqual(kept?.clock, clock)) return true;
  const left = [...kept?.saves ?? []];
  return saves.some(save => {
    const index = left.findIndex(other => isDeepStrictEqual(other, save));
    if (index >= 0) left.splice(index, 1);
    return index < 0;
  });
}

/** Links an application gives up or takes on, for a later step that would have ended or counted it. */
function linkKeys(app: EffectApplication, board: RosterState, write: Set<string>) {
  const everyTurn = timingAnchors(app, true);
  for (const id of timingAnchors(app)) {
    write.add(anchorKeys.main(id)).add(anchorKeys.known(id));
    if (everyTurn.has(id)) write.add(anchorKeys.extra(id));
    if (board.roster.blanksLast && app.buried?.some(turn => turn.instanceId === id && turn.blank === undefined)) {
      write.add(anchorKeys.numeric(id));
    }
  }
  for (const turn of app.buried ?? []) {
    write.add(`linkEdit:buried:${turn.instanceId}`);
    if (isDisplaced(turn, board)) {
      write.add(`linkEdit:displaced:${turn.instanceId}:${Math.max(turn.round, board.currentRound)}`);
    }
  }
  if (typeof app.source !== "number") return;
  if (app.boundTo !== undefined) write.add(`linkEdit:bound:${app.boundTo}:${app.source}`);
  for (const ending of new Set(app.recipients.flatMap(recipient => endings(app, recipient)))) {
    if (ending !== "sourceConcentrationEnds") write.add(`linkEdit:release:${ending}:${app.source}`);
  }
}

/** Dependencies come from the steps, including reads that produced no net change.
 * Only the final difference is a restore patch. */
function dependencies(event: DnD5eEncounterEvent, state: DnD5eEncounterState, read: Set<string>, write: Set<string>) {
  // A disabled rule may leave no effect delta. Record the boundary itself
  // as well as independent applications, edits and save resolutions.
  if (isPlacement(event) || event.type === "nextTurn" ||
      (event.type === "effectChange" && event.values.kind !== "exhaustion")) read.add("settings:automation");
  if (isEntityEvent(event)) {
    const id = event.values.targetId;
    // A later spend, including a named exception with no mark change, relied on being free to react.
    if (event.type === "namedReaction" || (event.type === "setReactionUsed" && event.values.used)) {
      read.add(`linkEdit:armsOfHadar:${id}`);
    }
    // A named one was also refused under Stunned and the like, whatever the HP. A mark by hand asks for neither.
    if (event.type === "namedReaction") read.add(`conditions:${id}`).add(`linkEdit:canAct:${id}`);
    // A correction must not bring a healing block back underneath a later heal or Sentinel choice.
    if (event.type === "heal" || (event.type === "damage" && typeof event.values.stayAtOne === "object")) {
      read.add(`linkEdit:chillTouch:${id}`);
    }
    if (isCombatRecordingEvent(event) || event.type === "stabilize" || event.type === "moveToGrave" || event.type === "seedPcVitals") {
      read.add(`vitals:${id}`);
      write.add(`vitals:${id}`);
    }
    if (event.type === "damage" || event.type === "setCurrentHp" || event.type === "setHp" ||
        event.type === "setDeathSaves" || event.type === "setConditions") read.add(`concentration:${id}`);
    switch (event.type) {
      case "damage": case "heal": case "setCurrentHp": case "setHp": case "setDeathSaves":
        read.add("settings:automation");
        break;
      case "setConditions":
        read.add("settings:automation");
        if (event.values.exhaustion !== undefined) write.add(`exhaustion:${id}`);
        if (event.values.conditions.some(condition => condition.duration !== null)) read.add("turn");
        write.add(`conditions:${id}`);
        break;
      case "seedPcVitals":
        if (event.values.vitals) {
          write.add(`conditions:${id}`);
          write.add(`exhaustion:${id}`);
        }
        break;
      case "setHidden":
        write.add(`hidden:${id}`);
        break;
      case "moveToGrave": case "restoreFromGrave":
        // Placement checks even an empty graph for links to end or activate.
        read.add(event.type === "moveToGrave" ? `concentration:${id}` : `dormant:${id}`);
        if (event.type === "moveToGrave") read.add(`linkEdit:pendingMember:${id}`);
        write.add(`grave:${id}`);
        break;
    }
  }
  switch (event.type) {
    case "effectChange": {
      if (event.values.kind === "exhaustion") {
        read.add(`concentration:${event.values.affectedIds[0]}`);
        write.add(`exhaustion:${event.values.affectedIds[0]}`);
        break;
      }
      const { keys, affectedIds, resolved } = event.values;
      for (const id of keys.applications) {
        read.add(`linkEdit:pending:${id}`);
        read.add(`application:${id}`);
        write.add(`application:${id}`);
      }
      for (const id of keys.pending) write.add(`pending:${id}`);
      const previousPending = state.effects?.pending.filter(p => keys.pending.includes(p.id)) ?? [];
      const choices = "results" in event.values ? event.values.results.map(r => r.prompt) : [];
      for (const prompt of [...previousPending, ...resolved.pending, ...choices]) {
        read.add(`application:${prompt.applicationId}`);
        if (prompt.recipientId !== null) read.add(`recipient:${prompt.recipientId}`);
        if (prompt.reason === "concentration") read.add(`concentration:${prompt.instanceId}`);
        // Once a dependency ends, a correction must not revive its dismissed check.
        write.add(`linkEdit:pending:${prompt.applicationId}`);
        write.add(`linkEdit:pendingMember:${prompt.instanceId}`);
        const source = state.effects?.applications.find(app => app.id === prompt.applicationId)?.source;
        if (typeof source === "number") write.add(`linkEdit:pendingMember:${source}`);
        if (prompt.status === "due") write.add("linkEdit:due");
      }
      // As a check does, a turn that asked for damage rests on the effect. Whoever settles it rests on the turn.
      for (const id of keys.dueDamage ?? []) write.add(`dueDamage:${id}`);
      for (const due of resolved.dueDamage ?? []) read.add(`application:${due.applicationId}`);
      for (const { id, dueId, recipientId } of resolved.settlements ?? []) {
        // The recipient's place in the effect, never the effect itself, which the hit leaves as it is.
        read.add(`linkEdit:member:${recipientId}`);
        if (dueId !== null) read.add(`dueDamage:${dueId}`);
        write.add(dueId === null ? `settled:free:${id}` : `settled:${dueId}:${recipientId}`);
      }
      // A move rests on the fall it follows, on the turn it is made in and on the caster it is made for.
      for (const id of keys.markDrops ?? []) {
        read.add(`markDrop:${id}`);
        write.add(`markDrop:${id}`);
      }
      // A fall records the current turn for the older printing. Simply retiring a drop reads no turn.
      if (event.values.kind === "moveMark" || resolved.markDrops?.length) read.add("turn");
      for (const id of keys.legacy) write.add(`legacy:${id}`);
      for (const id of keys.manualConcentration) {
        read.add("linkEdit:pending:0");
        write.add(`concentration:${id}`);
      }
      for (const id of keys.fallenProne) write.add(`conditions:${id}`);
      for (const fact of state.effects?.legacy ?? []) {
        if (keys.legacy.includes(fact.id)) write.add(`conditions:${fact.instanceId}`);
      }
      const previous = (state.effects?.applications ?? []).filter(a => keys.applications.includes(a.id));
      for (const app of previous) {
        // An inverse may restore a former endpoint only until that member is removed.
        const next = resolved.applications.find(candidate => candidate.id === app.id);
        const retained = next && linkedMembers(next);
        for (const id of linkedMembers(app)) {
          if (!retained?.has(id)) write.add(`linkEdit:${id}`);
        }
        // A missing dormant recipient produces no delta when either side deploys.
        for (const recipient of app.recipients) {
          if (!recipient.dormant) continue;
          write.add(`dormant:${recipient.instanceId}`);
          if (typeof app.source === "number") write.add(`dormant:${app.source}`);
        }
      }
      for (const app of resolved.applications) {
        const old = previous.find(candidate => candidate.id === app.id);
        // A record can be copied from another effect timed to the same dead member.
        for (const turn of app.buried ?? []) {
          if (!old?.buried?.some(item => item.instanceId === turn.instanceId)) read.add(`linkEdit:buried:${turn.instanceId}`);
        }
        // Binding looks up what the source holds. Finding nothing depends on that too.
        const follows = (item: EffectApplication) => item.recipients.map(r => endings(item, r).includes("sourceConcentrationEnds"));
        if (typeof app.source === "number" && follows(app).includes(true) && (!old || old.source !== app.source ||
            (app.boundTo !== undefined && app.boundTo !== old.boundTo) || !follows(old).includes(true))) {
          read.add(`concentration:${app.source}`);
        }
      }
      for (const id of changedMembers(previous, resolved.applications)) write.add(`linkEdit:member:${id}`);
      const board = rosterState(state);
      for (const app of [...previous, ...resolved.applications]) {
        linkKeys(app, board, write);
        if (typeof app.source === "number" && app.recipients.some(r => r.overrides.concentration ?? app.snapshot.concentration)) {
          read.add(`conditions:${app.source}`);
          read.add(`concentration:${app.source}`);
          write.add(`concentration:${app.source}`);
        }
        // Only the resolved side can start a clock or save, which depends on the turn it starts in.
        const old = resolved.applications.includes(app) ? previous.find(candidate => candidate.id === app.id) : app;
        const manualImpairment = !app.cast && isBlindnessDeafness(app);
        for (const r of app.recipients) {
          if (manualImpairment && !r.dormant) write.add(`linkEdit:blindnessDeafness:${r.instanceId}`);
          if (app.cast && app.cast.name !== "huntersMark" && !r.dormant) write.add(`linkEdit:${app.cast.name}:${r.instanceId}`);
          const kept = old?.recipients.find(candidate => candidate.id === r.id);
          if (startsTiming(kept && recipientTiming(old!, kept), recipientTiming(app, r))) read.add("turn");
          // Remember even a removed clock, so correction cannot skip the
          // boundary it would have spent. Other actors' turns stay independent.
          const clock = r.clock === undefined ? app.clock : r.clock;
          if (clock) {
            write.add(timingKey(clock.instanceId, clock.waitingForStart ? "start" : clock.boundary,
              r.overrides.duration ?? app.snapshot.duration));
          }
          for (const save of r.overrides.saves ?? app.snapshot.saves) {
            const anchor = save.anchor === "source" ? app.source : save.anchor === "target" ? r.instanceId : save.anchor.instanceId;
            write.add(timingKey(anchor, save.boundary));
          }
          const damage = app.snapshot.damageTiming;
          if (damage) write.add(timingKey(damage.anchor === "source" ? app.source : r.instanceId, damage.boundary));
          if (!affectedIds.includes(r.instanceId)) continue;
          write.add(`recipient:${r.id}`);
          // Only causes of incapacitation (including unconsciousness) interact
          // with concentration and falls. Independent applications can stack.
          const effect = recipientEffect(app, r);
          // A cure relied on the absence of other causes. Preserve this dependency
          // across an earlier removal and a grouped Redo, even for manual effects.
          if (!r.dormant && [...activeConditions(effect)].some(isRestorationCondition)) {
            write.add(`linkEdit:restoration:${r.instanceId}`);
          }
          if (effect.conditions.some(c => c.name === "incapacitated") ||
              effect.implications.some(edge => edge.child === "incapacitated")) {
            read.add(`concentration:${r.instanceId}`);
            write.add(`conditions:${r.instanceId}`);
          } else if (effect.conditions.some(isIncapacitatingCondition)) {
            // Stunned and the like stop a use also where the table keeps implied conditions off.
            // A link key leaves two such effects independent of each other.
            write.add(`linkEdit:canAct:${r.instanceId}`);
          }
        }
      }
      break;
    }
    case "startCombat": case "endCombat": case "resetEncounter":
      write.add("phase");
      break;
    case "rosterChange": {
      const change = event.values;
      if (change.type === "edit") {
        const id = change.instanceId;
        if (change.hidden !== undefined) write.add(`hidden:${id}`);
        if (change.displayName !== undefined) write.add(`entity:${id}`);
        if (change.affiliation !== undefined || change.privateLabel !== undefined) write.add(`metadata:${id}`);
        break;
      }
      if (change.type === "identity") {
        write.add(`entity:${change.instanceId}`);
        break;
      }
      if (change.type === "add") {
        write.add(`entity:${state.nextInstanceId}`);
        write.add(`copies:${change.member.templateId}`);
      }
      if (change.type === "park" || change.type === "deploy") {
        for (const id of change.memberIds) {
          read.add(change.type === "park" ? `concentration:${id}` : `dormant:${id}`);
          if (change.type === "park") read.add(`linkEdit:pendingMember:${id}`);
          // Deployment can drop the turns still counted from an earlier death.
          if (change.type === "deploy") read.add(`linkEdit:buried:${id}`);
          write.add(`reserve:${id}`);
          // As prepared, an arrival leaves what players may see of each member alone.
          if (change.type === "deploy" && change.hidden !== undefined) write.add(`hidden:${id}`);
        }
      }
      // Groups and the schedule restore as one slice. Even a tied roll reads
      // group membership and the pending occurrences before reconciling them.
      read.add("turn");
      read.add("initiativeOrder");
      write.add("initiativeOrder");
      break;
    }
    case "addEntity":
      write.add(`entity:${state.nextInstanceId}`);
      write.add(`copies:${event.values.templateId}`);
      break;
    case "removeEntity": {
      const id = event.values.instanceId;
      const entity = state.entityStates.find(candidate => candidate.instanceId === id);
      // Removal saves the whole instance and can carry its vitals back to a sheet.
      read.add(`vitals:${id}`);
      read.add(`conditions:${id}`);
      read.add(`metadata:${id}`);
      read.add(`exhaustion:${id}`);
      read.add(`concentration:${id}`);
      read.add(`linkEdit:${id}`);
      read.add(`linkEdit:pendingMember:${id}`);
      write.add(`entity:${id}`);
      if (entity) write.add(`copies:${entity.templateId}`);
      break;
    }
    case "updateEncounterSettings":
      // The restore slice contains the complete settings object.
      write.add("settings");
      for (const section of Object.keys(event.values.patch)) write.add(`settings:${section}`);
      break;
    case "schedule": {
      const command = event.values;
      write.add(command.type === "done" ? `reminderDone:${command.dueId}` : `reminder:${command.id}`);
      break;
    }
    case "remindersPlanned":
      event.values.plans.forEach((_plan, index) => write.add(`reminder:${scheduleOf(state).nextId + index}`));
      break;
    case "remindersDue":
      // Neither the reminder nor a later Done: the turn can be taken back past an edit or an answer.
      for (const { id } of event.values.due) write.add(`reminderDue:${id}`);
      break;
    case "markSecondaryPc":
      write.add("secondaryPcIds");
      break;
    case "nextTurn":
      read.add("linkEdit:due");
      read.add("initiativeOrder");
      read.add("turn");
      write.add("turn");
      break;
  }
  if (event.type === "addEntity" || event.type === "removeEntity" || event.type === "startCombat" ||
      event.type === "moveToGrave" || event.type === "restoreFromGrave" || event.type === "setInitiative") {
    read.add("turn");
    read.add("initiativeOrder");
    write.add("initiativeOrder");
  }
}

/** Replay once, in canonical order, so the activity and statistics see the same intermediate state. */
export function deriveAction(previous: DnD5eEncounterState, operation: EncounterOperation, context: ActionContext) {
  const state = structuredClone(previous);
  const read = new Set<string>();
  const write = new Set<string>();
  const participants = new Map<number, ActionParticipant>();
  const combatEvents: DerivedCombatEvent[] = [];
  const { recordedBy, profilesByTemplateId, damage, sheetUse, actionUse } = context;
  let visibility = previous.settings.visibility;
  // An operation reaches the table at once. Name its members as they stood before it.
  const identitiesBefore = playerIdentities(previous, profilesByTemplateId);

  function observe(entity: DnD5eEntityState | undefined) {
    if (!entity) return;
    const { instanceId } = entity;
    read.add(`entity:${instanceId}`);
    read.add(`hidden:${instanceId}`);
    read.add(`grave:${instanceId}`);
    read.add(`reserve:${instanceId}`);
    involve(entity);
  }
  /** Affects who may see the action, not whether it can be undone. */
  function involve(entity: DnD5eEntityState) {
    const { instanceId, templateId } = entity;
    const profile = profilesByTemplateId.get(templateId);
    const { name, disguised, art } = identitiesBefore.get(instanceId) ??
      playerIdentities(state, profilesByTemplateId).get(instanceId)!;
    participants.set(instanceId, {
      instanceId, templateId, publicName: name, identity: { name, disguised, art }, role: profile?.role ?? null,
      hidden: entity.hidden || !!entity.inReserve || Boolean(participants.get(instanceId)?.hidden),
    });
  }
  const find = (id: number) => state.entityStates.find(entity => entity.instanceId === id);
  /** The in-play combatant whose control let this player act. */
  function observeWitness() {
    observe(state.entityStates.find(entity => {
      const profile = profilesByTemplateId.get(entity.templateId);
      return profile && isInPlay(entity) && controlsEntity(recordedBy, profile);
    }));
  }
  /** A turn that begins sets the reaction even when it was already free, so an older mark stays as it was. */
  function observeRefresh(slot: TurnSlot) {
    for (const id of slot.memberIds) read.add(`reaction:${id}`);
  }
  function observeTurn(boundary: "start" | "end") {
    const board = rosterState(state);
    const slot = currentSlot(board);
    if (!slot) return;
    for (const id of turnMembers(board, slot)) for (const key of boundaryKeys(slot.id, id, boundary)) read.add(key);
    for (const id of slot.memberIds) observe(find(id));
    if (boundary === "start") observeRefresh(slot);
  }
  // Include the old group, destination group and surviving members, even when
  // changing the representative leaves their own fields untouched (PC handoff).
  function observeMembers(event: DnD5eEncounterEvent) {
    const ids = new Set<number>();
    let groupId: number | undefined;
    if (event.type === "rosterChange") {
      const change = event.values;
      if (change.type === "edit" || change.type === "identity") return observe(find(change.instanceId));
      if (change.type === "add" && change.groupId === undefined) return;
      if ("groupId" in change) groupId = change.groupId;
      if ("instanceId" in change) ids.add(change.instanceId);
      if ("memberIds" in change) for (const id of change.memberIds ?? []) ids.add(id);
      if (change.type === "order") {
        for (const id of "positions" in change ? state.initiativeOrder : change.initiativeOrder) ids.add(id);
      }
    } else if (event.type === "setInitiative" || event.type === "moveToGrave" || event.type === "restoreFromGrave") {
      ids.add(event.values.targetId);
    } else if (event.type === "removeEntity") ids.add(event.values.instanceId);
    else return;
    for (const group of state.roster?.groups ?? []) {
      if (group.id !== groupId && !group.memberIds.some(id => ids.has(id))) continue;
      for (const id of group.memberIds) ids.add(id);
    }
    for (const id of ids) observe(find(id));
  }
  if (damage) {
    // A prevented recipient has no event, but the review still read its place on the board.
    for (const { recipient } of damage.history.recipients) observe(find(recipient.instanceId));
    if (damage.history.source) observe(find(damage.history.source.instanceId));
    if (!recordedBy.isGm) observeWitness();
  }
  if (actionUse) {
    for (const { instanceId } of actionUse.request.intent.targets) observe(find(instanceId));
    observe(find(actionUse.request.intent.actor.instanceId));
    const { actor, targets, impairment, rolls } = actionUse.request.intent;
    // Every use needed someone up and able to act, so whatever made them so is undone after it.
    for (const key of ["zeroHp", "conditions", "exhaustion", "linkEdit:canAct"]) read.add(`${key}:${actor.instanceId}`);
    // A concentration cast found the caster free or ended the earlier hold, even when nobody was affected.
    const resolution = spellDefinition(actionUse.request.intent.definition.key)?.resolution;
    if (resolution && "lasting" in resolution && resolution.lasting?.concentration) read.add(`concentration:${actor.instanceId}`);
    if (rolls.kind === "tempHp" || rolls.kind === "stabilize") {
      // Keep depends on the original balance even though it writes no HP.
      if (rolls.kind === "tempHp") read.add(`vitals:${actor.instanceId}`);
      read.add("turn");
      for (const { instanceId } of targets) {
        read.add(`conditions:${instanceId}`).add(`exhaustion:${instanceId}`);
      }
      if (!recordedBy.isGm) read.add("settings:visibility").add(`metadata:${targets[0].instanceId}`);
    }
    // Whether each target kept its own balance or took the new one, a correction around it counts the same,
    // so what is refused later tells nothing of which it was.
    if (grantsTempHp(actionUse.request.intent.definition.key)) {
      for (const { instanceId } of targets) { read.add(`vitals:${instanceId}`); write.add(`vitals:${instanceId}`); }
      if (!recordedBy.isGm) read.add("settings:visibility");
    }
    // Restoring a dismissed casting cannot create an overlap that the next cast ruled out.
    if (rolls.kind === "restore") {
      const [target] = targets;
      read.add("turn");
      read.add(`linkEdit:restoration:${target.instanceId}`).add(`linkEdit:blindnessDeafness:${target.instanceId}`).add(`conditions:${target.instanceId}`);
      if (!recordedBy.isGm) read.add(`metadata:${target.instanceId}`);
    }
    // Its branch was judged by the target's HP, also where it wrote none, and a death by there being no Death Ward.
    if (rolls.kind === "threshold") {
      read.add("turn");
      for (const { instanceId } of targets) {
        read.add(`vitals:${instanceId}`);
        if (branchOf(actionUse.request.intent.definition.key, rolls)?.does === "dies") read.add(deathWardKey(instanceId));
      }
    }
    if (impairment && rolls.kind === "save") {
      for (const mark of rolls.marks) if (mark.mark === "fail") read.add(`linkEdit:blindnessDeafness:${mark.instanceId}`);
    }
    // A miss still depends on earlier rolls having spent the attacker's Disadvantage
    // and any Advantage against this particular target.
    if (actionUse.attack || actionUse.strikes) read.add(`linkEdit:viciousMockery:${actionUse.request.intent.actor.instanceId}`);
    const observeAttack = (targetId: number, hit: boolean, ward?: number) => {
      // With or without the die, a hit was judged by whether the caster's Hex was on the target.
      if (hit) read.add(hexKey(actor.instanceId, targetId));
      read.add(`linkEdit:guidingBolt:${targetId}`).add(`linkEdit:bladeWard:${targetId}`);
      if (ward !== undefined) read.add(`linkEdit:pending:${ward}`);
    };
    if (actionUse.attack && rolls.kind === "attack") {
      observeAttack(targets[0].instanceId, actionUse.attack !== "miss", rolls.bladeWard);
      // Healed or not, the hit was judged by whether its caster could regain HP.
      if (actionUse.attack !== "miss" && drainsTarget(actionUse.request.intent.definition.key)) read.add(`linkEdit:chillTouch:${actor.instanceId}`);
    }
    // Every strike checked that both combatants were still up, even on a miss or immunity.
    if (actionUse.strikes) {
      read.add(`vitals:${actionUse.request.intent.actor.instanceId}`);
      for (const [index, { targetId, attack }] of actionUse.strikes.entries()) {
        observeAttack(targetId, attack !== "miss", (rolls.kind === "attackSave" ? rolls.strike : rolls.kind === "attacks" ? rolls.attacks[index] : undefined)?.bladeWard);
        read.add(`vitals:${targetId}`);
      }
    }
    // Even a missed attack or healing at full HP is a recorded decision.
    write.add(`use:${operation.operationId}`);
  }
  // This reaction needs the drake beside its Ranger, whatever its wounds.
  if (sheetUse?.drake) read.add(`beast:${sheetUse.entityId}:vanished`);
  for (const change of context.beasts ?? []) {
    const { instanceId, entityId, pools, cast, before, after } = change;
    const parts = beastParts(change);
    for (const part of parts) {
      // Confirming a share uses the cast. Expiring the offer spends nothing.
      if (part === "spell" && !after.beast.turn?.spell) continue;
      const key = part === "spell" ? `spell:${after.beast.turn?.spell?.at}` : part;
      write.add(`beast:${entityId}:${key}`);
    }
    if (!pools && !cast) continue;
    // A Drakewarden pays for Breath, an attack or a cast with no drake at all. A command, a Reaction and a Breath that starts at the
    // drake need the body.
    const turn: CompanionTurn | undefined = after.beast.turn;
    if (after.kind !== "drake" || turn?.action === "drakeBreath" && parts.includes("action") || parts.some(part => part === "order" || part === "reaction" || part === "due")) {
      read.add(`beast:${entityId}:vanished`);
      read.add(`beast:${entityId}:health`);
    }
    observe(find(instanceId));
    read.add("turn");
    // Giving an order, attacking or casting checks incapacity, not the amount of HP.
    // A free Dodge and the beast's independent benefits do not require an able Ranger. A drake that acts with no order
    // on any other choice needs its Ranger to be Incapacitated.
    const alone = parts.includes("due") && turn?.due?.acted && !turn.due.order ? turn.due.acted : undefined;
    if (parts.includes("action") || parts.includes("bonus") || (parts.includes("order") && turn?.order !== "dodge") || alone && alone !== "dodge") {
      for (const key of ["zeroHp", "conditions", "exhaustion", "linkEdit:canAct"]) read.add(`${key}:${instanceId}`);
    }
    if (after.beast.turn?.markedHit && !before.beast.turn?.markedHit) {
      read.add(`concentration:${instanceId}`);
      for (const app of previous.effects?.applications ?? []) {
        if (app.cast && app.source === instanceId) read.add(`application:${app.id}`);
      }
    }
  }
  for (const event of operation.appliedEvents) {
    dependencies(event, state, read, write);
    const target = isEntityEvent(event) ? find(event.values.targetId) : undefined;
    observe(target);
    observeMembers(event);
    if (event.type === "effectChange") {
      for (const id of [...event.values.affectedIds, ...event.values.references]) observe(find(id));
      if (!recordedBy.isGm && (event.values.kind === "manual" || event.values.kind === "resolution")) {
        observeWitness();
      }
    }
    if (event.type === "nextTurn" || event.type === "endCombat") observeTurn("end");
    let statsEvent = event;
    let actorId = event.type === "damage" ? damage?.history.source?.instanceId : undefined;
    if (event.type === "damage" || event.type === "heal" || event.type === "setTempHp" || event.type === "setCurrentHp" && event.values.source) {
      const { source } = event.values;
      if (source?.kind === "combatant") {
        const attacker = find(source.instanceId);
        observe(attacker);
        actorId = source.instanceId;
        // Keep the causal reserve read even though a stale pick earns no credit.
        if (attacker?.inReserve) {
          statsEvent = structuredClone(event);
          statsEvent.values.source = { kind: "unknown" };
        }
      }
      if (source?.kind === "group") {
        // Any member may have acted. A hidden one keeps the action from players, as a named one does.
        const memberIds = state.roster?.groups.find(group => group.id === source.groupId)?.memberIds;
        for (const id of memberIds ?? []) {
          const member = find(id);
          if (member) involve(member);
        }
      }
      if (!recordedBy.isGm && event.type !== "setTempHp") {
        // The same in-play witness that authorized an unattributed player hit or heal.
        observeWitness();
      }
    }
    if (!recordedBy.isGm && (event.type === "setTempHp" || event.type === "setCurrentHp" || event.type === "setDeathSaves")) {
      read.add("settings:visibility");
    }
    // A legacy snapshot can support a restore or temp HP edit even without a profile for stats.
    const beforeStep = state.phase === "running" && isCombatRecordingEvent(event) && target && !target.inReserve &&
      profilesByTemplateId.has(target.templateId) ? structuredClone(state) : undefined;
    const board = rosterState(state);
    // Replay edits members in place, while effects are replaced.
    const before = { ...board, entityStates: board.entityStates.map(row => ({ ...row })) };
    DnD5eEventProcessor.applyEvent(state, event);
    const opens = opensTurn(event, before, rosterState(state));
    if (opens) read.add("settings:automation");
    const placement = opens || (isPlacement(event) && event.type !== "startCombat") ? before : undefined;
    // A mark and a turn start both write the flag, so a later correction or refresh depends on the earlier one.
    for (const row of state.entityStates) {
      const old = before.entityStates.find(member => member.instanceId === row.instanceId);
      if (old && (old.currentHp <= 0) !== (row.currentHp <= 0)) write.add(`zeroHp:${row.instanceId}`);
      if (old?.reactionUsed !== row.reactionUsed) {
        write.add(`reaction:${row.instanceId}`);
      }
    }
    // An exception leaves the mark as it was, and still has to be undone before the use it follows.
    if (event.type === "namedReaction") write.add(`reaction:${event.values.targetId}`).add(`reactionUse:${operation.operationId}`);
    if (before.phase === "running") observeEndings(event, before, rosterState(state), read);
    if (placement) {
      // Placement spends only scheduled boundaries, even when no clock survived
      // to emit an effect change. It doesn't consult the successor's visibility.
      for (const step of scheduledBoundaries(placement, { type: "roster", after: rosterState(state) })) {
        if (step.boundary === "start") observeRefresh(step.slot);
        for (const id of turnMembers(step.board, step.slot)) {
          if (step.parkedOnExit?.includes(id)) continue;
          for (const key of boundaryKeys(step.slot.id, id, step.boundary)) read.add(key);
        }
      }
    }
    if (beforeStep) combatEvents.push(...deriveCombatEventsFromStep(beforeStep, state, statsEvent, {
      ...context, operationVersion: operation.version, actorId,
    }));
    if (event.type === "addEntity" || (event.type === "rosterChange" && event.values.type === "add")) {
      observe(state.entityStates.at(-1));
    }
    if (event.type === "rosterChange") observeMembers(event);
    if (event.type === "setHidden") observe(find(event.values.targetId));
    if (event.type === "nextTurn" || event.type === "startCombat") observeTurn("start");
    // A single projection must be safe even if the GM changed visibility mid-batch.
    const policy = state.settings.visibility;
    if (policy.monsterHp === "hidden" || visibility.monsterHp === "exact") visibility = policy;
  }

  const changes = changedSlices(previous, state);
  // Restoring a grant-sensitive change (including visibility) needs a fresh generation.
  if (previous.turnGeneration !== state.turnGeneration) write.add("turn");
  for (const change of changes) {
    if (change.scope === "effects") {
      // The legacy editor replaces facts directly, without an effectChange event.
      for (const { clock } of [...change.before.legacy, ...change.after.legacy]) {
        // Like a duration in rounds, these pass only at the main turn.
        if (clock) write.add(`linkEdit:round:${clock.instanceId}:${clock.boundary}`);
      }
    } else if (change.scope === "board") {
      if ("currentRound" in change.after || "currentTurn" in change.after) write.add("turn");
    } else if (change.scope === "entity" && change.after && ("displayName" in change.after || "displayNameSource" in change.after)) {
      // Adding a second copy can also assign a display label to the first.
      observe(find(change.instanceId));
      write.add(`entity:${change.instanceId}`);
    }
  }
  const present = new Set([...previous.entityStates, ...state.entityStates].map(entity => entity.templateId));
  const templates = [...present].flatMap(id => {
    const profile = profilesByTemplateId.get(id);
    return profile ? [{ id, name: profile.name, role: profile.role }] : [];
  });
  const start = operation.appliedEvents.some(event => event.type === "startCombat");
  const occurrence = turnOccurrence(rosterState(start ? state : previous));
  const end = operation.appliedEvents.some(event => event.type === "endCombat");
  const action: Omit<NewAction, "runId" | "pcAuthority"> = {
    ...operation, schemaVersion: 1, actorUserId: recordedBy.userId, source: recordedBy.isGm ? "gm" : "player",
    kind: start ? "startCombat" : end ? "endCombat" : actionUse ? "useAction" : damage ? "damage" : operation.appliedEvents[0]?.type ?? "useBeast",
    round: start ? 1 : previous.currentRound, turnIndex: start ? 0 : previous.currentTurn,
    ...(occurrence?.id != null && { occurrence: { id: occurrence.id, slotId: occurrence.slot.id } }),
    visibility, participants: [...participants.values()], changes, readKeys: [...read], writeKeys: [...write],
    ...(combatEvents.length && { templates }),
    ...(actionUse && { actionUse }),
    ...(sheetUse && { sheetUse }),
    ...(damage && { reviewedDamage: { command: damage.history, outcomes: damage.results } }),
  };
  return { action, combatEvents };
}
