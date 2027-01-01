import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { expect, test } from "vitest";
import type { PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { inThisTurn, quickenedWarning, spellTurn, spendSeen, spendChoice, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { CAPTAIN, LIN, useTable, type SpellName } from "../../fixtures/useTable.js";
import { slot } from "../../fixtures/reactionTable.js";
import { rebuild } from "../../support/markedHunt.js";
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
  const KINDS: Record<string, TurnKind> = { swift: "bonus", Bolt: "bonus", ward: "reaction", Parry: "reaction" };
  /** What the sender's board shows, for a cast that is sent later. */
  const look = async (command: Cast) => {
    const state = await t.stored();
    const kind = KINDS[command.kind === "cast" ? command.spellId : command.name] ?? "action";
    return { baseVersion: state.version, spends: spendChoice(state, await t.member(LIN), kind) };
  };
  const send = async (command: Cast, seen?: Awaited<ReturnType<typeof look>>, client: typeof t.player | typeof t.table = t.player) => {
    const { baseVersion, spends } = seen ?? await look(command);
    return await emitWithAck(client.socket, "encounter:request", encounterRequest([{ type: "useCast", values: { targetId: LIN, command, spends } }],
      { encounterId: t.encounterId, baseVersion })) as { success: boolean; error?: string };
  };
  const cast = async (command: Cast, seen?: Awaited<ReturnType<typeof look>>) => {
    expect(await send(command, seen)).toEqual({ success: true });
    return (await t.entries(t.gm))[0].operationId;
  };
  const marks = async () => Object.entries((await t.stored()).spends ?? {}).map(([key, { on }]) => `${key.split(":")[2]}: ${on}`).sort();
  /** Lin wears a wand of ours with three charges. Its spells: Bolt, a bonus action one, and Trance, which takes ten minutes. */
  const wand = async ({ quantity = 1, equipped = true } = {}) => {
    for (const [name, castingTime, castingUnit] of [["Bolt", "1 bonus action", "bonus action"], ["Trance", "10 minutes", "minute"], ["Parry", "1 reaction", "reaction"], ["Gleam", "1 action", "action"]]) {
      await asToken(t.http.post("/api/dnd5e/spells"), t.gm.token).send({ name, source: "IRONVALE", level: 1, school: "evocation", ritual: false, concentration: false,
        castingTime, castingUnit, range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "Instantaneous",
        description: "Text.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false } }).expect(201);
    }
    const charges = (amount: number) => ({ kind: "charges", amount });
    const answer = await asToken(t.http.post("/api/dnd5e/items"), t.gm.token).send({ name: "Wand", source: "IRONVALE", rarity: "rare", category: "wand", aliases: [], requiresAttunement: false,
      placement: { campaignIds: null, hidden: false }, details: { charges: 3, recharge: "dawn", effects: [
        { kind: "spell", name: "Bolt", source: "IRONVALE", level: 1, cost: charges(2) }, { kind: "spell", name: "Trance", source: "IRONVALE", level: 1, cost: charges(1) },
        { kind: "spell", name: "Parry", source: "IRONVALE", level: 1, cost: charges(1) }, { kind: "spell", name: "Gleam", source: "IRONVALE", level: 1, cost: { kind: "perRest", uses: 1, rest: "long" } }].map(effect => ({ ...effect, requires: "carried" })) } }).expect(201);
    await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory?campaignId=${t.campaign.id}`), t.mira.token)
      .send({ items: [{ itemId: (answer.body as { item: { id: number } }).item.id, name: "Secret wand", quantity, equipped }] }).expect(200);
    const left = async () => (await t.sheet()).inventory.items[0].copy?.charges?.current ?? 3;
    const use = async (name: string, amount: number, at = 0): Promise<Cast> => {
      const { revisions, inventory } = await t.sheet();
      return { kind: "castItem", rowId: inventory.items[at].rowId, name, level: 1, payment: { kind: "charges", amount }, expected: revisions };
    };
    /** Its one use a day. */
    const gleam = async (at = 0): Promise<Cast> => {
      const { rowId } = (await t.sheet()).inventory.items[at];
      const { id } = (await t.sheet()).calculated.pools.find(pool => pool.id.startsWith(`item:${rowId}:`))!;
      return { ...await use("Gleam", 1, at), payment: { kind: "perRest", poolId: id } } as Cast;
    };
    return { left, use, gleam };
  };
  return { ...t, form: t.cast, gmSends: t.send, from, look, send, cast, marks, wand };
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

test("a cast and a reaction that spend slots mark the turn being played under the 2024 rules, a cantrip and an older character do not", async () => {
  const t = await castTable();
  const plays = (book: string) => rebuild(t.lin, build => { build.classes[0].origin.book = book; });
  await plays("PHB");
  await t.cast(await t.from("swift"));
  await plays("XPHB");
  await t.cast(await t.from("spark", { kind: "atWill" }));
  expect(await t.marks()).toEqual(["action: spark", "bonus: swift"]);
  const second = await t.cast(await t.from("swift"));
  expect(await t.marks()).toEqual(["action: spark", "bonus: swift", "bonus: swift", "slot: swift"]);
  expect(await t.react(t.player, { key: "spell:cleric:ward", payment: slot })).toEqual({ success: true });
  const reaction = (await t.entries(t.gm))[0].operationId;
  expect((await t.marks()).filter(mark => mark.startsWith("slot"))).toEqual(["slot: swift", "slot: ward"]);
  for (const operation of [reaction, second]) expect(await t.undo(operation)).toBe(true);
  expect(await t.marks()).toEqual(["action: spark", "bonus: swift"]);
});

test("an effect that gave an action and ended meanwhile refuses the cast that counted on it, and the next look lets it through", async () => {
  const t = await castTable();
  await t.gmSends({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Rush", extraAction: true }, targets: [{ instanceId: LIN }] } });
  await t.cast(await t.from("spark", { kind: "atWill" }));
  const command = await t.from("stride", { kind: "slot", poolId: "slot:2" }), seen = await t.look(command);
  const [{ id: applicationId, revision }] = (await t.stored()).effects!.applications;
  await t.gmSends({ type: "effect", values: { type: "remove", applicationId, revision } });
  expect(await t.send(command, seen)).toMatchObject({ success: false, error: expect.stringMatching(/Nothing was spent/) });
  expect([await t.left("slot:2"), await t.marks()]).toEqual([3, ["action: spark"]]);
  expect(await t.send(command)).toEqual({ success: true });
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
  const seen = await t.look(await t.from("swift"));
  await t.cast(await t.from("swift"));
  const before = [await t.marks(), await t.left("slot:1")];
  expect(await t.send(await t.from("swift"), seen)).toEqual({ success: false, error: "Something else took the bonus action meanwhile, or what this turn has changed. Nothing was spent. Look again before you use this." });
  const { use } = await t.wand();
  expect(await t.send(await use("Trance", 1))).toEqual({ success: false, error: expect.stringMatching(/changes nothing on the board/) });
  expect(await t.send(await t.from("swift"), undefined, await t.join(t.sam))).toMatchObject({ success: false });
  expect([await t.marks(), await t.left("slot:1")]).toEqual(before);
});

test("a hit between the look and the press refuses no cast, a new turn does", async () => {
  const t = await castTable();
  const command = await t.from("swift");
  const seen = await t.look(command);
  await t.gmSends({ type: "damage", values: { targetId: LIN, amount: 3 } });
  await t.gmSends({ type: "damage", values: { targetId: CAPTAIN, amount: 3 } });
  expect(await t.send(command, seen)).toEqual({ success: true });
  const ward = await t.from("ward");
  const late = await t.look(ward);
  await t.advance();
  expect(await t.send(ward, late)).toMatchObject({ success: false });
  expect([await t.marks(), await t.left("slot:1")]).toEqual([["bonus: swift"], 3]);
});

test("whoever cannot react casts no reaction from the sheet or an item, and Undo of what blocked it stands behind one that was cast", async () => {
  const t = await castTable();
  const { use, left } = await t.wand();
  const stunned = (on: boolean) => t.gmSends({ type: "setConditions", values: { targetId: LIN, conditions: on ? [{ name: "Stunned", duration: null, startedOnRound: null }] : [] } });
  await stunned(true);
  const chosen = async (kind: TurnKind) => t.apply(t.form("ward", { spends: spendChoice(await t.stored(), await t.member(LIN), kind) }));
  for (const attempt of [async () => t.send(await t.from("ward")), async () => t.send(await use("Parry", 1)), () => chosen("action"), () => t.apply(t.form("ward"))]) {
    expect(await attempt()).toEqual({ success: false, error: "Stunned prevents reactions." });
  }
  expect([await t.marks(), await t.left("slot:1"), await left()]).toEqual([[], 4, 3]);
  await stunned(false);
  const cured = (await t.entries(t.gm))[0].operationId;
  await t.cast(await use("Parry", 1));
  expect(await t.undo(cured, true)).toMatchObject({ ok: false });
});

test.each([true, false])("the copy that a stack of wands gave stays apart through Undo and Redo, equipped: %s", async equipped => {
  const t = await castTable();
  const { use, gleam } = await t.wand({ quantity: 2, equipped });
  const items = async () => (await t.sheet()).inventory.items.map(({ quantity, equipped: worn, copy }) => [quantity, !!worn, copy?.charges?.current ?? 3]);
  const bolt = await t.cast(await use("Bolt", 2));
  const spent = await items();
  expect(spent).toEqual([[1, false, 3], [1, equipped, 1]]);
  expect(await t.undo(bolt)).toBe(true);
  expect([await items(), await t.marks()]).toEqual([[[1, false, 3], [1, equipped, 3]], []]);
  expect(await t.undo(bolt)).toBe(true);
  expect(await items()).toEqual(spent);
  // The same copy pays its daily use. Undo of the older cast leaves that spent.
  const used = await gleam(1);
  const day = await t.cast(used);
  expect(await t.undo(bolt)).toBe(true);
  expect(await t.send(await gleam(1))).toMatchObject({ success: false });
  expect(await t.undo(day)).toBe(true);
  expect([await items(), await t.marks()]).toEqual([[[1, false, 3], [1, equipped, 3]], []]);
});

test("nobody else reads which item paid", async () => {
  const t = await castTable();
  const { gleam } = await t.wand();
  const cast = await t.cast(await gleam());
  const { use, summary } = (await t.entry(cast, t.sam))!;
  expect([use, summary]).toEqual([{ name: "Gleam", spell: true, costs: [{ kind: "pool", label: "Item use", amount: 1 }], took: "action" }, "Cast Gleam · Item use × 1"]);
  expect(await t.historyText(t.sam)).not.toMatch(/wand/i);
});

test("a cast that needs concentration keeps an earlier one from coming back under it", async () => {
  const t = await castTable();
  await t.accept(t.form("courage", { rows: [t.row(LIN)], effect: { kind: "own" } }));
  await t.gmSends({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  const ended = (await t.entries(t.gm))[0].operationId;
  const grip = await t.cast(await t.from("grip", { kind: "slot", poolId: "slot:2" }));
  expect(await t.undo(ended, true)).toMatchObject({ ok: false });
  expect(await t.undo(grip)).toBe(true);
  expect(await t.undo(ended, true)).toBe(true);
  expect(await t.undo(grip)).toMatchObject({ ok: false });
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

test.each(["form", "sheet"])("one Undo and Redo cover the slot, two cast options and every mark from the %s", async path => {
  const t = await castTable();
  await rebuild(t.lin, build => { build.classes[0].origin.book = "XPHB"; });
  const request = t.form("mend"), feature = t.use("quick").intent.source;
  if (feature.kind !== "feature" || request.intent.source.kind !== "spell") throw new Error("Missing feature or spell");
  const { featureId, option } = feature;
  const options = ["quick", "subtle"].map(use => ({ featureId, option, use }));
  const state = await t.stored(), member = await t.member(LIN), spends = spendChoice(state, member, "bonus");
  let operation: string;
  if (path === "form") {
    request.intent.source.with = options;
    request.intent.spends = spends;
    request.intent.limit = spendSeen(state, inThisTurn(rosterState(state), member), "Quickened Spell");
    operation = await t.accept(request);
  } else {
    const command = await t.from("mend");
    if (command.kind !== "cast") throw new Error("Missing cast");
    operation = await t.cast({ ...command, options }, { baseVersion: state.version, spends });
  }
  const stands = async () => [await t.left("slot:1"), await t.left("breath"), await t.marks()];
  const paid = [3, 1, ["Quickened Spell: undefined", "bonus: mend", "slot: mend"]];
  expect(await stands()).toEqual(paid);
  const after = spellTurn(await t.stored(), inThisTurn(rosterState(state), member));
  expect(quickenedWarning(after, 1, false)).toContain("Quickened Spell");
  expect(quickenedWarning(after, 0, false)).toBeUndefined();
  expect((await t.entry(operation, t.gm))?.summary).toContain("Subtle Spell");
  expect(await t.undo(operation)).toBe(true);
  expect(await stands()).toEqual([4, 4, []]);
  expect(await t.undo(operation)).toBe(true);
  expect(await stands()).toEqual(paid);
});

test.each(["mend", "spark"] as const)("a long cast of %s with a tick can be undone without marking an action", async name => {
  const t = await castTable();
  await t.editSpell(name, { castingTime: "10 minutes", castingUnit: "minute" });
  const feature = t.use("subtle").intent.source, command = await t.from(name, name === "spark" ? { kind: "atWill" } : undefined);
  if (feature.kind !== "feature" || command.kind !== "cast") throw new Error("Missing feature or spell");
  const { featureId, use, option } = feature;
  const operation = await t.cast({ ...command, options: [{ featureId, use, option }] });
  const left = async () => [await t.left("slot:1"), await t.left("breath")];
  expect(await left()).toEqual([name === "spark" ? 4 : 3, 3]);
  const state = await t.stored();
  expect(spellTurn(state, inThisTurn(rosterState(state), await t.member(LIN))).levelled).toBe(name === "mend");
  expect(await t.marks()).toEqual(["met: undefined"]);
  expect(await t.undo(operation)).toBe(true);
  expect(await left()).toEqual([4, 4]);
  expect(await t.marks()).toEqual([]);
});
