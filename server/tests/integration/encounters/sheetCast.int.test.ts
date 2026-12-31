import { expect, test } from "vitest";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { LIN, useTable, type SpellName } from "../../fixtures/useTable.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { emitWithAck } from "../../support/socket.js";

// Casts pressed on the sheet of a running fight, without the form of a use.

type Cast = Extract<PcSheetCommand, { kind: "cast" | "castItem" }>;

async function castTable() {
  const t = await useTable();
  const from = async (name: SpellName, payment: object = { kind: "slot", poolId: "slot:1" }) => {
    const { build, play } = (await t.sheet()).revisions;
    return { kind: "cast", sourceId: "cleric", spellId: name, payment, expected: { build, play } } as Cast;
  };
  const send = async (command: Cast, version?: number, client: typeof t.player | typeof t.table = t.player) => await emitWithAck(client.socket, "encounter:request",
    encounterRequest([{ type: "useCast", values: { targetId: LIN, command } }],
      { encounterId: t.encounterId, baseVersion: version ?? (await t.stored()).version })) as { success: boolean; error?: string };
  const cast = async (command: Cast) => {
    expect(await send(command)).toEqual({ success: true });
    return (await t.entries(t.gm))[0].operationId;
  };
  const marks = async () => Object.entries((await t.stored()).spends ?? {}).map(([key, { on }]) => `${key.split(":")[2]}: ${on}`).sort();
  /** Lin wears a wand of ours with three charges. Its spells: Bolt, a bonus action one, and Trance, which takes ten minutes. */
  const wand = async () => {
    for (const [name, castingTime, castingUnit] of [["Bolt", "1 bonus action", "bonus action"], ["Trance", "10 minutes", "minute"]]) {
      await asToken(t.http.post("/api/dnd5e/spells"), t.gm.token).send({ name, source: "IRONVALE", level: 1, school: "evocation", ritual: false, concentration: false,
        castingTime, castingUnit, range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "Instantaneous",
        description: "Text.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false } }).expect(201);
    }
    const charges = (amount: number) => ({ kind: "charges", amount });
    const answer = await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({ name: "Wand", source: "IRONVALE", rarity: "rare", category: "wand", aliases: [], requiresAttunement: false,
      placement: { campaignIds: null, hidden: false }, details: { charges: 3, recharge: "dawn", effects: [
        { kind: "spell", name: "Bolt", source: "IRONVALE", level: 1, cost: charges(2) }, { kind: "spell", name: "Trance", source: "IRONVALE", level: 1, cost: charges(1) }] } }).expect(201);
    await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory?campaignId=${t.campaign.id}`), t.mira.token)
      .send({ items: [{ itemId: (answer.body as { item: { id: number } }).item.id, name: "Wand", quantity: 1, equipped: true }] }).expect(200);
    const left = async () => (await t.sheet()).inventory.items[0].copy?.charges?.current ?? 3;
    const use = async (name: string, amount: number): Promise<Cast> => {
      const { revisions, inventory } = await t.sheet();
      return { kind: "castItem", rowId: inventory.items[0].rowId, name, level: 1, payment: { kind: "charges", amount }, expected: revisions };
    };
    return { left, use };
  };
  return { ...t, gmSends: t.send, from, send, cast, marks, wand };
}

test("a cast from the sheet marks its casting time with its payment, and Undo and Redo move both", async () => {
  const t = await castTable();
  const heal = await t.cast(await t.from("swift"));
  await t.cast(await t.from("spark", { kind: "atWill" }));
  expect([await t.marks(), await t.left("slot:1")]).toEqual([["action: spark", "bonus: swift"], 3]);
  expect((await t.entry(heal))!.summary).toBe("Cast swift · 1 level 1 slot");
  expect((await t.entry(heal, t.sam))!.use).toEqual({ name: "swift", spell: true, costs: [{ kind: "slot", label: "level 1 slot", amount: 1 }], took: "bonus" });
  expect(await t.undo(heal)).toBe(true);
  expect([await t.marks(), await t.left("slot:1")]).toEqual([["action: spark"], 4]);
  expect(await t.undo(heal)).toBe(true);
  expect([await t.marks(), await t.left("slot:1")]).toEqual([["action: spark", "bonus: swift"], 3]);
  // The bonus action went elsewhere since, so the cast cannot come back.
  expect(await t.undo(heal)).toBe(true);
  await t.cast(await t.from("swift"));
  expect(await t.undo(heal)).toMatchObject({ ok: false });
});

test("two reactions in one round and a cast on somebody else's turn are all recorded under their names", async () => {
  const t = await castTable();
  // The captain is acting.
  await t.cast(await t.from("ward"));
  const second = await t.cast(await t.from("ward"));
  await t.cast(await t.from("mend"));
  expect(await t.marks()).toEqual(["action: mend", "reaction: ward", "reaction: ward"]);
  expect(await t.left("slot:1")).toBe(1);
  expect((await t.entry(second))!.use).not.toHaveProperty("took");
  // Lin's own turn starts with everything again, and nothing was cleared for it.
  await t.advance();
  await t.cast(await t.from("ward"));
  const { lastStart } = await t.member(LIN);
  expect(Object.keys((await t.stored()).spends!).filter(key => key.startsWith(`${LIN}:${lastStart}:`))).toEqual([`${LIN}:${lastStart}:reaction:1`]);
});

test("a cast that did not see the board, one that takes nothing and one from another copy pay nothing", async () => {
  const t = await castTable();
  const { version } = await t.stored();
  await t.cast(await t.from("swift"));
  const before = [await t.marks(), await t.left("slot:1")];
  expect(await t.send(await t.from("swift"), version)).toEqual({ success: false, error: "The board changed meanwhile. Nothing was spent. Look again before you cast this." });
  const { use } = await t.wand();
  expect(await t.send(await use("Trance", 1))).toEqual({ success: false, error: expect.stringMatching(/changes nothing on the board/) });
  expect(await t.send(await t.from("swift"), undefined, await t.join(t.sam))).toMatchObject({ success: false });
  expect([await t.marks(), await t.left("slot:1")]).toEqual(before);
});

test("a cast from an item marks the turn and takes its charges, and Undo gives both back", async () => {
  const t = await castTable();
  const { use, left } = await t.wand();
  const bolt = await t.cast(await use("Bolt", 2));
  expect([await t.marks(), await left()]).toEqual([["bonus: Bolt"], 1]);
  expect((await t.entry(bolt))!.summary).toBe("Cast Bolt · Charge × 2");
  expect(await t.undo(bolt)).toBe(true);
  expect([await t.marks(), await left()]).toEqual([[], 3]);
  expect(await t.undo(bolt)).toBe(true);
  expect([await t.marks(), await left()]).toEqual([["bonus: Bolt"], 1]);
  // One charge is not enough for another, and the refusal leaves the turn alone.
  expect(await t.send(await use("Bolt", 2))).toMatchObject({ success: false });
  expect(await t.marks()).toEqual(["bonus: Bolt"]);
});

test("a hidden caster's mark has no name", async () => {
  const t = await castTable();
  await t.gmSends({ type: "setHidden", values: { targetId: LIN, hidden: true } });
  expect(await t.send(await t.from("swift"), undefined, t.table)).toEqual({ success: true });
  expect(await t.marks()).toEqual(["bonus: undefined"]);
});
