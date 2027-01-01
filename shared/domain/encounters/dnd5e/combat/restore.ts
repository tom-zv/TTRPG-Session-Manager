import { effectSlice, projectBoard, replaceEffects, type EffectKeys, type EffectSlice } from "./applicationEvents.js";
import type { DnD5eEncounterState } from "../encounter.js";
import type { DnD5eEntityState } from "../entity.js";
import { replaceSchedule, scheduleOf, scheduleSlice, type ScheduleKeys, type ScheduleSlice } from "./encounterSchedule.js";
import { retainRosterAllocations } from "./roster.js";
import type { Spends } from "./turnSpends.js";
import { hasRoster } from "./rosterReplay.js";

type BoardFields = Pick<DnD5eEncounterState,
  "phase" | "settings" | "currentRound" | "currentTurn" | "initiativeOrder" | "nextInstanceId" | "secondaryPcIds" | "roster">;
type MemberFields = Omit<DnD5eEntityState, "instanceId" | "templateId">;

// An unrecognized delta needs its own dependency and replay rules before it is safe.
const boardKeys = new Set<keyof BoardFields>(["settings", "currentRound", "currentTurn", "initiativeOrder", "secondaryPcIds"]);
const memberKeys = new Set<keyof MemberFields>([
  "pcCarryRevision", "hpTypedOver", "exhaustion", "typedAc", "inGrave", "burial", "hidden", "displayName", "displayNameSource", "publicIdentity", "group", "initiative",
  "maxHp", "currentHp", "tempHp", "isConcentrating", "deathSaveSuccesses", "deathSaveFailures", "stable",
  "lastStart", "conditions", "initiativeEntered", "privateLabel", "affiliation", "affiliationSource", "inReserve",
]);

export type CombatChange =
  | { scope: "effects"; keys: EffectKeys; before: EffectSlice; after: EffectSlice; nextId: number }
  | { scope: "schedule"; keys: ScheduleKeys; before: ScheduleSlice; after: ScheduleSlice; nextId: number }
  /** Only the keys an operation touched. */
  | { scope: "spends"; before: Partial<Spends>; after: Partial<Spends> }
  | { scope: "board"; before: Partial<BoardFields>; after: Partial<BoardFields> }
  | { scope: "entity"; instanceId: number } & (
      | { before: Partial<MemberFields>; after: Partial<MemberFields> }
      | { before: DnD5eEntityState; after: null; index: number }
      | { before: null; after: DnD5eEntityState }
    );

export interface CombatRestore {
  direction: "before" | "after";
  /** Ordered for application, newest first for undo and oldest first for redo. */
  steps: CombatChange[][];
  advanceTurn: boolean;
}

export type RestoredState = DnD5eEncounterState;

// SQL JSON can reorder object keys and omit optional properties with undefined values.
export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameValue(Reflect.get(left, key), Reflect.get(right, key))) return false;
  }
  return true;
}

function patch<T extends object>(current: T, from: Partial<T>, to: Partial<T>, allowed?: ReadonlySet<keyof T>) {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)] as (keyof T)[]);
  for (const key of keys) {
    if ((allowed && !allowed.has(key)) || !sameValue(current[key], from[key])) return false;
    if (to[key] === undefined) delete current[key];
    else current[key] = structuredClone(to[key]);
  }
  return true;
}

/** Whether it changes the GM's private schedule and nothing else. */
export const isPrivateRestore = ({ steps }: CombatRestore) => {
  const changes = steps.flat();
  return changes.length > 0 && changes.every(change => change.scope === "schedule");
};

/** Apply only server-approved slices, without running the original event handlers.
 * A stale field anywhere rejects the entire restore and leaves the input untouched. */
export function restoreCombat(state: RestoredState, restore: CombatRestore): RestoredState | null {
  const draft = structuredClone(state);
  const undo = restore.direction === "before";
  for (const changes of restore.steps) {
    for (const change of changes) {
      if (change.scope === "effects") {
        const current = draft.effects;
        const { keys, before, after, nextId } = change;
        if (!current || !sameValue(effectSlice(current, keys), undo ? after : before)) return null;
        projectBoard(draft, replaceEffects(current, keys, undo ? before : after, nextId));
        continue;
      }
      if (change.scope === "schedule") {
        const current = scheduleOf(draft);
        const { keys, before, after, nextId } = change;
        if (!sameValue(scheduleSlice(current, keys), undo ? after : before)) return null;
        draft.schedule = replaceSchedule(current, keys, undo ? before : after, nextId);
        continue;
      }
      if (change.scope === "spends") {
        const spends = { ...draft.spends };
        const from = undo ? change.after : change.before, to = undo ? change.before : change.after;
        if (!patch<Spends>(spends, from, to)) return null;
        draft.spends = spends;
        continue;
      }
      if (change.scope === "board") {
        const { nextInstanceId: before, roster: oldRoster, ...previous } = change.before;
        const { nextInstanceId: after, roster: newRoster, ...next } = change.after;
        draft.nextInstanceId = Math.max(draft.nextInstanceId, before ?? 0, after ?? 0);
        if ("roster" in change.before || "roster" in change.after) {
          if (oldRoster?.version !== 1 || newRoster?.version !== 1 || !hasRoster(draft)) return null;
          // A redo sees the allocation watermarks retained by undo. All other fields must match.
          const expected = retainRosterAllocations({ ...draft, roster: undo ? newRoster : oldRoster }, draft);
          if (!sameValue(draft.roster, expected.roster)) return null;
          const restored = retainRosterAllocations({ ...draft, roster: undo ? oldRoster : newRoster }, draft);
          draft.roster = structuredClone(restored.roster);
        }
        if (!patch<BoardFields>(draft, undo ? next : previous, undo ? previous : next, boardKeys)) return null;
        continue;
      }
      const index = draft.entityStates.findIndex(entity => entity.instanceId === change.instanceId);
      const entity = draft.entityStates[index];
      if (change.before && change.after) {
        if (!entity || !patch<MemberFields>(entity, undo ? change.after : change.before,
          undo ? change.before : change.after, memberKeys)) return null;
        continue;
      }
      const member = change.before ?? change.after;
      if (!member || member.instanceId !== change.instanceId) return null;
      if (undo ? change.before : change.after) {
        const position = change.after === null ? change.index : draft.entityStates.length;
        if (entity || !Number.isInteger(position) || position < 0 || position > draft.entityStates.length) return null;
        draft.entityStates.splice(position, 0, structuredClone(member));
        draft.nextInstanceId = Math.max(draft.nextInstanceId, member.instanceId + 1);
      } else {
        if (!sameValue(entity, member)) return null;
        draft.entityStates.splice(index, 1);
      }
    }
  }
  // Taking back a schedule edit is another one that players have no part in.
  if (draft.schedule && isPrivateRestore(restore)) draft.schedule.edits++;
  if (restore.advanceTurn) draft.turnGeneration = (draft.turnGeneration ?? 0) + 1;
  return draft;
}
