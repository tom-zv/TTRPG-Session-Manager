import assert from "node:assert/strict";
import { expect, test } from "vitest";
import type { BeastTurn, PrimalBeast } from "shared/DTO/pcSheets/ranger.js";
import type { PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { encounterState } from "../../../../../tests/fixtures/encounters.js";
import type { ActionRecord, ActionReversal } from "./actionRecord.js";
import { planBeastChanges, type BeastChange } from "./beastHistory.js";
import { FieldReplay } from "./fieldReplay.js";

type Offer = BeastTurn["spell"];
type Body = BeastChange["before"];
const beast: PrimalBeast = {
  hp: 80, stamp: 1, form: "land", classId: "ranger" as PcClassId, featureId: "beast" as PcFeatureId,
};
const body = (spell: Offer): Body => ({ vanished: false, beast: spell ? { ...beast, turn: { spell } } : beast });
const visibility = encounterState().settings.visibility;

// The model knows each sheet cast. The planner sees only live state and board records.
interface Table {
  live: Body;
  history: ActionRecord[];
  events: { offer: Offer; board?: string }[];
}
function record(version: number, kind: string): ActionRecord {
  return {
    schemaVersion: 1, operationId: String(version), encounterId: 12, runId: "run", kind, version,
    actorUserId: 1, source: "gm", round: 1, turnIndex: 0, createdAt: new Date(0).toISOString(), visibility,
    participants: [], appliedEvents: [], changes: [], readKeys: [], writeKeys: [], pcAuthority: [],
    isEffective: true, lastReversalId: null,
  };
}

function add(table: Table, kind: "cast" | "sheet" | "turn", stamp: number): Table {
  const offer = kind === "turn" ? undefined : { name: "Spell", at: stamp };
  const live = body(offer);
  if (kind === "sheet") return { ...table, live, events: [...table.events, { offer }] };
  const row = record(table.history.length + 1, kind);
  row.beasts = [{ entityId: 100, instanceId: 0, buildRevision: 1, before: table.live, after: live,
    ...(kind === "cast" && { cast: true }) }];
  return { live, history: [...table.history, row], events: [...table.events, { offer, board: row.operationId }] };
}

function correct(table: Table, kind: ActionReversal["kind"], targets: ActionRecord[]): Table {
  const index = new Map(table.history.map(row => [row.operationId, row]));
  const previous = index.get(targets[0].lastReversalId ?? "")?.reversal;
  const replay = new FieldReplay(kind, kind === "redo" ? previous : undefined);
  const ordered = replay.redo ? targets : [...targets].reverse();
  const write = planBeastChanges(new Map([[100, { body: table.live, buildRevision: 1 }]]), ordered, replay, index);
  assert(replay.resolve());
  const live = write().get(100) ?? table.live;
  const row = record(table.history.length + 1, kind);
  row.reversal = { kind, keptFields: replay.keptFields(), targets: targets.map(target => ({
    operationId: target.operationId, expectedLastReversalId: target.lastReversalId,
  })) };
  const history = table.history.map(action => targets.includes(action)
    ? { ...action, isEffective: replay.redo, lastReversalId: row.operationId } : action);
  const active = new Set(history.filter(action => action.isEffective).map(action => action.operationId));
  const expected = [...table.events].reverse().find(event => !event.board || active.has(event.board))?.offer;
  assert.deepEqual(live.beast.turn?.spell, expected, history.map(action => action.kind + (action.isEffective ? "" : " (undone)")).join(" → "));
  return { live, events: table.events, history: [...history, row] };
}

test("only the last effective cast is offered after interrupted refunds, replacements, expiries and grouped replay", () => {
  let ranges = 0;
  function visit(table: Table, depth: number) {
    const originals = table.history.filter(row => !row.reversal);
    const active = originals.filter(row => row.isEffective);
    if (active.length && active.at(-1) === table.history.at(-1)) {
      let singles = table;
      for (let i = active.length - 1; i >= 0; --i) {
        singles = correct(singles, "undo", [active[i]]);
        const group = correct(table, "rewind", active.slice(i));
        assert.deepEqual(group.live, singles.live);
        const restored = correct(group, "redo", group.history.filter(row => row.lastReversalId === group.history.at(-1)?.operationId));
        assert.deepEqual(restored.live, table.live);
        ranges++;
      }
    }
    if (depth === 6) return;
    visit(add(table, "cast", depth + 2), depth + 1);
    visit(add(table, "sheet", depth + 2), depth + 1);
    if (table.live.beast.turn?.spell) visit(add(table, "turn", depth + 2), depth + 1);
    for (const row of originals) {
      // The board forbids changing the turn through a later active cast, and
      // restoring a cast through a later turn. Other offers may trade places.
      const later = active.filter(other => other.version > row.version);
      if (row.kind === "turn" && later.length || !row.isEffective && later.some(other => other.kind === "turn")) continue;
      visit(correct(table, row.isEffective ? "undo" : "redo", [row]), depth + 1);
    }
  }
  visit({ live: body(undefined), history: [], events: [] }, 0);
  expect(ranges).toBeGreaterThan(1000);
});

test("Redo honors a recorded private offer skip even if the original empty value matches again", () => {
  const cast = add({ live: body(undefined), history: [], events: [] }, "cast", 2);
  const edited = add(cast, "sheet", 3);
  const rewind = correct(edited, "rewind", cast.history);
  const previous = rewind.history.at(-1)!.reversal;
  const replay = new FieldReplay("redo", previous);
  const empty = body(undefined);
  const write = planBeastChanges(new Map([[100, { body: empty, buildRevision: 1 }]]), [rewind.history[0]], replay,
    new Map(rewind.history.map(row => [row.operationId, row])));
  expect(replay.resolve()).toBe(true);
  expect((write().get(100) ?? empty).beast.turn?.spell).toBeUndefined();
});
