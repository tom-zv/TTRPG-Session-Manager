import { expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { PcCastingPayment, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { catalogCasting } from "../pcPlayEntries.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { monkCastWarning } from "./concentration.js";
import { attempt, changed, classId, focusId, held, marked, play, sheetOf, use } from "./monk.testSupport.js";
import { castNeedsConcentration } from "../pcCastingTime.js";

const sourceId = "spell-source" as PcSpellSourceId;
const id = "spell" as PcSpellId;
const spell = (castingTime: string, concentration = false): PcSpell => ({
  id, name: "Spell", source: "XPHB", level: 0, ritual: true, availability: "alwaysPrepared",
  details: { castingTime, concentration, components: "V", range: "Self", duration: "1 minute", paragraphs: [] },
});
const cast = (sheet: PcSheet, payment: PcCastingPayment) =>
  applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId: id, payment, expected: sheet.revisions });

test.each([
  ["1 action", false, "atWill", false], ["1 action", true, "atWill", true], ["Action", false, "ritual", true],
  ["1 minute", false, "atWill", true], ["8 hours", false, "atWill", true], ["Action or 8 hours", false, "atWill", false],
] as const)("%s, concentration %s, paid with %s checks the actual cast", (time, concentration, kind, replace) => {
  const build = held(17, "shadow", ["darkness", "cloak"]);
  build.spellSources = [{ id: sourceId, origin: { name: "Another class" }, spells: [spell(time, concentration)] }];
  const sheet = use(use(sheetOf(build, {}, ["monk", "cast"]), "cloak", "shroud"), "darkness", "cast");
  const result = cast(sheet, { kind });
  expect(result.ok).toBe(true);
  if (!result.ok || !result.cast) throw new Error("Expected a cast");
  const warning = monkCastWarning(sheet, sheet.calculated.spells[0], result.cast);
  expect(warning).toBe(replace ? "Ends Darkness" : undefined);
  const play = result.change.play ?? sheet.play;
  expect(play.monk?.effects.map(row => row.key)).toEqual(replace ? ["cloak"] : ["cloak", "darkness"]);
  expect(result.revisions.play).toBe(sheet.revisions.play + Number(replace));
});

test("a hidden link never uses a visible namesake, and a sheet without a link still resolves by name and book", () => {
  const visible: SpellSummary = {
    id: 1, name: "Spell", source: "XPHB", level: 0, school: "evocation", ritual: false, concentration: true,
    castingTime: "Action", castingUnit: "action", components: { v: true, s: false, m: false },
    classes: ["wizard"], damageTypes: [], saves: [], aliases: [],
  };
  const rules = { catalog: catalogCasting([visible]) };
  const view = { ...spell("Action"), details: undefined, sourceId, eligible: true, prepared: true, canPrepare: false, proficiency: 3 };
  const payment = { payment: { kind: "atWill" }, castLevel: 0 } as const;
  expect(castNeedsConcentration(view, payment, rules)).toBe(true);
  expect(castNeedsConcentration({ ...view, source: "PHB" }, payment, rules)).toBe(false);
  expect(castNeedsConcentration({ ...view, spellId: 2 }, payment, rules)).toBe(false);
  expect(castNeedsConcentration({ ...view, spellId: 1, name: "Old name" }, payment, rules)).toBe(true);
  expect(castNeedsConcentration({ ...view, ...spell("Action", false) }, payment, rules)).toBe(false);
});

test("a Shadow Arts spell from the ordinary sheet consumes exactly two Focus and replaces the aura", () => {
  const build = held(17, "olderShadow", ["shadowArts"]);
  build.classes[0].origin.catalogId = build.pools[0].source.catalogId = 10;
  build.classes[0].subclass = { ...marked("olderShadow", pcSpellMark(id, "test", 3, "classLevel")), catalogId: 77, choices: [] };
  build.spellSources = [{
    id: sourceId, origin: { name: "Way of Shadow", catalogId: 77 },
    spells: [{ id, name: "Darkness", level: 2, source: "PHB", availability: "alwaysPrepared", withSlot: false,
      binding: { kind: "resource", resourceKey: "ki-points", amount: 2, classId } }],
  }];
  const sheet = use(sheetOf(build, {}, ["monk", "cast"]), "shadowArts", "Pass without Trace");
  const ordinary = cast(sheet, { kind: "resource", poolId: focusId });
  if (!ordinary.ok) throw new Error(JSON.stringify(ordinary.issue));
  expect(ordinary).toMatchObject({ ok: true, change: { play: { spent: { [focusId]: 4 },
    monk: { effects: [{ key: "shadowDark", grant: "shadowArts", rounds: 100 }] } } } });
});

test.each([["Major Image", "XPHB", 4], ["Major Image", "PHB", 6], ["Bestow Curse", "XPHB", 5]] as const)(
  "%s (%s) drops Concentration at slot %i only on that linked spell", (name, source, rank) => {
    const view = { ...spell("Action", true), name, source, spellId: 123, level: 3, sourceId, eligible: true, prepared: true, canPrepare: false, proficiency: 5 };
    const payment = { kind: "slot", poolId: "slot:5" } as const;
    expect(castNeedsConcentration(view, { payment, castLevel: rank - 1 })).toBe(true);
    expect(castNeedsConcentration(view, { payment, castLevel: rank })).toBe(false);
    expect(castNeedsConcentration({ ...view, spellId: undefined }, { payment, castLevel: rank })).toBe(true);
  },
);

test("mixed time and a fast ritual still respect the spell’s own requirement", () => {
  const view = { ...spell("Action or 8 hours"), sourceId, eligible: true, prepared: true, canPrepare: false, proficiency: 5 };
  expect(castNeedsConcentration(view, { payment: { kind: "atWill" }, castLevel: 3 }, { longCast: true })).toBe(true);
  const ritual = { payment: { kind: "ritual" }, castLevel: 1 } as const;
  expect(castNeedsConcentration(view, ritual, { fastRitual: true })).toBe(false);
  expect(castNeedsConcentration({ ...view, ...spell("Action", true) }, ritual, { fastRitual: true })).toBe(true);
  expect(castNeedsConcentration({ ...view, ...spell("1 minute") }, ritual, { fastRitual: true })).toBe(true);
});

const damage = (sheet: PcSheet, amount: number) =>
  changed(sheet, applyPcSheetCommand(sheet, { kind: "damage", expected: sheet.revisions, amount }));
const checks = (sheet: PcSheet) => sheet.play.monk?.effects.find(row => row.key === "darkness")?.concentrationSaves;

test("every hit queues a separate DC, including temporary HP, capped at 30. Success clears one, failure ends only the spell", () => {
  const build = held(17, "shadow", ["darkness", "cloak"]);
  const start = sheetOf(build, { play: play({ tempHp: 110 }) }, ["monk", "damage", "setHp"]);
  const dark = use(use(start, "cloak", "shroud"), "darkness", "cast");
  const first = damage(dark, 27);
  const more = damage(damage(first, 5), 71);
  expect(first.vitals.tempHp).toBe(83);
  expect(checks(first)).toEqual([13]);
  expect(checks(more)).toEqual([13, 10, 30]);
  expect(checks(damage(more, 0))).toEqual(checks(more));
  const fixed = changed(more, applyPcSheetCommand(more, { kind: "setHp", hp: 16, expected: more.revisions }));
  expect(checks(fixed)).toEqual(checks(more));
  const okay = use(fixed, "concentration", "success");
  expect(checks(okay)).toEqual([10, 30]);
  const fail = use(okay, "concentration", "failure");
  expect(fail.play.monk?.effects.map(row => row.key)).toEqual(["cloak"]);
  expect(attempt(fail, "concentration", "success").ok).toBe(false);
  expect(damage(okay, 24).play.monk?.effects).toEqual([]);
  expect(checks(use(okay, "darkness", "cast"))).toBeUndefined();
});

test("Disciplined Survivor can reroll one failed concentration save for one Focus and must use the result", () => {
  const build = held(17, "shadow", ["darkness", "disciplined"]);
  const start = sheetOf(build, { play: play({ tempHp: 50 }) }, ["monk", "damage"]);
  const hit = damage(use(start, "darkness", "cast"), 30);
  const failed = use(hit, "concentration", "roll", { rolls: [1] });
  expect(checks(failed)).toEqual([15]);
  expect(attempt(failed, "concentration", "roll", { rolls: [20] }).ok).toBe(false);
  expect(failed.play.spent[focusId]).toBe(1);
  const rerolled = use(failed, "concentration", "reroll", { rolls: [20] });
  expect(rerolled.play.spent[focusId]).toBe(2);
  expect(rerolled.play.monk?.effects.map(row => row.key)).toEqual(["darkness"]);
  expect(checks(rerolled)).toBeUndefined();
  expect(attempt(rerolled, "concentration", "reroll", { rolls: [20] }).ok).toBe(false);
  const lost = use(failed, "concentration", "reroll", { rolls: [1] });
  expect(lost.play.spent[focusId]).toBe(2);
  expect(lost.play.monk?.effects).toEqual([]);
});
