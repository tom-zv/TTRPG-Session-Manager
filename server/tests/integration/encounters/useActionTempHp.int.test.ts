import { expect, test } from "vitest";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { dnd5ePool } from "src/db.js";
import { readPcSheetRow, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { pinned, preparedCaster, preparedWizard } from "./useActionFixtures.js";

// Temporary hit points granted through Use.

async function falseLife(slot: 1 | 2 = 1) {
  const { t, sheet, grant } = await preparedWizard("False Life", 1, slot === 1 ? 1 : 3);
  const source = { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id } as const;
  const poolId = `slot:${slot}` as const;
  const cast = (total: number, expected: number, choice?: "keep" | "replace", marked = false) =>
    t.draft(sheetIntent(sheet, source, { kind: "slot", poolId, marked }, { kind: "tempHp", total, expected, choice }), LIN);
  const standing = async () => ({
    tempHp: (await t.stored()).entityStates[LIN].tempHp,
    slots: (await t.sheet()).calculated.pools.find(row => row.id === poolId)!.current,
  });
  return { ...t, cast, standing };
}

test.skipIf(!pinned)("upcast False Life protects only the caster, checks concentration on an absorbed hit and carries the remainder until a Long Rest", async () => {
  const t = await falseLife(2);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const hp = await t.hp(LIN);
  const use = t.cast(17, 0);
  // The same character's other instance is not the caster.
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [t.copy(COPY)] } })).toMatchObject({ success: false });
  expect(await t.apply(t.cast(18, 0))).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ tempHp: 0, slots: 2 });
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId, appliedEvents } = t.player.operations.at(-1)!;
  expect(appliedEvents).toEqual([{ type: "setTempHp", values: {
    targetId: LIN, tempHp: 17, source: { kind: "combatant", instanceId: LIN },
  } }]);
  expect(await t.standing()).toEqual({ tempHp: 17, slots: 1 });
  await t.reverse(operationId);
  expect(await t.standing()).toEqual({ tempHp: 0, slots: 2 });
  await t.reverse(operationId);
  expect(await t.standing()).toEqual({ tempHp: 17, slots: 1 });

  await t.send(damage(LIN, 6));
  const board = await t.stored();
  expect(board.entityStates[LIN]).toMatchObject({ currentHp: hp, tempHp: 11 });
  expect(board.effects?.pending).toMatchObject([{ reason: "concentration", instanceId: LIN, save: { dc: 10 } }]);
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.send(await reviewed(t.encounterId, "endCombat"));
  expect((await t.sheet()).vitals.tempHp).toBe(11);
  const rest = { kind: "rest", rest: { kind: "long", completed: true } } as const;
  await t.command(rest);
  expect((await t.sheet()).vitals.tempHp).toBe(0);
});

test.skipIf(!pinned)("False Life requires a current choice even on a tie, spends a slot on Keep and grants again on Replace", async () => {
  const t = await falseLife();
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 9 } });
  const prior = t.table.operations.at(-1)!.operationId;
  // As with the concentration fixture above, seed an independent live class effect on this caster.
  const row = await readPcSheetRow(dnd5ePool, t.lin), { build, play } = await t.sheet();
  await storePcPlay(dnd5ePool, t.lin, { ...play, druid: { classId: build.classes[0].id, known: [], symbiosis: "halo" } },
    { play: row.playRevision + 1, carry: row.carryRevision });
  const spores = async () => (await readPcSheetRow(dnd5ePool, t.lin)).play?.druid?.symbiosis;
  const before = await t.stored();
  expect(await t.apply(t.cast(9, 8, "replace"))).toMatchObject({ success: false });
  expect(await t.apply(t.cast(9, 9))).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.apply(t.cast(9, 9, "keep"))).toEqual({ success: true });
  const kept = t.player.operations.at(-1)!;
  expect(kept.appliedEvents).toEqual([]);
  expect(await spores()).toBe("halo");
  expect((await t.entry(kept.operationId)).summary).toContain("Kept 9 temporary HP");
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });
  expect((await t.entry(prior, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.reverse(kept.operationId);
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 2 });
  await t.reverse(kept.operationId);
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });

  expect(await t.apply(t.cast(9, 9, "replace"))).toEqual({ success: true });
  expect(t.player.operations.at(-1)!.appliedEvents).toEqual([{ type: "setTempHp", values: {
    targetId: LIN, tempHp: 9, source: { kind: "combatant", instanceId: LIN },
  } }]);
  const replaced = t.player.operations.at(-1)!.operationId;
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 0 });
  expect(await spores()).toBeUndefined();
  await t.reverse(replaced);
  expect(await spores()).toBe("halo");
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 1 });
  await t.reverse(replaced);
  expect(await spores()).toBeUndefined();
  expect(await t.standing()).toEqual({ tempHp: 9, slots: 0 });
});

test.skipIf(!pinned)("an already marked False Life can keep or lower temporary HP at zero slots without refunding one on Undo", async () => {
  const t = await falseLife();
  await t.spend(2);
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 12 } });
  const before = await t.rawPlay();
  const version = (await t.stored()).version;
  const stale = t.cast(6, 12, "replace", true);
  await t.send(damage(LIN, 3));
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 12 } });
  expect(await t.apply(stale, t.player, version)).toMatchObject({ success: false });
  expect(await t.apply(t.cast(6, 12, "replace"))).toMatchObject({ success: false });
  expect(await t.standing()).toEqual({ tempHp: 12, slots: 0 });
  for (const choice of ["keep", "replace"] as const) {
    const use = t.cast(6, 12, choice, true);
    expect(await t.apply(use)).toEqual({ success: true });
    const { operationId } = t.player.operations.at(-1)!;
    const after = { tempHp: choice === "keep" ? 12 : 6, slots: 0 };
    expect(await t.standing()).toEqual(after);
    await t.reverse(operationId);
    expect(await t.receipt(use)).toMatchObject({ saved: true, isEffective: false });
    expect(await t.standing()).toEqual({ tempHp: 12, slots: 0 });
    await t.reverse(operationId);
    expect(await t.receipt(use)).toMatchObject({ saved: true, isEffective: true });
    expect(await t.standing()).toEqual(after);
  }
  expect(await t.rawPlay()).toEqual(before);
});

test.skipIf(!pinned)("Armor of Agathys from a level 2 pact slot keeps or replaces temporary HP, and its effect moves with them on Undo", async () => {
  const { t, sheet, grant } = await preparedCaster("Warlock", "Armor of Agathys", 1, 3);
  const pool = sheet.calculated.pools.find(row => row.slotLevel === 2)!;
  const cast = (choice: "keep" | "replace") => t.draft(sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    { kind: "slot", poolId: pool.id, marked: false }, { kind: "tempHp", expected: 7, choice }), LIN);
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 7 } });
  const standing = async () => ({
    tempHp: (await t.stored()).entityStates[LIN].tempHp,
    slots: (await t.sheet()).calculated.pools.find(row => row.id === pool.id)!.current,
    effects: ((await t.stored()).effects?.applications ?? []).map(app => app.snapshot.name),
  });
  const before = await standing();
  for (const [choice, tempHp] of [["keep", 7], ["replace", 10]] as const) {
    expect(await t.apply(cast(choice))).toEqual({ success: true });
    const { operationId } = t.player.operations.at(-1)!;
    const after = { tempHp, slots: before.slots - 1, effects: ["Armor of Agathys"] };
    expect(await standing()).toEqual(after);
    expect((await t.stored()).effects!.applications[0]).toMatchObject({ recipients: [{ instanceId: LIN }] });
    expect((await t.stored()).effects!.applications[0].snapshot.concentration).toBeFalsy();
    await t.reverse(operationId);
    expect(await standing()).toEqual(before);
    await t.reverse(operationId);
    expect(await standing()).toEqual(after);
    await t.reverse(operationId);
  }
});
