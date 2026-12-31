import { expect, test } from "vitest";
import type { PcBuild, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "../pcResources.js";
import { counter, id, run, src } from "../pcDruid/fixture.testSupport.js";
import { changed } from "../pcMonk/monk.testSupport.js";
import { replacesConcentration } from "../pcCastingTime.js";
import { INNERVATE_SLOT } from "../pcDruid/innervate.js";
import { SPELL_RECALL_MARK } from "../pcSpellRecall.js";
import { wizardCastingTime } from "./cast.js";
import { classId, wizardBuild, wizardPlay, wizardSheet } from "./fixtures.testSupport.js";
import { portentDice, wardPool } from "./pools.js";

test("Ward absorbs a hit before temporary HP", () => {
  const start = wizardSheet(wizardBuild("abjurer", ["ward", "arcane-ward", 1]), wizardPlay({}, {
    tempHp: 60, spent: { [counter("arcane-ward")]: 1 },
  }));
  const ward = (sheet: PcSheet) => wardPool(sheet, start.build.classes[0])?.current;
  expect(ward(start)).toBe(32);
  const stopped = run(start, { kind: "damage", amount: 5 });
  expect([ward(stopped), stopped.vitals.tempHp]).toEqual([27, 60]);
  const hit = run(stopped, { kind: "damage", amount: 52 });
  expect([ward(hit), hit.vitals.tempHp]).toEqual([0, 35]);
});

test.each([[1, false, 1], [4, false, 2], [4, true, 3], [1e9, true, 3]])(
  "a Portent counter set to %i (Greater Portent %s) gives %i dice, each used once", (capacity, greater, count) => {
    const build = wizardBuild("diviner", ["portent", "portent", capacity], ...(greater ? ["greaterPortent" as const] : []));
    delete build.pools[0].scaling;
    const start = wizardSheet(build, wizardPlay({}));
    const slept = applyPcSheetCommand(start, { kind: "rest", rest: { kind: "long", completed: true }, expected: start.revisions }, { rollDie: () => 7 });
    if (!slept.ok) throw new Error(JSON.stringify(slept.issue));
    expect(slept.change.play?.wizards?.[0].portent).toEqual(Array(count).fill(7));
    const rolls = [3, 11, 18].slice(0, count);
    const use = (sheet: PcSheet, index: number) => run(sheet, { kind: "wizard", classId, action: { kind: "portent", index } });
    let sheet = run(start, { kind: "wizard", classId, action: { kind: "recordPortent", rolls } });
    const used: number[] = [];
    for (let left = count; left > 0; left--) {
      expect(portentDice(sheet, build.classes[0])?.left).toBe(left);
      used.push(sheet.play.wizards![0].portent![0]);
      sheet = use(sheet, 0);
    }
    expect(used.sort((a, b) => a - b)).toEqual(rolls);
    expect(() => use(sheet, 0)).toThrow();
  });

test("reading a scroll uses it up and closes the choices of the last rest", () => {
  const scrolls = ["Mending", "Magic Missile"].map((name, level) => ({ name, level, casterLevel: 17, count: 1 }));
  const sheet = wizardSheet(wizardBuild("war"), wizardPlay({ scrolls, prepare: "long", cantrip: true }));
  const read = run(sheet, { kind: "wizard", classId, action: { kind: "useScroll", index: 0 } });
  expect(read.play.wizards).toEqual([{ classId, scrolls: [scrolls[1]] }]);
});

const ritual: PcSpell = {
  name: "Comprehend Languages", source: "XPHB", id: id("ritual"), spellId: 838, level: 1, ritual: true,
  availability: "alwaysPrepared", inSpellbook: true, magic: { school: "divination", damage: [], castingUnit: "action" },
};
function addBook(build: PcBuild, spell: PcSpell) {
  build.classes[0].spellcasting = "full";
  build.spellSources.push({ id: src, classId, origin: build.classes[0].origin, ability: "int", spells: [spell] });
  return build;
}

test("Spell Recall on an Innervate gift does not refund an ordinary level 4 slot or spend Arcane Recovery", () => {
  const build = addBook(wizardBuild("abjurer"), ritual);
  build.classes[0].level = 19;
  const name = "Boon of Spell Recall";
  build.features.push({ id: "recall" as PcBuild["features"][number]["id"], category: "feat", name,
    choices: [], paragraphs: [], source: { name, applied: [SPELL_RECALL_MARK] } });
  const start = wizardSheet(build, wizardPlay({}, { spent: { "slot:4": 1 } }), {}, ["druid", "cast", "rest"]);
  const received = run(start, { kind: "druid", action: { kind: "receiveInnervate", confirmed: true } });
  const payment = { kind: "slot", poolId: INNERVATE_SLOT } as const;
  const request = { kind: "cast", sourceId: src, spellId: ritual.id, payment, expected: received.revisions } as const;
  const attempt = (roll: number) => applyPcSheetCommand(received, request, { rollDie: () => roll });
  const kept = changed(received, attempt(4));
  expect(kept.play.spent).toEqual({ "slot:4": 1 });
  expect(kept.play.spellRecall).toMatchObject({ spell: ritual.id, slotLevel: 4, retained: true });
  expect(kept.calculated.pools.find(row => row.id === INNERVATE_SLOT)?.current).toBe(1);
  const spent = changed(received, attempt(2));
  expect(spent.calculated.pools.some(row => row.id === INNERVATE_SLOT)).toBe(false);
  const recover = (poolId: "slot:4" | typeof INNERVATE_SLOT) => applyPcSheetCommand(spent, {
    kind: "rest", expected: spent.revisions,
    rest: { kind: "short", completed: true, arcaneRecovery: { classId, slots: [{ poolId, amount: 1 }] } },
  });
  expect(recover(INNERVATE_SLOT).ok).toBe(false);
  const fresh = changed(spent, recover("slot:4"));
  expect(fresh.play.spent["slot:4"]).toBeUndefined();
  expect(fresh.play.spent[INNERVATE_SLOT]).toBe(1);
  expect(fresh.calculated.pools.find(row => row.kind === "arcaneRecovery")?.current).toBe(0);
});

const payment = { kind: "ritual" } as const;
const wizard = { classId, fastRitual: true } as const;
test.each([
  ["Action", false, false], ["Action", true, true], ["1 minute", false, true],
] as const)("a paid Scribes ritual with linked time %s and concentration %s checks the spell's own timing", (castingTime, concentration, ends) => {
  const build = addBook(wizardBuild("scribes", ["awakened", "awakened-spellbook", 1]), ritual);
  const sheet = wizardSheet(build, wizardPlay({}));
  const rules = { catalog: () => ({ castingTime, concentration }) };
  const command = { kind: "cast", spellId: ritual.id, sourceId: src, payment, wizard, expected: sheet.revisions } as const;
  const [spell] = sheet.calculated.spells;
  const timing = wizardCastingTime(sheet, spell, payment, wizard, rules);
  expect(replacesConcentration(timing)).toBe(ends);
  const preview = previewPcSheetCommand(sheet, command, rules);
  const result = applyPcSheetCommand(sheet, command, { castRules: rules });
  expect(preview).toEqual(result);
  const after = changed(sheet, result);
  expect(after.play.spent[counter("awakened-spellbook")]).toBe(1);
  expect(wizardCastingTime(after, spell, payment, wizard, rules).longCast).toBe(true);
  expect(applyPcSheetCommand(after, { ...command, expected: after.revisions }, { castRules: rules }).ok).toBe(false);
  expect(wizardCastingTime(sheet, spell, payment, undefined, { ...rules, fastRitual: true }).longCast).toBe(true);
});
