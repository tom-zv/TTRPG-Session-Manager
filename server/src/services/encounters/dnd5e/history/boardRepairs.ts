import { createHash } from "node:crypto";
import { endConcentration, prune } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { CombatChange, CombatRestore, RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { effectDelta } from "../dnd5eRequestExecutor.js";
import type { ActionRecord, ActionReversal } from "./actionRecord.js";

export interface BoardRepair {
  operationId: string;
  instanceId: number;
  removeGrant: boolean;
  endLink: boolean;
}

type Suspended = NonNullable<ActionReversal["suspendedRepairs"]>[number];
const keyOf = ({ reversalId, step, change }: Suspended) => `${reversalId}/${step}/${change}`;

export interface CrossedRepair {
  operationId: string;
  version: number;
  change: CombatChange;
}

function overlaps(action: ActionRecord, repair: CombatChange) {
  return action.changes.some(change => {
    if (change.scope === "entity" && repair.scope === "entity") {
      return change.instanceId === repair.instanceId && (change.before?.tempHp !== undefined || change.after?.tempHp !== undefined);
    }
    if (change.scope !== "effects" || repair.scope !== "effects") return false;
    const keys = Object.keys(repair.keys) as (keyof typeof repair.keys)[];
    // Answering a save removes its prompt without writing the application.
    // Undo must cross a later repair that removed the application itself.
    return keys.some(key => repair.keys[key]?.some(id => change.keys[key]?.includes(id)))
      || change.before.pending.some(row => row.applicationId === 0
        ? repair.keys.manualConcentration.includes(row.instanceId)
        : repair.keys.applications.includes(row.applicationId));
  });
}

/** An Undo and the repair left behind by a later Undo both point "before".
 * Swap the repair's sides to cross it in either direction of this walk. */
function opposite(change: CombatChange): CombatChange | undefined {
  if (change.scope === "effects") return { ...change, before: change.after, after: change.before };
  if (change.scope === "entity" && change.before && change.after) {
    return { ...change, before: change.after, after: change.before };
  }
}

/** Walk the original writers and their outstanding repairs in actual board order.
 * Undoing an unrelated writer must leave the repair in place. Redo of a group
 * first removes that group's own repairs, then reinstates just those it crossed. */
export function originalSteps(targets: readonly ActionRecord[], index: ReadonlyMap<string, ActionRecord>, redo: boolean) {
  const selected = new Set(targets);
  const timeline: ActionRecord[] = [];
  const suspended = new Map<string, string>();
  for (const row of index.values()) {
    const reversal = row.reversal;
    if (selected.has(row) || reversal?.repairs) timeline.push(row);
    // A Rewind is redone as one unit, so all its originals share this link.
    if (!reversal?.suspendedRepairs || index.get(reversal.targets[0].operationId)?.lastReversalId !== row.operationId) continue;
    for (const ref of reversal.suspendedRepairs) suspended.set(keyOf(ref), row.operationId);
  }
  const steps: CombatRestore["steps"] = [];
  const suspendedRepairs: Suspended[] = [];
  const crossed: CrossedRepair[] = [];
  const suspension = redo ? targets[0].lastReversalId : undefined;
  for (const row of redo ? timeline : timeline.reverse()) {
    if (selected.has(row)) steps.push(row.changes);
    const repairs = row.reversal?.repairs;
    if (!repairs) continue;
    const [event] = row.appliedEvents;
    for (const { operationId, step } of redo ? repairs : [...repairs].reverse()) {
      const owner = index.get(operationId);
      if (owner?.lastReversalId !== row.operationId || owner.version < targets[0].version) continue;
      if (event?.type !== "restoreCombat" || !event.values.steps[step]) return null;
      const changes = event.values.steps[step];
      if (selected.has(owner)) {
        // Another Undo may already have taken back just the link, leaving
        // the grant from the same step to be inverted on its own.
        const outstanding = changes.filter((_, change) => !suspended.has(keyOf({ reversalId: row.operationId, step, change })));
        if (!outstanding.length) continue;
        if (redo) steps.unshift(outstanding);
        else steps.push(outstanding);
        continue;
      }
      if (owner.isEffective) continue;
      const extra: CombatChange[] = [];
      for (const [change, saved] of changes.entries()) {
        const ref = { reversalId: row.operationId, step, change };
        if (suspended.get(keyOf(ref)) !== suspension) continue;
        const writer = targets.find(action => action.version < owner.version && overlaps(action, saved));
        if (!writer) continue;
        if (!redo) suspendedRepairs.push(ref);
        crossed.push({ operationId: writer.operationId, version: row.version, change: saved });
        const inverse = opposite(saved);
        if (!inverse) return null;
        extra.push(inverse);
      }
      if (extra.length) steps.push(extra);
    }
  }
  return { steps, suspendedRepairs, crossed };
}

// MySQL may reorder nested object keys in the preview snapshot. The live
// board at commit can have the same values in a different insertion order.
function orderedKeys(_key: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

/** The exact same steps drive server comparison, event replay, and the opposite
 * correction. Only the private record needs the association with an original. */
export function appendRepairs(restore: CombatRestore, board: RestoredState, requests: readonly BoardRepair[]) {
  const repairs: NonNullable<ActionReversal["repairs"]> = [];
  const firstRepair = restore.steps.length;
  const redo = restore.direction === "after";
  let effects = board.effects;
  for (const { operationId, instanceId, removeGrant, endLink } of requests) {
    const changes: CombatChange[] = [];
    const member = board.entityStates.find(row => row.instanceId === instanceId);
    if (removeGrant && member?.tempHp) {
      const old = { tempHp: member.tempHp };
      const cleared = { tempHp: 0 };
      changes.push({ scope: "entity", instanceId, before: redo ? old : cleared, after: redo ? cleared : old });
    }
    if (endLink && effects) {
      const next = structuredClone(effects);
      endConcentration(next, instanceId);
      prune(next, effects);
      const delta = redo ? effectDelta(effects, next) : effectDelta(next, effects);
      if (delta) changes.push({ scope: "effects", ...delta });
      effects = next;
    }
    if (!changes.length) continue;
    repairs.push({ operationId, step: restore.steps.length });
    restore.steps.push(changes);
  }
  // The version already guards the original slices. An absent guard means no
  // extra public steps, so a sheet change that adds or removes one is stale too.
  const boardReview = repairs.length
    ? createHash("sha256").update(JSON.stringify(restore.steps.slice(firstRepair), orderedKeys)).digest("hex")
    : undefined;
  return { repairs, boardReview };
}
