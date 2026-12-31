import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { PcBuild, PcFeature, PcSpell, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { classId, focusId, held, marked } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import * as recall from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { CAPTAIN, LIN, ORIN, useTable } from "../../fixtures/useTable.js";
import { rebuild } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { castOf, printedSpell } from "../../support/useIntent.js";

// What a use starts on the caster's own sheet, and what a printed spell leaves for a later one.

afterEach(() => vi.restoreAllMocks());

/** A Shadow Monk who casts Darkness from the subclass, for one Focus Point. */
function shadow(build: PcBuild) {
  const monk = held(5, "shadow", ["darkness"]);
  const id = "monk-darkness" as PcSpell["id"];
  const known = build.spellSources[0].spells.find(spell => spell.name === "Darkness")!;
  monk.classes[0].origin = { ...monk.classes[0].origin, catalogId: 10, choices: [] };
  monk.pools[0].source = { ...monk.pools[0].source, catalogId: 10, choices: [] };
  monk.classes[0].subclass = { ...marked("shadow", pcSpellMark(id, "test", 3, "classLevel")), catalogId: 77, choices: [] };
  build.classes.push(...monk.classes);
  build.features.push(...monk.features);
  build.pools.push(...monk.pools);
  build.spellSources.push({ id: "shadow" as PcSpellSource["id"], origin: { name: "Shadow", catalogId: 77 }, spells: [
    { ...known, id, withSlot: false, binding: { kind: "resource", resourceKey: "focus-points", amount: 1, classId } }] });
}

test("a Monk's own Darkness follows the effect the cast put on the board", async () => {
  const t = await useTable();
  await rebuild(t.lin, shadow);
  const mine = async () => (await t.sheet()).play.monk?.effects ?? [];
  const darkness = async () => t.request({ ...await castOf(await t.sheet(), "monk-darkness"), payment: { kind: "cast", casting: { kind: "resource", poolId: focusId } },
    rows: [t.row(LIN)], effect: { kind: "spell" } });
  const cast = await t.accept(await darkness());
  const [{ id }] = (await t.stored()).effects!.applications;
  expect(await mine()).toMatchObject([{ key: "darkness", boardLink: id }]);
  expect(await t.left(focusId)).toBe(4);

  // Undo and Redo take the point, the effect and the link with them.
  expect(await t.undo(cast)).toBe(true);
  expect([await mine(), await t.effects(), await t.left(focusId)]).toEqual([[], [], 5]);
  expect(await t.undo(cast)).toBe(true);
  expect(await mine()).toMatchObject([{ key: "darkness", boardLink: id }]);

  // One hit asks for one save, on the board.
  await t.send({ type: "damage", values: { targetId: LIN, amount: 4, source: { kind: "combatant", instanceId: CAPTAIN } } });
  expect((await t.stored()).effects!.pending).toMatchObject([{ reason: "concentration", instanceId: LIN }]);
  expect((await mine())[0]).not.toHaveProperty("concentrationSaves");

  // Cast again over itself, the new one is linked to the new effect.
  const again = await darkness();
  again.intent.replaces = await t.held();
  await t.accept(again);
  const [{ id: second, revision }] = (await t.stored()).effects!.applications;
  expect(second).not.toBe(id);
  expect(await mine()).toMatchObject([{ key: "darkness", boardLink: second }]);
  await t.send({ type: "effect", values: { type: "remove", applicationId: second, revision } });
  expect(await mine()).toEqual([]);
});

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
    rows: [t.row(CAPTAIN, "landed")], totals: [{ step: 0, result: 0, amount: 12 }], effect: { kind: "spell" } }, { defenses: t.plain([0, CAPTAIN]) }), t.table);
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
    totals: [{ step: 0, result: 0, amount: 2 }], effect: { kind: "spell" } }, { saveDc: 11, defenses: t.plain([0, CAPTAIN], [0, ORIN]) }), t.table);
  const blade: UseActionRequest = t.request({ actor: t.copy(CAPTAIN), source: { kind: "creatureAction", section: "action", name: "Blade" }, payment: { kind: "none" }, rows: [t.row(ORIN, "resisted")] });
  const swing = await t.accept(blade, t.table);
  expect(await riders()).toEqual([["guidingBolt", CAPTAIN], ["viciousMockery", ORIN]]);
  expect(await t.undo(swing, true)).toBe(true);
  expect(await riders()).toEqual([["guidingBolt", CAPTAIN], ["viciousMockery", CAPTAIN, ORIN]]);
});
