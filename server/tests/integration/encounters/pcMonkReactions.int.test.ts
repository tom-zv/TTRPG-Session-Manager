import { expect, test } from "vitest";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { counter, feature, held, focusId, marked } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { pcSlotConversionMark } from "shared/domain/encounters/dnd5e/pcSlotConversion.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { reactionTable, slot } from "../../fixtures/reactionTable.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { asToken } from "../../support/http.js";

async function monkTable(build: (sheet: PcSheet) => PcBuild) {
  const t = await reactionTable();
  const before = await t.sheet();
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.lin, build(before), before.revisions.build + 1));
  const client = await t.join(t.mira);
  const apply = async (label: string) => {
    const row = (await t.entries(t.mira, { mine: 0 })).find(row => row.summary.startsWith(label));
    if (!row?.correction?.ok) throw new Error(JSON.stringify(row?.correction));
    expect(await t.correct(client, row.correction.preview)).toEqual({ success: true });
  };
  const request = (body: object) => asToken(t.http.post(t.path("/commands")), t.mira.token).send(body);
  return { ...t, client, apply, request };
}

test("at full HP and Focus a spent fourth-level slot still offers Metabolism on Start, exactly once", async () => {
  const allowance = counter("uncanny-metabolism", 1);
  const mark = pcSlotConversionMark({ resourceKey: "focus-points", slot: "recover",
    costs: [2, 3, 5, 6].map((points, index) => ({ points, level: [6, 7, 13, 19][index] })) });
  const t = await monkTable(() => {
    const build = held(19, "mystic", ["perfect", "casting", "metabolism",
      feature("exchange", { source: marked("exchange", mark) })]);
    build.classes[0].rules!.subclassSpellcasting = { ability: "wis", progression: "third", preparation: "prepared" };
    build.pools[0].recovery.push({ on: "initiative", kind: "floor", amount: 4, fromLevel: 15 },
      { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", healsLevelPlusDie: true });
    build.pools.push(allowance);
    return build;
  });
  const restart = async () => {
    await t.send(await reviewed(t.encounterId, "resetEncounter"));
    await t.send({ type: "startCombat", values: {} });
    return t.sheet();
  };
  const spend = async (poolId: string, amount: number) =>
    t.request({ kind: "spendPool", poolId, amount, expected: (await t.sheet()).revisions }).expect(200);
  await spend("slot:4", 1);
  const full = await restart();
  expect(full.vitals.currentHp).toBe(full.vitals.fullHp);
  expect(full.calculated.offers).toMatchObject([{ poolId: focusId, allowanceId: allowance.id, restores: 0, healing: { level: 19 } }]);
  const answer = { kind: "answerRecovery", allowanceId: allowance.id, accept: true, mysticSlot: "slot:4" };
  await t.request({ ...answer, accept: false, expected: full.revisions }).expect(409);
  await t.request({ ...answer, mysticSlot: "slot:3", expected: full.revisions }).expect(409);
  expect((await t.sheet()).play).toEqual(full.play);
  await spend(focusId, 2);
  await t.request({ ...answer, expected: full.revisions }).expect(409);
  const later = await t.sheet();
  await t.request({ ...answer, expected: later.revisions }).expect(200);
  const restored = await t.sheet();
  expect(restored.play.spent).toEqual({ [focusId]: 8, [allowance.id]: 1 });
  expect(restored.calculated.pools.find(row => row.id === "slot:4")?.current).toBe(1);
  expect(restored.calculated.offers).toEqual([]);
  await t.request({ ...answer, expected: restored.revisions }).expect(409);
  await spend(focusId, 10);
  const next = await restart();
  expect(next.calculated.pools.find(row => row.id === focusId)?.current).toBe(4);
  expect(next.calculated.offers).toEqual([]);
});

const focus = { kind: "pool", poolId: focusId } as const;

test("on a bound Monk, Deflect takes the reaction and no Focus, through Undo and Redo", async () => {
  const t = await monkTable(() => held(8, undefined, ["deflect", "fall"]));
  const start = await t.sheet();
  const reacted = async () => {
    const { play, context: { authority } } = await t.sheet();
    return [play, authority.kind === "live" && authority.combat.reactionSpent];
  };
  expect(await t.use(t.client, { key: "deflect", payment: focus })).toMatchObject({ success: false });
  expect(await reacted()).toEqual([start.play, false]);
  expect(await t.use(t.client, { key: "deflect" })).toEqual({ success: true });
  expect(await reacted()).toEqual([start.play, true]);
  await t.apply("Used deflect");
  expect(await reacted()).toEqual([start.play, false]);
  await t.apply("Used deflect");
  expect(await reacted()).toEqual([start.play, true]);
});

test("a Focus reaction and a Wizard slot undo and redo separately on the same character", async () => {
  const t = await monkTable(({ build: wizard }) => {
    const monk = held(6, "drunken", [feature("oldRedirect", { poolIds: [focusId] })]);
    return { ...monk, classes: [...wizard.classes, ...monk.classes], spellSources: wizard.spellSources };
  });
  const start = await t.sheet();
  expect(await t.use(t.client, { key: "oldRedirect" })).toMatchObject({ success: false });
  expect(await t.use(t.client, { key: "oldRedirect", payment: focus })).toEqual({ success: true });
  const monk = await t.sheet();
  expect(monk.play.spent[focusId]).toBe(1);
  expect(await t.use(t.client, { payment: slot })).toEqual({ success: true });
  const both = await t.sheet();
  expect(both.play.spent["slot:1"]).toBe(1);
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(monk.play);
  await t.apply("Used oldRedirect");
  expect((await t.sheet()).play).toEqual(start.play);
  await t.apply("Used oldRedirect");
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(both.play);
});

test("Redirect Attack is paid from Focus the player tracks by hand, and refused once no Focus is linked", async () => {
  const redirect = (linked: boolean) => {
    const monk = held(6, "drunken", [feature("oldRedirect", { timing: "reaction", ...(linked && { poolIds: [focusId] }) })]);
    delete monk.pools[0].scaling;
    return monk;
  };
  const t = await monkTable(() => redirect(true));
  expect(await t.use(t.client, { key: "oldRedirect" })).toMatchObject({ success: false });
  expect(await t.use(t.client, { key: "oldRedirect", payment: focus })).toEqual({ success: true });
  expect((await t.sheet()).play.spent[focusId]).toBe(1);
  await t.apply("Used oldRedirect");
  const { play, revisions } = await t.sheet();
  expect(play.spent[focusId] ?? 0).toBe(0);
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.lin, redirect(false), revisions.build + 1));
  for (const payment of [undefined, focus]) expect(await t.use(t.client, { key: "oldRedirect", payment })).toMatchObject({ success: false });
  expect((await t.sheet()).play).toEqual(play);
});
