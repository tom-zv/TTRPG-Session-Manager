import { existsSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { catalogCasting } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { monkCastWarning } from "shared/domain/encounters/dnd5e/pcMonk/concentration.js";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { counter, feature, held, focusId, marked } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { pcSlotConversionMark } from "shared/domain/encounters/dnd5e/pcSlotConversion.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { CAPTAIN, COPY, LIN, reactionTable, slot } from "../../fixtures/reactionTable.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { asToken } from "../../support/http.js";
import { pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

async function monkTable(build?: (sheet: PcSheet, table: Awaited<ReturnType<typeof reactionTable>>) => PcBuild | Promise<PcBuild>) {
  const t = await reactionTable();
  if (build) {
    const before = await t.sheet();
    const next = await build(before, t);
    await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.lin, next, before.revisions.build + 1));
  }
  const client = await t.join(t.mira);
  const preview = async (label: string) => {
    const row = (await t.entries(t.mira, { mine: 0 })).find(row => row.summary.startsWith(label));
    if (!row?.correction?.ok) throw new Error(JSON.stringify(row?.correction));
    return row.correction.preview;
  };
  const correct = async (label: string) => expect(await t.correct(client, await preview(label))).toEqual({ success: true });
  const request = (body: object) => asToken(t.http.post(t.path("/commands")), t.mira.token).send(body);
  const activate = async (action: string, option: string, status = 200) =>
    request({ kind: "monk", action, option, expected: (await t.sheet()).revisions,
      ...(action === "attune" && { choices: ["Fire"] }) }).expect(status);
  const lastAction = async () => (await t.entries(t.gm, { mine: 0 }))[0].operationId;
  const change = async (id: string, kind: "rewind" | "redo") => {
    const { body } = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${id}/rewind-preview`), t.gm.token)
      .query({ kind }).expect(200);
    const review = body as RewindPreview;
    if (!review.ok) throw new Error(JSON.stringify(body));
    expect(JSON.stringify(review)).not.toMatch(/superior|attune|monkChanges|concentrationSaves|boardLink|castAt|keptFields|monk\//i);
    expect(await t.correct(t.table, review.preview)).toEqual({ success: true });
  };
  const stun = (targetId: number, clear = false) => t.send({ type: "setConditions", values: { targetId, exhaustion: 0,
    conditions: clear ? [] : [{ name: "Stunned", duration: 1, startedOnRound: null }] } });
  return { ...t, client, preview, apply: correct, request, activate, lastAction, change, stun };
}

async function protectedMonk() {
  const t = await monkTable(() => held(18, "elements", ["attune", "stride", "epitome", "superior", "deflect", "patient"]));
  await t.activate("attune", "activate");
  await t.activate("superior", "resist");
  return t;
}

test("live hits queue one private concentration save apiece, including damage to temporary HP and reversal", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness", "disciplined"]));
  await t.activate("darkness", "cast");
  const saves = async () => (await t.sheet()).play.monk?.effects[0]?.concentrationSaves;
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 40, correction: true } });
  await t.send({ type: "damage", values: { targetId: COPY, amount: 1 } });
  expect(await saves()).toBeUndefined();
  await t.send({ type: "damage", values: { targetId: LIN, amount: 27 } });
  expect(await saves()).toEqual([13]);
  expect((await t.sheet()).vitals.tempHp).toBe(13);
  await t.send({ type: "damage", values: { targetId: LIN, amount: 5 } });
  const id = await t.lastAction();
  expect(await saves()).toEqual([13, 10]);
  expect(await t.historyText(t.sam)).not.toContain("concentrationSaves");
  await t.change(id, "rewind");
  expect(await saves()).toEqual([13]);
  await t.change(id, "redo");
  expect(await saves()).toEqual([13, 10]);
  await t.activate("concentration", "success");
  expect(await saves()).toEqual([10]);
  await t.activate("concentration", "failure");
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
});

test.each([
  ["action", "Bless", true, false],
  ["minute", "Identify", false, false],
  ["action", "Magic Missile", false, true],
  ["reaction", "Ward", true, false],
] as const)("%s cast of %s consults the visible spell index under the sheet lock", async (unit, name, concentration, keep) => {
  const t = await monkTable(async ({ build: wizard }, { gm, http }) => {
    const response = await asToken(http.post("/api/dnd5e/spells"), gm.token).send({
      name, source: "IRONVALE", level: 1, school: "abjuration", ritual: false, concentration, castingTime: "1 " + unit,
      castingUnit: unit, range: "Self", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "1 round",
      description: "Test spell.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
    }).expect(201);
    const spellId = (response.body as { spell: SpellSummary }).spell.id;
    const monk = held(14, "shadow", ["darkness"]);
    const source = wizard.spellSources[0];
    return { ...monk, classes: [...wizard.classes, ...monk.classes],
      spellSources: [{ ...source, spells: [{ ...source.spells[0], name, spellId }] }] };
  });
  await t.activate("darkness", "cast");
  const before = await t.sheet();
  expect(before.calculated.spells[0].details).toBeUndefined();
  const { body } = await asToken(t.http.get("/api/dnd5e/spells"), t.mira.token).query({ campaignId: before.context.campaignId }).expect(200);
  const catalog = catalogCasting((body as { spells: SpellSummary[] }).spells);
  const spell = before.calculated.spells[0];
  expect(catalog(spell)).toMatchObject({ name, concentration, castingTime: "1 " + unit });
  expect(monkCastWarning(before, spell, { payment: { kind: "slot", poolId: "slot:1" }, castLevel: 1 }, { catalog })).toBe(keep ? undefined : "Ends Darkness");
  const paid = unit === "reaction" ? (await t.use(t.client, { payment: slot })).success
    : (await t.request({ kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot, expected: before.revisions })).status === 200;
  expect(paid).toBe(true);
  const after = await t.sheet();
  expect(after.play.spent["slot:1"]).toBe(1);
  expect(after.play.monk?.effects.map(row => row.key)).toEqual(keep ? ["darkness"] : []);
});

test("a new Fly on an otherwise clear board ends private Darkness through Rewind and Redo", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness"]));
  await t.activate("darkness", "cast");
  await t.send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Fly", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } });
  const id = await t.lastAction();
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
  await t.change(id, "rewind");
  expect((await t.sheet()).play.monk?.effects).toMatchObject([{ key: "darkness", rounds: 100 }]);
  await t.change(id, "redo");
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
});

// A Build save retains catalog grants, but discards synthetic Monk marks on custom options.
async function shadowTable() {
  const app = await pinnedWorld({ classFile: pinnedClasses(["monk", "XPHB", "Shadow|XPHB"]) });
  const t = await monkTable();
  const sheet = await t.sheet();
  const monk = await app.option("class", "Monk");
  const shadow = await app.option("subclass", "Warrior of Shadow");
  const setup = app.levelTo(sheet, monk, 3);
  setup.build.classes[0].origin = pcBuildOrigin(monk);
  setup.build.classes[0].subclass = pcBuildOrigin(shadow);
  const acquire = [...setup.acquire, app.asks({ ...sheet, build: setup.build }, shadow)];
  await asToken(t.http.put(t.path("/build")), t.gm.token).send({ ...setup, acquire }).expect(200);
  for (const name of ["Warrior of Shadow", "Shadow Arts"]) {
    const option = await app.option("subclassFeature", name);
    const ready = await t.sheet();
    const featureId = ready.build.features.find(row => row.source?.catalogId === option.id)!.id;
    const request = app.asks(ready, option, undefined, featureId);
    await asToken(t.http.put(t.path("/build")), t.gm.token).send({
      expectedRevision: ready.revisions.build, build: ready.build, acquire: [request],
    }).expect(200);
  }
  return t;
}

test.skipIf(!existsSync(pinnedData))("after a Build save, rewinding an adopted Darkness link preserves its cost and private saves", async () => {
  const t = await shadowTable();
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 40, correction: true } });
  await t.activate("darkness", "cast");
  await t.send({ type: "damage", values: { targetId: LIN, amount: 28 } });
  const cast = await t.sheet();
  expect(cast.play.monk?.effects).toMatchObject([{ key: "darkness", rounds: 100, concentrationSaves: [14] }]);
  await t.send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Darkness", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } });
  const id = await t.lastAction();
  await t.save(() => ({ progressionNotes: "Still concentrating" }));
  const saved = await t.sheet();
  expect(saved.revisions.build).toBeGreaterThan(cast.revisions.build);
  const boardLink = (await t.stored()).effects!.applications[0].id;
  expect(saved.play.monk?.effects[0].boardLink).toBe(boardLink);
  const spent = (await t.rawPlay()).spentAt;
  await t.change(id, "rewind");
  expect((await t.stored()).effects?.applications).toHaveLength(0);
  const restored = await t.sheet();
  expect(restored.build.progressionNotes).toBe("Still concentrating");
  expect(restored.play).toEqual(cast.play);
  expect((await t.rawPlay()).spentAt).toEqual(spent);
  await t.change(id, "redo");
  expect((await t.stored()).effects?.applications).toHaveLength(1);
  expect((await t.sheet()).play).toEqual(restored.play);
  await t.change(id, "rewind");
  for (let step = 0; step < 5; step++) await t.advance();
  const next = await t.sheet();
  expect(next.play.monk?.effects).toMatchObject([{ key: "darkness", rounds: 99,
    castAt: cast.play.monk?.effects[0].castAt, concentrationSaves: [14] }]);
  expect(next.play.spent).toEqual(cast.play.spent);
  expect(next.calculated.pools.find(pool => pool.label === "Focus Points")?.current).toBe(2);
  expect(await t.historyText(t.sam)).not.toMatch(/boardLink|castAt|concentrationSaves|keptFields|monk\//i);
});

test.skipIf(!existsSync(pinnedData))("a Build save before Redo of a public removal keeps private Darkness without a stale link", async () => {
  const t = await shadowTable();
  await t.activate("darkness", "cast");
  const cast = await t.sheet();
  await t.send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Darkness", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } });
  const linked = await t.sheet();
  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  const end = await t.lastAction();
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
  const undo = (await t.entries(t.gm, { mine: 0 })).find(row => row.operationId === end)?.correction;
  if (!undo?.ok) throw new Error(JSON.stringify(undo));
  expect(await t.correct(t.table, undo.preview)).toEqual({ success: true });
  expect((await t.sheet()).play).toEqual(linked.play);
  await t.save(() => ({ progressionNotes: "Keep this casting" }));
  await t.change(end, "redo");
  expect((await t.stored()).effects?.applications).toHaveLength(0);
  expect((await t.sheet()).play).toEqual(cast.play);
  await t.advance();
  expect((await t.sheet()).play).toEqual(cast.play);
});

test("ending an older public Darkness cannot end its private recast, even through Rewind and Redo", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness"]));
  await t.activate("darkness", "cast");
  await t.send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "DARKNESS", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } });
  const id = await t.lastAction();
  await t.activate("darkness", "cast");
  const fresh = (await t.sheet()).play.monk?.effects;
  expect(fresh).toMatchObject([{ key: "darkness" }]);
  await t.change(id, "rewind");
  await t.change(id, "redo");
  await t.send({ type: "effect", values: { type: "endConcentration", instanceId: LIN } });
  expect((await t.sheet()).play.monk?.effects).toEqual(fresh);
  await t.send({ type: "damage", values: { targetId: LIN, amount: 1 } });
  expect((await t.sheet()).play.monk?.effects[0].concentrationSaves).toEqual([10]);
});

test("damage while an older Darkness remains prompts the private recast independently through Rewind and Redo", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness"]));
  await t.activate("darkness", "cast");
  await t.send({ type: "effect", values: { type: "apply", source: LIN, preset: { name: "Darkness", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } });
  const linked = (await t.sheet()).play.monk!.effects[0];
  await t.activate("darkness", "cast");
  const recast = (await t.sheet()).play;
  const fresh = recast.monk!.effects[0];
  expect(fresh.castAt).not.toBe(linked.castAt);
  expect(fresh.boardLink).toBeUndefined();
  await t.send({ type: "damage", values: { targetId: LIN, amount: 4 } });
  const hit = await t.lastAction();
  const tested = (await t.sheet()).play;
  expect(tested.monk?.effects).toEqual([{ ...fresh, concentrationSaves: [10] }]);
  expect((await t.stored()).effects?.pending).toMatchObject([{ reason: "concentration", save: { dc: 10 } }]);
  await t.change(hit, "rewind");
  expect((await t.sheet()).play).toEqual(recast);
  expect((await t.stored()).effects?.pending).toEqual([]);
  await t.change(hit, "redo");
  expect((await t.sheet()).play).toEqual(tested);
  const [pending] = (await t.stored()).effects!.pending;
  await t.send({ type: "effect", values: { type: "resolve", pendingId: pending.id, revision: pending.revision, outcome: "failure" } });
  const failure = await t.lastAction();
  expect((await t.stored()).effects?.applications).toEqual([]);
  expect((await t.sheet()).play).toEqual(tested);
  await t.change(failure, "rewind");
  expect((await t.stored()).effects?.pending).toHaveLength(1);
  await t.change(failure, "redo");
  expect((await t.sheet()).play).toEqual(tested);
  expect(await t.historyText(t.sam)).not.toMatch(/concentrationSaves|boardLink|castAt|monkChanges/i);
  await t.activate("concentration", "failure");
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
});

test("a tracked spell uses only the public save, and a replacement ends the previous private Monk effect", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness"]));
  await t.activate("darkness", "cast");
  const spell = { type: "apply", source: LIN, preset: { name: "Darkness", concentration: true },
    targets: [{ instanceId: CAPTAIN }] } satisfies ApplicationIntent;
  await t.send({ type: "effect", values: spell });
  const linked = (await t.sheet()).play;
  await t.send({ type: "damage", values: { targetId: LIN, amount: 1 } });
  const hit = await t.lastAction();
  const board = await t.stored();
  expect(board.effects?.pending).toMatchObject([{ reason: "concentration", save: { dc: 10 } }]);
  expect((await t.sheet()).play.monk?.effects).toMatchObject([{ key: "darkness" }]);
  expect((await t.sheet()).play.monk?.effects[0].concentrationSaves).toBeUndefined();
  await t.change(hit, "rewind");
  expect((await t.stored()).effects?.pending).toEqual([]);
  await t.change(hit, "redo");
  expect((await t.stored()).effects?.pending).toMatchObject([{ reason: "concentration", save: { dc: 10 } }]);
  expect((await t.sheet()).play).toEqual(linked);
  await t.send({ type: "effect", values: { ...spell, preset: { name: "Fly", concentration: true },
    concentration: "replace", replaces: heldConcentration((await t.stored()).effects!, LIN) } });
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
  const id = await t.lastAction();
  await t.change(id, "rewind");
  expect((await t.sheet()).play.monk?.effects).toMatchObject([{ key: "darkness" }]);
  await t.change(id, "redo");
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
});

test("board-only Stunned ends both defenses, privately and reversibly, on the bound copy only", async () => {
  const t = await protectedMonk();
  const active = await t.sheet();
  expect(active.calculated.defenses.resist).toHaveLength(12);
  expect(active.calculated.speeds.fly).toBe(60);
  await t.stun(COPY);
  expect((await t.sheet()).play).toEqual(active.play);
  await t.stun(LIN);
  const stunned = await t.sheet();
  expect(stunned.vitals.conditions).toEqual([]);
  expect(stunned.context.authority).toMatchObject({ combat: { conditions: [{ name: "Stunned" }] } });
  expect(stunned.play.monk?.effects).toEqual([]);
  expect(stunned.play.spent[focusId]).toBe(4);
  expect(stunned.calculated.defenses.resist).toEqual([]);
  expect(stunned.calculated.speeds.fly).toBeUndefined();
  expect(stunned.revisions.play).toBe(active.revisions.play + 1);
  expect(JSON.stringify(t.table.operations.at(-1))).not.toMatch(/superior|attune|monkChanges/i);
  expect(await t.historyText(t.sam)).not.toMatch(/superior|attune|monkChanges/i);
  await t.activate("attune", "activate", 409);
  await t.activate("superior", "resist", 409);
  const id = await t.lastAction();
  await t.change(id, "rewind");
  expect((await t.sheet()).play).toEqual(active.play);
  await t.change(id, "redo");
  expect((await t.sheet()).play).toEqual(stunned.play);
  await t.stun(LIN, true);
  expect((await t.sheet()).play).toEqual(stunned.play);
  await t.activate("superior", "resist");
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 0 } });
  await t.send({ type: "setCurrentHp", values: { targetId: LIN, hp: 1 } });
  expect((await t.sheet()).play.monk?.effects).toEqual([]);
});

test("a live Poisoned choice follows the board without writing through to the template", async () => {
  const t = await monkTable(() => held(10, "mercy", ["restoration", "healing", "physician"]));
  const condition = { name: "Poisoned", duration: 1, startedOnRound: null };
  const poison = (on: boolean) => t.send({ type: "setConditions", values: {
    targetId: LIN, exhaustion: 0, conditions: on ? [condition] : [],
  } });
  await poison(true);
  const start = await t.sheet();
  expect(start.vitals.conditions).toEqual([]);
  const command = { kind: "monk", action: "healing", option: "cure-combat-0-poisoned", rolls: [4], expected: start.revisions };
  await poison(false);
  await t.request(command).expect(409);
  expect((await t.sheet()).play).toEqual(start.play);
  await poison(true);
  await t.request({ ...command, expected: (await t.sheet()).revisions }).expect(200);
  const saved = await t.sheet();
  expect(saved.play.spent[focusId]).toBe(1);
  expect(saved.play.monk?.last?.result).toContain("condition removal on the combat board");
  expect(saved.play.conditions).toEqual([]);
  expect(saved.context.authority).toMatchObject({ combat: { conditions: [{ name: "Poisoned" }] } });
  await t.request({ kind: "monk", action: "restoration", option: "combat-0-poisoned", expected: saved.revisions }).expect(200);
  expect((await t.sheet()).play.monk?.last?.name).toContain("End Poisoned");
});

test("moving the acting captain to the grave ends Dodge when Lin starts, including rewind and redo", async () => {
  const t = await protectedMonk();
  await t.activate("patient", "dodge");
  const active = await t.sheet();
  expect(active.play.monk?.effects.map(row => row.key)).toContain("dodge");
  await t.send({ type: "moveToGrave", values: { targetId: CAPTAIN } });
  const id = await t.lastAction();
  const ended = await t.sheet();
  expect(ended.play.monk?.effects).toMatchObject([{ key: "attune", rounds: 100 }, { key: "superior", rounds: 10 }]);
  await t.change(id, "rewind");
  expect((await t.sheet()).play).toEqual(active.play);
  await t.change(id, "redo");
  expect((await t.sheet()).play).toEqual(ended.play);
});

test("an unhurt buried owner still loses Dodge and counts the minute, including rewind, redo and restoration", async () => {
  const t = await protectedMonk();
  await t.activate("patient", "dodge");
  const active = await t.sheet();
  const effects = async () => (await t.sheet(t.gm)).play.monk!.effects;
  await t.send({ type: "moveToGrave", values: { targetId: LIN } });
  const buried = await effects();
  expect(buried.find(row => row.key === "dodge")?.buried).toMatchObject([{ instanceId: LIN }]);
  await t.advance();
  const first = await effects();
  expect(first).toMatchObject([{ key: "attune", rounds: 100 }, { key: "superior", rounds: 10 }]);
  const id = await t.lastAction();
  await t.change(id, "rewind");
  expect(await effects()).toEqual(buried);
  await t.change(id, "redo");
  expect(await effects()).toEqual(first);
  for (let i = 0; i < 3; i++) await t.advance();
  expect(await effects()).toMatchObject([{ key: "attune", rounds: 99 }, { key: "superior", rounds: 9 }]);
  await t.send({ type: "restoreFromGrave", values: { targetId: LIN, hp: active.vitals.currentHp } });
  expect(await effects()).toMatchObject([{ key: "attune", rounds: 99 }, { key: "superior", rounds: 9 }]);
  for (let i = 0; i < 3; i++) await t.advance();
  const restored = await t.sheet();
  expect(restored.play.monk!.effects).toMatchObject([{ key: "attune", rounds: 98 }, { key: "superior", rounds: 8 }]);
  expect(restored.play.monk!.effects.every(row => !row.buried)).toBe(true);
  expect(restored.play.spent).toEqual(active.play.spent);
  expect(restored.vitals.currentHp).toBe(active.vitals.currentHp);
});

test("only a real turn of the bound Monk counts down durations, and a correction moves the clock once", async () => {
  const t = await protectedMonk();
  const active = await t.sheet();
  await t.activate("turn", "own", 409);
  const rounds = (sheet: PcSheet) => sheet.play.monk?.effects.map(row => [row.key, row.rounds]);
  expect(rounds(active)).toEqual([["attune", 100], ["superior", 10]]);
  // Both grants started in round 1. The first six seconds pass in round 2.
  for (let step = 0; step < 4; step++) await t.advance();
  expect((await t.sheet()).play).toEqual(active.play);
  await t.advance();
  const id = await t.lastAction();
  const ticked = await t.sheet();
  expect(rounds(ticked)).toEqual([["attune", 99], ["superior", 9]]);
  expect(ticked.revisions.play).toBe(active.revisions.play + 1);
  await t.change(id, "rewind");
  expect((await t.sheet()).play).toEqual(active.play);
  await t.change(id, "redo");
  expect((await t.sheet()).play).toEqual(ticked.play);
  for (let step = 0; step < 3; step++) await t.advance();
  expect((await t.sheet()).play).toEqual(ticked.play);
  await t.advance();
  expect(rounds(await t.sheet())).toEqual([["attune", 98], ["superior", 8]]);
});

test("Rewind across two private Flurries keeps the current strikes and replays an unrelated defense clock", async () => {
  const t = await monkTable(() => held(18, undefined, ["flurry", "superior"]));
  await t.advance();
  await t.activate("superior", "resist");
  await t.activate("flurry", "strike");
  await t.advance();
  const id = await t.lastAction();
  for (let step = 0; step < 3; step++) await t.advance();
  await t.activate("flurry", "strike");
  await t.advance();
  const current = await t.sheet();
  expect(current.play.monk?.effects).toMatchObject([{ key: "superior", rounds: 9 }]);
  expect(current.play.spent[focusId]).toBe(5);
  await t.change(id, "rewind");
  const restored = await t.sheet();
  expect(restored.play.monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }]);
  expect(restored.play.spent).toEqual(current.play.spent);
  expect((await t.stored()).currentRound).toBe(1);
  await t.change(id, "redo");
  expect((await t.sheet()).play).toEqual(current.play);
  expect((await t.stored()).currentRound).toBe(2);
  expect(await t.historyText(t.sam)).not.toMatch(/flurry|keptFields|monk\//i);
});

test("after a build save, a public turn still rewinds and redoes without reinstating an expired Monk grant", async () => {
  const t = await monkTable(() => held(6, undefined, ["flurry"]));
  await t.advance();
  await t.activate("flurry", "strike");
  await t.advance();
  const id = await t.lastAction();
  const before = await t.sheet();
  await t.save(({ classes }) => ({
    levels: Array.from({ length: classes[0].level }, (_, index) => ({ level: index + 1, classId: classes[0].id, spells: [] })),
    progressionNotes: "After Flurry",
  }));
  const revised = await t.sheet();
  expect(revised.revisions.build).toBeGreaterThan(before.revisions.build);
  await t.change(id, "rewind");
  expect((await t.sheet()).play).toEqual(revised.play);
  expect((await t.stored()).currentTurn).toBe(1);
  await t.change(id, "redo");
  expect((await t.sheet()).play).toEqual(revised.play);
  expect((await t.stored()).currentTurn).toBe(2);
});

test("a private save answered after two hits cannot block Undo or reappear when the hit is redone", async () => {
  const t = await monkTable(() => held(14, "shadow", ["darkness", "disciplined"]));
  await t.activate("darkness", "cast");
  await t.send({ type: "setTempHp", values: { targetId: LIN, tempHp: 50, correction: true } });
  await t.send({ type: "damage", values: { targetId: LIN, amount: 28 } });
  await t.send({ type: "damage", values: { targetId: LIN, amount: 5 } });
  const id = await t.lastAction();
  await t.activate("concentration", "success");
  const after = await t.sheet();
  expect(after.play.monk?.effects[0].concentrationSaves).toEqual([10]);
  const undo = (await t.entries(t.gm, { mine: 0 })).find(row => row.operationId === id)?.correction;
  if (!undo?.ok) throw new Error(JSON.stringify(undo));
  expect(JSON.stringify(undo.preview)).not.toMatch(/keptFields|checks|monk\//i);
  expect(await t.correct(t.table, undo.preview)).toEqual({ success: true });
  const restored = await t.sheet();
  expect(restored.vitals.tempHp).toBe(22);
  expect(restored.play.monk).toEqual(after.play.monk);
  await t.change(id, "redo");
  expect((await t.sheet()).play.monk).toEqual(after.play.monk);
  expect((await t.sheet()).vitals.tempHp).toBe(17);
});

test("a new combat starts a fresh clock for the remaining duration of a precombat defense", async () => {
  const t = await protectedMonk();
  for (let step = 0; step < 5; step++) await t.advance();
  expect((await t.sheet()).play.monk?.effects[1]).toMatchObject({ key: "superior", rounds: 9, countedRound: 2 });
  await t.send(await reviewed(t.encounterId, "resetEncounter"));
  const released = await t.sheet();
  expect(released.context.authority.kind).toBe("persistent");
  expect(released.play.monk?.effects[1]).not.toHaveProperty("countedRound");
  await t.send({ type: "startCombat", values: {} });
  await t.advance();
  expect((await t.sheet()).play.monk?.effects[1]).toMatchObject({ key: "superior", rounds: 9, countedRound: 1 });
  for (let step = 0; step < 4; step++) await t.advance();
  expect((await t.sheet()).play.monk?.effects[1]).toMatchObject({ key: "superior", rounds: 8, countedRound: 2 });
});

test("at full HP and Focus a spent fourth-level slot still offers Metabolism on Start, exactly once", async () => {
  const allowance = counter("uncanny-metabolism", 1);
  const mark = pcSlotConversionMark({ resourceKey: "focus-points", slot: "recover",
    costs: [2, 3, 5, 6].map((points, index) => ({ points, level: [6, 7, 13, 19][index] })) });
  const t = await monkTable(() => {
    const build = held(19, "mystic", ["perfect", "casting", "metabolism",
      feature("exchange", { source: marked("exchange", mark) })]);
    build.classes[0].rules!.subclassSpellcasting = { ability: "wis", progression: "third", preparation: "prepared" };
    build.pools[0].recovery.push({ on: "initiative", kind: "floor", amount: 4, fromLevel: 15 },
      { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", healsLevelPlusDie: true });
    build.pools.push(allowance);
    return build;
  });
  const restart = async () => {
    await t.send(await reviewed(t.encounterId, "resetEncounter"));
    await t.send({ type: "startCombat", values: {} });
    return t.sheet();
  };
  const spend = async (poolId: string, amount: number) =>
    t.request({ kind: "spendPool", poolId, amount, expected: (await t.sheet()).revisions }).expect(200);
  await spend("slot:4", 1);
  const full = await restart();
  expect(full.vitals.currentHp).toBe(full.vitals.maxHp);
  expect(full.calculated.offers).toMatchObject([{ poolId: focusId, allowanceId: allowance.id, restores: 0, healing: { level: 19 } }]);
  const answer = { kind: "answerRecovery", allowanceId: allowance.id, accept: true, mysticSlot: "slot:4" };
  await t.request({ ...answer, accept: false, expected: full.revisions }).expect(409);
  await t.request({ ...answer, mysticSlot: "slot:3", expected: full.revisions }).expect(409);
  expect((await t.sheet()).play).toEqual(full.play);
  await spend(focusId, 2);
  await t.request({ ...answer, expected: full.revisions }).expect(409);
  const later = await t.sheet();
  await t.request({ ...answer, expected: later.revisions }).expect(200);
  const restored = await t.sheet();
  expect(restored.play.spent).toEqual({ [focusId]: 8, [allowance.id]: 1 });
  expect(restored.calculated.pools.find(row => row.id === "slot:4")?.current).toBe(1);
  expect(restored.calculated.offers).toEqual([]);
  await t.request({ ...answer, expected: restored.revisions }).expect(409);
  await spend(focusId, 10);
  const next = await restart();
  expect(next.calculated.pools.find(row => row.id === focusId)?.current).toBe(4);
  expect(next.calculated.offers).toEqual([]);
});

test("on a bound Monk, Deflect checks gear, marks the reaction and leaves the paid redirect optional", async () => {
  const t = await monkTable(() => held(8, undefined, ["deflect", "fall"]));
  const { client, request } = t;
  const start = await t.sheet();
  const direct = { kind: "monk", action: "deflect", option: "melee", incoming: 9, rolls: [5] } as const;
  await request({ ...direct, expected: start.revisions }).expect(409);
  const payment = { ...direct, rolls: [5], inventory: start.revisions.inventory };
  const press = { key: "deflect", payment };
  expect(await t.use(client, { key: "deflect" })).toMatchObject({ success: false });
  expect(await t.use(client, { ...press, key: "fall" })).toMatchObject({ success: false });
  expect(await t.use(client, { ...press, payment: { ...payment, inventory: payment.inventory + 1 } })).toMatchObject({ success: false });
  expect((await t.sheet()).play).toEqual(start.play);
  const signals: unknown[] = [];
  await new Promise(resolve => { client.socket.emit("pc-sheet:watch", { watchId: "lin", campaignId: t.campaign.id, entityId: t.lin }, resolve); });
  client.socket.on("pc-sheet:changed", (change: unknown) => signals.push(change));
  expect(await t.use(client, press)).toEqual({ success: true });
  await vi.waitFor(() => expect(signals).toEqual([{ reason: "sheet" }]));
  let blocked = await t.sheet();
  expect(blocked.context.authority).toMatchObject({ kind: "live", combat: { reactionSpent: true } });
  expect(blocked.play.monk?.effects.map(row => row.key)).toEqual(["redirect"]);
  expect(blocked.play.spent[focusId] ?? 0).toBe(0);
  expect(client.operations.at(-1)?.appliedEvents).toMatchObject([{ type: "namedReaction", values: { use: { costs: [] } } }]);
  expect(await t.historyText(t.sam)).not.toMatch(/redirect|melee hit|reduction/i);
  await t.apply("Used deflect");
  expect((await t.sheet()).play).toEqual(start.play);
  expect((await t.sheet()).context.authority).toMatchObject({ combat: { reactionSpent: false } });
  await t.apply("Used deflect");
  expect((await t.sheet()).play).toEqual(blocked.play);
  const offered = await t.preview("Used deflect");
  blocked = await t.sheet();
  const redirect = { kind: "monk", action: "redirectDamage", option: "redirect", rolls: [4, 6] };
  await request({ ...redirect, expected: blocked.revisions }).expect(200);
  const paid = await t.sheet();
  expect(paid.play.spent[focusId]).toBe(1);
  expect(paid.play.monk?.effects).toEqual([]);
  await request({ ...redirect, expected: paid.revisions }).expect(409);
  expect(await t.correct(client, offered)).toMatchObject({ success: false });
  expect((await t.entries(t.mira)).find(row => row.use)?.correction).toMatchObject({ ok: false, reason: "resource" });
  expect((await t.sheet()).play).toEqual(paid.play);
});

test("Shield ends an older Cloak of Shadows and reverses with it, without breaking Pass without Trace", async () => {
  const t = await monkTable(({ build: wizard }) => {
    const monk = held(11, "olderShadow", ["shadowArts", "oldCloak"]);
    return { ...monk, classes: [...wizard.classes, ...monk.classes], spellSources: wizard.spellSources };
  });
  await t.activate("shadowArts", "Pass without Trace");
  await t.activate("oldCloak", "hide");
  const active = await t.sheet();
  expect(active.play.monk?.effects.map(row => row.key)).toEqual(["shadowTrace", "oldCloak"]);
  expect(await t.use(t.client, { payment: slot })).toEqual({ success: true });
  const shielded = await t.sheet();
  expect(shielded.play.monk?.effects.map(row => row.key)).toEqual(["shadowTrace"]);
  expect(shielded.play.spent["slot:1"]).toBe(1);
  expect(await t.historyText(t.sam)).not.toMatch(/oldCloak|shadowTrace/i);
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(active.play);
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(shielded.play);
});

test("a Focus reaction and a Wizard slot undo and redo separately on the same character", async () => {
  const t = await monkTable(({ build: wizard }) => {
    const monk = held(6, "drunken", ["oldRedirect", "patient"]);
    return { ...monk, classes: [...wizard.classes, ...monk.classes], spellSources: wizard.spellSources };
  });
  const start = await t.sheet();
  const pay = { kind: "monk", inventory: start.revisions.inventory, action: "oldRedirect", option: "redirect", target: "Private mark" } as const;
  expect(await t.use(t.client, { key: "oldRedirect", payment: { kind: "pool", poolId: focusId } })).toMatchObject({ success: false });
  expect(await t.use(t.client, { key: "oldRedirect", payment: pay })).toEqual({ success: true });
  expect(await t.historyText(t.sam)).not.toContain("Private mark");
  const monk = await t.sheet();
  expect(monk.play.spent[focusId]).toBe(1);
  expect(await t.use(t.client, { payment: slot })).toEqual({ success: true });
  const both = await t.sheet();
  expect(both.play.spent["slot:1"]).toBe(1);
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(monk.play);
  await t.apply("Used oldRedirect");
  expect((await t.sheet()).play).toEqual(start.play);
  await t.apply("Used oldRedirect");
  await t.apply("Cast Shield");
  expect((await t.sheet()).play).toEqual(both.play);
});

test("a later Monk use survives Deflect undo, and a later build blocks an outdated redo", async () => {
  const t = await monkTable(() => held(6, undefined, ["deflect", "patient"]));
  const { revisions } = await t.sheet();
  expect(await t.use(t.client, { key: "deflect", payment: { kind: "monk", action: "deflect", option: "melee", incoming: 5,
    inventory: revisions.inventory, rolls: [2] } })).toEqual({ success: true });
  await t.request({ kind: "monk", action: "patient", option: "dodge", expected: (await t.sheet()).revisions }).expect(200);
  await t.apply("Used deflect");
  const changed = await t.sheet();
  expect(changed.play.monk?.last?.grant).toBe("patient");
  expect(changed.play.monk?.effects.map(row => row.key)).toEqual(["disengage", "dodge"]);
  expect(changed.play.spent[focusId]).toBe(1);
  const redo = await t.preview("Used deflect");
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, t.lin, held(6), changed.revisions.build + 1));
  expect(await t.correct(t.client, redo)).toMatchObject({ success: false });
  expect((await t.sheet()).play.spent[focusId]).toBe(1);
});
