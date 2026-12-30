import { expect, test } from "vitest";
import { bindPcUse } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { actionBoardFacts, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { asToken } from "../../support/http.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { classCantrip, pinned, pinnedIntent, preparedCaster } from "./useActionFixtures.js";

// Timed benefits from real level choices: self only or willing creatures, a choice at cast, concentration and Undo.

async function caster(name: string, rank: number, klass: "Wizard" | "Cleric" | "Bard" = "Wizard", highest = rank) {
  const { t, grant } = await preparedCaster(klass, name, rank, 2 * highest - 1);
  const cast = (targets: number[], slot = rank): UseActionRequest => {
    const request = t.draft(pinnedIntent(grant, slot, { kind: "buff" }));
    request.intent.targets = targets.map(t.copy);
    return request;
  };
  const left = async (slot = rank) => (await t.sheet()).calculated.pools.find(pool => pool.id === `slot:${slot}`)!.current;
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  /** A concentration the caster already holds on the board. */
  const ward = async () => {
    await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
      preset: { name: "Ward", concentration: true } } });
    return { held: heldConcentration((await t.stored()).effects!, LIN), apps: await apps() };
  };
  return { ...t, grant, cast, left, apps, ward };
}

test.skipIf(!pinned).each([
  ["See Invisibility", "Wizard", 2], ["Glibness", "Bard", 8],
] as const)("%s lasts an hour on the %s alone, beside a held concentration", async (name, klass, rank) => {
  const t = await caster(name, rank, klass);
  const ward = await t.ward();
  const before = await t.left();
  expect(await t.apply(t.cast([ORIN]))).toMatchObject({ success: false });
  expect([await t.apps(), await t.left()]).toEqual([ward.apps, before]);

  expect(await t.apply(t.cast([LIN]))).toEqual({ success: true });
  const apps = await t.apps();
  expect(apps).toEqual([...ward.apps, expect.objectContaining({ source: LIN,
    recipients: [expect.objectContaining({ instanceId: LIN })] })]);
  expect(apps.at(-1)!.snapshot).toMatchObject({
    name, duration: { kind: "rounds", count: 600, anchor: "source", boundary: "start" },
  });
  expect(apps.at(-1)!.snapshot.concentration).toBeFalsy();
  expect(await t.left()).toBe(before - 1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left()]).toEqual([ward.apps, before]);
});

test.skipIf(!pinned)("Expeditious Retreat replaces concentration only with consent and Undo restores it", async () => {
  const t = await caster("Expeditious Retreat", 1);
  const ward = await t.ward();
  const before = await t.left();
  const use = t.cast([LIN]);
  expect(await t.apply(use)).toMatchObject({ success: false });
  use.intent.replaces = ward.held;
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [t.copy(ORIN)] } })).toMatchObject({ success: false });
  expect([await t.apps(), await t.left()]).toEqual([ward.apps, before]);

  expect(await t.apply(use)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: LIN }], snapshot: {
    name: "Expeditious Retreat", concentration: true, duration: { kind: "rounds", count: 100, anchor: "source", boundary: "start" },
  } }]);
  expect(await t.left()).toBe(before - 1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left()]).toEqual([ward.apps, before]);
});

test.skipIf(!pinned).each([
  ["Water Breathing", "Wizard", 14400], ["Water Walk", "Cleric", 600],
] as const)("%s takes up to ten creatures, the caster included", async (name, klass, count) => {
  const t = await caster(name, 3, klass);
  const ward = await t.ward();
  const before = await t.left();
  expect(bindPcUse(await t.sheet(), { kind: "pcSpell", sourceId: t.grant.sourceId, spellId: t.grant.id },
    { kind: "slot", poolId: "slot:3", marked: false }, { from: "sheet" })).toMatchObject({ ok: true, use: { targeting: { max: 10 } } });

  expect(await t.apply(t.cast([LIN, ORIN]))).toEqual({ success: true });
  const apps = await t.apps();
  expect(apps).toEqual([...ward.apps, expect.objectContaining({ source: LIN,
    recipients: [LIN, ORIN].map(instanceId => expect.objectContaining({ instanceId })) })]);
  expect(apps.at(-1)!.snapshot).toMatchObject({
    name, duration: { kind: "rounds", count, anchor: "source", boundary: "start" },
  });
  expect(apps.at(-1)!.snapshot.concentration).toBeFalsy();
  expect(await t.left()).toBe(before - 1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left()]).toEqual([ward.apps, before]);
});

test.skipIf(!pinned)("Water Walk needs one approval and one payment for an ally and an enemy", async () => {
  const t = await caster("Water Walk", 3, "Cleric");
  const use = t.cast([ORIN, CAPTAIN]);
  const { useId, controllerRevision, intent } = use;
  const before = await t.left();
  expect(await t.apply(use)).toMatchObject({ success: false });
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  expect([await t.apps(), await t.left()]).toEqual([[], before]);
  expect(await t.apply({ ...use, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject([{ recipients: [{ instanceId: ORIN }, { instanceId: CAPTAIN }] }]);
  expect(await t.left()).toBe(before - 1);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  expect([await t.apps(), await t.left()]).toEqual([[], before]);
  await t.reverse(operation, true);
  expect([await t.apps(), await t.left()]).toEqual([applied, before - 1]);
});

test.skipIf(!pinned)("Invisibility from a level 3 slot hides two allies and replaces concentration only with consent", async () => {
  const t = await caster("Invisibility", 2, "Wizard", 3);
  const ward = await t.ward();
  const before = [await t.left(2), await t.left(3)];
  const small = t.cast([LIN, ORIN]);
  small.intent.replaces = ward.held;
  expect(await t.apply(small)).toMatchObject({ success: false });
  const use = t.cast([LIN, ORIN], 3);
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect([await t.apps(), await t.left(2), await t.left(3)]).toEqual([ward.apps, ...before]);

  use.intent.replaces = ward.held;
  expect(await t.apply(use)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject([{ source: LIN, recipients: [{ instanceId: LIN }, { instanceId: ORIN }], snapshot: {
    name: "Invisibility", concentration: true, conditions: [{ name: "invisible" }],
  } }]);
  expect([await t.left(2), await t.left(3)]).toEqual([before[0], before[1] - 1]);
  const operation = t.player.operations.at(-1)!.operationId;
  await t.reverse(operation);
  expect([await t.apps(), await t.left(3)]).toEqual([ward.apps, before[1]]);
  await t.reverse(operation);
  expect([await t.apps(), await t.left(3)]).toEqual([applied, before[1] - 1]);
});

test.skipIf(!pinned)("Protection from Poison leaves an existing Poisoned condition for the table to end", async () => {
  const t = await caster("Protection from Poison", 2, "Cleric");
  await t.send({ type: "effect", values: { type: "apply", source: CAPTAIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Venom", conditions: [{ name: "poisoned" }] } } });
  const poisoned = await t.apps();
  expect(await t.apply(t.cast([ORIN]))).toEqual({ success: true });
  expect(await t.apps()).toEqual([...poisoned, expect.objectContaining({ source: LIN,
    snapshot: expect.objectContaining({ name: "Protection from Poison" }) })]);
  expect((await t.stored()).entityStates[ORIN].conditions).toMatchObject([{ name: "poisoned" }]);
});

async function energy() {
  const t = await caster("Protection from Energy", 3, "Cleric");
  return { t, use: t.cast([CAPTAIN]) };
}
async function skill() {
  const t = await classCantrip("Cleric", "Guidance", { kind: "buff" });
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  return { t: { ...t, apps }, use: t.cast(CAPTAIN) };
}

test.skipIf(!pinned).each([
  ["Protection from Energy · Fire", energy, "fire", "cold", { variant: { key: "fire", name: "Fire" },
    reminders: [{ context: "active", text: "Resist damage of type fire." }] }],
  ["Guidance · Stealth", skill, "stealth", "arcana", { reminders: [{ context: "active", text: "Add 1d4 to Stealth checks." }] }],
] as const)("%s keeps the caster's choice through approval, Undo and Redo", async (label, setup, choice, other, snapshot) => {
  const { t, use } = await setup();
  const chosen = { ...use, intent: { ...use.intent, choice } };
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  const { useId, controllerRevision, intent } = chosen;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);

  expect(await t.apply({ ...chosen, intent: { ...intent, choice: other }, proposalRevision: 1 }, t.table)).toMatchObject({ success: false });
  expect(await t.apps()).toEqual([]);
  expect(await t.apply({ ...chosen, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }], snapshot: { concentration: true, ...snapshot } }]);
  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.entry(operationId)).summary).toContain(label);
  await t.reverse(operationId, true);
  expect(await t.apps()).toEqual([]);
  await t.reverse(operationId, true);
  expect(await t.apps()).toEqual(applied);
});

test.skipIf(!pinned)("Alter Self records the option chosen for it on the caster, and Undo takes it back", async () => {
  const t = await caster("Alter Self", 2);
  const use = t.cast([LIN]);
  expect(await t.apply(use)).toMatchObject({ success: false });
  use.intent.choice = "natural-weapons";
  expect(await t.apply(use)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: LIN }],
    snapshot: { name: "Alter Self", concentration: true, variant: { key: "natural-weapons" }, reminders: [{ context: "active" }] } }]);
  expect(await t.left()).toBe(1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left()]).toEqual([[], 2]);
});

test.skipIf(!pinned)("an aura sits on its caster alone, replaces their concentration and comes back off with Undo", async () => {
  const t = await caster("Aura of Life", 4, "Cleric");
  const ward = await t.ward();
  const other = t.cast([ORIN]), use = t.cast([LIN]);
  other.intent.replaces = use.intent.replaces = ward.held;
  expect(await t.apply(other)).toMatchObject({ success: false });
  expect(await t.apply(use)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ source: LIN, recipients: [{ instanceId: LIN }],
    snapshot: { name: "Aura of Life", concentration: true, duration: { kind: "rounds", count: 100 } } }]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect(await t.apps()).toEqual(ward.apps);
});

test.skipIf(!pinned)("a player wards an ally with Sanctuary directly, beside a held concentration", async () => {
  const t = await caster("Sanctuary", 1, "Cleric");
  const ward = await t.ward();
  expect(await t.apply(t.cast([ORIN]))).toEqual({ success: true });
  expect(await t.apps()).toEqual([...ward.apps, expect.objectContaining({ source: LIN,
    recipients: [expect.objectContaining({ instanceId: ORIN })] })]);
  expect((await t.apps()).at(-1)!.snapshot).toMatchObject({ name: "Sanctuary", duration: { kind: "rounds", count: 10 } });
});

test.skipIf(!pinned)("Hex on an enemy waits for the GM, keeps the named ability and the slot's clock, and marks later hits", async () => {
  const { t, sheet, grant } = await preparedCaster("Warlock", "Hex", 1, 5);
  const pool = sheet.calculated.pools.find(row => row.slotLevel === 3)!.id;
  const use = t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    { kind: "slot", poolId: pool, marked: false }, { kind: "buff" }), CAPTAIN);
  use.intent.choice = "wisdom";
  const { useId, controllerRevision, intent } = use;
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === pool)!.current;
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  const riders = async (gm: boolean, renamed?: string) => {
    const board = structuredClone(rosterState(await t.stored()));
    if (renamed) board.effects!.applications[0].snapshot.name = renamed;
    const members = board.entityStates.map(row => ({ ...row, identity: undefined }));
    return actionBoardFacts(board, intent.turn.runId, gm, members.find(row => row.instanceId === LIN)!, members,
      () => ({ role: "creature", name: "" })).participants.flatMap(row => row.hitRider ? [[row.instanceId, row.hitRider]] : []);
  };
  const before = await left();

  expect(await t.apply(use)).toMatchObject({ success: false });
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  expect([await apps(), await left()]).toEqual([[], before]);
  expect(await t.apply({ ...use, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  const applied = await apps();
  expect(applied).toMatchObject([{ source: LIN, recipients: [{ instanceId: CAPTAIN }], snapshot: {
    name: "Hex", concentration: true, variant: { key: "slot-3-4" }, duration: { kind: "rounds", count: 4800 },
    reminders: [{ text: expect.stringMatching(/Disadvantage on Wisdom checks/) }],
  } }]);
  expect(await left()).toBe(before - 1);
  expect(await riders(true)).toEqual([[CAPTAIN, "Hex"]]);
  // An installed preset can carry another display name.
  expect(await riders(true, "Curse")).toEqual([[CAPTAIN, "Hex"]]);
  expect(await riders(false)).toEqual([]);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  expect([await apps(), await left()]).toEqual([[], before]);
});

test.skipIf(!pinned)("Telepathy links one other creature, never the caster", async () => {
  const t = await caster("Telepathy", 8);
  const before = await t.left();
  expect(await t.apply(t.cast([LIN]))).toMatchObject({ success: false, error: expect.stringMatching(/other than yourself/) });
  expect([await t.apps(), await t.left()]).toEqual([[], before]);
  expect(await t.apply(t.cast([ORIN]))).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: ORIN }], snapshot: { name: "Telepathy" } }]);
});
