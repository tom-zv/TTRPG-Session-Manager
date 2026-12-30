import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { ok, olderTable, type OlderTable } from "../../support/olderTable.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";

vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const help = { type: "order", order: "help", cost: "bonus" } as const;
const reaction = { type: "reaction" } as const;
const breath = { type: "breath", damage: "cold", stamp: undefined } as const;
const HELD = { phb: "Ranger", tce: "Hunter", drake: "Hunter" } as const;
const pet = async (t: OlderTable) => (await t.costs()).pet;

describe.skipIf(!existsSync(pinnedData)).each(["phb", "tce", "drake"] as const)("an older companion (%s) on a shared board", kind => {
  const parent = HELD[kind];

  test("only the copy with the sheet and its present controller command it, and observers learn nothing", async () => {
    const t = await olderTable(kind, { parent, second: true });
    const other = await createPlayer();
    await campaignService.addMember(t.app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    const command = await t.event(help);
    await t.refused(() => t.send([{ ...command, values: { ...command.values, targetId: 1 } }]));
    const opening = (await t.stored()).version;
    expect(await t.send([command])).toEqual(ok);
    await viewer.waitForVersion(opening + 1);
    expect(seen.map(row => row.appliedEvents)).toEqual([[]]);
    expect(JSON.stringify([seen, viewer.state])).not.toMatch(/bondedBeast|primalBeast|drakeTurn|useBeast|stamp|essence|Wolf/i);
    const anchor = await t.last();
    const observed = () => asToken(t.app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), other.token).query({ mine: 0, undone: "show" }).expect(200);
    expect((await observed()).text).not.toContain(anchor);
    // The same request again is refused, and a wound taken since stays through both corrections.
    await t.refused(() => t.send([command]));
    await t.wound(4);
    const { hp } = (await t.body())!;
    for (const ordered of [false, true]) {
      await t.reverse(anchor);
      expect((await pet(t)).order).toBe(ordered ? "help" : undefined);
      expect(await t.body()).toMatchObject({ hp, stamp: t.stamp });
    }
    expect((await observed()).text).not.toContain(anchor);
    const next = await t.event(reaction);
    const undo = (await t.history()).find(row => row.operationId === anchor)!.correction;
    if (!undo?.ok) throw new Error(JSON.stringify(undo));
    await asToken(t.app.http.put(`/api/dnd5e/entities/${t.app.id}/controllers`), t.app.gm.token).send({ userIds: [other.user.id] }).expect(200);
    expect(await t.send([next])).toMatchObject({ success: false });
    expect(await t.send([{ type: "history", values: undo.preview }])).toMatchObject({ success: false });
    expect(await t.send([next], undefined, true)).toEqual(ok);
  }, 60_000);

  test("an extra turn and a grouped turn each give one more order, and its Reaction follows the companion's own clock", async () => {
    const t = await olderTable(kind, { parent });
    const roster = async (command: object) =>
      t.board({ type: "roster", values: { expectedVersion: (await t.stored()).version, command } } as DnD5eEncounterEvent);
    await roster({ type: "addTurn", instanceId: 0, initiative: null });
    await t.does(help, reaction);
    await t.denied(help, reaction);
    await t.advance();
    await t.denied(help);
    if (kind === "drake") await t.does({ type: "act", order: "help" }, reaction);
    else await t.denied({ type: "act", order: "help" }, reaction);
    await t.advance();
    await t.advance();
    expect((await t.stored()).currentRound).toBe(1);
    await t.does(help);
    // A drake's Reaction returns on its own turn, after this one.
    if (kind === "drake") await t.denied(reaction);
    else await t.does(reaction);
    for (let turn = 0; turn < 3; turn++) await t.advance();
    await roster({ type: "removeTurn", instanceId: 0 });
    await roster({ type: "group", memberIds: [0, t.goblin], name: "Hunters", rollerId: 0 });
    await t.advance();
    await t.does(help);
    await t.denied(help);
  }, 60_000);

  test("at level 15 two casts keep their own payments and offers through corrections", async () => {
    const t = await olderTable(kind, { parent, level: 15 });
    const shares = kind !== "drake";
    const offer = async () => (await pet(t)).spell;
    const share = (at: number) => ({ type: "share", castAt: at, selfWithin30: true });
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
    const anchor = await t.heal("word");
    expect((await offer())?.name).toBe(shares ? "Healing Word" : undefined);
    await t.spell("cure", 2);
    const second = await offer();
    expect(second?.name).toBe(shares ? "Cure Wounds" : undefined);
    if (!shares) await t.denied(share(1));
    // The earlier cast goes and returns alone. The later one keeps its slot and what it offers.
    for (const cast of [false, true]) {
      await t.reverse(anchor);
      expect(await offer()).toEqual(second);
      expect((await t.costs()).spent).toMatchObject({ "slot:2": 1, ...(cast && { "slot:1": 1 }) });
      expect((await pet(t)).bonus).toBe(cast ? true : undefined);
    }
  }, 60_000);

  test("at level 15 a refunded cast has nothing to share, and its offer stays over once the turn ended", async () => {
    const t = await olderTable(kind, { parent, level: 15 });
    if (kind === "drake") return t.denied({ type: "share", castAt: 1, selfWithin30: true });
    await t.board({ type: "setCurrentHp", values: { targetId: 0, hp: 5 } });
    const anchor = await t.heal("word");
    const { at } = (await pet(t)).spell!;
    const share = { type: "share", castAt: at, selfWithin30: true } as const;
    await t.advance();
    const passed = await t.last();
    expect(await pet(t)).not.toHaveProperty("spell");
    await t.group(anchor, "rewind");
    expect(await pet(t)).toEqual({});
    await t.denied(share);
    t.reload();
    await t.group(anchor, "redo");
    expect(await pet(t)).not.toHaveProperty("spell");
    await t.denied(share);
    await t.reverse(passed, true);
    await t.does(share);
    // What was shared needs its cast.
    expect((await t.history()).find(row => row.operationId === anchor)!.correction).toMatchObject({ ok: false });
  }, 60_000);

  test("a character saved without any of these clocks keeps what it had, and owes nothing for it", async () => {
    const before = kind === "drake" ? [breath] : [{ type: "damage", amount: 4 }];
    const t = await olderTable(kind, { parent, level: 11, before });
    const { play } = await t.app.read();
    const held = await t.body();
    const paid = play.spent;
    expect(Object.values(paid).filter(Boolean)).toHaveLength(kind === "drake" ? 2 : 0);
    expect(await pet(t)).toEqual({});
    expect((await t.history()).filter(row => row.correction)).toEqual([]);
    t.reload();
    // Nothing was ordered on the board, so the turn that ends leaves only Dodge.
    await t.advance();
    if (kind === "drake") await t.denied({ type: "act", order: "help" });
    await t.advance();
    await t.advance();
    await t.does(help);
    await t.reverse(await t.last());
    expect(await t.body()).toMatchObject(held!);
    expect((await t.app.read()).play.spent).toEqual(paid);
  }, 60_000);

  test.each(["endCombat", "resetEncounter"] as const)("%s clears the turn and keeps the body", async ending => {
    const t = await olderTable(kind, { parent });
    await t.does(help, reaction);
    await t.wound(2);
    const { hp } = (await t.body())!;
    const late = await t.event(help);
    await t.finish(ending);
    expect(await t.body()).toMatchObject({ hp, stamp: t.stamp });
    expect(await pet(t)).toEqual({});
    expect(await t.send([late])).toMatchObject({ success: false });
  }, 60_000);
});
