import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { pcBuildOrigin, pcCatalogOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { buildSpellClassLookup, buildSpellListLookup } from "src/imports/5etools/convert/spell-converter.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { restorationCause } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { sheetIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { levelTo } from "../../support/pcAcquireSetup.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { CAPTAIN, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { turnRequest } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { spells, pinned, table, pinnedCaster, pinnedIntent, marks, noDefense } from "./useActionFixtures.js";

// Ending a condition a reviewed cast left behind.

/** Two ordinary second-level choices, one at each Cleric level. */
async function restorationTable() {
  const world = await pinnedWorld({ classFile: pinnedClasses(["cleric", "XPHB"]), throughLevel: 5 });
  const cleric = await world.option("class", "Cleric");
  const names = ["Blindness/Deafness", "Lesser Restoration"];
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const lookup: unknown = JSON.parse(readFileSync(join(pinnedData, "generated/gendata-spell-source-lookup.json"), "utf8"));
  const { results } = await import5eToolsSpells(spell.filter(row => names.includes(row.name)), {
    classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup),
  });
  const picks = names.map((name, index) => ({ name, id: "pick" + index, level: 2, availability: "preparable",
    spellId: results.find(row => row.name === name)!.spellId! }));
  const asCleric = (sheet: PcSheet) => {
    const plan = levelTo(sheet, cleric, 5);
    const [owner] = plan.build.classes;
    owner.origin = pcBuildOrigin(cleric);
    owner.hitDie = 8;
    return { ...plan, build: { ...plan.build,
      levels: plan.build.levels.map(row => ({ ...row, spells: picks[row.level - 3] ? [picks[row.level - 3].spellId] : [] })),
      spellSources: [{ id: "list", origin: pcCatalogOrigin(cleric), classId: owner.id, spells: picks }] } };
  };
  const t = await table(asCleric);
  for (const grant of (await t.sheet()).calculated.spells) {
    const prepare = { kind: "setPrepared", sourceId: grant.sourceId, spellId: grant.id, prepared: true } as const;
    if (!grant.prepared) await t.command(prepare);
  }
  const sheet = await t.sheet();
  const source = (index: number) => {
    const grant = sheet.calculated.spells.find(row => row.name === names[index])!;
    return { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id } as const;
  };
  const inflict = async (impairment: "blinded" | "deafened", ...ids: number[]) => {
    const intent = sheetIntent(sheet, source(0), { kind: "slot", poolId: "slot:3", marked: false },
      { kind: "save", marks: ids.map(instanceId => ({ instanceId, mark: "fail" })) });
    const cast = t.draft(intent);
    cast.intent.targets = ids.map(t.copy);
    cast.intent.impairment = impairment;
    cast.saveDc = sheet.calculated.spells.find(row => row.name === names[0])!.dc;
    expect(await t.apply(cast, t.table)).toEqual({ success: true });
    return cast.intent.turn.runId;
  };
  const restore = async (target: number, marked = false) => {
    const board = rosterState(await t.stored());
    const cause = restorationCause(board, target, id => id === t.lin ? { name: "Lin", role: "pc" }
      : id === t.orin ? { name: "Orin", role: "pc" } : undefined);
    if (!cause) throw new Error("Missing reviewed cause");
    const use = t.draft(sheetIntent(sheet, source(1), { kind: "slot", poolId: "slot:2", marked }, { kind: "restore", cause }), target);
    use.intent.turn = turnToken(board, use.intent.turn.runId)!;
    return use;
  };
  const left = async () => (await t.sheet()).calculated.pools.find(row => row.id === "slot:2")!.current;
  return { ...t, inflict, restore, left, asCleric };
}

async function timedCause(name: "Color Spray" | "Ray of Sickness") {
  const t = await restorationTable();
  const build = await pinnedCaster(name, 5);
  const read = () => t.sheet(t.sam, t.orin);
  await asToken(t.http.put(t.path("/build", t.orin)), t.gm.token).send(build(await read())).expect(200);
  await t.advance();
  const [spell] = (await read()).calculated.spells;
  const spray = name === "Color Spray";
  const intent = pinnedIntent(spell, 1, spray ? marks([LIN, "fail"], [CAPTAIN, "fail"])
    : { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [9] } });
  const cast = t.draft(intent, CAPTAIN);
  cast.intent.actor = t.copy(ORIN);
  cast.intent.turn = turnToken(rosterState(await t.stored()), cast.intent.turn.runId)!;
  cast.controllerRevision = (await getCombatProfiles([t.orin]))[0].controllerRevision;
  if (spray) {
    cast.intent.targets = [t.copy(LIN), t.copy(CAPTAIN)];
    cast.saveDc = spell.dc;
  } else cast.defenses = noDefense(CAPTAIN);
  expect(await t.apply(cast, t.table)).toEqual({ success: true });
  for (let i = 0; i < 3; ++i) await t.advance();
  const apps = async () => (await t.stored()).effects?.applications ?? [];
  return { ...t, apps };
}

test.skipIf(!pinned)("Lesser Restoration cures one Color Spray recipient and keeps the other's original expiry", async () => {
  const t = await timedCause("Color Spray");
  const [cast] = await t.apps();
  expect(cast).toMatchObject({ cast: { name: "colorSpray" }, originalTracking: true });
  expect(await t.apply(await t.restore(LIN))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const after = await t.apps();
  expect(after).toMatchObject([{ recipients: [{ instanceId: CAPTAIN }] }]);
  await t.reverse(operationId);
  expect(await t.apps()).toEqual([cast]);
  await t.reverse(operationId);
  expect(await t.apps()).toEqual(after);
  await t.advance();
  expect(await t.apps()).toHaveLength(1);
  await t.advance();
  expect(await t.apps()).toEqual([]);
});

test.skipIf(!pinned)("Lesser Restoration cures Ray of Sickness Poisoned without reversing the damage", async () => {
  const t = await timedCause("Ray of Sickness");
  const before = await t.apps();
  expect(before).toMatchObject([{ cast: { name: "rayOfSickness" }, originalTracking: true }]);
  expect(await t.apply(await t.restore(CAPTAIN), t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  expect(await t.entry(operationId, t.gm)).toMatchObject({ actionLabel: expect.stringMatching(/Lesser Restoration.*Poisoned/) });
  const outcome = async () => [await t.apps(), await t.hp(CAPTAIN), await t.left()];
  expect(await outcome()).toEqual([[], 21, 2]);
  await t.reverse(operationId, true);
  expect(await outcome()).toEqual([before, 21, 3]);
  await t.reverse(operationId, true);
  expect(await outcome()).toEqual([[], 21, 2]);
});

test.skipIf(!pinned)("a player ends just one ally’s Blinded and deferred save, reversing both with the slot", async () => {
  const t = await restorationTable();
  await t.send({ type: "effect", values: { type: "apply", source: LIN, targets: [{ instanceId: ORIN }],
    preset: { name: "Ward", concentration: true, conditions: [{ name: "invisible" }] } } });
  const run = await t.inflict("blinded", ORIN, CAPTAIN);
  const stale = await t.restore(ORIN);
  await t.advance();
  const defer = async (template: number) => {
    const board = await t.stored();
    const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([template]);
    const { values } = turnRequest(board, run, [{ controllerUserIds, controllerRevision }]);
    const pendingIds = pendingForTurn(rosterState(board)).map(row => String(row.id));
    await t.send({ type: "advanceTurn", values: { ...values, pendingIds, defer: true } });
  };
  await defer(t.orin);
  await t.advance();
  await defer(t.captain);
  const use = await t.restore(ORIN);
  const before = (await t.stored()).effects!;
  const [ward, cast] = before.applications;
  expect(before.pending.map(row => row.instanceId)).toEqual([ORIN, CAPTAIN]);
  stale.intent.turn = use.intent.turn;
  expect(await t.apply(stale)).toMatchObject({ success: false });
  expect(await t.left()).toBe(3);
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const after = (await t.stored()).effects!;
  expect(after.applications).toEqual([ward, { ...cast, revision: cast.revision + 1, recipients: [cast.recipients[1]] }]);
  expect(after.pending).toEqual([before.pending[1]]);
  expect(await t.left()).toBe(2);
  expect(await t.entry(operationId)).toMatchObject({ actionLabel: expect.stringMatching(/Lesser Restoration.*Blinded/) });
  await t.reverse(operationId);
  expect([(await t.stored()).effects, await t.left()]).toEqual([before, 3]);
  await t.reverse(operationId);
  expect([(await t.stored()).effects, await t.left()]).toEqual([after, 2]);
  await t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }],
    preset: { name: "Dust", conditions: [{ name: "blinded" }] } } });
  expect((await t.entry(operationId, t.gm)).correction?.ok).toBe(false);
});

test.skipIf(!pinned)("GM Activity attributes the cure to the acting Cleric, even when the original caster still has a recipient", async () => {
  const t = await restorationTable();
  const read = () => t.sheet(t.sam, t.orin);
  await asToken(t.http.put(t.path("/build", t.orin)), t.gm.token).send(t.asCleric(await read())).expect(200);
  const spell = (await read()).calculated.spells.find(row => row.name === "Lesser Restoration")!;
  const source = { kind: "pcSpell", sourceId: spell.sourceId, spellId: spell.id } as const;
  if (!spell.prepared) await asToken(t.http.post(t.path("/commands", t.orin)), t.sam.token)
    .send({ ...source, kind: "setPrepared", prepared: true, expected: (await read()).revisions }).expect(200);
  const run = await t.inflict("blinded", ORIN, CAPTAIN);
  await t.advance();
  const board = rosterState(await t.stored());
  const cause = restorationCause(board, ORIN, id => id === t.lin ? { name: "Lin", role: "pc" } : undefined);
  const intent = sheetIntent(await read(), source, { kind: "slot", poolId: "slot:2", marked: false }, { kind: "restore", cause });
  const [{ controllerRevision }] = await getCombatProfiles([t.orin]);
  const client = await t.join(t.sam);
  expect(await t.apply({ useId: crypto.randomUUID(), controllerRevision, intent: { ...intent,
    actor: t.copy(ORIN), targets: [t.copy(ORIN)], turn: turnToken(board, run)! } }, client)).toEqual({ success: true });
  const { operationId } = client.operations.at(-1)!;
  const row = await t.entry(operationId, t.gm);
  expect(row.turn?.name).toBe("Orin");
  expect(row.offTurn).toBeUndefined();
  expect((await t.entry(operationId, t.sam)).turn).toBeUndefined();
});

test.skipIf(!pinned)("a correction cannot bring another cause back across a cure or redo a group across a new cause", async () => {
  const t = await restorationTable();
  await t.inflict("blinded", ORIN);
  const dust = async () => t.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: ORIN }],
    preset: { name: "Dust", conditions: [{ name: "poisoned" }] } } });
  await dust();
  const { id, revision } = (await t.stored()).effects!.applications[1];
  await t.send({ type: "effect", values: { type: "remove", applicationId: id, revision } });
  const dismissal = t.table.operations.at(-1)!.operationId;
  expect(await t.apply(await t.restore(ORIN))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  expect((await t.entry(dismissal, t.gm)).correction).toMatchObject({ ok: false, reason: "dependency" });
  await t.send({ type: "setCurrentHp", values: { targetId: CAPTAIN, hp: 5 } });
  const group = async (kind: "rewind" | "redo") => (await asToken(t.http
    .get(`/api/dnd5e/encounters/${t.encounterId}/history/${operationId}/rewind-preview`).query({ kind }), t.gm.token)
    .expect(200)).body as RewindPreview;
  const back = await group("rewind");
  if (!back.ok) throw new Error(JSON.stringify(back));
  expect(back.preview.targets).toHaveLength(2);
  expect(await t.correct(t.table, back.preview)).toEqual({ success: true });
  expect(await group("redo")).toMatchObject({ ok: true });
  await dust();
  expect(await group("redo")).toMatchObject({ ok: false, reason: "dependency" });
  expect(await t.left()).toBe(3);
});

test.skipIf(!pinned)("a private Deafened cure keeps the GM’s replacement across a return and an earlier mark at zero", async () => {
  const t = await restorationTable();
  const run = await t.inflict("deafened", CAPTAIN, ORIN);
  await t.send({ type: "setHidden", values: { targetId: ORIN, hidden: true } });
  const spend = { kind: "spendPool", poolId: "slot:2", amount: 3 } as const;
  await t.command(spend);
  const use = await t.restore(CAPTAIN, true);
  expect(await t.apply(use)).toMatchObject({ success: false });
  const { useId, controllerRevision, intent } = use;
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${run}/proposals`;
  const submit = (revision: number) => asToken(t.http.post(url), t.mira.token)
    .send({ kind: "send", useId, revision, controllerRevision, intent }).expect(200);
  await submit(0);
  const hidden = await t.restore(ORIN, true);
  const review = { targets: hidden.intent.targets, rolls: hidden.intent.rolls };
  await asToken(t.http.post(url), t.gm.token).send({ kind: "return", useId, revision: 1, note: "Check the slot.", review }).expect(200);
  const returned = await asToken(t.http.get(url), t.mira.token).expect(200);
  expect(returned.body).toMatchObject({ proposals: [{ intent }] });
  expect(returned.text).not.toMatch(/"review"|Orin/i);
  await submit(2);
  expect((await asToken(t.http.get(url), t.gm.token).expect(200)).body).toMatchObject({ proposals: [{ review }] });
  const approved = { ...use, proposalRevision: 3 };
  expect(await t.apply({ ...approved, intent: { ...intent, targets: review.targets } }, t.table)).toMatchObject({ success: false });
  expect(await t.apply({ ...approved, intent: { ...intent, ...review } }, t.table)).toEqual({ success: true });
  const { operationId } = t.table.operations.at(-1)!;
  const remaining = async () => (await t.stored()).effects!.applications[0].recipients.map(row => row.instanceId);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN], 0]);
  expect(await t.historyText(t.mira)).not.toContain(operationId);
  await t.reverse(operationId, true);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN, ORIN], 0]);
  await t.reverse(operationId, true);
  expect([await remaining(), await t.left()]).toEqual([[CAPTAIN], 0]);
});
