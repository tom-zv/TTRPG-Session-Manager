import { expect, test, vi } from "vitest";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent, creatureIntent, crawler, TENTACLES } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { bindPcUse } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { savePreset } from "src/api/compendium/effects/effectModel.js";
import { buildPack } from "src/imports/5etools/encounterEffects/spells.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { readPcSheetRow, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage, turnRequest } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { pinned, blaster, table, magicTable, pinnedCast, marks, noDefense, preparedCaster, preparedWizard } from "./useActionFixtures.js";

// Saving throws: area damage, conditions and the GM's marks.

test("a Fireball that catches its own caster is one credited action, and Undo and Redo move all of it", async () => {
  const t = await table(await blaster());
  const row = await readPcSheetRow(dnd5ePool, t.lin), { build, play } = await t.sheet();
  const call = { at: 1, kind: "beast", choice: 0, rank: 2, attack: 5, dc: 13, modifier: 3, proficiency: 3 } as const;
  const revision = row.playRevision + 1;
  await storePcPlay(dnd5ePool, t.lin, { ...play, druid: { classId: build.classes[0].id, known: [], call } }, { play: revision, carry: row.carryRevision });
  const checks = async () => (await readPcSheetRow(dnd5ePool, t.lin)).play?.druid?.call?.concentrationSaves;
  const standing = async () => [await t.hp(CAPTAIN), await t.hp(LIN), await t.hp(ORIN), await t.third(), await checks()];
  const before = await standing();
  expect(before).toEqual([30, 20, 20, 2, undefined]);
  const version = (await t.stored()).version;

  const use = await t.blast(25, [[LIN, "pass"], [CAPTAIN, "fail"], [ORIN, "fail"]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  // The paid sheet still meets the hit on its own character: the concentration save is asked for.
  const after = [5, 8, 0, 1, [10]];
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  const { operationId } = t.table.operations.at(-1)!;
  const entry = await t.entry(operationId, t.gm);
  expect(entry.summary).toContain("Fireball · level 3 slot");
  expect(entry.results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount]))
    .toEqual([[LIN, LIN, 12], [CAPTAIN, LIN, 25], [ORIN, LIN, 25]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true, recovered: true });

  await t.reverse(operationId, true);
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
});

test.each([
  ["bolt", 7], ["hands", 14],
] as const)("%s checks each defense and applies lightning resistance only to lightning", async (key, hpLost) => {
  const t = await table(await blaster([key]), LIN, { resist: ["lightning"] });
  const use = await t.blast(29, [[CAPTAIN, "pass"], [ORIN, "fail"]]);
  const [captain, orin] = use.saveDefenses!;
  captain.defenses.push({ kind: "resistance", damageType: "lightning" });
  expect(await t.apply({ ...use, saveDefenses: undefined }, t.table)).toMatchObject({ success: false });
  expect(await t.apply({ ...use, saveDefenses: [orin, captain] }, t.table)).toMatchObject({ success: false });
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 2]);
  expect(await t.apply({ ...use, saveDefenses: [captain, orin] }, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.third()]).toEqual([30 - hpLost, 0, 1]);
});

test("everyone saving still spends the slot, and a slot marked earlier stays as it was", async () => {
  const t = await table(await blaster());
  expect(await t.apply(await t.blast(17, [[CAPTAIN, "pass"], [ORIN, "pass"]]), t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.third()]).toEqual([22, 12, 1]);
  await t.command({ kind: "spendPool", poolId: "slot:3", amount: 1 } as Parameters<typeof t.command>[0]);
  expect(await t.apply(await t.blast(10, [[CAPTAIN, "fail"]]), t.table)).toMatchObject({ success: false });
  expect(await t.apply(await t.blast(10, [[CAPTAIN, "fail"]], { marked: true }), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([12, 0]);
  await t.reverse(operationId, true);
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([22, 0]);
});

test("an immune target takes nothing, and the spent slot still comes back with Undo", async () => {
  const t = await table(await blaster(), LIN, { immune: ["fire"] });
  const use = await t.blast(30, [[CAPTAIN, "fail"]]);
  // The GM was shown a creature without defenses.
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  use.saveDefenses = [{ status: "known", targetId: CAPTAIN, defenses: [{ kind: "immunity", damageType: "fire" }] }];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 1]);
  await t.reverse(operationId, true);
  expect([await t.hp(CAPTAIN), await t.third()]).toEqual([30, 2]);
  await t.reverse(operationId, true);
  expect(await t.third()).toBe(1);
});

test("a player, another DC, a missing answer, a wrong total and an Evasion leave the board and the slot alone", async () => {
  const t = await table(await blaster(), LIN, { trait: [{ name: "Evasion", entries: [
    "If the captain is subjected to an effect that allows it to make a Dexterity saving throw to take only half damage, the captain instead takes no damage if it succeeds on the save and only half damage if it fails.",
  ] }] });
  const before = await t.stored(), sheet = await t.rawPlay();
  const good = await t.blast(20, [[ORIN, "fail"], [LIN, "pass"]]);
  const [first] = good.saveDefenses!;
  const refused = async (use: UseActionRequest, client = t.table) => expect(await t.apply(use, client)).toMatchObject({ success: false });
  await refused(good, t.player);
  await refused({ ...good, proposalRevision: 1 }, t.player);
  await refused({ ...good, saveDc: 12 });
  await refused({ ...good, saveDefenses: [first] });
  await refused({ ...good, saveDefenses: [...good.saveDefenses!].reverse() });
  await refused(await t.blast(49, [[ORIN, "fail"]]));
  await refused({ ...good, intent: { ...good.intent, rolls: { kind: "save", damage: 20, marks: [{ instanceId: ORIN, mark: "fail" }] } } });
  await refused({ ...good, intent: { ...good.intent, actor: t.copy(COPY) } });
  await refused(await t.blast(20, [[CAPTAIN, "pass"]]));
  expect(await t.stored()).toEqual(before);
  expect(await t.rawPlay()).toEqual(sheet);
  expect(await t.apply(good, t.table)).toEqual({ success: true });
});

test("only the failed Humanoid is held beside a Beast that passes, and its successful repeat save ends the effect", async () => {
  const t = await magicTable({ type: "beast" });
  const use = await t.hold([[CAPTAIN, "pass"], [ORIN, "fail"]]);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.apps())[0].recipients.map(r => r.instanceId)).toEqual([ORIN]);
  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat" }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect(await t.apps()).toEqual([]);
  expect(await t.third()).toBe(1);
});

test.each(["hold", "bless", "ray"] as const)("what let the caster cast %s stays while the cast stands", async key => {
  const t = await magicTable();
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 0 } });
  await t.send({ type: "heal", values: { targetId: LIN, amount: 1 } });
  const last = () => t.table.operations.at(-1)!.operationId;
  const heal = last();
  const use = key === "hold" ? t.hold([[CAPTAIN, "fail"]]) : key === "bless" ? t.bless() : t.ray();
  expect(await t.apply(await use, t.table)).toEqual({ success: true });
  const cast = last();
  await expect(t.reverse(heal, true)).rejects.toThrow(/dependency/);
  await t.reverse(cast, true);
  await t.reverse(heal, true);
  expect(await t.hp(LIN)).toBe(0);
  // Without the healing nobody could have cast it.
  await expect(t.reverse(cast, true)).rejects.toThrow(/dependency/);
});

test("the end of a stun that let the caster cast stays, also with implied conditions off", async () => {
  const t = await magicTable();
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { impliedConditions: false } } } });
  const last = () => t.table.operations.at(-1)!.operationId;
  const give = (name: "stunned" | "paralyzed") => t.send({ type: "effect", values: { type: "apply", source: "manual",
    targets: [{ instanceId: LIN }], preset: { name, conditions: [{ name }] } } });
  const names = async () => (await t.apps()).map(app => app.snapshot.name);
  await give("stunned");
  const stun = last();
  await give("paralyzed");
  const hold = last();
  // Two such effects do not depend on each other.
  await t.reverse(stun, true);
  expect(await names()).toEqual(["paralyzed"]);
  await t.reverse(stun, true);
  expect((await names()).sort()).toEqual(["paralyzed", "stunned"]);
  await t.reverse(hold, true);
  const [{ id, revision }] = await t.apps();
  await t.send({ type: "effect", values: { type: "remove", applicationId: id, revision } });
  const operationId = last();
  expect(await t.apply(await t.ray(), t.table)).toEqual({ success: true });
  await expect(t.reverse(operationId, true)).rejects.toThrow(/dependency/);
});

test("a cast that drops its own caster is undone and redone, also once the turn has passed", async () => {
  const t = await table(await blaster());
  expect(await t.apply(await t.blast(24, [[LIN, "fail"]]), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(LIN), await t.third()]).toEqual([0, 1]);
  await t.reverse(operationId, true);
  expect([await t.hp(LIN), await t.third()]).toEqual([20, 2]);
  await t.advance();
  await t.reverse(operationId, true);
  expect([await t.hp(LIN), await t.third()]).toEqual([0, 1]);
});

test("the GM cannot apply a failed save to a known Beast", async () => {
  const t = await magicTable({ type: "beast" });
  expect(await t.apply(await t.hold([[CAPTAIN, "fail"]]), t.table)).toMatchObject({ success: false });
  expect(await t.third()).toBe(2);
  expect(await t.apps()).toEqual([]);
});

test("Paralyzing Tentacles checks Constitution and binds the paralysis to the poison", async () => {
  const t = await table(undefined, CAPTAIN, { name: "Carrion Crawler", action: [{ name: "Paralyzing Tentacles", entries: [TENTACLES] }] });
  const request = t.draft(creatureIntent(crawler(TENTACLES, { templateId: t.captain }), {
    kind: "save", marks: [{ instanceId: LIN, mark: "fail" }],
  }, []), LIN, CAPTAIN);
  expect(await t.apply({ ...request, saveDc: 12 }, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{
    source: CAPTAIN, recipients: [{ instanceId: LIN }], snapshot: {
      conditions: [{ name: "poisoned" }, { name: "paralyzed" }], saves: [{ ability: "con" }],
    },
  }]);
});

test("a worn immunity to Poisoned blocks both parts of Tentacles, preserving concentration", async () => {
  const t = await table(undefined, CAPTAIN, { name: "Carrion Crawler", action: [{ name: "Paralyzing Tentacles", entries: [TENTACLES] }] });
  const name = "Ward against poison";
  const { item } = (await asToken(t.http.post("/api/dnd5e/items"), t.gm.token)
    .send({ name, source: "HB", category: "wondrous item", rarity: "uncommon", requiresAttunement: false,
      aliases: [], details: { effects: [{ kind: "defense", mode: "conditionImmune", value: "poisoned" }] },
      placement: { campaignIds: null, hidden: false } }).expect(201)).body as { item: { id: number } };
  await asToken(t.http.put(`/api/dnd5e/entities/${t.lin}/inventory?campaignId=${t.campaign.id}`), t.mira.token)
    .send({ items: [{ name, quantity: 1, itemId: item.id, equipped: true }] }).expect(200);
  expect((await t.sheet()).calculated.defenses.conditionImmune.map(row => row.value)).toContain("poisoned");
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const request = t.draft(creatureIntent(crawler(TENTACLES, { templateId: t.captain }), {
    kind: "save", marks: [{ instanceId: LIN, mark: "fail" }],
  }, []), LIN, CAPTAIN);
  expect(await t.apply({ ...request, saveDc: 12 }, t.table)).toEqual({ success: true });
  expect((await t.stored()).effects?.applications).toMatchObject([{ source: LIN, snapshot: { name: "Ward" } }]);
});

test.skipIf(!pinned)("Bane holds only those who failed, adds no condition, and Undo and Redo move it with its slot", async () => {
  const t = await pinnedCast("Bane", 5);
  const use = await t.cast(1, [CAPTAIN, ORIN, LIN], marks([CAPTAIN, "fail"], [ORIN, "pass"], [LIN, "fail"]));
  const before = await t.stored();
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply({ ...use, saveDc: use.saveDc! + 1 }, t.table)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect(await t.left(1)).toBe(4);

  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject([{ source: LIN, snapshot: { name: "Bane", concentration: true },
    recipients: [{ instanceId: CAPTAIN }, { instanceId: LIN }] }]);
  expect(applied[0].snapshot.conditions ?? []).toEqual([]);
  expect((await t.stored()).entityStates.map(row => row.conditions)).toEqual(before.entityStates.map(row => row.conditions));
  expect(await t.left(1)).toBe(3);

  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(1)]).toEqual([[], 4]);
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(1)]).toEqual([applied, 3]);
});

test.skipIf(!pinned).each([
  ["paralyzes a Beast that fails", [], true],
  ["leaves a Beast immune to Paralyzed free", ["paralyzed"], false],
] as const)("a level 5 Hold Monster %s, ending the earlier concentration either way", async (_, conditionImmune, held) => {
  const t = await pinnedCast("Hold Monster", 9, { type: "beast", conditionImmune });
  const ward = await t.ward();
  const use = await t.cast(5, [CAPTAIN], marks([CAPTAIN, "fail"]));
  use.intent.replaces = ward.held;
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use, t.table)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect([await t.apps(), await t.left(5)]).toEqual([ward.apps, 1]);

  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await t.apps();
  expect(applied).toMatchObject(held ? [{ source: LIN, recipients: [{ instanceId: CAPTAIN }],
    snapshot: { name: "Hold Monster", concentration: true, conditions: [{ name: "paralyzed" }] } }] : []);
  expect(await t.left(5)).toBe(0);

  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(5)]).toEqual([ward.apps, 1]);
  await t.reverse(operationId, true);
  expect([await t.apps(), await t.left(5)]).toEqual([applied, 0]);
});

test.skipIf(!pinned)("Color Spray blinds only failed saves, without requiring damage defenses", async () => {
  const t = await pinnedCast("Color Spray", 5);
  const use = await t.cast(1, [CAPTAIN, ORIN], marks([CAPTAIN, "fail"], [ORIN, "pass"]));
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Color Spray", conditions: [{ name: "blinded" }] }, recipients: [{ instanceId: CAPTAIN }] }]);
});

test.skipIf(!pinned).each([["Inflict Wounds", 20], ["Thunderwave", 16]] as const)(
  "%s checks the rolled total and applies half on a Constitution save", async (name, max) => {
    const t = await pinnedCast(name, 5, { trait: [{ name: "Evasion", entries: ["Only applies to Dexterity saves."] }] });
    const attempt = async (damage: number) => {
      const use = await t.cast(1, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
      return t.apply({ ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known", defenses: [] }] }, t.table);
    };
    expect(await attempt(max + 1)).toMatchObject({ success: false });
    expect(await attempt(max)).toEqual({ success: true });
    expect([await t.hp(CAPTAIN), await t.left(1)]).toEqual([30 - max / 2, 3]);
  });

test.skipIf(!pinned)("a slotless Acid Splash proposal records the first save and damages only the other target, even with Evasion", async () => {
  const t = await pinnedCast("Acid Splash", 5, { trait: [{ name: "Evasion", entries: ["Only for a save that halves damage."] }] });
  const targets = [ORIN, CAPTAIN];
  const use = await t.cast(0, targets, { kind: "save", damage: 7, marks: [] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const hp = async () => Promise.all(targets.map(t.hp));
  const before = await hp();
  const slots = await t.left(1);
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  expect(await hp()).toEqual(before);
  const approved = { ...use, proposalRevision: 1, saveDefenses: targets.map(targetId => ({ targetId, status: "known" as const, defenses: [] })) };
  intent.rolls = { kind: "save", damage: 7, marks: [{ instanceId: ORIN, mark: "pass" }, { instanceId: CAPTAIN, mark: "fail" }] };
  expect(await t.apply(approved, t.table)).toEqual({ success: true });
  const operationId = t.table.operations.at(-1)!.operationId;
  expect(await hp()).toEqual([before[0], before[1] - 7]);
  expect(await t.left(1)).toBe(slots);
  await t.reverse(operationId, true);
  expect(await hp()).toEqual(before);
  expect(await t.left(1)).toBe(slots);
});

test.skipIf(!pinned)("a successful save against Sacred Flame is recorded without a hit or slot", async () => {
  const t = await pinnedCast("Sacred Flame", 5);
  const use = await t.cast(0, [CAPTAIN], { kind: "save", marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
  const before = await t.hp(CAPTAIN);
  const request = { ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known" as const, defenses: [] }] };
  expect(await t.apply(request, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before);
  expect(await t.left(1)).toBe(4);
  expect(await t.receipt(use, t.gm)).toMatchObject({ saved: true, isEffective: true });
});

test.skipIf(!pinned).each([["Conjure Barrage", 4, 48], ["Conjure Volley", 6, 64]] as const)(
  "%s checks upcast damage and halves an odd total without spending an already marked last slot", async (name, slot, max) => {
    const t = await pinnedCast(name, 11);
    const sheet = await t.sheet();
    const [spell] = sheet.calculated.spells;
    const viewer = { campaignId: null, isGm: false };
    const found = await fetchSpellById(dnd5ePool, spell.spellId!, viewer);
    if (!found) throw new Error("Missing player spell");
    const evidence = { from: "record", spell: spellDbToDomain(found.spell, found.tags, viewer) } as const;
    const source = { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } as const;
    const poolId = `slot:${slot}` as const;
    const payment = { kind: "slot", poolId, marked: false } as const;
    expect(bindPcUse(sheet, source, payment, evidence)).toMatchObject({ ok: true, use: {
      coverage: { status: "assisted", byHand: [expect.stringMatching(/^Brandish .*weapon.*1 CP.*focus/)] },
      resolution: { kind: "save", ability: "dex", damage: { damageType: "force", roll: { max } } },
    } });
    expect(bindPcUse(sheet, source, { ...payment, poolId: "slot:2", marked: true }, evidence)).toMatchObject({ ok: false });
    const spend = { kind: "spendPool", poolId, amount: await t.left(slot) } as const;
    await t.command(spend);
    const attempt = async (damage: number) => {
      const use = await t.cast(slot, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
      if (use.intent.payment.kind !== "slot") throw new Error("Expected a slot");
      use.intent.payment.marked = true;
      return t.apply({ ...use, saveDefenses: [{ targetId: CAPTAIN, status: "known", defenses: [] }] }, t.table);
    };
    expect(await attempt(max + 1)).toMatchObject({ success: false });
    expect(await attempt(45)).toEqual({ success: true });
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([8, 0]);
    const id = t.table.operations.at(-1)!.operationId;
    await t.reverse(id, true);
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([30, 0]);
    await t.reverse(id, true);
    expect([await t.hp(CAPTAIN), await t.left(slot)]).toEqual([8, 0]);
  });

test.skipIf(!pinned).each(["Thunderclap", "Word of Radiance"])("%s includes a chosen origin and applies the shared total only on a failure", async name => {
  const t = await pinnedCast(name, 5);
  const targets = [LIN, ORIN, CAPTAIN];
  const use = await t.cast(0, targets, { kind: "save", damage: 12, marks: targets.map(instanceId =>
    ({ instanceId, mark: instanceId === ORIN ? "pass" : "fail" })) });
  use.saveDefenses = targets.map(noDefense);
  const before = await Promise.all(targets.map(t.hp));
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await Promise.all(targets.map(t.hp))).toEqual([before[0] - 12, before[1], before[2] - 12]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await Promise.all(targets.map(t.hp))).toEqual(before);
});

test.skipIf(!pinned)("Toll the Dead keeps the GM’s target and damage private and checks the die again even for overlapping totals", async () => {
  const t = await pinnedCast("Toll the Dead", 5);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = await t.cast(0, [ORIN], { kind: "save", marks: [] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const send = { kind: "send", useId, revision: 0, controllerRevision, intent };
  const rolls: UseActionRequest["intent"]["rolls"] = {
    kind: "save", marks: [{ instanceId: CAPTAIN, mark: "fail" }], damage: 7, wounded: false,
  };
  await asToken(t.http.post(url), t.mira.token).send({ ...send, intent: { ...intent, rolls: { ...rolls, marks: [] } } }).expect(409);
  await asToken(t.http.post(url), t.mira.token).send(send).expect(200);
  const review = { targets: [t.copy(CAPTAIN)], rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check sight.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent }] });
  expect(returned.text).not.toMatch(/"review"|"wounded"|"damage"/);
  await asToken(t.http.post(url), t.mira.token).send({ ...send, revision: 2 }).expect(200);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review }] });
  const approve = { ...use, intent: { ...intent, ...review }, proposalRevision: 3, saveDefenses: [noDefense(CAPTAIN)] };
  const wounded = { ...approve, intent: { ...approve.intent, rolls: { ...review.rolls, wounded: true, damage: 24 } } };
  expect(await t.apply(wounded, t.table)).toMatchObject({ success: false });
  await t.send(damage(CAPTAIN, 1));
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 4, correction: true } });
  expect(await t.apply(approve, t.table)).toMatchObject({ success: false });
  expect(await t.hp(CAPTAIN)).toBe(29);
  expect(await t.apply(wounded, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(9);
  const id = t.table.operations.at(-1)!.operationId;
  expect(await t.historyText(t.mira)).not.toContain(id);
  await t.reverse(id, true);
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 29, tempHp: 4 });
});

test.skipIf(!pinned)("Vicious Mockery applies on a failed save, lasts through the target’s next turn and reverses with damage", async () => {
  const t = await pinnedCast("Vicious Mockery", 5);
  const saved = await t.cast(0, [ORIN], marks([ORIN, "pass"]));
  saved.saveDefenses = [noDefense(ORIN)];
  expect(await t.apply(saved, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  const before = await t.hp(ORIN);
  const failed = await t.cast(0, [ORIN], { kind: "save", damage: 3, marks: [{ instanceId: ORIN, mark: "fail" }] });
  failed.saveDefenses = [noDefense(ORIN)];
  expect(await t.apply(failed, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  expect(await t.hp(ORIN)).toBe(before - 3);
  await t.reverse(id, true);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.apps()).toEqual([]);
  await t.reverse(id, true);
  await t.advance();
  expect(await t.apps()).toMatchObject([{ snapshot: { name: "Vicious Mockery" }, recipients: [{ instanceId: ORIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Arms of Hadar applies only to failures, even through immunity, and ends per recipient after Redo", async () => {
  const t = await pinnedCast("Arms of Hadar", 5, { immune: ["necrotic"] });
  const before = await Promise.all([t.hp(ORIN), t.hp(LIN), t.left(2)]);
  const use = await t.cast(2, [ORIN, LIN, CAPTAIN], { kind: "save", damage: 7, marks: [
    { instanceId: ORIN, mark: "fail" }, { instanceId: LIN, mark: "pass" }, { instanceId: CAPTAIN, mark: "fail" },
  ] });
  use.saveDefenses = [noDefense(ORIN), noDefense(LIN),
    { targetId: CAPTAIN, status: "known", defenses: [{ kind: "immunity", damageType: "necrotic" }] }];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  const affected = async () => (await t.apps()).flatMap(app => app.recipients.map(row => row.instanceId));
  expect(await affected()).toEqual([ORIN, CAPTAIN]);
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect(await t.hp(ORIN)).toBe(before[0] - 7);
  expect(await t.hp(LIN)).toBe(before[1] - 3);
  expect(await t.left(2)).toBe(before[2] - 1);
  await t.reverse(id, true);
  expect(await affected()).toEqual([]);
  expect(await Promise.all([t.hp(ORIN), t.hp(LIN), t.left(2)])).toEqual(before);
  await t.reverse(id, true);
  expect(await t.apps()).toMatchObject([{ cast: { name: "armsOfHadar" } }]);
  await t.advance();
  expect(await affected()).toEqual([CAPTAIN]);
  await t.advance();
  await t.advance();
  expect(await affected()).toEqual([]);
});

test.skipIf(!pinned)("Shatter checks the upcast d8 total and halves it before Thunder resistance", async () => {
  const t = await pinnedCast("Shatter", 5, { type: "construct", resist: ["thunder"] });
  const cast = async (damage: number) => {
    const use = await t.cast(3, [CAPTAIN], { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }] });
    use.saveDefenses = [{ targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType: "thunder" }] }];
    return t.apply(use, t.table);
  };
  expect(await cast(33)).toMatchObject({ success: false });
  expect(await t.left(3)).toBe(2);
  expect(await cast(31)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(23);
  expect(await t.left(3)).toBe(1);
  expect(await t.apps()).toEqual([]);
});

async function wizardSave(name: string, rank: number, monster: object) {
  const { t, sheet, grant, world, wizard } = await preparedWizard(name, rank, 13, monster);
  const slot = "slot:7";
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === slot)!.current;
  const save = (targets: number[], rolls: UseActionRequest["intent"]["rolls"], rank: number, marked = false): UseActionRequest => {
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: `slot:${rank}`, marked }, rolls);
    const request = t.draft(intent);
    request.intent.targets = targets.map(t.copy);
    return { ...request, saveDc: grant.dc };
  };
  const cast = (damage: number, mark: "pass" | "fail", marked = false): UseActionRequest => ({
    ...save([CAPTAIN], { kind: "save", marks: [{ instanceId: CAPTAIN, mark }], damage }, 7, marked), saveDefenses: [noDefense(CAPTAIN)],
  });
  const changeAbility = async () => {
    const metadata = wizard.authoring?.metadata;
    if (!metadata?.spellcasting) throw new Error("Expected Wizard casting rules");
    await world.edit(wizard.id, { metadata: { ...metadata, spellcasting: { ...metadata.spellcasting, ability: "wis" } } });
  };
  return { ...t, cast, save, left, changeAbility };
}

test.skipIf(!pinned)("a single Blindness/Deafness choice follows both failures, then each saves out independently", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, { conditionImmune: ["deafened"] });
  const { preset } = buildPack([]).effects.find(entry => entry.key === "blindness-deafness")!;
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "core/spells/blindness-deafness", importRevision: "test", preset,
  }));
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true } } });
  const apps = async () => (await t.stored()).effects!.applications;
  const [ward] = await apps();
  const use = t.save([ORIN, CAPTAIN], marks([ORIN, "fail"], [CAPTAIN, "fail"]), 3);
  use.intent.impairment = "blinded";
  const low = t.save([ORIN, CAPTAIN], use.intent.rolls, 2);
  low.intent.impairment = "blinded";
  expect(await t.apply(low, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/at most 1/) });
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const applied = await apps();
  expect(applied).toMatchObject([ward, { preset: { id }, recipients: [{ instanceId: ORIN }, { instanceId: CAPTAIN }],
    snapshot: { conditions: [{ name: "blinded" }], variant: { key: "blinded" }, concentration: false,
      duration: { kind: "rounds", count: 10 }, saves: [{ ability: "con", dc: use.saveDc, anchor: "target", boundary: "end" }] } }]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await apps(), await t.third()]).toEqual([[ward], 3]);
  // A changed option cannot silently substitute the other condition. Redo uses the frozen choice.
  const variants = preset.variants!.map(row => ({ ...row, rules: { conditions: [{ name: "deafened" as const }] } }));
  await withTransaction(dnd5ePool, db => savePreset(db, id, { ...preset, variants }, true));
  expect(await t.apply({ ...use, useId: crypto.randomUUID() }, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/effect changed/) });
  expect([await apps(), await t.third()]).toEqual([[ward], 3]);
  await t.reverse(operationId, true);
  expect([await apps(), await t.third()]).toEqual([applied, 2]);

  await t.advance();
  const board = await t.stored();
  const due = pendingForTurn(rosterState(board));
  expect(due).toMatchObject([{ instanceId: ORIN, reason: "repeat", save: { dc: use.saveDc } }]);
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([t.orin]);
  const { values } = turnRequest(board, use.intent.turn.runId, [{ controllerUserIds, controllerRevision }]);
  await t.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(due[0].id)],
    resolutions: [{ pendingId: due[0].id, revision: due[0].revision, outcome: "success" }] } });
  expect(await apps()).toMatchObject([{ snapshot: { name: "Ward" } }, { recipients: [{ instanceId: CAPTAIN }] }]);
});

test.skipIf(!pinned)("the GM keeps a hidden target but cannot change the caster’s condition, even with a prior mark at zero", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, { conditionImmune: ["blinded"] });
  const spend = { kind: "spendPool", poolId: "slot:7", amount: 1 } as const;
  await t.command(spend);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = t.save([ORIN], marks(), 7, true);
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  const submit = (revision: number, impairment?: string) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, revision, controllerRevision, intent: { ...intent, impairment } });
  await submit(0).expect(409);
  await submit(0, "paralyzed").expect(400);
  await submit(0, "blinded").expect(200);
  const review = { targets: [t.copy(CAPTAIN), t.copy(ORIN)], rolls: marks([CAPTAIN, "fail"], [ORIN, "pass"]) };
  const approve = (proposalRevision: number, impairment: "blinded" | "deafened") =>
    t.apply({ ...use, proposalRevision, intent: { ...intent, impairment, ...review } }, t.table);
  expect(await approve(1, "deafened")).toMatchObject({ success: false });
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the choice.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent: { ...intent, impairment: "blinded" } }] });
  expect(returned.text).not.toMatch(/"review"|captain|immune/i);
  await submit(2, "deafened").expect(200);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({
    proposals: [{ review: { targets: review.targets, rolls: marks() } }],
  });
  expect(await approve(3, "deafened")).toEqual({ success: true });
  const apps = async () => (await t.stored()).effects!.applications;
  expect(await apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }], snapshot: { conditions: [{ name: "deafened" }] } }]);
  const { operationId } = t.table.operations.at(-1)!;
  await t.reverse(operationId, true);
  expect([await apps(), await t.left()]).toEqual([[], 0]);
  await t.reverse(operationId, true);
  expect([await apps(), await t.left()]).toMatchObject([[{ snapshot: { variant: { key: "deafened" } } }], 0]);
});

test.skipIf(!pinned)("a different Blindness/Deafness variant cannot overlap a previous cast, including by Undo", async () => {
  const t = await wizardSave("Blindness/Deafness", 2, {
    conditionImmune: ["blinded", { conditionImmune: ["deafened"], note: "while in water" }],
  });
  const uncertain = t.save([ORIN, CAPTAIN], marks([ORIN, "fail"], [CAPTAIN, "fail"]), 3);
  uncertain.intent.impairment = "deafened";
  expect(await t.apply(uncertain, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/conditional immunity/) });
  expect(await t.third()).toBe(3);
  expect((await t.stored()).effects?.applications ?? []).toEqual([]);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Goblin Hexer — Spellcasting — Blindness/Deafness", conditions: [{ name: "blinded" }] } } });
  const [old] = (await t.stored()).effects!.applications;
  const use = t.save([ORIN], marks([ORIN, "fail"]), 7);
  use.intent.impairment = "deafened";
  expect(await t.apply(use, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/overlap/i) });
  expect(await t.left()).toBe(1);
  await t.send({ type: "effect", values: { type: "remove", applicationId: old.id, revision: old.revision } });
  const removal = t.table.operations.at(-1)!.operationId;
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect((await t.entry(removal, t.gm)).correction?.ok).toBe(false);

  const other = t.save([CAPTAIN], marks([CAPTAIN, "fail"]), 3);
  other.intent.impairment = "blinded";
  expect(await t.apply(other, t.table)).toEqual({ success: true });
  expect(await t.third()).toBe(2);
  expect((await t.stored()).effects!.applications).toMatchObject([{ recipients: [{ instanceId: ORIN }] }]);
});

test.skipIf(!pinned)("a Wizard class edit after opening Cone of Cold prevents the cast without spending a slot", async () => {
  const t = await wizardSave("Cone of Cold", 5, { type: "beast" });
  const attempt = t.cast(16, "fail");
  await t.changeAbility();
  expect(await t.apply(attempt, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/class/) });
  expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 1]);
});

test.skipIf(!pinned)("Blight rechecks the GM’s Plant target before accepting a save and spending the slot", async () => {
  const t = await wizardSave("Blight", 4, { type: "plant" });
  const attempt = { ...t.cast(17, "pass"), proposalRevision: 1 };
  const { useId, controllerRevision, intent } = attempt;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const submitted = { ...intent, targets: [t.copy(ORIN)], rolls: { kind: "save", marks: [], damage: 17 } };
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent: submitted }).expect(200);
  expect(await t.apply(attempt, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/Plant/) });
  expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 1]);
  const result = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(result.body).toMatchObject({ proposals: [{ status: "pending", intent: submitted }] });
  expect(result.text).not.toMatch(/plant|captain/i);
  expect(await t.apply({ ...t.cast(17, "fail"), useId, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await t.left()]).toEqual([13, 20, 0]);
});

test.skipIf(!pinned).each([["Cone of Cold", 5, "cold"], ["Circle of Death", 6, "necrotic"]] as const)(
  "%s from a seventh-level slot uses 10d8 and halves before resistance, without refunding a prior mark", async (name, rank, damageType) => {
    const t = await wizardSave(name, rank, { type: "construct", resist: [damageType] });
    const spend = { kind: "spendPool", poolId: "slot:7", amount: 1 } as const;
    await t.command(spend);
    const use = (damage: number) => {
      const cast = t.cast(damage, "pass", true);
      cast.saveDefenses = [{ targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType }] }];
      return cast;
    };
    expect(await t.apply(use(81), t.table)).toMatchObject({ success: false });
    expect(await t.apply(use(79), t.table)).toEqual({ success: true });
    const { operationId } = t.table.operations.at(-1)!;
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([11, 0]);
    await t.reverse(operationId, true);
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([30, 0]);
    await t.reverse(operationId, true);
    expect([await t.hp(CAPTAIN), await t.left()]).toEqual([11, 0]);
  });

test.skipIf(!pinned)("Fire Storm keeps 7d10 in an eighth-level slot and spends it once for the GM’s whole area", async () => {
  const { t, sheet, grant } = await preparedCaster("Cleric", "Fire Storm", 7, 15, { resist: ["fire"] });
  const slot = "slot:8";
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === slot)!.current;
  const cast = (damage: number): UseActionRequest => {
    const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
      { kind: "slot", poolId: slot, marked: false },
      { kind: "save", damage, marks: [{ instanceId: CAPTAIN, mark: "pass" }, { instanceId: ORIN, mark: "fail" }] });
    const request = t.draft(intent);
    request.intent.targets = [t.copy(CAPTAIN), t.copy(ORIN)];
    return { ...request, saveDc: grant.dc, saveDefenses: [
      { targetId: CAPTAIN, status: "known", defenses: [{ kind: "resistance", damageType: "fire" }] }, noDefense(ORIN),
    ] };
  };
  const use = cast(69);
  expect(await t.apply(use, t.player)).toMatchObject({ success: false });
  expect(await t.apply(cast(71), t.table)).toMatchObject({ success: false });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await left()]).toEqual([30, 20, 1]);
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await left()]).toEqual([13, 0, 0]);
  const operation = t.table.operations.at(-1)!.operationId;
  const entry = await t.entry(operation, t.gm);
  expect(entry.results.map(({ instanceId, event }) => [instanceId, event?.rawAmount])).toEqual([[CAPTAIN, 17], [ORIN, 69]]);
  await t.reverse(operation, true);
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await left()]).toEqual([30, 20, 1]);
  await t.reverse(operation, true);
  expect([await t.hp(CAPTAIN), await t.hp(ORIN), await left()]).toEqual([13, 0, 0]);
});

test.skipIf(!pinned)("Fire Storm leaves Petrified resistance to the table without spending the slot", async () => {
  const { t, sheet, grant } = await preparedCaster("Cleric", "Fire Storm", 7, 13);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: CAPTAIN }],
    preset: { name: "Stone", conditions: [{ name: "petrified" }] } } });
  const intent = sheetIntent(sheet, { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    { kind: "slot", poolId: "slot:7", marked: false },
    { kind: "save", damage: 25, marks: [{ instanceId: CAPTAIN, mark: "fail" }] });
  const save = { ...t.draft(intent, CAPTAIN), saveDc: grant.dc, saveDefenses: [noDefense(CAPTAIN)] };
  expect(await t.apply(save, t.table)).toMatchObject({ success: false, error: expect.stringMatching(/Petrification/) });
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect((await t.sheet()).calculated.pools.find(row => row.id === "slot:7")!.current).toBe(1);
});
