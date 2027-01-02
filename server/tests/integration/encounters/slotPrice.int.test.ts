import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { inThisTurn, spendChoice, spendSeen } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { bindUse, heldUses, payerOf, payersOf } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { holdSpells, rebuild } from "../../support/markedHunt.js";
import { LIN, useTable } from "../../fixtures/useTable.js";
import { olderTable } from "../../support/olderTable.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { useEvent } from "../../support/useIntent.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

// Uses of features that a spell slot pays for. Reads the pinned records (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const SUCCESS = { success: true };

async function smiter() {
  const app = await castWorld({ file: "warlock", subclass: "Fiend|XPHB", spells: ["Hex"], chosen: ["Eldritch Smite"] });
  const sheet = await app.levelUp(5);
  if (!app.copies(sheet, "Hex").length) await rebuild(app.id, build => { holdSpells(build, { id: "hex", name: "Hex", source: "XPHB", spellId: app.printing("Hex") }); });
  const t = await castFight(app);
  const pact = async () => (await app.read()).calculated.pools.find(({ kind }) => kind === "pact")!;
  const hp = async (at: number) => (await t.stored()).entityStates.find(row => row.instanceId === t.members[at].instanceId)!.currentHp;
  /** The smite as the GM's table fills it in, for so much damage on member 1. */
  const event = async ({ amount = 12, prone = false, poolId }: { amount?: number; prone?: boolean; poolId?: PcPoolId } = {}) => {
    const state = await t.stored(), sheet = await app.read(), held = heldUses(sheet).find(({ use }) => use.name === "Eldritch Smite")!, { feature: { id }, use: { key }, option } = held;
    const payment = { kind: "pool", poolId: poolId ?? payersOf(sheet, held)[0].id } as UseIntent["payment"];
    return useEvent(t.encounterId, t.members[0], { source: { kind: "feature", featureId: id, use: key, option }, payment, effect: { kind: "own" },
      rows: [{ step: 0, target: t.members[1], ...(prone && { results: [{ result: 1, applies: true }] }) }], totals: [{ step: 0, result: 0, amount }],
      limit: spendSeen(state, inThisTurn(rosterState(state), state.entityStates[0]), "Eldritch Smite") },
      { defenses: [{ step: 0, facts: { targetId: t.members[1].instanceId, status: "known", defenses: [] } }] });
  };
  return { app, t, pact, hp, event };
}

describe.skipIf(!existsSync(pinnedData))("a use that a spell slot pays for", () => {
  test("Eldritch Smite takes its slot, deals its damage and knocks Prone in one step that one Undo takes back", async () => {
    const { t, pact, hp, event } = await smiter();
    expect(await pact()).toMatchObject({ current: 2, slotLevel: 3 });
    // A cast before it, from the same slots.
    expect(await t.cast("Hex", { on: [2], free: false })).toEqual(SUCCESS);
    const cast = (await t.standing())[0].operationId;
    const before = [await hp(1), await t.lying(), (await pact()).current];
    expect(await t.send([await event({ prone: true })], undefined, true)).toEqual(SUCCESS);
    const [smite] = await t.standing();
    const after = [await hp(1), await t.lying(), (await pact()).current];
    expect(after).toEqual([8, ["Hex: Strength@2", "Eldritch Smite@1"], 0]);
    expect(smite.summary).toMatch(/Eldritch Smite/);
    // The cast rests under it in the history.
    expect((await t.standing()).find(row => row.operationId === cast)!.correction).toMatchObject({ ok: false });
    await t.turnBack();
    expect([await hp(1), await t.lying(), (await pact()).current]).toEqual(before);
    await t.turnBack(true);
    expect([await hp(1), await t.lying(), (await pact()).current]).toEqual(after);
    // No slot is left now, and nothing else changes.
    await t.advance();
    const empty = await t.stored();
    expect(await t.send([await event()], undefined, true)).toMatchObject({ success: false, error: expect.stringMatching(/no level 3 slot left/) as string });
    expect((await t.stored()).entityStates).toEqual(empty.entityStates);
    expect((await pact()).current).toBe(0);
  });

  test("a later cast from the same slots has to be undone first", async () => {
    const { t, pact, event } = await smiter();
    expect(await t.send([await event({ amount: 5 })], undefined, true)).toEqual(SUCCESS);
    const [{ operationId }] = await t.standing();
    expect(await t.lying()).toEqual([]);
    expect(await t.cast("Hex", { on: [2], free: false })).toEqual(SUCCESS);
    const correction = async () => (await t.standing()).find(row => row.operationId === operationId)!.correction;
    expect(await correction()).toMatchObject({ ok: false });
    await t.turnBack();
    expect(await correction()).toMatchObject({ ok: true });
    await t.rewind(operationId, "rewind");
    expect((await pact()).current).toBe(2);
  });

  test("the server judges the payer, and the same request twice takes one slot", async () => {
    const { t, pact, event } = await smiter();
    for (const poolId of ["slot:1", "slot:5"] as PcPoolId[]) expect(await t.send([await event({ poolId })], undefined, true)).toMatchObject({ success: false });
    expect((await pact()).current).toBe(2);
    const request = await event({ amount: 5 });
    const both = await Promise.all([t.send([request], undefined, true), t.send([request], undefined, true)]) as { success: boolean }[];
    expect(both.some(({ success }) => success)).toBe(true);
    expect((await pact()).current).toBe(1);
    expect((await t.standing()).filter(({ summary }) => summary.includes("Eldritch Smite"))).toHaveLength(1);
    // Two players' different requests for the last slot: one of them gets it.
    await t.advance();
    await t.advance();
    await t.advance();
    const last = await Promise.all([event({ amount: 1 }), event({ amount: 1 })]);
    await Promise.all(last.map(one => t.send([one], undefined, true)));
    expect((await pact()).current).toBe(0);
    expect((await t.standing()).filter(({ summary }) => summary.includes("Eldritch Smite"))).toHaveLength(2);
  });

  describe("with a counter that pays first", () => {
    /** The Drakewarden's Breath on both creatures, with so many free uses and slots of each level gone. */
    async function breather(level: number, spent: Record<string, number>) {
      const t = await olderTable("drake", { level }), breathId = (await t.app.read()).ranger!.drake!.breath!;
      for (const [poolId, amount] of Object.entries(spent)) await t.sheet({ kind: "spendPool", poolId: poolId === "free" ? breathId : poolId, amount });
      const left = async () => {
        const { pools } = (await t.app.read()).calculated, now = (id: string) => pools.find(pool => pool.id === id)?.current;
        return { free: now(breathId), three: now("slot:3"), four: now("slot:4") };
      };
      const hp = async () => (await t.stored()).entityStates.find(row => row.instanceId === t.ogre)!.currentHp;
      const event = async (poolId?: PcPoolId) => {
        const sheet = await t.app.read(), state = await t.stored(), held = heldUses(sheet).find(({ use }) => use.key === "drake-breath")!, { feature, use, option } = held;
        const member = (id: number) => { const { instanceId, templateId } = state.entityStates.find(row => row.instanceId === id)!; return { instanceId, templateId }; };
        const source = { kind: "feature", featureId: feature.id, use: use.key, option } as const, payment = { kind: "pool", poolId: poolId ?? payerOf(sheet, held)!.id } as const;
        const bound = bindUse(sheet, { runId: "", actor: member(0), source, payment: { kind: "pool", poolId: payerOf(sheet, held)!.id }, rows: [], totals: [], added: [], effect: null }, { options: [{ ...option, uses: sheet.featureCatalog?.[option.id]?.uses }] });
        if (!bound.ok) throw new Error(bound.message);
        return useEvent(t.encounterId, member(0), { source, payment, rows: [{ step: 0, target: member(t.ogre), outcome: "landed" }], totals: [{ step: 0, result: 0, amount: 4, damageType: "acid" }],
          spends: spendChoice(state, state.entityStates[0], "action") },
        { saveDc: bound.use.dc, defenses: [{ step: 0, facts: { targetId: t.ogre, status: "known", defenses: [] } }] });
      };
      return { ...t, breathId, left, hp, event };
    }

    test("a repeated Breath takes the last level 3 slot and nothing of level 4, in one record that one Undo takes back", async () => {
      const t = await breather(13, { free: 1, "slot:3": 2 }), before = (await t.history(true)).length;
      expect([await t.left(), await t.hp()]).toEqual([{ free: 0, three: 1, four: 1 }, 10]);
      expect(await t.send([await t.event()], undefined, true)).toEqual(SUCCESS);
      expect([await t.left(), await t.hp()]).toEqual([{ free: 0, three: 0, four: 1 }, 6]);
      expect(await t.history(true)).toHaveLength(before + 1);
      await t.reverse(await t.last(), true);
      expect([await t.left(), await t.hp()]).toEqual([{ free: 0, three: 1, four: 1 }, 10]);
    });

    test("the server takes no slot while the free use is there, also for two requests at once", async () => {
      const t = await breather(11, {});
      await t.refused(async () => t.send([await t.event("slot:3" as PcPoolId)], undefined, true), /Drake's Breath/);
      const two = [await t.event(), await t.event()];
      const answers = await Promise.all(two.map(one => t.send([one], undefined, true))) as { success: boolean }[];
      expect(answers.filter(({ success }) => success)).toHaveLength(1);
      expect([await t.left(), await t.hp()]).toEqual([{ free: 0, three: 3, four: undefined }, 6]);
    });
  });
});

test("a counter beside the slot is taken and checked for its whole amount", async () => {
  const t = await useTable(), bySlot = () => t.use("twofold", { payment: { kind: "pool", poolId: "slot:1" as PcPoolId } });
  const left = async () => [await t.left("breath"), await t.left("slot:1")];
  expect(await left()).toEqual([4, 4]);
  const operation = await t.accept(bySlot());
  expect(await left()).toEqual([2, 3]);
  expect(await t.undo(operation)).toBe(true);
  expect(await left()).toEqual([4, 4]);
  await t.accept(t.use("mend", { totals: [{ step: 0, result: 0, amount: 1 }], rows: [t.row(LIN)] }));
  await t.accept(bySlot());
  expect(await left()).toEqual([1, 3]);
  expect(await t.apply(bySlot())).toMatchObject({ success: false, error: expect.stringMatching(/takes 2 of Breath/) as string });
  expect(await left()).toEqual([1, 3]);
});
