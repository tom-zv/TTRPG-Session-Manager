import { describe, expect, test } from "vitest";
import type { PcConditionId, PcInventoryRow, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { pcSlotConversionMark } from "../pcSlotConversion.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";
import { monkActions } from "./actions.js";
import { monkGear } from "./gear.js";
import { attempt, counter, feature, focusId, held, marked, play, sheetOf, use } from "./monk.testSupport.js";

describe("Monk command checks", () => {
  const base = sheetOf(held(10, undefined, ["patient", "step", "heightened", "flurry"]));
  test("rejects stale inventory and client prices or results from a different die", () => {
    const command = { kind: "monk", action: "patient", option: "dodge", expected: base.revisions, rolls: [2, 5] } as const;
    for (const patch of [{ cost: 0 }, { replacedTempHp: true }, { rolls: [0] }, { rolls: [] }, { expected: { build: 0, play: 0 } }]) {
      expect(validatePcSheetCommand({ ...command, ...patch }).ok).toBe(false);
    }
    expect(applyPcSheetCommand(base, { ...command, rolls: [2, 5], expected: { ...base.revisions, inventory: 1 } }))
      .toMatchObject({ ok: false, issue: { reason: "stale", domain: "inventory" } });
    for (const rolls of [[2], [5, 9], [2, 2, 2]]) expect(attempt(base, "patient", "dodge", { rolls }).ok).toBe(false);
    expect(base.play.monk).toBeUndefined();
  });

  test("checks both free alternatives at zero and the higher temporary HP on paid Patient Defense", () => {
    const low = sheetOf(base.build, { play: play({ spent: { [focusId]: 9 }, tempHp: 12 }) });
    const paid = use(low, "patient", "dodge", { rolls: [2, 5] });
    expect(paid.vitals.tempHp).toBe(12);
    expect(use(low, "patient", "dodge", { rolls: [2, 5], temporaryHp: "replace" }).vitals.tempHp).toBe(7);
    expect(use(low, "patient", "dodge", { rolls: [8, 8], temporaryHp: "keep" }).vitals.tempHp).toBe(12);
    expect(attempt(low, "patient", "free", { temporaryHp: "keep" }).ok).toBe(false);
    expect(attempt(base, "patient", "dodge", { rolls: [2, 5], temporaryHp: "keep" }).ok).toBe(false);
    expect(use(base, "patient", "dodge", { rolls: [8, 8] }).vitals.tempHp).toBe(16);
    expect(paid.play.spent[focusId]).toBe(10);
    expect(attempt(paid, "step", "jump")).toMatchObject({ ok: false, issue: { reason: "resource" } });
    expect(attempt(paid, "flurry", "strike").ok).toBe(false);
    const free = use(use(paid, "patient", "free"), "step", "free");
    expect(free.play.spent).toEqual(paid.play.spent);
    expect(use(free, "turn", "next").play.monk?.effects.map(row => row.label)).toEqual(["Dodge"]);
    expect(use(free, "turn", "own").play.monk?.effects).toEqual([]);
    expect(low.play.spent[focusId]).toBe(9);
  });

  test("reports displacement only when a new grant actually replaces another, including a chosen tie", () => {
    const shielded = sheetOf(base.build, { play: play({ tempHp: 12 }) });
    for (const [rolls, temporaryHp, displaced] of [
      [[6, 6], "replace", true], [[6, 6], undefined, false],
      [[7, 8], "keep", false], [[7, 8], undefined, true],
      [[1, 2], "replace", true], [[1, 2], undefined, false],
    ] as const) {
      const result = attempt(shielded, "patient", "dodge", { rolls: [...rolls], temporaryHp });
      expect(result.ok).toBe(true);
      expect(result.ok && result.change.replacedTempHp).toBe(displaced ? true : undefined);
    }
    expect(attempt(base, "patient", "dodge", { rolls: [6, 6] })).not.toHaveProperty("change.replacedTempHp");
  });

  test("detached prices, renamed copies and lost levels cannot create a grant", () => {
    const level = held(4, undefined, ["stun", feature("flurry", { source: marked("flurry", "unlinked.ki-points") })]);
    const sheet = sheetOf(level);
    expect(attempt(sheet, "flurry", "strike").ok).toBe(false);
    expect(attempt(sheet, "stun", "attempt", { choices: ["Unarmed Strike"] }).ok).toBe(false);
    expect(monkActions(sheetOf({ ...level, classes: level.classes.map(row => ({ ...row, origin: { name: "Monk" } })) }))).toBeUndefined();
  });

  test("can choose either grapple DC only while Martial Arts is available", () => {
    const sheet = sheetOf(held(5));
    const shield: PcInventoryRow = { name: "Shield", rowId: "s", quantity: 1, equipped: true,
      rules: { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] } };
    const armored = sheetOf(sheet.build, { inventory: [shield] });
    expect(use(sheet, "martialArts", "grapple", { choices: ["Dexterity · DC 15"] }).play.monk?.last?.result).toContain("DC 15");
    expect(use(sheet, "unarmed", "shove", { choices: ["Strength · DC 10"] }).play.monk?.last?.result).toContain("DC 10");
    expect(attempt(armored, "unarmed", "damage").ok).toBe(false);
    expect(attempt(armored, "martialArts", "grapple", { choices: ["Dexterity · DC 15"] }).ok).toBe(false);
    expect(use(armored, "martialArts", "shove").play.monk?.last?.result).toContain("DC 10");
  });
});

describe("Defensive and turn choices", () => {
  const sheet = sheetOf(held(14, "mystic", ["stun", "focused", "energy", "deflect", "fall", "evasion", "restoration", "disciplined"]));
  test("a failed reduction never opens redirect, a zero from an actual hit permits one paid redirect", () => {
    const reaction = (incoming: number) => use(sheet, "deflect", "ranged", { incoming, rolls: [2] });
    expect(reaction(26).play.monk?.last?.result).toContain("6 damage remains");
    for (const n of [26, 0]) expect(attempt(reaction(n), "redirectDamage", "redirect", { rolls: [1, 7] }).ok).toBe(false);
    const ready = reaction(20);
    expect(ready.play.spent[focusId]).toBeUndefined();
    expect(ready.play.monk?.last?.result).toContain("Any damage type");
    const sent = use(ready, "redirectDamage", "redirect", { target: "Wight", rolls: [9, 8] });
    expect(sent.play.spent[focusId]).toBe(1);
    expect(sent.play.monk?.last?.result).toMatch(/60 ft.*Dexterity DC 16.*Wight.*= 21/);
    expect(attempt(sent, "redirectDamage", "redirect", { rolls: [2, 3] }).ok).toBe(false);
  });
  test("only the board can start a live reaction and change live vitals", () => {
    const bound = sheetOf(sheet.build, { context: { ...sheet.context, authority: { kind: "other-scope" } } });
    const input = { incoming: 92 };
    expect(attempt(bound, "fall", "reduce", input)).toMatchObject({ ok: false, issue: { reason: "liveAuthority" } });
    expect(use(bound, "fall", "reduce", input, true).play.monk?.last?.result).toContain("22 damage remains");
    const outcome = attempt(sheetOf(held(10, undefined, ["patient", "heightened"]), { context: bound.context }),
      "patient", "dodge", { rolls: [8, 8] });
    expect(outcome).toMatchObject({ ok: true, change: { play: { tempHp: 0, monk: { last: { result: expect.stringContaining("combat board") } } } } });
    const live = sheetOf(held(10, undefined, ["patient", "heightened"]), { context: bound.context, play: play({ tempHp: 2 }) });
    const advice = attempt(live, "patient", "dodge", { rolls: [8, 8] });
    expect(advice).toMatchObject({ ok: true, change: { play: { tempHp: 2 } } });
    expect(advice).not.toHaveProperty("change.replacedTempHp");
    expect(attempt(live, "patient", "dodge", { rolls: [8, 8], temporaryHp: "replace" }).ok).toBe(false);
  });
  test("Stunning Strike requires an eligible attack and can be used again off-turn", () => {
    expect(attempt(sheet, "stun", "attempt", { choices: ["Greatsword"] }).ok).toBe(false);
    const input = { choices: ["Unarmed Strike"], target: "Ghost" };
    const hit = use(sheet, "stun", "attempt", input);
    expect(hit.play.monk?.last?.result).toContain("saves against your spells");
    expect(attempt(hit, "stun", "attempt", input).ok).toBe(false);
    expect(attempt(hit, "end", "stunUsed").ok).toBe(false);
    expect(use(use(hit, "turn", "next"), "stun", "attempt", input).play.spent[focusId]).toBe(2);
  });
  test("restoration, Evasion and save reroll keep the actual condition and save choices", () => {
    const conditions = ["Paralyzed", "Frightened", "Charmed"].map(name => ({ name, id: name as PcConditionId }));
    const suffering = sheetOf(sheet.build, { play: play({ conditions }) });
    expect(attempt(suffering, "restoration", "Paralyzed").ok).toBe(false);
    const better = use(suffering, "restoration", "Frightened");
    expect(attempt(better, "restoration", "Charmed").ok).toBe(false);
    expect(better.play.conditions.map(row => row.name)).toEqual(["Paralyzed", "Charmed"]);
    expect(attempt(suffering, "evasion", "failure", { incoming: 31 }).ok).toBe(false);
    expect(use(sheet, "evasion", "failure", { incoming: 31 }).play.monk?.last?.result).toContain("15 damage");
    expect(use(sheet, "disciplined", "con", { rolls: [8] }).play.spent[focusId]).toBe(1);
  });
  test("Superior Defense lasts ten rounds and omits Force", () => {
    let on = use(sheetOf(held(18, undefined, ["superior"])), "superior", "resist");
    expect(on.play.spent[focusId]).toBe(3);
    expect(on.calculated.defenses.resist).toHaveLength(12);
    expect(on.calculated.defenses.resist.some(row => row.value === "force")).toBe(false);
    for (let n = 0; n < 10; n++) on = use(on, "turn", "own");
    expect(on.calculated.defenses.resist).toEqual([]);
  });
  test("initiative previews and records both sides of a level 4 Mystic Focus exchange after the refill", () => {
    const mark = pcSlotConversionMark({ resourceKey: "focus-points", slot: "recover",
      costs: [2, 3, 5, 6].map((points, i) => ({ points, level: [6, 7, 13, 19][i] })) });
    const build = held(20, "mystic", ["metabolism", feature("exchange", { source: marked("exchange", mark) })]);
    build.classes[0].rules = { subclassSpellcasting: { ability: "wis", progression: "third", preparation: "prepared" } };
    build.pools.push(counter("uncanny-metabolism", 1));
    const start = sheetOf(build, { play: play({ spent: { [focusId]: 2, "slot:4": 1 } }) });
    const before = monkActions(start)?.actions.find(row => row.id === "initiative")?.options.find(row => row.id === "slot:4");
    const change = "Focus 18 → 20 → 14 · Level 4 slots 0 → 1";
    expect(before?.text).toContain(change);
    const after = use(start, "initiative", "slot:4", { rolls: [3] });
    expect(after.play.monk?.last?.result).toContain(change);
    expect(after.play.spent).toEqual({ [focusId]: 6, "uncanny-metabolism": 1 });
  });

  test("manual initiative offers a choice of floor or once per long rest refill and healing", () => {
    const build = held(15, undefined, ["perfect", "metabolism"]);
    build.pools.push(counter("uncanny-metabolism", 1));
    const start = sheetOf(build, { play: play({ spent: { [focusId]: 13 } }), currentHp: 1 });
    const floor = use(start, "initiative", "perfect");
    expect(floor.play.spent).toEqual({ [focusId]: 11 });
    expect(floor.vitals.currentHp).toBe(1);
    expect(attempt(floor, "initiative", "perfect").ok).toBe(false);
    const healed = use(start, "initiative", "metabolism", { rolls: [2] });
    expect(healed.play.spent).toEqual({ "uncanny-metabolism": 1 });
    expect(healed.vitals.currentHp).toBe(18);
    expect(attempt(healed, "initiative", "metabolism", { rolls: [2] }).ok).toBe(false);
  });
});

describe("Mercy", () => {
  const build = held(17, "mercy", ["flurry", "heightened", "healing", "harm", "healingFlurry", "physician", "revive"]);
  build.pools.push(counter("flurry-of-healing-and-harm", 1), counter("hand-of-ultimate-mercy", 1));
  test("two heals and a rolled final hit can add free Harm exactly once to the damaged target", () => {
    const start = use(sheetOf(build), "flurry", "mercy");
    const heal = use(use(start, "flurryHeal", "self", { rolls: [2] }), "flurryHeal", "self", { rolls: [5] });
    const hit = use(heal, "flurryStrike", "damage", { target: "Ogre", rolls: [8] });
    expect(attempt(hit, "flurryHeal", "self", { rolls: [2] }).ok).toBe(false);
    expect(attempt(hit, "flurryHarm", "harm", { target: "Imp", choices: ["poison"], rolls: [4] }).ok).toBe(false);
    const poison = use(hit, "flurryHarm", "harm", { choices: ["poison"], rolls: [4] });
    expect(poison.play.monk?.last?.result).toContain("Ogre");
    expect(poison.play.monk?.effects.find(row => row.key === "poison")?.target).toBe("Ogre");
    expect(poison.play.spent).toEqual({ [focusId]: 1, "flurry-of-healing-and-harm": 1 });
    expect(attempt(poison, "flurryHarm", "harm", { choices: ["poison"], rolls: [4] }).ok).toBe(false);
  });
  const sheet = sheetOf(build, { currentHp: 2 });
  test("a basic Flurry replaces only one strike at no extra cost", () => {
    const healed = use(use(sheet, "flurry", "strike"), "flurryHeal", "self", { rolls: [3] });
    expect(healed.vitals.currentHp).toBe(8);
    expect(healed.play.spent).toEqual({ [focusId]: 1 });
    expect(attempt(healed, "flurryHeal", "self", { rolls: [3] }).ok).toBe(false);
  });
  test("one enhanced Flurry pays both costs together, can replace strikes and add Harm on the remaining one", () => {
    const start = use(sheet, "flurry", "mercy");
    expect(start.play.spent).toEqual({ [focusId]: 1, "flurry-of-healing-and-harm": 1 });
    expect(attempt(start, "flurry", "mercy").ok).toBe(false);
    const heal = use(use(start, "flurryHeal", "self", { rolls: [6] }), "flurryHeal", "other", { rolls: [3], choices: ["Stunned"] });
    const harm = use(heal, "flurryHarm", "harm", { rolls: [4], choices: ["poison"] });
    expect(harm.play.spent).toEqual(start.play.spent);
    expect(harm.play.monk?.effects.map(row => row.key)).toContain("poison");
    expect(attempt(harm, "harm", "harm", { rolls: [2], choices: ["none"] }).ok).toBe(false);
    expect(attempt(harm, "flurryHeal", "self", { rolls: [1] }).ok).toBe(false);
  });
  test("Tasha’s Mercy does not require the revised enhancement allowance", () => {
    const earlier = sheetOf(held(11, "olderMercy", ["flurry", "heightened", "oldHealing", "oldHarm", "oldHealingFlurry"]));
    const first = use(use(earlier, "flurry", "strike"), "flurryHeal", "self", { rolls: [5] });
    expect(use(first, "flurryHeal", "self", { rolls: [4] }).play.spent).toEqual({ [focusId]: 1 });
  });
  test("revival costs five and one allowance and uses four d10 even with a d12 Martial Arts die", () => {
    expect(attempt(sheet, "revive", "revive", { rolls: [1, 4, 6, 11] }).ok).toBe(false);
    const revived = use(sheet, "revive", "revive", { rolls: [1, 4, 6, 10] });
    expect(revived.play.spent).toEqual({ [focusId]: 5, "hand-of-ultimate-mercy": 1 });
    expect(revived.play.monk?.last?.result).toContain("= 24");
    expect(attempt(revived, "revive", "revive", { rolls: [1, 3, 4, 5] }).ok).toBe(false);
    const short = sheetOf(build, { play: play({ spent: { [focusId]: 13 } }) });
    expect(attempt(short, "revive", "revive", { rolls: [1, 3, 4, 5] }).ok).toBe(false);
    expect(short.play.spent["hand-of-ultimate-mercy" as PcManualPoolId]).toBeUndefined();
  });
});

test("Dragonhide Belt and Wraps apply only active printings, a belt use follows the copy until dawn", () => {
  const gear = (name: string, source: string): PcInventoryRow =>
    ({ rowId: name, name, equipped: true, quantity: 1, copy: { attuned: true }, rules: { monkGear: monkGear(name, source) } });
  const belt = gear("+2 Dragonhide Belt", "FTD");
  const wraps = gear("+3 Wraps of Unarmed Power", "XDMG");
  const build = held(11, undefined, ["stun"]);
  const sheet = sheetOf(build, { inventory: [belt, wraps], play: play({ spent: { [focusId]: 5 } }) });
  expect(monkActions(sheet)?.dc).toBe(17);
  expect(sheet.calculated.attacks[0].damageValues[0].expression).toBe("1d10+7");
  const used = use(sheet, "belt-" + belt.rowId, "recover", { rolls: [9] });
  expect(used.play.spent[focusId]).toBeUndefined();
  const spent = use(used, "stun", "attempt", { choices: ["Unarmed Strike"] });
  expect(attempt(spent, "belt-" + belt.rowId, "recover", { rolls: [1] }).ok).toBe(false);
  expect(use(use(spent, "dawn", "reset"), "belt-" + belt.rowId, "recover", { rolls: [1] }).play.spent).toEqual({});
  const inactive = sheetOf(build, { inventory: [{ ...belt, copy: {} }, { ...wraps, equipped: false }] });
  expect(monkActions(inactive)?.dc).toBe(15);
  expect(inactive.calculated.attacks[0].damageValues[0].expression).toBe("1d10+4");
  expect(monkGear("+3 Wraps of Unarmed Power", "custom")).toBeUndefined();
});
