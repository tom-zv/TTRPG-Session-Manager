import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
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
    const plain = async () => {
      const before = await t.sheet();
      const answer = await asToken(t.http.post(t.path("/commands")), t.mira.token).send({
        expected: before.revisions, kind: "artificer", action: { type: "flash", target: "You", roll: 9 },
      }).expect(409);
      expect((await t.sheet()).revisions).toEqual(before.revisions);
      return answer.text;
    };
    await t.send({ type: "setConditions", values: { targetId: LIN, conditions: [{ name: "Stunned", duration: 1, startedOnRound: 1 }] } });
    expect(await plain()).toContain("Stunned prevents reactions.");
    expect(await t.use(player, { key: feature.id, payment: { kind: "pool", poolId: pool.id } }))
      .toMatchObject({ success: false, error: "Stunned prevents reactions." });
    await check(false);
    await t.send({ type: "setConditions", values: { targetId: LIN, conditions: [] } });
    expect(await plain()).toContain("Use Flash of Genius on the live board");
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

  test("the focus stays private and follows Undo and Redo even when no pool moved", async () => {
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
    const signals: unknown[] = [];
    await new Promise(resolve => player.socket.emit("pc-sheet:watch", { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }, resolve));
    player.socket.on("pc-sheet:changed", change => signals.push(change));
    const before = await t.sheet();
    const focus = "held:tinker's tools";
    const expected = { ...before.revisions, reaction: reactionSeen(await t.stored(), LIN) };
    const paid = { key: "spell:wizard:shield", payment: slot, expected, artificer: { focus } };
    for (const patch of [
      { artificer: undefined }, { artificer: { focus: "no-longer-in-gear" } }, { artificer: { focus, conduit: true as const } },
      { expected: { ...expected, inventory: expected.inventory + 1 } },
    ]) expect((await t.use(player, { ...paid, ...patch })).success).toBe(false);
    expect((await t.sheet()).play).toEqual(before.play);
    expect(await t.standing()).toMatchObject({ slots: 2, spent: false });
    expect(await t.use(player, paid)).toEqual({ success: true });
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const first = await t.sheet();
    expect(first.play.artificer?.cast).toMatchObject({ focus, spellId: "shield" });
    expect(await t.standing()).toMatchObject({ slots: 1, spent: true });
    const free = { key: "spell:wizard:ward", payment: { kind: "atWill" as const }, artificer: { focus: "held:thieves' tools" },
      expected: { ...first.revisions, reaction: reactionSeen(await t.stored(), LIN) } };
    expect(await t.use(player, free)).toEqual({ success: true });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    const second = await t.sheet();
    expect(second.play.artificer?.cast).toMatchObject({ focus: free.artificer.focus, spellId: "ward" });
    expect((await t.standing()).slots).toBe(1);
    const reverse = async (spell: string) => {
      const row = (await t.entries(t.mira, { mine: 0 })).find(entry => entry.summary.startsWith("Cast " + spell))!;
      const change = row?.correction;
      if (!change?.ok) throw new Error(JSON.stringify(row).slice(0, 350));
      expect(await t.correct(player, change.preview)).toEqual({ success: true });
    };
    await reverse("Ward");
    expect((await t.sheet()).play.artificer).toEqual(first.play.artificer);
    await reverse("Ward");
    expect((await t.sheet()).play.artificer).toEqual(second.play.artificer);
    await reverse("Ward");
    await reverse("Absorb Elements");
    expect(await t.standing()).toMatchObject({ slots: 2, spent: false });
    expect((await t.sheet()).play.artificer).toEqual(before.play.artificer);
    await reverse("Absorb Elements");
    expect((await t.sheet()).play.artificer).toEqual(first.play.artificer);
    expect(await t.standing()).toMatchObject({ slots: 1, spent: true });
    // A new cast with the same spell and focus after the board action owns its own pending roll.
    await reverse("Ward");
    const old = (await t.sheet()).play.artificer?.cast;
    const fresh = { kind: "cast" as const, sourceId: source.id, spellId: source.spells[1].id, payment: free.payment, artificer: free.artificer };
    await t.command(fresh);
    const replacement = await t.sheet();
    expect(replacement.play.artificer?.cast).toMatchObject({ spellId: "ward", focus: free.artificer.focus });
    expect(replacement.play.artificer?.cast).not.toEqual(old);
    const entries = await t.entries(t.gm, { undone: "show" });
    expect(entries.find(entry => entry.summary.startsWith("Cast Ward"))?.correction).toMatchObject({ ok: false, reason: "resource" });
    // Rewind keeps the current decision together with the related payment. The latest at-will cast had no pool at all.
    const paidId = entries.find(entry => entry.summary.startsWith("Cast Absorb Elements"))!.operationId;
    for (const kind of ["rewind", "redo"]) {
      const preview = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${paidId}/rewind-preview`), t.gm.token)
        .query({ kind }).expect(200);
      expect(preview.text).not.toMatch(/held:|sheetUse|keptArtificer|classId/);
      const result = preview.body as RewindPreview;
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(await t.correct(t.table, result.preview)).toEqual({ success: true });
      expect((await t.sheet()).play.artificer).toEqual(replacement.play.artificer);
      expect((await t.standing()).slots).toBe(1);
    }
    expect(JSON.stringify(player.operations)).not.toMatch(/held:|sheetUse|artificer|classId/);
    expect(await t.historyText(t.sam)).not.toMatch(/held:|sheetUse|artificer|classId/);
  });
});
