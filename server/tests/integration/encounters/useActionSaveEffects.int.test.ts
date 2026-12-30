import { expect, test } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { turnRequest } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { pinned, marks, noDefense, preparedCaster, preparedWizard } from "./useActionFixtures.js";

// Saving throw spells that leave something behind: concentration, conditions and repeat saves.

/** A prepared Wizard spell, cast from a slot, with a concentration already held on the board when asked for. */
async function wizard(name: string, rank: number, level: number, monster: object = {}) {
  const { t, sheet, grant } = await preparedWizard(name, rank, level, monster);
  const left = async (slot: number) => (await t.sheet()).calculated.pools.find(row => row.id === `slot:${slot}`)!.current;
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  const cast = (slot: number, targets: number[], rolls: UseActionRequest["intent"]["rolls"]): UseActionRequest => {
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: `slot:${slot}`, marked: false }, rolls);
    const request = t.draft(intent);
    request.intent.targets = targets.map(t.copy);
    return { ...request, saveDc: grant.dc,
      ...(rolls.kind === "save" && rolls.damage !== undefined && { saveDefenses: targets.map(noDefense) }) };
  };
  const ward = async () => {
    await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
      preset: { name: "Ward", concentration: true } } });
    return { held: heldConcentration((await t.stored()).effects!, LIN), apps: await apps() };
  };
  return { ...t, cast, left, apps, ward };
}

const spike = async (monster: object, mark: "pass" | "fail", damage: number) => {
  const t = await wizard("Mind Spike", 2, 3, monster);
  const ward = await t.ward();
  const use = t.cast(2, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark }] });
  use.intent.replaces = ward.held;
  return { ...t, ward, use };
};

test.skipIf(!pinned)("a saved Mind Spike deals half and still ends the earlier concentration", async () => {
  const t = await spike({}, "pass", 15);
  expect(await t.apply(t.use, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.apps(), await t.left(2)]).toEqual([23, [], 1]);
});

test.skipIf(!pinned)("an ended concentration cannot come back across a Mind Spike that nobody failed", async () => {
  const t = await wizard("Mind Spike", 2, 3);
  await t.ward();
  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  const { operationId } = t.table.operations.at(-1)!;
  const spikeAt = (target: number) => t.cast(2, [target], { kind: "save", damage: 12, marks: [{ instanceId: target, mark: "pass" }] });
  // Damage to the caster would test the concentration this cast begins.
  expect(await t.apply(spikeAt(LIN), t.table)).toMatchObject({ success: false, error: expect.stringMatching(/yourself/) });
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: true });
  expect(await t.apply(spikeAt(CAPTAIN), t.table)).toEqual({ success: true });
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  expect([await t.hp(CAPTAIN), await t.apps(), await t.left(2)]).toEqual([24, [], 1]);
});

test.skipIf(!pinned)("a failed Mind Spike replaces the earlier concentration with its own", async () => {
  const t = await spike({}, "fail", 15);
  expect(await t.apply(t.use, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(15);
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: CAPTAIN }],
    snapshot: { name: "Mind Spike", concentration: true } }]);
  expect(await t.left(2)).toBe(1);
});

test.skipIf(!pinned)("a Mind Spike that buries its target ends the earlier concentration, and Undo and Redo move it all", async () => {
  const t = await spike({ hp: { average: 10, formula: "3d8 - 3" } }, "fail", 15);
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } });
  const standing = async () => {
    const { currentHp, inGrave } = (await t.stored()).entityStates[CAPTAIN];
    return [currentHp, inGrave, await t.apps(), await t.left(2)];
  };
  const before = [10, false, t.ward.apps, 2];
  expect(await standing()).toEqual(before);

  expect(await t.apply(t.use, t.table)).toEqual({ success: true });
  const after = [0, true, [], 1];
  expect(await standing()).toEqual(after);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("Sunburst damages a target immune to Blinded without blinding it, and a blinded one saves out on its own", async () => {
  const t = await wizard("Sunburst", 8, 17, { conditionImmune: ["blinded"] });
  const targets = [CAPTAIN, ORIN];
  const burst = (slot: number, damage: number) => t.cast(slot, targets,
    { kind: "save", damage, marks: targets.map(instanceId => ({ instanceId, mark: "fail" as const })) });
  // A ninth-level slot adds no dice.
  expect(await t.apply(burst(9, 73), t.table)).toMatchObject({ success: false, error: expect.stringMatching(/12d6/) });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.left(8), await t.left(9)]).toEqual([30, 20, 1, 1]);

  const use = burst(8, 14);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.left(8)]).toEqual([16, 6, 0]);
  const blinded = async () => (await t.stored()).entityStates
    .filter(row => row.conditions?.some(condition => condition.name === "blinded")).map(row => row.instanceId);
  expect(await blinded()).toEqual([ORIN]);

  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat", save: { dc: use.saveDc } }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect(await blinded()).toEqual([]);
});

test.skipIf(!pinned)("Fear on only a creature immune to Frightened applies nothing, but spends the slot and ends the earlier concentration", async () => {
  const t = await wizard("Fear", 3, 5, { conditionImmune: ["frightened"] });
  const ward = await t.ward();
  const use = t.cast(3, [CAPTAIN], marks([CAPTAIN, "fail"]));
  use.intent.replaces = ward.held;
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect([await t.apps(), await t.left(3)]).toEqual([[], 1]);
  expect((await t.stored()).entityStates[CAPTAIN].conditions).toEqual([]);
});

test.skipIf(!pinned)("Charm Person charms those who fail and are not immune, and Undo and Redo move the effect and the slot", async () => {
  const t = await wizard("Charm Person", 1, 5, { type: "humanoid", conditionImmune: ["charmed"] });
  const standing = async () => [await t.apps(), await t.left(3),
    (await t.stored()).entityStates.filter(row => row.conditions?.some(condition => condition.name === "charmed")).map(row => row.instanceId)];
  const before = await standing();
  // A third-level slot reaches three Humanoids.
  expect(await t.apply(t.cast(3, [ORIN, CAPTAIN, LIN], marks([ORIN, "fail"], [CAPTAIN, "fail"], [LIN, "pass"])), t.table)).toEqual({ success: true });
  const after = await standing();
  expect(after).toMatchObject([[{ source: LIN, recipients: [{ instanceId: ORIN }], snapshot: { name: "Charm Person" } }], 1, [ORIN]]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("Banishment takes over concentration and still holds a target immune to Incapacitated", async () => {
  const t = await wizard("Banishment", 4, 9, { conditionImmune: ["incapacitated"] });
  const ward = await t.ward();
  const use = t.cast(5, [CAPTAIN, ORIN], marks([CAPTAIN, "fail"], [ORIN, "fail"]));
  use.intent.replaces = ward.held;
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: CAPTAIN }, { instanceId: ORIN }],
    snapshot: { name: "Banishment", concentration: true } }]);
  const rows = (await t.stored()).entityStates;
  expect([CAPTAIN, ORIN].map(id => rows[id].conditions?.map(condition => condition.name))).toEqual([[], ["incapacitated"]]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await t.apps(), await t.left(5)]).toEqual([ward.apps, 1]);
});

test.skipIf(!pinned)("a level 6 Dominate Person lasts 10 minutes and keeps its damage reminder through Undo and Redo", async () => {
  const t = await wizard("Dominate Person", 5, 11, { type: "humanoid" });
  const standing = async () => [await t.apps(), await t.left(6),
    (await t.stored()).entityStates[CAPTAIN].conditions?.map(condition => condition.name) ?? []];
  const before = await standing();
  expect(await t.apply(t.cast(6, [CAPTAIN], marks([CAPTAIN, "fail"])), t.table)).toEqual({ success: true });
  const after = await standing();
  expect(after).toMatchObject([[{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot: {
    variant: { key: "slot-6" }, duration: { kind: "rounds", count: 100 }, concentration: true,
    reminders: [{ context: "damage" }],
  } }], 0, ["charmed"]]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.skipIf(!pinned)("a level 9 Mass Suggestion keeps its 366 days on the clock", async () => {
  const t = await wizard("Mass Suggestion", 6, 17);
  expect(await t.apply(t.cast(9, [CAPTAIN], marks([CAPTAIN, "fail"])), t.table)).toEqual({ success: true });
  const count = 366 * 24 * 60 * 10;
  expect(await t.apps()).toMatchObject([{ snapshot: { variant: { key: "slot-9" }, concentration: false, duration: { count } } }]);
  // A full round brings the caster's next turn, which takes one round off.
  for (let turn = 0; turn < 4; turn++) await t.advance();
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }], clock: { remaining: count - 1 } }]);
});

test.skipIf(!pinned)("the word of a Command is the player's through Send, Return and Apply", async () => {
  const { t, grant, sheet } = await preparedCaster("Cleric", "Command", 1, 5);
  const request = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    { kind: "slot", poolId: "slot:1", marked: false }, { kind: "save", marks: [] }));
  request.intent.targets = [t.copy(CAPTAIN)];
  const { useId, controllerRevision, intent } = request;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = (revision: number, choice?: string) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, revision, controllerRevision, intent: { ...intent, choice } });
  const approve = (proposalRevision: number, choice: string) => t.apply({ ...request, proposalRevision, saveDc: grant.dc,
    intent: { ...intent, choice, rolls: { kind: "save", marks: [{ instanceId: CAPTAIN, mark: "fail" }] } } }, t.table);

  await send(0).expect(409);
  await send(0, "halt").expect(200);
  expect(await approve(1, "flee")).toMatchObject({ success: false });
  const review = { targets: intent.targets, rolls: { kind: "save", marks: [{ instanceId: CAPTAIN, mark: "fail" }] } };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the word.", review }).expect(200);
  expect((await asToken(t.http.get(url), t.mira.token).expect(200)).body).toMatchObject({ proposals: [{ intent: { choice: "halt" } }] });
  await send(2, "flee").expect(200);
  // Another word asks for the save again.
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review: { rolls: { marks: [] } } }] });
  expect(await approve(3, "flee")).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }],
    snapshot: { name: "Command", variant: { key: "flee" } } }]);
});

test.skipIf(!pinned)("Crown of Madness charms until its target saves at the end of a turn", async () => {
  const t = await wizard("Crown of Madness", 2, 3);
  const use = t.cast(2, [ORIN], marks([ORIN, "fail"]));
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const charmed = async () => (await t.stored()).entityStates[ORIN].conditions?.map(condition => condition.name) ?? [];
  expect(await charmed()).toEqual(["charmed"]);

  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat", save: { dc: use.saveDc } }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect([await charmed(), await t.apps()]).toEqual([[], []]);
});

test.skipIf(!pinned).each([
  ["charmed", [ORIN], []],
  ["incapacitated", [CAPTAIN, ORIN], ["charmed"]],
] as const)("Hypnotic Pattern on a target immune to %s only leaves what it can", async (immunity, affected, held) => {
  const t = await wizard("Hypnotic Pattern", 3, 5, { conditionImmune: [immunity] });
  expect(await t.apply(t.cast(3, [CAPTAIN, ORIN], marks([CAPTAIN, "fail"], [ORIN, "fail"])), t.table)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: affected.map(instanceId => ({ instanceId })),
    snapshot: { name: "Hypnotic Pattern", concentration: true } }]);
  const rows = (await t.stored()).entityStates;
  const names = (id: number) => (rows[id].conditions ?? []).map(condition => condition.name).sort();
  expect([names(CAPTAIN), names(ORIN)]).toEqual([held, ["charmed", "incapacitated"]]);
});
