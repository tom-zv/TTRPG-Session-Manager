import { reactionSpent, reactionMark, spentReactions } from "shared/domain/encounters/dnd5e/testSupport.js";
import { expect, test } from "vitest";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { encounterEntity, encounterRequest, encounterState, encounterUser, turnRequest } from "../../../../tests/fixtures/encounters.js";
import { withRider } from "../../../../tests/fixtures/spellRiders.js";
import { RecordingEncounterEngine } from "../../../../tests/support/encounterEngine.js";

const gm = encounterUser();
const heal = (targetId: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount: 3 } });

test("clearing an earlier reaction mark does not lift Arms of Hadar, but the recipient's next turn does", async () => {
  const state = spentReactions(encounterState([encounterEntity(0), encounterEntity(1)]), 1);
  const engine = new RecordingEncounterEngine(withRider(state, "armsOfHadar"));
  const mark = (used: boolean) => engine.dispatch(encounterRequest([reactionMark(engine.snapshot(), 1, used)],
    { baseVersion: engine.snapshot().version }), gm);
  await mark(false);
  await expect(mark(true)).rejects.toThrow(/reaction/i);
  expect(reactionSpent(engine.snapshot(), 1)).toBe(false);
  await engine.dispatch(encounterRequest([turnRequest(engine.snapshot())], { baseVersion: engine.snapshot().version }), gm);
  await mark(true);
  expect(reactionSpent(engine.snapshot(), 1)).toBe(true);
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
