import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { inThisTurn, spendSeen } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { heldUses, payersOf } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { castFight, castWorld } from "../../support/castTable.js";
import { holdSpells, rebuild } from "../../support/markedHunt.js";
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
});
