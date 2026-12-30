import { expect, test, vi } from "vitest";
import { creatureIntent, creature } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { pinned, sword, magicTable, pinnedCast, classCantrip } from "./useActionFixtures.js";

// Effects applied directly to their recipients, and the concentration they replace.

test("Bless applies directly. A reviewed Hold Person ends that exact concentration even when everybody saves", async () => {
  const t = await magicTable();
  const bless = await t.bless();
  expect(await t.apply(bless)).toEqual({ success: true });
  expect(await t.slots()).toBe(3);
  const [ward] = await t.apps();
  expect(ward.recipients.map(r => r.instanceId)).toEqual([LIN, ORIN]);
  const use = await t.hold([[CAPTAIN, "pass"], [ORIN, "pass"]]);
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([ward]);
  use.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision,
    intent: { ...intent, targets: [t.copy(CAPTAIN)], rolls: { kind: "save", marks: [] } } }).expect(200);
  expect(await t.apps()).toEqual([ward]);
  expect(await t.apply({ ...use, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([ward]);
  await t.reverse(operation, true);
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
});

test("Bless replaces the caster's hold on a hidden recipient without granting access to that target", async () => {
  const t = await magicTable();
  expect(await t.apply(await t.hold([[CAPTAIN, "fail"]]), t.table)).toEqual({ success: true });
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const next = await t.bless();
  next.intent.replaces = heldConcentration((await t.stored()).effects!, LIN);
  const privateTarget = { ...next, intent: { ...next.intent, targets: [t.copy(CAPTAIN)] } };
  expect(await t.apply(privateTarget)).toMatchObject({ success: false });
  expect(await t.apply(next)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Bless" }, recipients: [{ instanceId: LIN }, { instanceId: ORIN }] }]);
  expect(await t.slots()).toBe(3);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  expect(await t.slots()).toBe(4);
});

test.skipIf(!pinned)("Blade Ward replaces the player's concentration only on self and Undo restores the previous recipients", async () => {
  const t = await classCantrip("Wizard", "Blade Ward", { kind: "buff" });
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const before = (await t.stored()).effects!;
  const slots = await t.slots();
  const use = t.cast(LIN);
  expect(await t.apply(use)).toMatchObject({ success: false });
  use.intent.replaces = heldConcentration(before, LIN);
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [t.copy(ORIN)] } })).toMatchObject({ success: false });
  expect((await t.stored()).effects).toEqual(before);

  expect(await t.apply(use)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ source: LIN, cast: { name: "bladeWard" }, recipients: [{ instanceId: LIN }],
    snapshot: { name: "Blade Ward", concentration: true, duration: { kind: "rounds", count: 10 } } }]);
  expect(await t.slots()).toBe(slots);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect((await t.stored()).effects?.applications).toEqual(before.applications);
});

test.skipIf(!pinned)("a pending Blade Ward concentration check blocks a printed attack until the GM rules", async () => {
  const t = await classCantrip("Wizard", "Blade Ward", { kind: "buff" });
  expect(await t.apply(t.cast(LIN))).toEqual({ success: true });
  for (let i = 0; i < 3; ++i) await t.advance();
  await t.send(damage(LIN, 1));
  const before = await t.stored();
  const [check] = before.effects!.pending;
  expect(check).toMatchObject({ reason: "concentration", instanceId: LIN });
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const rolls = { kind: "attack", grade: "miss", bladeWard: before.effects!.applications[0].id } as const;
  const miss = t.draft(creatureIntent(block, rolls, []), LIN, CAPTAIN);
  miss.intent.turn = turnToken(rosterState(before), miss.intent.turn.runId)!;
  expect(await t.apply(miss, t.table)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  await t.send({ type: "effect", values: { type: "resolve", pendingId: check.id, revision: check.revision, outcome: "success" } });
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ id: rolls.bladeWard }]);

  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  const dismissal = t.table.operations.at(-1)!.operationId;
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: true });
  const next = { ...miss, useId: crypto.randomUUID(), intent: { ...miss.intent } };
  expect(await t.apply(next, t.table)).toMatchObject({ success: false });
  next.intent.rolls = { kind: "attack", grade: "miss" };
  expect(await t.apply(next, t.table)).toEqual({ success: true });
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
});

test.skipIf(!pinned)("a level 2 Longstrider goes directly onto two allies without touching a held concentration", async () => {
  const t = await pinnedCast("Longstrider", 5);
  const { apps: earlier } = await t.ward();
  const tooMany = await t.cast(1, [LIN, ORIN], { kind: "buff" });
  expect(await t.apply(tooMany)).toMatchObject({ success: false });
  const use = await t.cast(2, [LIN, ORIN], { kind: "buff" });
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect([await t.apps(), await t.left(2)]).toEqual([earlier, 3]);

  expect(await t.apply(use)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toEqual([...earlier, expect.objectContaining({ source: LIN,
    recipients: [expect.objectContaining({ instanceId: LIN }), expect.objectContaining({ instanceId: ORIN })] })]);
  expect(applied.at(-1)!.snapshot).toMatchObject({
    name: "Longstrider", duration: { kind: "rounds", count: 600, anchor: "source", boundary: "start" },
  });
  expect(applied.at(-1)!.snapshot.concentration).toBeFalsy();
  expect([await t.left(1), await t.left(2)]).toEqual([4, 2]);

  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left(2)]).toEqual([earlier, 3]);
});

test.skipIf(!pinned).each([["Jump", 1], ["Darkvision", 2], ["Barkskin", 2]] as const)(
  "%s applies directly to an ally and leaves a timed reminder", async (name, level) => {
    const t = await pinnedCast(name, 5);
    const before = await t.left(level);
    expect(await t.apply(await t.cast(level, [ORIN], { kind: "buff" }))).toEqual({ success: true });
    expect(await t.apps()).toMatchObject([{ source: LIN, snapshot: { name }, recipients: [{ instanceId: ORIN }] }]);
    expect(await t.left(level)).toBe(before - 1);
  });

test.skipIf(!pinned).each([
  ["Fly", 4, 100], ["Spider Climb", 3, 600], ["Shield of Faith", 2, 100], ["Tongues", 4, 600],
] as const)("%s uses its ordinary preset and target limit when cast one level higher", async (name, slot, count) => {
  const t = await pinnedCast(name, 7);
  const ward = await t.ward();
  const concentrates = name !== "Tongues";
  const targets = name === "Fly" || name === "Spider Climb" ? [ORIN, LIN] : [ORIN];
  const before = await t.left(slot);
  const use = await t.cast(slot, targets, { kind: "buff" });
  // Either exceed the fixed cap with two recipients or omit consent to replace the ward.
  const invalid = await t.cast(slot, [ORIN, LIN], { kind: "buff" });
  if (name === "Shield of Faith") invalid.intent.replaces = ward.held;
  expect(await t.apply(invalid)).toMatchObject({ success: false });
  if (concentrates) use.intent.replaces = ward.held;
  expect(await t.apply(use)).toEqual({ success: true });
  const apps = await t.apps();
  expect(apps.slice(0, -1)).toEqual(concentrates ? [] : ward.apps);
  expect(apps.at(-1)).toMatchObject({ source: LIN, recipients: targets.map(instanceId => ({ instanceId })),
    snapshot: { name, duration: { kind: "rounds", count, anchor: "source", boundary: "start" } } });
  expect(!!apps.at(-1)!.snapshot.concentration).toBe(concentrates);
  expect(await t.left(slot)).toBe(before - 1);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await t.apps(), await t.left(slot)]).toEqual([ward.apps, before]);
});
