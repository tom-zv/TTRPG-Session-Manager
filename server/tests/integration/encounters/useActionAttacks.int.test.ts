import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { creatureIntent, creature } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { savePreset } from "src/api/compendium/effects/effectModel.js";
import { buildPack } from "src/imports/5etools/encounterEffects/spells.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { held as monkBuild } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { encounterRequest } from "../../fixtures/encounters.js";
import { emitWithAck } from "../../support/socket.js";
import { asToken } from "../../support/http.js";
import { spells, pinned, sword, healer, table, magicTable, pinnedCast, noDefense } from "./useActionFixtures.js";

// Attack rolls: hits, misses, several attacks and their on-hit riders.

test("a GM's printed hit applies once and a miss still has its own reversible Activity row", async () => {
  const t = await table(undefined, CAPTAIN);
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const before = await t.hp(ORIN);
  const attack = (grade: "hit" | "miss") => t.draft(creatureIntent(block, { kind: "attack", grade,
    ...(grade === "hit" && { damage: { by: "rolled", totals: [7] } }) }, []), ORIN, CAPTAIN);
  const hit = { ...attack("hit"), defenses: { status: "known" as const, targetId: ORIN, defenses: [] } };
  expect(await t.apply(hit)).toMatchObject({ success: false });
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(ORIN)).toBe(before - 7);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.apply(attack("miss"), t.table)).toEqual({ success: true });
  const miss = t.table.operations.at(-1)!;
  expect(miss.appliedEvents).toEqual([]);
  expect((await t.entry(miss.operationId, t.gm)).summary).toContain("Miss");
  await t.reverse(miss.operationId, true);
  expect(await t.hp(ORIN)).toBe(before);
});

/** Lin holds a paid Hunter's Mark on Orin, and the Captain has the turn. */
async function markedOrin() {
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(entry => entry.name === "Hunter's Mark"));
  const heals = await healer();
  const t = await table(sheet => {
    const { build, expectedRevision } = heals(sheet);
    const [source] = build.spellSources;
    return { expectedRevision, build: { ...build, spellSources: [{ ...source,
      spells: [...source.spells, { id: "mark", name: "Hunter's Mark", level: 1, spellId, availability: "alwaysPrepared" }] }] } };
  }, CAPTAIN);
  const send = async (event: DnD5eEncounterEvent) => await emitWithAck(t.player.socket, "encounter:request",
    encounterRequest([event], { encounterId: t.encounterId, baseVersion: (await t.stored()).version }));
  const applications = async () => (await t.stored()).effects!.applications;
  expect(await send({ type: "useMark", values: { targetId: LIN, quarryId: ORIN, command: { kind: "cast", sourceId: "cleric" as never,
    spellId: "mark" as never, payment: { kind: "slot", poolId: "slot:1" as never }, expected: (await t.sheet()).revisions } } })).toEqual({ success: true });
  return { t, send, applications };
}

test.skipIf(!pinned)("only an applied hit through Use that drops the quarry lets its mark move, and Undo takes that back", async () => {
  const { applications, send, t } = await markedOrin();
  const [{ id: applicationId }] = await applications();
  const left = await t.slots();
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const drops = async () => (await t.stored()).effects!.markDrops ?? [];
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const attack = (grade: "hit" | "miss") => t.draft(creatureIntent(block, { kind: "attack", grade,
    ...(grade === "hit" && { damage: { by: "rolled", totals: [7] } }) }, []), ORIN, CAPTAIN);
  const hit = { ...attack("hit"), defenses: { status: "known" as const, targetId: ORIN, defenses: [] } };
  expect(await t.apply(attack("miss"), t.table)).toEqual({ success: true });
  expect(await drops()).toEqual([]);

  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect([await t.hp(ORIN), await drops()]).toMatchObject([0, [{ id: applicationId }]]);
  await t.reverse(operationId, true);
  expect([await t.hp(ORIN), await drops()]).toEqual([5, []]);
  // The receipt of that hit is answered, not applied a second time.
  expect(await t.apply(hit, t.table)).toEqual({ success: true, recovered: true });
  expect([await t.hp(ORIN), await drops()]).toEqual([5, []]);
  const move = { type: "moveMark", values: { targetId: LIN, applicationId, quarryId: CAPTAIN } } as const;
  await t.advance();
  expect(await send(move)).toMatchObject({ success: false });

  await t.send({ type: "damage", values: { targetId: ORIN, source: { kind: "unknown" }, amount: 5 } });
  expect(await send(move)).toEqual({ success: true });
  expect(await applications()).toMatchObject([{ id: applicationId, recipients: [{ instanceId: CAPTAIN }] }]);
  expect([await drops(), await t.slots()]).toEqual([[], left]);
});

test.skipIf(!pinned)("a reviewed hit and a reviewed spell's own effect end a live Hunter's Mark, and their Undo restores it", async () => {
  const { applications, send, t } = await markedOrin();
  const marks = await applications();
  expect(marks).toMatchObject([{ cast: { name: "huntersMark" }, recipients: [{ instanceId: ORIN }] }]);
  const left = await t.slots();

  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 5 } });
  const block = creature([[sword.name, sword.description]], { name: "Captain", templateId: t.captain });
  const hit = { ...t.draft(creatureIntent(block, { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }, []), LIN, CAPTAIN),
    defenses: { status: "known" as const, targetId: LIN, defenses: [] } };
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await applications()).toEqual([]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await applications(), await t.slots()]).toEqual([marks, left]);

  // Hold Person is reviewed but still applied with the effect tool.
  const held = heldConcentration((await t.stored()).effects!, LIN);
  expect(await send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Hold Person", concentration: true },
    concentration: "replace", replaces: held, targets: [{ instanceId: ORIN }] } })).toEqual({ success: true });
  expect(await applications()).toMatchObject([{ snapshot: { name: "Hold Person" } }]);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect([await applications(), await t.slots()]).toEqual([marks, left]);
});

test("Ray of Sickness can poison even when its damage is prevented, until the end of the caster's next turn", async () => {
  const t = await magicTable({ immune: ["poison"] });
  const ray = await t.ray();
  ray.defenses!.defenses = [{ kind: "immunity", damageType: "poison" }];
  expect(await t.apply(ray, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect(await t.slots()).toBe(3);
  for (let i = 0; i < 4; ++i) await t.advance();
  expect(await t.apps()).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test("immunity to Poisoned suppresses only the condition. A miss still uses the chosen spell slot", async () => {
  const t = await magicTable({ conditionImmune: ["poisoned"] });
  expect(await t.apply(await t.ray(), t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.apps()).toEqual([]);
  const miss = await t.ray();
  delete miss.defenses;
  miss.intent.rolls = { kind: "attack", grade: "miss" };
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect(await t.slots()).toBe(2);
  expect(await t.hp(CAPTAIN)).toBe(21);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.slots()).toBe(3);
});

test.each(["auto", "manual"] as const)("a lethal Ray follows %s grave transfer before adding Poisoned", async zeroHpTransfer => {
  const t = await magicTable();
  if (zeroHpTransfer === "auto") {
    await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer } } } });
  }
  expect(await t.apply(await t.ray(CAPTAIN, 32), t.table)).toEqual({ success: true });
  const buried = zeroHpTransfer === "auto";
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 0, inGrave: buried });
  expect((await t.apps()).flatMap(app => app.recipients.map(row => row.instanceId))).toEqual(buried ? [] : [CAPTAIN]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect((await t.stored()).entityStates[CAPTAIN]).toMatchObject({ currentHp: 30, inGrave: false });
  expect(await t.apps()).toEqual([]);
  expect(await t.slots()).toBe(4);
});

test("a caster hit by their own Ray takes one hit and keeps both the condition and the concentration check", async () => {
  const t = await magicTable();
  expect(await t.apply(await t.bless())).toEqual({ success: true });
  const hp = await t.hp(LIN);
  expect(await t.apply(await t.ray(LIN), t.table)).toEqual({ success: true });
  expect(await t.hp(LIN)).toBe(hp - 9);
  expect(await t.apps()).toHaveLength(2);
  expect((await t.stored()).effects?.pending).toMatchObject([{ reason: "concentration", instanceId: LIN }]);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect(await t.apps()).toHaveLength(1);
  expect(await t.hp(LIN)).toBe(hp);
  expect(await t.slots()).toBe(3);
  expect((await t.stored()).effects?.pending).toEqual([]);
});

test("a preset edit cannot rewrite a recorded hit or silently change the next one", async () => {
  const t = await magicTable();
  const { preset } = buildPack([]).effects.find(entry => entry.key === "ray-of-sickness")!;
  const id = await withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey: "core/spells/ray-of-sickness", importRevision: "test", preset,
  }));
  expect(await t.apply(await t.ray(), t.table)).toEqual({ success: true });
  const [original] = await t.apps();
  expect(original.preset?.id).toBe(id);
  const operation = t.table.operations.at(-1)!.operationId;
  await t.reverse(operation, true);
  await withTransaction(dnd5ePool, db => savePreset(db, id, { ...preset, conditions: [{ name: "frightened" }] }, true));
  await t.reverse(operation, true);
  expect(await t.apps()).toEqual([original]);
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.apply(await t.ray(), t.table)).toMatchObject({ success: false });
  expect(await t.hp(CAPTAIN)).toBe(21);
  expect(await t.slots()).toBe(3);
});

test.skipIf(!pinned)("a cantrip attack refuses a forged slot and accepts a critical when every slot is gone", async () => {
  const t = await pinnedCast("Fire Bolt", 1);
  await t.spend(2);
  const before = await t.hp(CAPTAIN);
  const use = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [14] } });
  use.defenses = { targetId: CAPTAIN, status: "known", defenses: [] };
  expect(await t.apply({ ...use, intent: { ...use.intent, payment: { kind: "slot", poolId: "slot:1", marked: true } } }, t.table))
    .toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before - 14);
  await t.reverse(t.table.operations.at(-1)!.operationId, true);
  expect([await t.hp(CAPTAIN), await t.left(1)]).toEqual([before, 0]);
});

const missed = (instanceId: number) => ({ instanceId, grade: "miss" as const });

test.skipIf(!pinned)("an upcast Scorching Ray keeps attack order, separate resistance, temporary HP and credit through retry and correction", async () => {
  const t = await pinnedCast("Scorching Ray", 5, { resist: ["fire"] });
  await t.send({ type: "setTempHp", values: { targetId: CAPTAIN, tempHp: 5, correction: true } });
  const use = await t.cast(3, [ORIN, CAPTAIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 7 }, missed(ORIN),
    { instanceId: ORIN, grade: "hit", damage: 6 }, { instanceId: CAPTAIN, grade: "critical", damage: 9 },
  ] });
  const captain = noDefense(CAPTAIN);
  captain.defenses.push({ kind: "resistance", damageType: "fire" });
  const standing = async () => [await t.hp(CAPTAIN), (await t.stored()).entityStates[CAPTAIN].tempHp, await t.hp(ORIN), await t.third()];
  const before = await standing();
  const version = (await t.stored()).version;
  const play = (await t.sheet()).revisions.play;
  use.attackDefenses = [captain, noDefense(ORIN), noDefense(CAPTAIN)];
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(await standing()).toEqual(before);
  use.attackDefenses[2] = captain;
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const after = [28, 0, 14, 1];
  expect(await standing()).toEqual(after);
  expect((await t.stored()).version).toBe(version + 1);
  expect((await t.sheet()).revisions.play).toBe(play + 1);
  const operation = t.table.operations.at(-1)!;
  expect(JSON.stringify(operation)).not.toMatch(/attackDefenses|resistance|critical|Scorching Ray/);
  const { operationId } = operation;
  const entry = await t.entry(operationId, t.gm);
  expect(entry.summary).toContain("Hit 3 / Miss / Hit 6 / Critical hit 4");
  expect(entry.results.map(({ instanceId, event }) => [instanceId, event?.sourceInstanceId, event?.rawAmount, event?.tempHpAbsorbed]))
    .toEqual([[CAPTAIN, LIN, 3, 3], [ORIN, LIN, 6, 0], [CAPTAIN, LIN, 4, 2]]);
  expect((await t.entry(operationId)).results).toEqual([]);
  encounterEngineManager.discardEngine(t.encounterId);
  await t.reverse(operationId, true);
  expect(await t.apply(use, t.table, version)).toEqual({ success: true, recovered: true });
  expect(await standing()).toEqual(before);
  await t.reverse(operationId, true);
  expect(await standing()).toEqual(after);
  expect((await t.entry(operationId, t.gm)).results).toEqual(entry.results);
});

test.skipIf(!pinned)("two Eldritch Blast hits on the caster each ask for concentration and spend no slot", async () => {
  const t = await pinnedCast("Eldritch Blast", 5);
  await t.ward();
  const use = await t.cast(0, [LIN], { kind: "attacks", attacks: [
    { instanceId: LIN, grade: "hit", damage: 4 }, { instanceId: LIN, grade: "hit", damage: 4 },
  ] });
  use.attackDefenses = [noDefense(LIN), noDefense(LIN)];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  const checks = async () => (await t.stored()).effects?.pending.map(check => check.instanceId);
  expect(await checks()).toEqual([LIN, LIN]);
  expect([await t.hp(LIN), await t.third()]).toEqual([12, 2]);
  await t.reverse(operationId, true);
  expect(await checks()).toEqual([]);
  expect(await t.hp(LIN)).toBe(20);
  await t.reverse(operationId, true);
  expect(await checks()).toEqual([LIN, LIN]);
});

test.skipIf(!pinned)("one beam rounded to zero does not erase a later hit on the same target from Activity", async () => {
  const t = await pinnedCast("Eldritch Blast", 5, { resist: ["force"] });
  const use = await t.cast(0, [CAPTAIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 1 }, { instanceId: CAPTAIN, grade: "hit", damage: 5 },
  ] });
  const defense = noDefense(CAPTAIN);
  defense.defenses.push({ kind: "resistance", damageType: "force" });
  use.attackDefenses = [defense, defense];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const entry = await t.entry(t.table.operations.at(-1)!.operationId, t.gm);
  expect(entry.results).toMatchObject([{ instanceId: CAPTAIN, event: null }, { instanceId: CAPTAIN, event: { rawAmount: 2 } }]);
});

const hex = (source: number): DnD5eEncounterEvent => ({ type: "effect", values: { type: "apply", source, targets: [{ instanceId: CAPTAIN }],
  preset: { name: "Hex", concentration: true } } });

test.skipIf(!pinned)("each beam adds its own Hex die against its own defense, and Undo and Redo keep them together", async () => {
  const t = await pinnedCast("Eldritch Blast", 5, { resist: ["necrotic"] });
  await t.send(hex(LIN));
  const defense = noDefense(CAPTAIN);
  defense.defenses.push({ kind: "resistance", damageType: "necrotic" });
  const cast = async (first: object) => ({ ...await t.cast(0, [CAPTAIN], { kind: "attacks", attacks: [
    { instanceId: CAPTAIN, grade: "hit", damage: 6, ...first }, { instanceId: CAPTAIN, grade: "critical", damage: 9, hex: 8 },
  ] }), attackDefenses: [defense, defense] });
  const before = await t.hp(CAPTAIN);
  expect(await t.apply(await cast({}), t.table)).toMatchObject({ success: false });
  expect(await t.hp(CAPTAIN)).toBe(before);
  expect(await t.apply(await cast({ hex: 5 }), t.table)).toEqual({ success: true });
  // 6 + 5/2, then 9 + 8/2.
  expect(await t.hp(CAPTAIN)).toBe(before - 21);
  const { operationId } = t.table.operations.at(-1)!;
  expect((await t.entry(operationId, t.gm)).results.map(({ event }) => [event?.sourceInstanceId, event?.rawAmount])).toEqual([[LIN, 8], [LIN, 13]]);
  // The hits rest on the curse, and it comes off only once they are undone.
  const curse = (await t.entries(t.gm, { mine: 0, undone: "show" })).find(row => row.operationId !== operationId)!.operationId;
  expect((await t.entry(curse, t.gm)).correction).toMatchObject({ ok: false });
  await t.reverse(operationId, true);
  expect([await t.hp(CAPTAIN), await t.apps()]).toMatchObject([before, [{ snapshot: { name: "Hex" } }]]);
  await t.reverse(curse, true);
  expect((await t.entry(operationId, t.gm)).correction).toMatchObject({ ok: false });
  await t.reverse(curse, true);
  await t.reverse(operationId, true);
  expect(await t.hp(CAPTAIN)).toBe(before - 21);
});

test.skipIf(!pinned)("Resistance halves Chill Touch and Hex as one Necrotic amount, and a player's own Hex die reaches the GM", async () => {
  const t = await pinnedCast("Chill Touch", 1, { resist: ["necrotic"] });
  await t.send(hex(LIN));
  const before = await t.hp(CAPTAIN);
  const use = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [5] } });
  const { useId, controllerRevision, intent } = use;
  const send = () => asToken(t.http.post(`/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`), t.mira.token)
    .send({ kind: "send", useId, revision: 0, controllerRevision, intent });
  await send().expect(409);
  intent.rolls = { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [5] }, hex: 3 };
  await send().expect(200);
  const defense = noDefense(CAPTAIN);
  defense.defenses.push({ kind: "resistance", damageType: "necrotic" });
  expect(await t.apply({ ...use, defenses: defense, proposalRevision: 1 }, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(before - 4);
});

test.skipIf(!pinned)("three missed rays use one slot and a hidden assignment keeps even that empty replay private", async () => {
  const t = await pinnedCast("Scorching Ray", 3);
  await t.send({ type: "setHidden", values: { targetId: CAPTAIN, hidden: true } });
  const use = await t.cast(2, [ORIN], { kind: "attacks", attacks: [missed(ORIN), missed(ORIN), missed(ORIN)] });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${intent.turn.runId}/proposals`;
  await asToken(t.http.post(url), t.mira.token).send({ kind: "send", useId, revision: 0, controllerRevision, intent }).expect(200);
  use.proposalRevision = 1;
  intent.targets.push(t.copy(CAPTAIN));
  intent.rolls = { kind: "attacks", attacks: [missed(ORIN), missed(CAPTAIN), missed(ORIN)] };
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  use.attackDefenses = [];
  expect(await t.apply(use, t.table)).toEqual({ success: true });
  const { operationId, appliedEvents } = t.table.operations.at(-1)!;
  expect(appliedEvents).toEqual([]);
  expect(await t.left(2)).toBe(1);
  expect((await t.entry(operationId, t.gm)).summary).toContain("Miss / Miss / Miss");
  expect(await t.historyText(t.mira)).not.toContain(operationId);
  expect(await t.receipt(use)).toMatchObject({ saved: true, operationId });
  await t.reverse(operationId, true);
  expect(await t.left(2)).toBe(2);
});

test.skipIf(!pinned)("a later attack on a fallen target refuses the whole cast, including after automatic burial", async () => {
  const t = await pinnedCast("Scorching Ray", 3);
  await t.send({ type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } });
  for (const instanceId of [CAPTAIN, ORIN]) {
    await t.send({ type: "setCurrentHp", values: { targetId: instanceId, hp: 4 } });
    const before = await t.stored();
    const use = await t.cast(2, [instanceId], { kind: "attacks", attacks: [
      missed(instanceId), { instanceId, grade: "hit", damage: 5 }, missed(instanceId),
    ] });
    use.attackDefenses = [noDefense(instanceId)];
    expect(await t.apply(use, t.table)).toMatchObject({ success: false });
    expect(await t.stored()).toEqual(before);
    expect(await t.left(2)).toBe(2);
    expect(await t.receipt(use, t.gm)).toEqual({ saved: false });
  }
});

test.skipIf(!pinned)("the second beam checks Mastery of Death against the HP left by the first", async () => {
  const t = await pinnedCast("Eldritch Blast", 5);
  const orin = await t.sheet(t.sam, t.orin);
  await withTransaction(dnd5ePool, db => storePcBuild(db, t.orin, monkBuild(11, "death", ["masteryDeath"]), orin.revisions.build + 1));
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  await t.send({ type: "setTempHp", values: { targetId: ORIN, tempHp: 4, correction: true } });
  const use = await t.cast(0, [ORIN], { kind: "attacks", attacks: [
    { instanceId: ORIN, grade: "hit", damage: 4 }, { instanceId: ORIN, grade: "hit", damage: 5 },
  ] });
  use.attackDefenses = [noDefense(ORIN), noDefense(ORIN)];
  const before = await t.stored();
  expect(await t.apply(use, t.table)).toMatchObject({ success: false, error: expect.stringContaining("stay above 0 HP") });
  expect(await t.stored()).toEqual(before);
});

test.skipIf(!pinned).each([
  ["Ray of Frost", "cold", 4], ["Starry Wisp", "radiant", 5], ["Chill Touch", "necrotic", 5],
] as const)("%s leaves its rider even at zero damage and expires on the right caster boundary", async (name, damageType, turns) => {
  const t = await pinnedCast(name, 5, { immune: [damageType] });
  const miss = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "miss" });
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  expect(await t.apps()).toEqual([]);
  const hit = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [12] } });
  hit.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "immunity", damageType }] };
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  for (let i = 1; i < turns; ++i) await t.advance();
  expect(await t.apps()).toMatchObject([{ source: LIN, snapshot: { name }, recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Thorn Whip checks critical dice by character level and never adds an unearned invocation", async () => {
  const t = await pinnedCast("Thorn Whip", 5);
  const hit = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [24] } });
  hit.defenses = noDefense(CAPTAIN);
  expect(await t.apply({ ...hit, intent: { ...hit.intent, rolls: { kind: "attack", grade: "critical",
    agonizing: true, damage: { by: "rolled", totals: [24] } } } }, t.table)).toMatchObject({ success: false });
  expect(await t.apply(hit, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(6);
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Shocking Grasp prevents Opportunity Attacks even at zero damage, leaving other reactions ready until the target's turn", async () => {
  const t = await pinnedCast("Shocking Grasp", 5, { immune: ["lightning"] });
  const attack = await t.cast(0, [CAPTAIN], { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [16] } });
  attack.defenses = { ...noDefense(CAPTAIN), defenses: [{ kind: "immunity", damageType: "lightning" }] };
  expect(await t.apply(attack)).toMatchObject({ success: false });
  expect(await t.apply(attack, t.table)).toEqual({ success: true });
  expect(await t.hp(CAPTAIN)).toBe(30);
  expect((await t.stored()).entityStates[CAPTAIN].reactionUsed).toBeFalsy();
  await t.send({ type: "setReactionUsed", values: { targetId: CAPTAIN, used: true } });
  expect((await t.stored()).entityStates[CAPTAIN].reactionUsed).toBe(true);
  await t.advance();
  await t.advance();
  expect(await t.apps()).toMatchObject([{ cast: { name: "shockingGrasp" }, recipients: [{ instanceId: CAPTAIN }] }]);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("a new Guiding Bolt replaces the spent mark and a miss with the last slot already marked leaves none", async () => {
  const t = await pinnedCast("Guiding Bolt", 5);
  const bolt = async () => {
    const request = await t.cast(2, [CAPTAIN], { kind: "attack", grade: "critical", damage: { by: "rolled", totals: [10] } });
    request.defenses = noDefense(CAPTAIN);
    expect(await t.apply(request, t.table)).toEqual({ success: true });
    const active = await t.apps();
    expect(active).toMatchObject([{ cast: { name: "guidingBolt" }, recipients: [{ instanceId: CAPTAIN }] }]);
    return active[0].id;
  };
  const first = await bolt();
  const second = await bolt();
  expect(second).not.toBe(first);
  expect(await t.left(2)).toBe(1);
  await t.spend(4);
  const miss = await t.cast(1, [CAPTAIN], { kind: "attack", grade: "miss" });
  expect(await t.apply(miss, t.table)).toMatchObject({ success: false });
  expect((await t.apps())[0].id).toBe(second);
  miss.intent.payment = { kind: "slot", poolId: "slot:1", marked: true };
  expect(await t.apply(miss, t.table)).toEqual({ success: true });
  const id = t.table.operations.at(-1)!.operationId;
  expect([await t.apps(), await t.left(1), await t.hp(CAPTAIN)]).toEqual([[], 0, 10]);
  await t.reverse(id, true);
  expect((await t.apps())[0].id).toBe(second);
  expect(await t.left(1)).toBe(0);
  await t.reverse(id, true);
  expect([await t.apps(), await t.left(1)]).toEqual([[], 0]);
});
