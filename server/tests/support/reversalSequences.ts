import assert from "node:assert/strict";
import { sameValue } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { ActionRecord, ActionReversal } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { deriveAction } from "src/services/encounters/dnd5e/history/deriveAction.js";
import { planReversal, previewReversal, type ReversalContext } from "src/services/encounters/dnd5e/history/planReversal.js";

export type ReversalPlan = Extract<ReturnType<typeof planReversal>, { ok: true }>;
type Kind = ActionReversal["kind"];
type Move = [name: string, next: ReversalContext];

/** Classes provide legal next moves and the private sheet write. The same
 * planner, public replay and history comparisons run for every class. */
export interface ReversalScenario {
  start: ReversalContext;
  moves(current: ReversalContext, depth: number): Iterable<Move>;
  apply(current: ReversalContext, plan: ReversalPlan): ReversalContext;
  /** Use entityId/field and entityId/pool/poolId so only an actual skip can excuse a difference. */
  fields(current: ReversalContext): Record<string, unknown>;
  /** A mismatch can also keep the price or the dependents of a newer use. */
  pairedWithSkip?(key: string, skips: ReadonlySet<string>, rewind: ReversalContext, singles: ReversalContext): boolean;
  /** A dependent replayed before its owner may stay detached. */
  detachedOnRedo?(key: string, intermediate: ReversalContext, actual: ReversalContext, expected: ReversalContext): boolean;
  /** Public consequences of an unrestorable grant or link. Never mask the whole board. */
  boardAfterSkips?(original: ReversalContext, skips: ReadonlySet<string>, targets: readonly ActionRecord[]): ReversalContext["state"];
  check(current: ReversalContext): void;
}

export function recordMove(current: ReversalContext, appliedEvents: DnD5eEncounterEvent[]) {
  const { state, encounterId, profilesByTemplateId, viewer, runId } = current;
  const version = state.version + 1;
  const { action } = deriveAction(state, {
    appliedEvents, encounterId, version, operationId: `move-${version}`, createdAt: new Date(0).toISOString(),
  }, { profilesByTemplateId, recordedBy: viewer, campaignId: 1 });
  const row: ActionRecord = { ...action, runId, pcAuthority: [...current.bindings], isEffective: true, lastReversalId: null };
  const next = structuredClone(state);
  for (const event of appliedEvents) DnD5eEventProcessor.applyEvent(next, event);
  next.version = version;
  return { row, table: { ...current, state: next, history: [...current.history, row] } };
}

// Read-side snapshots have crossed a JSON store. A live commit sees the same
// values, with the engine's original key order.
function snapshot(state: ReversalContext["state"]): ReversalContext["state"] {
  return JSON.parse(JSON.stringify(state, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value));
}

function correct(scenario: ReversalScenario, current: ReversalContext, kind: Kind, id: string,
  options: { read?: ReversalContext["state"]; alternate?: boolean } = {}) {
  const reviewed = previewReversal({ ...current, state: options.read ?? snapshot(current.state) }, kind, id);
  if (!reviewed.ok) {
    if (kind === "undo" && reviewed.reason === "resource") return;
    if (options.alternate && (reviewed.reason === "dependency" || reviewed.reason === "resource")) return;
    throw new Error(`${kind} preview of ${id}: ${reviewed.reason}`);
  }
  const plan = planReversal(current, reviewed.preview);
  if (!plan.ok) throw new Error(`${kind} commit of ${id}: ${plan.reason}`);
  const event = { type: "restoreCombat" as const, values: JSON.parse(JSON.stringify(plan.restore)) };
  const state = structuredClone(current.state);
  DnD5eEventProcessor.applyEvent(state, event);
  assert(sameValue(state, reviewed.restored) && sameValue(state, plan.restored), "preview, committed board and replay differ");
  const version = ++state.version;
  const operationId = `correction-${version}`;
  const { targets, kept } = plan.preview;
  const reversal: ActionReversal = { kind, targets, kept, keptFields: plan.keptFields,
    keptArtificer: [...plan.keptArtificer], keptArtificerFields: plan.keptArtificerFields,
    repairs: plan.repairs, suspendedRepairs: plan.suspendedRepairs };
  const history = current.history.map(row => plan.targets.includes(row)
    ? { ...row, isEffective: kind === "redo", lastReversalId: operationId } : row);
  history.push({
    encounterId: current.encounterId, runId: current.runId, actorUserId: current.viewer.userId,
    createdAt: new Date(0).toISOString(), source: current.viewer.isGm ? "gm" : "player", schemaVersion: 1,
    kind, operationId, version, appliedEvents: [event], changes: [], readKeys: [], writeKeys: [],
    round: state.currentRound, turnIndex: state.currentTurn, visibility: state.settings.visibility,
    participants: [], pcAuthority: [...current.bindings], isEffective: true, lastReversalId: null, reversal,
  });
  const next = scenario.apply({ ...current, state, history }, plan);
  scenario.check(next);
  return { next, targets: plan.targets, skipped: new Set([
    ...plan.keptFields.map(row => `${row.entityId}/${row.key}`),
    ...(kept ?? []).map(row => `${row.entityId}/pool/${row.poolId}`),
  ]) };
}

function compare(scenario: ReversalScenario, label: string, a: ReversalContext, b: ReversalContext,
  except?: (key: string, actual: unknown) => boolean) {
  // Correction operations and new turn grants have their own monotonic versions.
  const board = ({ state }: ReversalContext) => ({ ...state, version: 0, turnGeneration: 0 });
  if (!sameValue(board(a), board(b))) assert.deepEqual(board(a), board(b), label + " board");
  const actual = scenario.fields(a), expected = scenario.fields(b);
  for (const key of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
    if (!sameValue(actual[key], expected[key]) && !except?.(key, actual[key])) {
      assert.deepEqual(actual[key], expected[key], label + " " + key);
    }
  }
}

export function checkReversalSequences(scenario: ReversalScenario, depth: number) {
  const tally = { sequences: 0, ranges: 0, compared: 0, commits: 0, repairs: 0, redone: 0, swappedUndo: 0, swappedRedo: 0 };
  // The planner decides which consecutive steps can trade places.
  function swapped(kind: "undo" | "redo", start: ReversalContext, expected: ReversalContext, first: string, second: string) {
    const a = correct(scenario, start, kind, first, { alternate: true });
    if (!a) return;
    tally.commits++;
    const b = correct(scenario, a.next, kind, second, { alternate: true });
    if (!b) return;
    tally.commits++;
    compare(scenario, `swapped ${kind} ${first}, ${second}`, b.next, expected, key =>
      a.skipped.has(key) || b.skipped.has(key) ||
      kind === "redo" && !!scenario.detachedOnRedo?.(key, a.next, b.next, expected));
    if (kind === "undo") tally.swappedUndo++;
    else tally.swappedRedo++;
  }

  function ranges(original: ReversalContext, path: string[]) {
    const start = scenario.fields(original);
    const read = snapshot(original.state);
    const skips = new Set<string>();
    const undone: { id: string; before: ReversalContext; after: ReversalContext; skipped: Set<string> }[] = [];
    let singles: ReversalContext | undefined = original;
    for (let i = original.history.length - 1; i >= 0; --i) {
      const id = original.history[i].operationId;
      try {
        if (singles) {
          const step = correct(scenario, singles, "undo", id, { read: singles === original ? read : undefined });
          if (step) {
            const prior = undone.at(-1);
            if (prior) swapped("undo", prior.before, step.next, id, prior.id);
            undone.push({ id, before: singles, after: step.next, skipped: step.skipped });
            for (const key of step.skipped) skips.add(key);
            tally.commits++;
          }
          singles = step?.next;
        }
        const rewind = correct(scenario, original, "rewind", id, { read })!;
        if (singles) {
          compare(scenario, "Rewind vs Undo", rewind.next, singles, (key, actual) =>
            rewind.skipped.has(key) && sameValue(actual, start[key]) &&
            (skips.has(key) || !!scenario.pairedWithSkip?.(key, skips, rewind.next, singles!)));
          tally.compared++;
        }
        const redo = correct(scenario, rewind.next, "redo", id)!;
        const expected = scenario.boardAfterSkips?.(original, rewind.skipped, rewind.targets) ?? original.state;
        compare(scenario, "Redo vs original", redo.next, { ...original, state: expected }, key => rewind.skipped.has(key));
        const again = correct(scenario, redo.next, "rewind", id)!;
        compare(scenario, "second Rewind", again.next, rewind.next);
        if (rewind.next.history.at(-1)?.reversal?.repairs?.length) tally.repairs++;
        tally.commits += 3;
        tally.ranges++;
      } catch (error) {
        throw new Error(`${path.join(" → ")} from ${id}: ${String(error)}`, { cause: error });
      }
    }
    // Walk the accepted Undo stack back up, checking each intermediate
    // board. A later removal can hide a missing effect in the final state.
    let current = undone.at(-1)?.after ?? original;
    let prior: { id: string; before: ReversalContext } | undefined;
    skips.clear();
    for (const { id, before, skipped } of undone.reverse()) {
      try {
        const step = correct(scenario, current, "redo", id)!;
        for (const key of skipped) skips.add(key);
        compare(scenario, "single Redo", step.next, before, key => skips.has(key));
        if (prior) swapped("redo", prior.before, step.next, id, prior.id);
        prior = { id, before: current };
        current = step.next;
        tally.redone++;
        tally.commits++;
      } catch (error) {
        throw new Error(`${path.join(" → ")} redoing ${id}: ${String(error)}`, { cause: error });
      }
    }
  }
  function visit(current: ReversalContext, path: string[]) {
    if (path.length === depth) return;
    for (const [label, next] of scenario.moves(current, path.length)) {
      const steps = [...path, label];
      scenario.check(next);
      ranges(next, steps);
      tally.sequences++;
      visit(next, steps);
    }
  }
  visit(scenario.start, []);
  return tally;
}
