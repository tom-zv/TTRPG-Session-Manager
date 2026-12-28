import type { ActionRecord, ActionRun } from "./actionRecord.js";
import { writesOf } from "./dependencyKeys.js";

/** Validate the complete chronological run, including the mutable projection of each
 * immutable reversal link. Operation versions can skip, but never run backwards. */
export function indexHistory(run: ActionRun, version: number, history: readonly ActionRecord[]) {
  const byId = new Map<string, ActionRecord>();
  const last = new Map<string, string>();
  let previous = 0;
  for (const action of history) {
    if (action.schemaVersion !== 1 || action.encounterId !== run.encounterId || action.runId !== run.runId ||
        action.version <= previous || byId.has(action.operationId)) return null;
    previous = action.version;
    if (action.reversal) {
      const { targets, kind } = action.reversal;
      if (!targets.length || !["undo", "redo", "rewind"].includes(kind)) return null;
      for (const { operationId, expectedLastReversalId } of targets) {
        const original = byId.get(operationId);
        const prior = last.get(operationId);
        if (!original || original.reversal || (prior ?? null) !== expectedLastReversalId) return null;
        const effective = !prior || byId.get(prior)?.reversal?.kind === "redo";
        if (effective === (kind === "redo")) return null;
        last.set(operationId, action.operationId);
      }
    }
    byId.set(action.operationId, action);
  }
  if (previous !== version) return null;
  for (const action of history) {
    const prior = last.get(action.operationId);
    const effective = !prior || byId.get(prior)?.reversal?.kind === "redo";
    if (action.lastReversalId !== (prior ?? null) || action.isEffective !== effective) return null;
  }
  return byId;
}

function dependsOn(later: ActionRecord, writes: ReadonlySet<string>) {
  // Placement reads all links for a member. Two changes to that set can still
  // be independent. Application and recipient keys protect the individual links.
  return later.readKeys.some(key => writes.has(key)) ||
    later.writeKeys.some(key => writes.has(key) && !key.startsWith("linkEdit:") && !key.startsWith("dormant:"));
}

/** Reversal rows toggle originals, they aren't additional combat effects.
 * A later live reader (even one with no delta) depends on the original writer. */
export function firstBlocker(history: readonly ActionRecord[], targets: ActionRecord[], redo: boolean,
  journalDependency: (earlier: ActionRecord, later: ActionRecord, redo: boolean) => boolean) {
  const selected = new Set(targets);
  const writes = new Set<string>();
  const reads = new Set<string>();
  const earlierTargets: ActionRecord[] = [];
  for (const action of history) {
    if (selected.has(action)) {
      earlierTargets.push(action);
      for (const key of writesOf(action)) writes.add(key);
      if (redo) for (const key of action.readKeys) reads.add(key);
    } else if (!action.reversal && action.isEffective &&
        (dependsOn(action, writes) || [...writesOf(action)].some(key => reads.has(key))
          || earlierTargets.some(target => journalDependency(target, action, redo)))) {
      return action;
    }
  }
  if (!redo) return;

  // A saved effect may itself depend on a now-undone earlier writer. Walk the
  // links back to compare membership now with membership when each target ran.
  const changed = new Set<string>();
  const originals = new Map(history.map(action => [action.operationId, action]));
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i];
    for (const target of action.reversal?.targets ?? []) {
      if (!changed.delete(target.operationId)) changed.add(target.operationId);
    }
    if (!selected.has(action)) continue;
    for (const id of changed) {
      const earlier = originals.get(id);
      if (earlier && earlier.version < action.version && !selected.has(earlier) &&
          (dependsOn(action, writesOf(earlier)) || journalDependency(earlier, action, redo))) return earlier;
    }
  }
}
