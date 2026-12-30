import { expect, test } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { DnD5eEncounterState } from "../encounter.js";
import type { DnD5eEntity, DnD5eEntityState } from "../entity.js";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { normalizeDnD5eEncounterState as normalize } from "../normalizeEncounterState.js";
import { entity, state, withExtraTurn } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { moveConsequences, placementEffects } from "./graveMove.js";
import { normalizeEffects } from "./legacyConditions.js";
import { applyRosterChange } from "./roster.js";
import { rosterState } from "./rosterReplay.js";
import type { RosterState } from "./rosterTypes.js";
import { currentSlot, replayTurn, turnOccurrence } from "./turnSlots.js";

const NONE = new Map<number, { role: "creature"; dexterity: number | null }>();
/** Down copies at 20, 15, 10 and 5, unless a test says otherwise. */
function fight(...members: Partial<DnD5eEntityState>[]) {
  const board = normalize(state(4, { phase: "setup", currentRound: 0, entityStates: [0, 1, 2, 3].map(instanceId =>
    entity({ instanceId, templateId: 100 + instanceId, initiative: 20 - 5 * instanceId, currentHp: 0, ...members[instanceId] })) }));
  DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: { blanksLast: true } });
  return rosterState(board as DnD5eEncounterState);
}
function judge(board: RosterState, instanceId: number, details: Partial<DnD5eEntity> = {}) {
  const row = board.entityStates.find(member => member.instanceId === instanceId)!;
  return moveConsequences(board, { role: "creature", name: `#${instanceId}`, settings: {}, ...row, ...details } as DnD5eEntity, NONE);
}
const cast = (board: RosterState, source: number, targets: number[], preset: EffectPreset): RosterState =>
  ({ ...board, effects: changeEffects(normalizeEffects(board), board, { type: "apply", source, preset, targets: targets.map(instanceId => ({ instanceId })) })! });

test("A Down combatant that is not acting and keeps nothing going needs no review, in a group or alone", () => {
  const board = fight();
  expect(judge(board, 2)).toBeNull();
  const grouped = applyRosterChange(board, { type: "group", memberIds: [1, 2], name: "Outriders", rollerId: 1 })!;
  expect(judge(grouped, 2)).toBeNull();
  // One of the acting group leaves while the others still act.
  const acting = replayTurn(grouped)!.state;
  expect(currentSlot(acting)?.memberIds).toEqual([1, 2]);
  expect(judge(acting, 2)).toBeNull();
});

test("Burying the acting combatant names the turn that ends, who is next and a new round", () => {
  let board = fight();
  expect(judge(board, 0)).toMatchObject({ turn: { ended: { id: "actor:0" }, next: { id: "actor:1" } } });
  expect(judge(board, 0)?.turn?.round).toBeUndefined();
  for (let turn = 0; turn < 3; turn++) board = replayTurn(board)!.state;
  expect(judge(board, 3)).toMatchObject({ turn: { ended: { id: "actor:3" }, next: { id: "actor:0" }, round: 2 } });
});

test("On its second turn that turn ends, and the last one left hands over to nobody", () => {
  let board = withExtraTurn(fight(), 0, 12);
  while (currentSlot(board)?.id !== "extra:0") board = replayTurn(board)!.state;
  expect(judge(board, 0)?.turn?.ended.id).toBe("extra:0");
  for (const id of [1, 2, 3]) board = applyRosterChange(board, { type: "bury", instanceId: id })!;
  expect(judge(board, 0)?.turn?.next).toBeNull();
});

test("Effects that end are named with their targets, also past the source's own row, and ones that stay are not", () => {
  let board = fight({ currentHp: 10 }, {}, {}, {});
  board = cast(board, 1, [0, 2], { name: "Bless", concentration: true });
  board = cast(board, 1, [3], { name: "Ward" });
  expect(judge(board, 1)).toEqual({ checks: 0, effects: [
    expect.objectContaining({ name: "Bless", source: 1, instanceIds: [0, 2] }),
  ] });
  // A target of it loses nothing by leaving.
  expect(judge(board, 2)).toBeNull();
});

test("What the review names is what the transition the server records then does", () => {
  const board = cast(fight(), 0, [2], { name: "Shield of dawn", concentration: true });
  const seen = judge(board, 0)!;
  const after = applyRosterChange(board, { type: "bury", instanceId: 0 })!;
  const left = placementEffects(normalizeEffects(board), board, after);
  expect(seen.effects.map(effect => effect.applicationId)).toEqual([normalizeEffects(board).applications[0].id]);
  expect(left.applications).toEqual([]);
  expect(turnOccurrence(after)?.slot.id).toBe(seen.turn?.next?.id);
});

test("Positive HP and death saves that are still running are reasons, finished ones are not", () => {
  const board = fight({}, {}, { currentHp: 5 }, { deathSaveSuccesses: 1, deathSaveFailures: 2 });
  expect(judge(board, 2)).toMatchObject({ hp: 5 });
  expect(judge(board, 3, { role: "pc" })).toMatchObject({ deathSaves: { successes: 1, failures: 2 } });
  expect(judge(board, 3, { role: "pc", deathSaveFailures: 3 })).toBeNull();
  expect(judge(board, 3, { role: "pc", stable: true, deathSaveSuccesses: 0, deathSaveFailures: 0 })).toBeNull();
  // A creature without death saves is Down, whatever its counters say.
  expect(judge(board, 3)).toBeNull();
});

test("Concentration without a recorded effect and an unanswered check are named", () => {
  const board = fight();
  const effects = normalizeEffects(board);
  const save = { ability: "con", dc: 10, timing: "end", anchor: "target", onSuccess: "endRecipient" } as never;
  const held = { ...board, effects: { ...effects, manualConcentration: [1] } };
  expect(judge(held, 1)).toMatchObject({ concentration: true });
  const cast2 = cast(board, "manual" as never, [2], { name: "Frost Mark" });
  const [app] = normalizeEffects(cast2).applications;
  const owed = { ...cast2, effects: { ...cast2.effects!, pending: [{ id: 90, occurrenceId: 91, revision: 1, applicationId: app.id,
    recipientId: app.recipients[0].id, instanceId: 2, reason: "repeat" as const, save, status: "due" as const }] } };
  expect(judge(owed, 2)).toMatchObject({ checks: 1, effects: [] });
});
