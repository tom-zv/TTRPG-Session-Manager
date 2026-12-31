import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { namedReactions } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { LIN, reactionTable, slot } from "../../fixtures/reactionTable.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { ID } from "../../support/pcAcquireSetup.js";

describe.skipIf(!existsSync(join(pinnedData, "class/class-artificer.json")))("Artificer reactions", () => {
  let made: Awaited<ReturnType<typeof pinnedWorld>>;
  let t: Awaited<ReturnType<typeof reactionTable>>;
  beforeEach(async () => {
    made = await pinnedWorld({ classFile: pinnedClasses(["artificer", "EFA"]) });
    t = await reactionTable();
  });

  test("level seven Flash without a hand-edited timing spends the mark and its own counter together through Undo and Redo", async () => {
    const setup = made.levelTo(await t.sheet(), await made.option("class", "Artificer"), 7);
    setup.build.spellSources = [];
    for (const request of setup.acquire) request.keys = request.keys.filter(key => !key.includes(":spell:"));
    const save = async (body: object) => {
      const result = await asToken(t.http.put(t.path("/build")), t.gm.token).send(body);
      if (result.status !== 200) throw new Error(JSON.stringify(result.body).slice(0, 360));
      return t.sheet();
    };
    const acquired = await save(setup);
    const feature = acquired.build.features.find(row => row.name === "Flash of Genius")!;
    const flash = await made.option("classFeature", "Flash of Genius");
    const sheet = await save({ expectedRevision: acquired.revisions.build, build: acquired.build,
      acquire: [made.asks(acquired, flash, undefined, feature.id)] });
    const pool = sheet.build.pools.find(row => row.resourceKey === "flash-of-genius")!;
    expect(namedReactions(sheet)).toContainEqual({ key: feature.id, name: flash.name, shown: true, costs: [pool.label] });
    const player = await t.join(t.mira);
    const check = async (spent: boolean) => {
      expect((await t.sheet()).calculated.pools.find(row => row.id === pool.id)?.current).toBe(spent ? 2 : 3);
      expect((await t.standing()).spent).toBe(spent);
    };
    await t.send({ type: "setConditions", values: { targetId: LIN, conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } });
    expect(await t.use(player, { key: feature.id, payment: { kind: "pool", poolId: pool.id } }))
      .toMatchObject({ success: false, error: "Stunned prevents reactions." });
    await check(false);
    await t.send({ type: "setConditions", values: { targetId: LIN, conditions: [] } });
    expect((await t.use(player, { key: feature.id })).success).toBe(false);
    await check(false);
    expect(await t.use(player, { key: feature.id, payment: { kind: "pool", poolId: pool.id } })).toEqual({ success: true });
    await check(true);
    for (const spent of [false, true]) {
      const entry = (await t.entries(t.mira, { mine: 0 })).find(row => row.summary.includes(flash.name));
      if (!entry?.correction?.ok) throw new Error(JSON.stringify(entry));
      expect(await t.correct(player, entry.correction.preview)).toEqual({ success: true });
      await check(spent);
    }
  });

  test("a cast names a focus in hand, refuses a stale one and saves nothing about it", async () => {
    const start = await t.sheet();
    const setup = made.levelTo(start, await made.option("class", "Artificer"), 1);
    const source = setup.build.spellSources[0];
    setup.build.spellSources = [{ ...source, classId: ID, origin: { name: "Artificer" }, ability: "int",
      spells: source.spells.map(spell => spell.id !== "shield" ? spell : { ...spell, name: "Absorb Elements", source: "XGE",
        details: { ...source.spells[1].details!, castingTime: "1 reaction" } }) }];
    for (const request of setup.acquire) request.keys = request.keys.filter(key => !key.includes(":spell:"));
    const saved = await asToken(t.http.put(t.path("/build")), t.gm.token).send(setup);
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 230));
    const player = await t.join(t.mira);
    const before = await t.sheet();
    const expected = { ...before.revisions, reaction: reactionSeen(await t.stored(), LIN) };
    const paid = { key: "spell:wizard:shield", payment: slot, expected, artificer: { focus: "held:tinker's tools" } };
    for (const patch of [
      { artificer: undefined }, { artificer: { focus: "no-longer-in-gear" } },
      { expected: { ...expected, inventory: expected.inventory + 1 } },
    ]) expect((await t.use(player, { ...paid, ...patch })).success).toBe(false);
    expect((await t.sheet()).play).toEqual(before.play);
    expect(await t.standing()).toMatchObject({ slots: 2, spent: false });
    expect(await t.use(player, paid)).toEqual({ success: true });
    expect((await t.sheet()).play.artificer).toEqual(before.play.artificer);
    expect(await t.standing()).toMatchObject({ slots: 1, spent: true });
    const row = (await t.entries(t.mira, { mine: 0 })).find(entry => entry.summary.startsWith("Cast Absorb Elements"));
    if (!row?.correction?.ok) throw new Error(JSON.stringify(row));
    expect(await t.correct(player, row.correction.preview)).toEqual({ success: true });
    expect(await t.standing()).toMatchObject({ slots: 2, spent: false });
    expect(JSON.stringify(player.operations)).not.toMatch(/held:|sheetUse|artificer|classId/);
    expect(await t.historyText(t.sam)).not.toMatch(/held:|sheetUse|artificer|classId/);
  });
});
