import { expect, test } from "vitest";
import type { PcBuild, PcSheet, PcSheetCommand, PcSpell } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "../pcResources.js";
import { cast, counter, druidFixture, id, run, src, summonerFixture } from "../pcDruid/fixture.testSupport.js";
import { changed } from "../pcMonk/monk.testSupport.js";
import { replacesConcentration } from "../pcCastingTime.js";
import { commandCastingTime, concentrationWarning } from "../pcConcentration.js";
import { INNERVATE_SLOT } from "../pcDruid/innervate.js";
import { SPELL_RECALL_MARK } from "../pcSpellRecall.js";
import { pcBoardArmor } from "../pcBoardArmor.js";
import { wizardCastingTime } from "./cast.js";
import { classId, wizardBuild, wizardPlay, wizardSheet, wolf } from "./fixtures.testSupport.js";
import { requiresWizardBoard } from "./live.js";
import { wardPool } from "./pools.js";

function combine(build: PcBuild, ...others: PcBuild[]) {
  for (const other of others) {
    build.classes.push(...other.classes);
    build.features.push(...other.features);
    build.pools.push(...other.pools);
    build.spellSources.push(...other.spellSources);
  }
  return build;
}

function mixedCaster(build: PcBuild, wizard: Parameters<typeof wizardPlay>[0] = {}, input: Parameters<typeof wizardSheet>[2] = {}) {
  const druid = summonerFixture(druidFixture(3));
  const sheet = wizardSheet(combine(build, druid.build), wizardPlay(wizard, {
    tempHp: 60, druid: druid.play.druid, spent: { [counter("arcane-ward")]: 1 },
  }), input, ["cast", "druid", "wizard", "wizardVolume", "damage"]);
  return { ...sheet, druidCalls: druid.druidCalls };
}
const summon = (sheet: PcSheet) => run(sheet, cast("beast", { kind: "slot", poolId: "slot:2" }));

test("Ward precedes each Druid concentration check, including damage to temporary HP", () => {
  const start = mixedCaster(wizardBuild("abjurer", ["ward", "arcane-ward", 1]));
  const saves = ({ play }: PcSheet) => play.druid?.call?.concentrationSaves;
  const active = summon(start);
  const ward = (sheet: PcSheet) => wardPool(sheet, start.build.classes[0])?.current;
  expect(ward(active)).toBe(32);
  const stopped = run(active, { kind: "damage", amount: 5 });
  expect(ward(stopped)).toBe(27);
  expect(stopped.vitals.tempHp).toBe(60);
  expect(saves(stopped)).toBeUndefined();
  const hit = run(stopped, { kind: "damage", amount: 52 });
  expect(ward(hit)).toBe(0);
  expect(hit.vitals.tempHp).toBe(35);
  expect(saves(hit)).toEqual([12]);
  expect(saves(run(hit, { kind: "damage", amount: 30 }))).toEqual([12, 15]);
});

test("Switching from a summon to density to another summon retires each former owner", () => {
  const start = mixedCaster(wizardBuild("graviturgy", "density"));
  const called = summon(start);
  expect(called.play.druid?.call?.kind).toBe("beast");
  const dense = run(called, { kind: "wizard", classId, action: { kind: "density", effect: "heavy" } });
  expect(dense.play.wizards?.[0]?.density).toBe("heavy");
  expect(dense.play.druid?.call).toBeUndefined();
  expect(dense.play.druid?.clocks?.some(clock => clock.effect === "call")).toBeFalsy();
  const next = summon({ ...dense, druidCalls: start.druidCalls });
  expect(next.play.wizards?.[0]?.density).toBeUndefined();
  expect(next.play.druid?.call?.kind).toBe("beast");
});

test("a second Overchannel checks the remaining Druid spell once after backlash", () => {
  const build = wizardBuild("evoker", "overchannel");
  const sourceId = "wizard-book" as typeof src;
  const spellId = id("missile");
  build.classes[0].spellcasting = "full";
  build.spellSources.push({ id: sourceId, classId, origin: build.classes[0].origin, ability: "int", spells: [{
    name: "Magic Missile", source: "XPHB", id: spellId, spellId: 233, level: 1, availability: "alwaysPrepared", inSpellbook: true,
    magic: { school: "evocation", damage: ["force"], castingUnit: "action" },
  }] });
  const start = mixedCaster(build);
  const active = summon(start);
  const channel = (sheet: PcSheet) => changed(sheet, applyPcSheetCommand(sheet, {
    kind: "cast", sourceId, spellId, payment: { kind: "slot", poolId: "slot:1" }, expected: sheet.revisions,
    wizard: { classId, overchannel: true },
  }, { rollDie: sides => sides }));
  const first = channel(active);
  expect(first.vitals.tempHp).toBe(60);
  const second = channel(first);
  expect(second.vitals.tempHp).toBe(36);
  expect(second.play.druid?.call?.concentrationSaves).toEqual([12]);
});

test("Durable Magic follows the actual Druid spell through dismissal, with no second concentration flag", () => {
  const sheet = mixedCaster(wizardBuild("war", "durableMagic"));
  const active = summon(sheet);
  const values = ({ calculated }: PcSheet) => [calculated.ac.total, calculated.saves.wis.derived];
  expect(values(active)).toEqual(values(sheet).map(n => n + 2));
  expect(pcBoardArmor(active)).toBe(active.calculated.ac.total);
  expect(active.play.wizards?.[0]?.concentrating).toBeUndefined();
  // The spell still owns its checks before a public link exists. A legacy
  // manual marker must neither replace its warning nor supply the bonus.
  const live = wizardSheet(active.build, { ...active.play, wizards: [{ classId, concentrating: true }] }, {
    context: { ...active.context, authority: { kind: "live", encounterId: 1, instanceId: 0, operationVersion: 2,
      vitals: active.vitals, combat: { reactionSpent: false, conditions: [], deathSaveSuccesses: 0,
        deathSaveFailures: 0, isConcentrating: false } } },
  });
  expect(values(live)).toEqual(values(active));
  expect(concentrationWarning(live)).toBe("Ends Summon Beast");
  const manual = { kind: "wizard", classId, action: { kind: "concentrate", active: false }, expected: active.revisions } as const;
  expect(applyPcSheetCommand(active, manual).ok).toBe(false);
  const ended = run(active, { kind: "druid", action: { kind: "endCall" } });
  expect(values(ended)).toEqual(values(sheet));
  expect(pcBoardArmor(ended)).toBeUndefined();
});

test("Arcane Deflection restricts paid class casts and scrolls without blocking recorded cantrips", () => {
  const build = wizardBuild("war", "deflection");
  const scrolls = ["Mending", "Magic Missile"].map((name, level) => ({ name, level, casterLevel: 17, count: 1 }));
  const sheet = wizardSheet(build, wizardPlay({ deflection: "armor", scrolls, prepare: "long", cantrip: true }), {}, ["wizard"]);
  const no = { ok: false, issue: { message: expect.stringContaining("Arcane Deflection") } };
  const spend = (index: number) => ({ kind: "wizard", classId, action: { kind: "useScroll", index }, expected: sheet.revisions } as const);
  expect(applyPcSheetCommand(sheet, spend(1))).toMatchObject(no);
  const paid = changed(sheet, applyPcSheetCommand(sheet, spend(0)));
  expect(paid.play.wizards?.[0]?.scrolls).toEqual([scrolls[1]]);
  expect(paid.play.wizards?.[0]?.prepare).toBeUndefined();
  expect(paid.play.wizards?.[0]?.cantrip).toBeUndefined();
});

test("item level and timing are read from the selected catalog spell when the item has no override", () => {
  const build = wizardBuild("war", "deflection", "durableMagic");
  const make = (restricted: boolean) => wizardSheet(build, wizardPlay({ concentrating: true, deflection: restricted ? "save" : undefined }), {
    inventory: [{ rowId: "staff", itemId: 32, name: "Staff", quantity: 1, rules: { category: "staff",
      effects: ["Mending", "Shield"].map(name => ({ kind: "spell", name, source: "XPHB", requires: "carried", cost: { kind: "atWill" } } as const)) } }],
  }, ["castItem"]);
  const rules = { catalog: ({ name }: { name: string }) => name === "Mending"
    ? { level: 0, concentration: false, castingTime: "1 minute" }
    : { level: 1, concentration: false, castingTime: "Reaction" } };
  const castFromStaff = (sheet: PcSheet, name: string) => {
    const request = { kind: "castItem", expected: sheet.revisions, name, rowId: "staff", payment: { kind: "atWill" } } as const;
    const result = applyPcSheetCommand(sheet, request, { castRules: rules });
    expect(previewPcSheetCommand(sheet, request, rules)).toEqual(result);
    return result;
  };
  const active = make(true);
  expect(castFromStaff(active, "Shield")).toMatchObject({ ok: false, issue: { message: expect.stringContaining("Arcane Deflection") } });
  expect(changed(active, castFromStaff(active, "Mending")).play.wizards?.[0]?.concentrating).toBeUndefined();
  const ready = make(false);
  expect(changed(ready, castFromStaff(ready, "Shield")).play.wizards?.[0]?.concentrating).toBe(true);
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

test("only a successful item cast closes the previous spell and the Verses roll", () => {
  const build = addBook(wizardBuild("war", "deflection"), {
    ...ritual, name: "Alarm", magic: { school: "abjuration", damage: [], castingUnit: "minute" },
  });
  build.classes[0].level = 9;
  const rowId = "verses";
  const play = wizardPlay({
    cast: { spell: ritual.id, rank: 1 }, deflection: "save",
    volumes: [{ rowId, spells: [ritual.id], offeredHp: 9 }], lastVolume: { rowId, result: "Choose Temporary HP" },
  }, { tempHp: 4 });
  const sheet = wizardSheet(build, play, {
    inventory: [
      { rowId, itemId: 37, name: "Protective Verses", quantity: 1, equipped: true, rules: { wizardBook: "verses" }, copy: { attuned: true } },
      { rowId: "staff", itemId: 32, name: "Staff", quantity: 1, rules: { category: "staff",
        effects: ["Light", "Shield"].map(name => ({ kind: "spell", name, source: "XPHB", requires: "carried", cost: { kind: "atWill" } } as const)) } },
    ],
  }, ["castItem"]);
  const fromStaff = (name: string) => applyPcSheetCommand(sheet, {
    kind: "castItem", expected: sheet.revisions, rowId: "staff", name, payment: { kind: "atWill" },
  }, { castRules: { catalog: spell => ({ level: spell.name === "Light" ? 0 : 1, castingTime: "Action", concentration: false }) } });
  expect(fromStaff("Shield")).toMatchObject({ ok: false, issue: { message: expect.stringContaining("Arcane Deflection") } });
  expect(sheet.play.wizards).toEqual(play.wizards);
  const done = changed(sheet, fromStaff("Light"));
  expect(done.play.wizards).toEqual([{ classId, deflection: "save", volumes: [{ rowId, spells: [ritual.id] }] }]);
  expect(done.vitals.tempHp).toBe(4);
});

test.each([
  ["Find Familiar", 1, "1 hour", false],
  ["Clairvoyance", 3, "10 minutes", true],
] as const)("the Tome's Bonus Action overrides %s casting time but keeps the spell's own Concentration", (name, level, castingTime, concentration) => {
  const spell: PcSpell = { ...ritual, name, level, ritual: !concentration };
  const build = addBook(wizardBuild("war", "durableMagic"), spell);
  const rowId = "tongue";
  const active = summon(mixedCaster(build, { volumes: [{ rowId, spells: [spell.id] }] }, { inventory: [{
    rowId, itemId: 37, name: "Tome of the Stilled Tongue", quantity: 1, equipped: true,
    rules: { wizardBook: "tongue" }, copy: { attuned: true },
  }] }));
  const rules = { catalog: () => ({ castingTime, concentration }) };
  const request = { kind: "wizardVolume", classId, rowId, expected: active.revisions, action: { kind: "tome", spell: spell.id } } as const;
  const result = applyPcSheetCommand(active, request, { castRules: rules });
  expect(previewPcSheetCommand(active, request, rules)).toEqual(result);
  const next = changed(active, result);
  expect(next.play.wizards?.[0]?.volumes?.[0].usedTongue).toBe(true);
  expect(!!next.play.druid?.call).toBe(!concentration);
  expect(!!next.play.wizards?.[0]?.concentrating).toBe(concentration);
  expect(next.calculated.ac.total).toBe(active.calculated.ac.total);
});

test("a completed Short Rest grants Walker timing even when a Long Rest was interrupted, but a failed portal casts nothing", () => {
  const spell = { ...ritual, name: "Scrying", level: 5 };
  const sheet = wizardSheet(addBook(wizardBuild("war"), spell), wizardPlay({}));
  const walkerInDreams = { spellId: spell.id };
  const rules = { catalog: () => ({ castingTime: "10 minutes", concentration: true }) };
  for (const rest of [
    { kind: "short", completed: true, walkerInDreams },
    { kind: "long", completed: false, completedShortRest: { walkerInDreams } },
  ] as const) {
    const request = { kind: "rest", rest, expected: sheet.revisions } as const;
    expect(commandCastingTime(sheet, request, { change: { castsSpell: true } }, rules)).toEqual({ longCast: true, sustained: true });
    expect(commandCastingTime(sheet, request, { change: {} }, rules)).toBeUndefined();
  }
});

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
  const sheet = summon(mixedCaster(build));
  const rules = { catalog: () => ({ castingTime, concentration }) };
  const command = { kind: "cast", spellId: ritual.id, sourceId: src, payment, wizard, expected: sheet.revisions } as const;
  const spell = sheet.calculated.spells.find(row => row.id === ritual.id)!;
  const timing = wizardCastingTime(sheet, spell, payment, wizard, rules);
  expect(replacesConcentration(timing)).toBe(ends);
  const preview = previewPcSheetCommand(sheet, command, rules);
  const result = applyPcSheetCommand(sheet, command, { castRules: rules });
  expect(preview).toEqual(result);
  const after = changed(sheet, result);
  expect(!!after.play.druid?.call).toBe(!ends);
  expect(after.play.spent[counter("awakened-spellbook")]).toBe(1);
  expect(wizardCastingTime(after, spell, payment, wizard, rules).longCast).toBe(true);
  expect(applyPcSheetCommand(after, { ...command, expected: after.revisions }, { castRules: rules }).ok).toBe(false);
  expect(wizardCastingTime(sheet, spell, payment, undefined, { ...rules, fastRitual: true }).longCast).toBe(true);
});

test("the live form, preview and locked cast agree on Mending's linked minute even without details", () => {
  const mending: PcSpell = { name: "Mending", source: "XPHB", id: id("mend"), spellId: 43, level: 0,
    availability: "learned", magic: { school: "transmutation", damage: [], castingUnit: "action" } };
  const build = addBook(wizardBuild("transmuter", "shapeShifter"), mending);
  const sheet = wizardSheet(build, wizardPlay({ form: { at: 1, beast: wolf, temporary: true, board: { application: 3 } } }));
  sheet.context.authority = { kind: "live", encounterId: 4, instanceId: 3, operationVersion: 7,
    vitals: { ...sheet.vitals, tempHp: 9 }, combat: { reactionSpent: false, conditions: [], deathSaveSuccesses: 0,
      deathSaveFailures: 0, isConcentrating: true } };
  sheet.vitals = sheet.context.authority.vitals;
  const command: PcSheetCommand = { kind: "cast", sourceId: src, spellId: mending.id,
    payment: { kind: "atWill" }, expected: sheet.revisions };
  const rules = { catalog: () => ({ castingTime: "1 minute", concentration: false }) };
  expect(requiresWizardBoard(sheet, command, rules)).toBe(true);
  expect(applyPcSheetCommand(sheet, command, { castRules: rules }).ok).toBe(false);
  const paid = applyPcSheetCommand(sheet, command, { castRules: rules, wizardLive: { effectId: 4 } });
  expect(previewPcSheetCommand(sheet, command, rules)).toEqual(paid);
  expect(paid).toMatchObject({ ok: true, change: { wizardBoard: { shape: "end", tempHp: 0 }, play: { tempHp: 0 } } });
});
