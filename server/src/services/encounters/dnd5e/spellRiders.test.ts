import { expect, test } from "vitest";
import { actionBoardFacts } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { changeEffects, spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { encounterEntity, encounterRequest, encounterState, encounterUser, turnRequest } from "../../../../tests/fixtures/encounters.js";
import { withRider } from "../../../../tests/fixtures/spellRiders.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";

const gm = encounterUser();
const heal = (targetId: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount: 3 } });

test("clearing an earlier reaction mark does not lift Arms of Hadar, but the recipient's next turn does", async () => {
  const state = encounterState([encounterEntity(0), encounterEntity(1, { reactionUsed: true })]);
  const engine = new RecordingEncounterEngine(withRider(state, "armsOfHadar"));
  const mark = (used: boolean) => engine.dispatch(encounterRequest([{ type: "setReactionUsed", values: { targetId: 1, used } }],
    { baseVersion: engine.snapshot().version }), gm);
  await mark(false);
  await expect(mark(true)).rejects.toThrow(/reaction/i);
  expect(engine.snapshot().entityStates[1].reactionUsed).toBe(false);
  await engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  await mark(true);
  expect(engine.snapshot().entityStates[1].reactionUsed).toBe(true);
});

test("Chill Touch refuses the entire Heal batch at zero HP but leaves temporary HP and corrections available", async () => {
  const state = encounterState([encounterEntity(0, { currentHp: 4 }), encounterEntity(1, { currentHp: 0, deathSaveFailures: 1 })]);
  const engine = new RecordingEncounterEngine(withRider(state, "chillTouch"));
  const before = engine.snapshot();
  await expect(engine.dispatch(encounterRequest([heal(0), heal(1)]), gm)).rejects.toThrow(/regain HP/);
  expect(engine.snapshot()).toEqual(before);
  expect(engine.combatEvents).toEqual([]);
  await engine.dispatch(encounterRequest([{ type: "setTempHp", values: { targetId: 1, tempHp: 5 } }]), gm);
  expect(engine.snapshot().entityStates[1]).toMatchObject({ currentHp: 0, tempHp: 5, deathSaveFailures: 1 });
  await engine.dispatch(encounterRequest([{ type: "setCurrentHp", values: { targetId: 1, hp: 2 } }]), gm);
  expect(engine.snapshot().entityStates[1]).toMatchObject({ currentHp: 2, tempHp: 5, deathSaveFailures: 0 });
});

test("unspent Mockery ends with the target's next turn and healing resumes only after the caster's next turn", async () => {
  const state = encounterState([encounterEntity(0), encounterEntity(1, { currentHp: 4 })]);
  const engine = new RecordingEncounterEngine(withRider(withRider(state, "chillTouch"), "viciousMockery"));
  const advance = () => engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  await advance();
  expect(spellRiders(engine.snapshot().effects, 1, "viciousMockery")).toHaveLength(1);
  await advance();
  expect(spellRiders(engine.snapshot().effects, 1, "viciousMockery")).toHaveLength(0);
  await expect(engine.dispatch(encounterRequest([heal(1)]), gm)).rejects.toThrow(/regain HP/);
  await advance();
  await engine.dispatch(encounterRequest([heal(1)]), gm);
  expect(engine.snapshot().entityStates[1].currentHp).toBe(7);
});

test("a named manual effect cannot grant the rider or supply the server's cast marker", async () => {
  const engine = new RecordingEncounterEngine(encounterState([encounterEntity(0), encounterEntity(1, { currentHp: 4 })]));
  const apply = { type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: { name: "Chill Touch" } } as const;
  const forged = { ...apply, targets: [...apply.targets], cast: { name: "chillTouch", printing: "revised" } };
  await expect(engine.dispatch(encounterRequest([{ type: "effect", values: forged }]), gm)).rejects.toThrow();
  await engine.dispatch(encounterRequest([{ type: "effect", values: { ...apply, targets: [...apply.targets] } }]), gm);
  await engine.dispatch(encounterRequest([heal(1)]), gm);
  expect(engine.snapshot().entityStates[1].currentHp).toBe(7);
});

test("Shocking Grasp ends as the target starts its turn, but an unspent Guiding Bolt lasts through the caster's next turn", async () => {
  const state = encounterState([encounterEntity(0), encounterEntity(1)]);
  const engine = new RecordingEncounterEngine(withRider(withRider(state, "guidingBolt"), "shockingGrasp"));
  const advance = () => engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  expect(spellRiders(engine.snapshot().effects, 1, "shockingGrasp")).toHaveLength(1);
  await advance();
  expect(spellRiders(engine.snapshot().effects, 1, "shockingGrasp")).toHaveLength(0);
  await advance();
  expect(spellRiders(engine.snapshot().effects, 1, "guidingBolt")).toHaveLength(1);
  await advance();
  expect(spellRiders(engine.snapshot().effects, 1, "guidingBolt")).toHaveLength(0);
});

test("Lesser Restoration needs one public, verified cause even when the badge and display name look the same", () => {
  const state = encounterState([encounterEntity(0), encounterEntity(1), encounterEntity(2)]);
  const board = withRider(state, "blindnessDeafness");
  const target = (current: typeof board) => actionBoardFacts(current, "run", false, current.entityStates[2],
    [current.entityStates[1]], () => ({ role: "pc", name: "Lin" }), 1).participants[0];
  const [cast] = board.effects.applications;
  expect(target(board).restoration).toMatchObject({ condition: "blinded", applicationId: cast.id, recipientId: cast.recipients[0].id });
  const unmarked = structuredClone(board);
  unmarked.effects.applications = [{ ...cast, cast: undefined }];
  const hidden = structuredClone(board);
  hidden.entityStates[0].hidden = true;
  const unknown = target(unmarked);
  expect(unknown.restoration).toBeUndefined();
  expect(target(hidden)).toEqual(unknown);
  const older = structuredClone(board);
  delete older.effects.applications[0].originalTracking;
  expect(target(older)).toEqual(target(board));
  older.effects.applications[0].revision++;
  expect(target(older)).toEqual(unknown);
  const mixed = structuredClone(board);
  mixed.effects.applications = [{ ...cast, cast: { name: "huntersMark", printing: "older" } }];
  expect(target(mixed)).toEqual(unknown);
  const legacy = withRider(encounterState([encounterEntity(0), encounterEntity(1, {
    conditions: [{ name: "Blinded", duration: null, startedOnRound: null }],
  }), encounterEntity(2)]), "blindnessDeafness");
  expect(target(legacy)).toEqual(unknown);
  const edited = changeEffects(board.effects, board, { type: "edit", applicationId: cast.id, revision: cast.revision,
    overrides: { saves: [{ ...cast.snapshot.saves[0], dc: { kind: "fixed", value: 17 } }] } });
  expect(target({ ...board, effects: edited! })).toEqual(unknown);
  const other = changeEffects(board.effects, board, { type: "apply", source: "manual", targets: [{ instanceId: 1 }],
    preset: { name: "Poison", conditions: [{ name: "poisoned" }, { name: "paralyzed", dependsOn: "poisoned" }] } });
  expect(target({ ...board, effects: other! })).toEqual(unknown);
});

test.each([
  ["colorSpray", "blinded"], ["rayOfSickness", "poisoned"],
] as const)("Lesser Restoration recognizes an unchanged %s, even under a different display name", (name, condition) => {
  const board = withRider(encounterState([encounterEntity(0), encounterEntity(1)]), name);
  const [cast] = board.effects.applications;
  const cure = (current = board) => actionBoardFacts(current, "run", false, current.entityStates[1],
    [current.entityStates[1]], () => ({ role: "pc", name: "Lin" }), 1).participants[0].restoration;
  expect(cure()).toEqual({ applicationId: cast.id, recipientId: cast.recipients[0].id, revision: cast.revision, condition });
  const hidden = structuredClone(board);
  hidden.entityStates[0].hidden = true;
  expect(cure(hidden)).toBeUndefined();
  const old = structuredClone(board);
  old.effects.applications = [{ ...cast, cast: undefined, originalTracking: undefined }];
  expect(cure(old)).toBeUndefined();
  // An edit can leave the condition and the shared snapshot unchanged.
  const edited = changeEffects(board.effects, board, { type: "recipient", applicationId: cast.id, revision: cast.revision,
    recipientId: cast.recipients[0].id, overrides: { duration: { kind: "manual" } } });
  expect(cure({ ...board, effects: edited! })).toBeUndefined();
  const overlap = withRider(board, "colorSpray");
  expect(cure(overlap)).toBeUndefined();
});
