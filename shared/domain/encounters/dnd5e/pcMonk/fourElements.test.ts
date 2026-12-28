import { describe, expect, test } from "vitest";
import type { PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { option } from "../pcAcquire/fixtures.testSupport.js";
import type { PcFreePick } from "../pcPrerequisites.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { namedDisciplines, repeatsDiscipline } from "./disciplineChanges.js";
import { monkActions } from "./actions.js";
import { attempt, changed, classId, feature, focusId, held, marked, sheetOf, use } from "./monk.testSupport.js";

const spellId = "spell" as PcSpellId;
const sourceId = "spell-source" as PcSpellSourceId;
function elemental(level: number, rule: "cinder" | "ride" | "gale" | "mistStance" = "cinder") {
  const name = { ride: "Fly", cinder: "Burning Hands", gale: "Gust of Wind", mistStance: "Gaseous Form" }[rule];
  const rank = rule === "cinder" ? 1 : rule === "gale" ? 2 : 3;
  const origin = { ...marked(rule, pcSpellMark(spellId, "test", 3, "classLevel")), catalogId: 77 };
  const picked = feature(rule, { source: origin });
  const build = held(level, "four", ["disciplines", "oldAttune", picked]);
  build.classes[0].origin.catalogId = build.pools[0].source.catalogId = 10;
  build.spellSources = [{
    id: sourceId, featureId: picked.id, ability: "wis", origin,
    spells: [{ id: spellId, name, level: rank, availability: "alwaysPrepared", withSlot: false, source: "XPHB",
      binding: { kind: "resource", resourceKey: "ki-points", amount: rank === 3 ? 4 : 2, classId } }],
  }];
  return build;
}

describe("Four Elements", () => {
  test("Dragonhide Belt uses the same DC for an elemental spell on either host, isolated from an ordinary copy", () => {
    const build = elemental(11);
    build.spellSources.push({
      id: "other" as PcSpellSourceId, ability: "wis", origin: { name: "Another class" },
      spells: [{ id: "ordinary" as PcSpellId, name: "Burning Hands", level: 1, availability: "alwaysPrepared" }],
    });
    const inventory = [{ rowId: "belt", name: "+2 Dragonhide Belt", equipped: true, quantity: 1, copy: { attuned: true },
      rules: { monkGear: { kind: "belt", bonus: 2 } } }] as const;
    const sheet = sheetOf(build, { inventory: [...inventory] }, ["cast", "monk"]);
    expect(sheet.calculated.spells.map(row => row.dc)).toEqual([17, 15]);
    expect(attempt(sheet, "cinder", "2", { rolls: [1, 2, 3] })).toMatchObject({ ok: true, cast: { dc: 17 } });
    expect(applyPcSheetCommand(sheet, {
      kind: "cast", expected: sheet.revisions, sourceId, spellId, payment: { kind: "resource", poolId: focusId },
    })).toMatchObject({ ok: true, cast: { dc: 17 } });
    build.spellSources[0].dcOverride = 12;
    expect(sheetOf(build, { inventory: [...inventory] }).calculated.spells[0].dc).toBe(12);
  });

  test.each([[3, 2], [4, 2], [5, 3], [8, 3], [9, 4], [12, 4], [13, 5], [16, 5], [17, 6], [20, 6]])
    ("uses the spell ceiling at Monk %i, one additional rank per point", (level, cost) => {
      const sheet = sheetOf(elemental(level));
      expect(attempt(sheet, "cinder", String(cost), { rolls: Array(cost + 1).fill(3) })).toMatchObject({
        ok: true, cast: { sourceId, spellId, payment: { kind: "resource", poolId: focusId }, castLevel: cost - 1 },
        change: { play: { spent: { [focusId]: cost } } },
      });
      expect(attempt(sheet, "cinder", String(cost + 1), { rolls: Array(cost + 2).fill(3) }).ok).toBe(false);
    });

  test("Gust of Wind never upcasts. An underlevel or unlinked copy does not authorize casting", () => {
    const wind = sheetOf(elemental(17, "gale"));
    expect(attempt(wind, "gale", "3").ok).toBe(false);
    expect(use(wind, "gale", "2").play.spent[focusId]).toBe(2);
    const early = sheetOf(elemental(10, "ride"));
    expect(early.calculated.spells[0].eligible).toBe(false);
    expect(attempt(early, "ride", "4").ok).toBe(false);
    const detached = elemental(11, "ride");
    delete detached.pools[0].source.catalogId;
    expect(attempt(sheetOf(detached), "ride", "4").ok).toBe(false);
  });

  test("ordinary spell rows and Monk options enable the same flight until concentration ends", () => {
    const sheet = sheetOf(elemental(11, "ride"), {}, ["monk", "cast"]);
    const ordinary = applyPcSheetCommand(sheet, {
      kind: "cast", expected: sheet.revisions, sourceId, spellId, payment: { kind: "resource", poolId: focusId },
    });
    expect(ordinary).toMatchObject({ ok: true, change: { play: { monk: { effects: [{ key: "ride", rounds: 100 }] } } } });
    const flying = use(sheet, "ride", "4");
    expect(flying.calculated.speeds.fly).toBe(60);
    expect(use(flying, "end", "ride").calculated.speeds.fly).toBeUndefined();
    const mist = use(sheetOf(elemental(17, "mistStance")), "mistStance", "5");
    expect(mist.calculated.speeds).toEqual({ fly: 10 });
    expect(attempt(mist, "martialArts", "damage", { rolls: [1] }).ok).toBe(false);
  });

  test("Fire Snake changes reach and type until turn end. The extra d10 is optional and costs a second point", () => {
    const sheet = sheetOf(held(3, "four", ["disciplines", "fangs"]));
    expect(attempt(sheet, "fangsHit", "fire", { rolls: [6] }).ok).toBe(false);
    const longer = use(sheet, "fangs", "extend");
    expect(longer.calculated.attacks[0]).toMatchObject({ range: "15 ft", damage: [{ type: "fire" }] });
    const extra = use(longer, "fangsHit", "fire", { rolls: [9] });
    expect(extra.play.spent[focusId]).toBe(2);
    expect(use(extra, "turn", "next").calculated.attacks).toEqual(sheet.calculated.attacks);
  });

  test("Mist Stance refuses a Bonus Action attack, item use and ordinary casting before payment, while Dodge works", () => {
    const build = elemental(17, "mistStance");
    build.features.push(feature("patient"), feature("flurry"), feature("stun"));
    const start = sheetOf(build, { inventory: [{ rowId: "potion", name: "Potion", quantity: 2 }] },
      ["monk", "cast", "consumeItem"]);
    const mist = use(start, "mistStance", "4");
    expect(mist.calculated.defenses.conditionImmune).toContainEqual({ value: "prone" });
    expect(attempt(mist, "flurry", "strike")).toMatchObject({ ok: false, issue: { message: expect.stringContaining("Gaseous") } });
    expect(attempt(mist, "unarmed", "damage", { rolls: [4] }).ok).toBe(false);
    const cast = { kind: "cast", sourceId, spellId, payment: { kind: "resource", poolId: focusId } } as const;
    expect(applyPcSheetCommand(mist, { ...cast, expected: mist.revisions })).toMatchObject({
      ok: false, issue: { message: expect.stringContaining("Gaseous") },
    });
    expect(applyPcSheetCommand(mist, { kind: "consumeItem", rowId: "potion", amount: 1, expected: mist.revisions })).toMatchObject({
      ok: false, issue: { message: expect.stringContaining("Gaseous") },
    });
    expect(mist.play.spent[focusId]).toBe(4);
    const after = use(use(mist, "patient", "dodge"), "end", "mistStance");
    expect(after.play.spent[focusId]).toBe(5);
    expect(after.calculated.defenses).toEqual(start.calculated.defenses);
    expect(applyPcSheetCommand(after, { ...cast, expected: after.revisions })).toMatchObject({
      ok: true, change: { play: { spent: { [focusId]: 9 } } },
    });
  });

  test("concentrating on Gaseous Form rolls two d20s and uses the higher result", () => {
    const mist = use(sheetOf(elemental(17, "mistStance"), {}, ["monk", "damage"]), "mistStance", "4");
    const hurt = changed(mist, applyPcSheetCommand(mist, { kind: "damage", expected: mist.revisions, amount: 5 }));
    expect(attempt(hurt, "concentration", "roll", { rolls: [20] }).ok).toBe(false);
    const held = use(hurt, "concentration", "roll", { rolls: [1, 18] });
    expect(held.calculated.speeds).toEqual({ fly: 10 });
    expect(held.play.monk?.last?.result).toContain("with Advantage");
    expect(held.play.monk?.effects[0].concentrationSaves).toBeUndefined();
    expect(use(hurt, "concentration", "roll", { rolls: [1, 2] }).calculated.speeds.walk).toBeGreaterThan(0);
  });

  test.each(["air", "whip"])("%s has no spell cost cap and rolls one extra d10 per additional point", id => {
    const sheet = sheetOf(held(6, "four", ["disciplines", "air", "whip"]));
    const option = monkActions(sheet)?.actions.find(row => row.id === id);
    expect(option?.timing).toContain("Action");
    expect(option?.options.map(row => [row.focus, row.roll?.count])).toEqual([[2, 3], [3, 4], [4, 5], [5, 6], [6, 7]]);
    const spent = use(sheet, id, "6", { rolls: [2, 2, 2, 2, 2, 2, 3] });
    expect(spent.play.monk?.last?.result).toContain("7 damage");
    expect(attempt(spent, id, "2", { rolls: [1, 1, 1] }).ok).toBe(false);
  });

  test("replacing an earlier discipline suspends it and its spell until Undo. It can be learned again later", () => {
    const build = elemental(6);
    const ref = `subclass:${classId}` as const;
    const first = "optionalfeatureProgression-1-3";
    const second = "optionalfeatureProgression-1-6";
    const exchange = "monk-ed-6-3";
    const choices = [
      { key: first, selections: [{ key: "option:77", label: "Sweeping Cinder Strike", catalogId: 77 }] },
      { key: second, selections: [{ key: "option:78", label: "Water Whip", catalogId: 78 }] },
      { key: exchange, selections: [{ key: "option:79", label: "Fangs of the Fire Snake", catalogId: 79 }] },
    ];
    build.classes[0].subclass!.choices = choices;
    build.features.find(row => row.id === "cinder")!.from = { ref, choice: first };
    build.features.push(feature("whip", { source: { ...marked("whip"), catalogId: 78 }, from: { ref, choice: second } }),
      feature("fangs", { source: { ...marked("fangs"), catalogId: 79 }, from: { ref, choice: exchange } }));
    const exchanged = sheetOf(build);
    expect(exchanged.calculated.spells[0].eligible).toBe(false);
    expect(attempt(exchanged, "cinder", "2", { rolls: [3, 3, 3] }).ok).toBe(false);
    const question = namedDisciplines("branch.monk-ed-11", [{ value: "3", label: "Third" }], choices);
    expect(question[0].label).toBe("Replace Fangs of the Fire Snake");
    build.classes[0].level = 5;
    expect(sheetOf(build).calculated.spells[0].eligible).toBe(true);
    const subclass = option(9, "subclass", "Four Elements", { origin: "imported", metadata: { monkRule: "four" } });
    const pick = (key: string, targetId: number): PcFreePick => ({
      owner: ref, targetId, choice: { key, kind: "optionalFeature", label: "Discipline", filter: { families: ["ED"] }, count: 1 },
    });
    const earlier = [pick(first, 77), pick(second, 78), pick(exchange, 79)];
    expect(repeatsDiscipline(subclass, pick(exchange, 78), earlier)).toBe(true);
    expect(repeatsDiscipline(subclass, pick("optionalfeatureProgression-1-11", 77), earlier)).toBe(false);
    expect(repeatsDiscipline(subclass, pick("optionalfeatureProgression-1-11", 79), earlier)).toBe(true);
  });
});
