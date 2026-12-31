import { readFileSync } from "node:fs";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { restoreCombat, type RestoredState } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { expect, test } from "vitest";
import { combatProfile } from "../../../../../tests/fixtures/encounters.js";
import type { ActionRecord } from "./actionRecord.js";
import { planReversal, previewReversal, type ReversalContext } from "./planReversal.js";

/** A fight as the server stored it before effects could ask for damage: its board knows neither missed hits nor
 * their results, and neither do its records. */
const stored = () => JSON.parse(readFileSync(new URL("../../../../../tests/fixtures/beforeLinkedDamage.json", import.meta.url), "utf8")) as
  { start: RestoredState; records: ActionRecord[]; end: RestoredState };

/** Counters that only grow stay ahead of the start after an Undo. These records know no turn starts. */
function settled(state: RestoredState) {
  const { version, turnGeneration, effects, ...rest } = JSON.parse(JSON.stringify(state)) as RestoredState;
  void version; void turnGeneration;
  const entityStates = rest.entityStates.map(row => ({ ...row, lastStart: 0 }));
  return { ...rest, entityStates, effects: { ...effects, nextId: 0 } };
}

test("a fight stored before linked damage loads, replays, and undoes and redoes every effect action as it did", () => {
  const { start, records, end } = stored();
  const replayed = normalize(structuredClone(start));
  const boards = records.map(row => {
    for (const event of row.appliedEvents) DnD5eEventProcessor.applyEvent(replayed, event);
    return settled(replayed);
  });
  expect(boards.at(-1)).toEqual(settled(end));
  expect(Object.keys(end.effects!)).toEqual(Object.keys(normalize(end).effects!));

  const context: ReversalContext = {
    runId: records[0].runId, encounterId: 12, state: normalize(end), history: records, bindings: [],
    viewer: { userId: 1, isGm: true, isCurrentMember: true },
    profilesByTemplateId: new Map(start.entityStates.map(({ templateId }) => [templateId, combatProfile(templateId)])),
  };
  function correct(kind: "undo" | "redo", action: ActionRecord) {
    const result = previewReversal(context, kind, action.operationId);
    const plan = result.ok ? planReversal(context, result.preview) : result;
    if (!plan.ok) throw new Error(`${kind} of ${action.kind} v${action.version}: ${plan.reason}`);
    context.state = restoreCombat(context.state, plan.restore)!;
    const operationId = crypto.randomUUID();
    Object.assign(action, { lastReversalId: operationId, isEffective: kind === "redo" });
    records.push({ ...records[0], version: ++context.state.version, operationId, kind, appliedEvents: [], changes: [],
      isEffective: true, lastReversalId: null, reversal: { kind, targets: plan.preview.targets } });
    return settled(context.state);
  }
  const originals = [...records];
  for (const [index, action] of [...originals.entries()].reverse()) {
    expect(correct("undo", action)).toEqual(index ? boards[index - 1] : settled(start));
  }
  for (const [index, action] of originals.entries()) expect(correct("redo", action)).toEqual(boards[index]);
});
