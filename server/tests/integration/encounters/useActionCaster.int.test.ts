import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { PcFeature, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { ARTIFICER_MARK } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { PSIONIC_SORCERY_MARK } from "shared/domain/encounters/dnd5e/pcPsionicSorcery.js";
import { pcSpellKey, pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import * as recall from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { blade, CAPTAIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { rebuild } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { castOf, printedSpell } from "../../support/useIntent.js";

// What a use leaves on the caster's own sheet, and what a printed spell leaves for a later one.

afterEach(() => vi.restoreAllMocks());

test("a slot that Spell Recall gives back still paid for the cast", async () => {
  const t = await useTable();
  await rebuild(t.lin, build => {
    build.classes[0].level = 19;
    build.features.push({ id: "recall" as PcFeature["id"], name: "Recall", category: "feat", source: { name: "Recall", applied: [recall.SPELL_RECALL_MARK] }, choices: [], paragraphs: [] });
  });
  const roll = vi.fn(() => 1);
  const resolve = recall.pcResolveSpellRecall;
  vi.spyOn(recall, "pcResolveSpellRecall").mockImplementation((build, before, after, pool, revision, spell, draw) =>
    resolve(build, before, after, pool, revision, spell, draw && roll));
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const operation = await t.accept(t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }] }));
  const stand = async () => [(await t.member(ORIN)).currentHp, await t.left("slot:1"), (await t.sheet()).play.spellRecall?.retained];
  expect(await stand()).toEqual([14, 4, true]);
  expect(await t.undo(operation)).toBe(true);
  expect(await stand()).toEqual([5, 4, undefined]);
  expect(await t.undo(operation)).toBe(true);
  expect(await stand()).toEqual([14, 4, true]);
  expect(roll).toHaveBeenCalledTimes(1);
});

test("an Artificer casts from the use form with the focus it names, and one the sheet refuses takes nothing", async () => {
  const t = await useTable();
  await rebuild(t.lin, build => { build.classes[0].origin = { name: "Artificer", book: "EFA", applied: [ARTIFICER_MARK + "printed"] }; });
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const mend = (focus: string) => t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 9 }],
    payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:1" as never }, artificer: { focus } } });
  const stand = async () => [(await t.member(ORIN)).currentHp, await t.left("slot:1")];

  expect(await t.apply(mend("no-longer-in-gear"))).toMatchObject({ success: false, error: expect.stringContaining("Check the focus for this spell.") as string });
  expect(await stand()).toEqual([5, 4]);
  const operation = await t.accept(mend("held:tinker's tools"));
  expect(await stand()).toEqual([14, 3]);
  // The focus is the caster's own matter.
  expect(await t.historyText(t.sam)).not.toMatch(/held:|artificer/);
  expect(await t.undo(operation)).toBe(true);
  expect(await stand()).toEqual([5, 4]);
});

const book = join(pinnedData, "spells/spells-xphb.json");
test.skipIf(!existsSync(book))("a printed rider waits for the next attack on its target, and comes back with an Undo", async () => {
  const t = await useTable();
  const rows = parse5eToolsSpells(JSON.parse(readFileSync(book, "utf8"))).filter(row => row.source === "XPHB" && ["Guiding Bolt", "Vicious Mockery"].includes(row.name as string));
  const { results } = await import5eToolsSpells(rows);
  const printed = (name: string) => results.find(row => row.name === name)!.spellId!;
  await rebuild(t.lin, build => { build.spellSources[0].spells.push(printedSpell("bolt", "Guiding Bolt", 1, printed("Guiding Bolt")),
    printedSpell("mockery", "Vicious Mockery", 0, printed("Vicious Mockery"))); });
  const riders = async () => ((await t.stored()).effects?.applications ?? []).map(({ cast, recipients }) => [cast?.name, ...recipients.map(row => row.instanceId)]);
  const stand = async () => [(await t.member(CAPTAIN)).currentHp, await t.left("slot:1"), await riders()];

  const bolt = await t.accept(t.request({ ...await castOf(await t.sheet(), "bolt", "slot:1" as never),
    rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 12 }], effect: { kind: "own" } }, { defenses: t.plain([0, CAPTAIN]) }), t.table);
  expect(await stand()).toEqual([18, 3, [["guidingBolt", CAPTAIN]]]);
  expect(await t.undo(bolt, true)).toBe(true);
  expect(await stand()).toEqual([30, 4, []]);
  expect(await t.undo(bolt, true)).toBe(true);
  expect(await stand()).toEqual([18, 3, [["guidingBolt", CAPTAIN]]]);

  // A miss uses it up as well.
  const ray = await t.accept(t.cast("rays", { rows: [t.row(CAPTAIN, "resisted")] }), t.table);
  expect(await riders()).toEqual([]);
  expect(await t.undo(bolt, true)).toMatchObject({ ok: false, reason: "dependency", blockerId: ray });
  expect(await t.undo(ray, true)).toBe(true);
  expect(await stand()).toEqual([18, 3, [["guidingBolt", CAPTAIN]]]);

  // One attacker spends only their own part of what two of them got.
  await t.accept(t.request({ ...await castOf(await t.sheet(), "mockery"), rows: [t.row(CAPTAIN, "landed"), t.row(ORIN, "landed")],
    totals: [{ step: 0, result: 0, amount: 2 }], effect: { kind: "own" } }, { saveDc: 11, defenses: t.plain([0, CAPTAIN], [0, ORIN]) }), t.table);
  const attack: UseActionRequest = t.request({ actor: t.copy(CAPTAIN), source: blade, payment: { kind: "none" }, rows: [t.row(ORIN, "resisted")] });
  const swing = await t.accept(attack, t.table);
  expect(await riders()).toEqual([["guidingBolt", CAPTAIN], ["viciousMockery", ORIN]]);
  expect(await t.undo(swing, true)).toBe(true);
  expect(await riders()).toEqual([["guidingBolt", CAPTAIN], ["viciousMockery", CAPTAIN, ORIN]]);
});

test("an exchanged Psionic Spell is cast in a fight with Sorcery Points and restored on Undo, while a departed spell is refused", async () => {
  const t = await useTable();
  const pointsId = "sorcery-points" as PcManualPoolId;
  const choiceKey = "spells-1-known-5-1";
  const line = pcSpellKey(`200:spell:choice.${choiceKey}.burst`, "spells-1", undefined, undefined);
  await rebuild(t.lin, build => {
    const entry = build.classes[0];
    const burst = build.spellSources[0].spells.find(spell => spell.id === "burst")!;
    entry.level = 6;
    entry.origin = { ...entry.origin, name: "Sorcerer", catalogId: 100, choices: [] };
    entry.subclass = {
      name: "Aberrant Mind", catalogId: 200,
      choices: [{ key: choiceKey, selections: [{ key: "pick-1", label: burst.name, spellId: burst.spellId }] }],
      applied: [pcSpellMark(burst.id, line, 5, "classLevel", choiceKey)],
    };
    build.features.push({
      id: "psionic-sorcery" as PcFeature["id"], name: "Psionic Sorcery", category: "subclass", classId: entry.id,
      source: { name: "Psionic Sorcery", catalogId: 201, applied: [PSIONIC_SORCERY_MARK] }, choices: [], paragraphs: [],
    });
    build.pools.push({
      id: pointsId, label: "Sorcery Points", resourceKey: "sorcery-points", capacity: 0,
      scaling: { kind: "formula", by: "classLevel", factor: 1, classId: entry.id },
      source: { name: "Sorcerer", catalogId: 100 }, recovery: [{ on: "long", kind: "all" }],
    });
  });
  await t.send({ type: "setCurrentHp", values: { targetId: ORIN, hp: 5 } });
  const withPoints = { kind: "cast" as const, casting: { kind: "resource" as const, poolId: pointsId } };
  const stand = async () => [(await t.member(CAPTAIN)).currentHp, await t.left(pointsId)];

  // A spell that left Psionic Spells (held on the class source without an active subclass grant mark) cannot be paid with Sorcery Points.
  expect(await t.apply(t.cast("mend", { rows: [t.row(ORIN)], totals: [{ step: 0, result: 0, amount: 7 }], payment: withPoints }))).toMatchObject({ success: false });
  expect(await stand()).toEqual([30, 6]);

  // The exchanged level-3 spell spends 3 Sorcery Points, and Undo/Redo restores and reapplies both points and HP.
  const operation = await t.accept(t.cast("burst", { rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 12 }], payment: withPoints }, { saveDc: 11, defenses: t.plain([0, CAPTAIN]) }), t.table);
  expect(await stand()).toEqual([18, 3]);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await stand()).toEqual([30, 6]);
  expect(await t.undo(operation, true)).toBe(true);
  expect(await stand()).toEqual([18, 3]);
});
