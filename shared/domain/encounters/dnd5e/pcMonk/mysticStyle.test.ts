import { expect, test } from "vitest";
import type { PcBuild, PcClassId, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { pcSpellMark } from "../pcSpellGrants.js";
import { monkActions } from "./actions.js";
import { attempt, classId, focusId, held, play, sheetOf, use } from "./monk.testSupport.js";

function spell(name: string, level = 0, time = "1 action"): PcSpell {
  return { id: name as PcSpellId, name, level, spellId: name.length, availability: level ? "preparable" : "learned",
    details: { castingTime: time, components: "V", range: "Self", duration: "Instantaneous", paragraphs: [] } };
}

function mystic(level: number): PcBuild {
  const build = held(level, "mystic", ["casting", "style", "improvedStyle", "flurry", "heightened", "stun", "focused"]);
  const monk = build.classes[0];
  const spells = [spell("bolt"), spell("ward", 0, "1 bonus action"), spell("shield", 1, "1 reaction"), spell("missile", 1),
    spell("hold", 2), spell("fireball", 3)];
  monk.origin = { ...monk.origin, name: "Monk", catalogId: 1, choices: [],
    applied: [...monk.origin.applied!, ...spells.map(row => pcSpellMark(row.id, "level", 3, "classLevel"))] };
  monk.subclass!.catalogId = 2;
  monk.rules = { ...monk.rules, subclassSpellcasting: { ability: "wis", progression: "third", preparation: "prepared" } };
  build.spellSources = [{ id: "mystic" as PcSpellSourceId, origin: monk.subclass!, classId, spells: [...spells, spell("manual")] }];
  return build;
}

test("Mystic Fighting Style uses one action cantrip on the correct list, with the casting ability of that source", () => {
  expect(attempt(sheetOf(mystic(5)), "style", "bolt").ok).toBe(false);
  const first = sheetOf(mystic(6));
  const cantrips = monkActions(first)?.actions.find(row => row.id === "style");
  expect(cantrips?.options.map(row => row.id)).toEqual(["bolt"]);
  expect(attempt(first, "style", "bolt")).toMatchObject({ ok: true, cast: { castLevel: 0, attack: 6, dc: 14 } });
  const request = { kind: "monk", action: "style", option: "bolt", expected: first.revisions } as const;
  const catalog = () => ({ castingTime: "Reaction", concentration: false });
  expect(applyPcSheetCommand(first, request, { monkCasting: { catalog } }).ok).toBe(false);
  expect(attempt(sheetOf(mystic(16)), "improvedStyle", "missile/slot:1").ok).toBe(false);
  const belted = sheetOf(mystic(17), { inventory: [{ rowId: "belt", name: "+2 Dragonhide Belt", quantity: 1, equipped: true,
    copy: { attuned: true }, rules: { monkGear: { kind: "belt", bonus: 2 } } }] });
  expect(monkActions(belted)?.dc).toBe(19);
  expect(attempt(belted, "improvedStyle", "hold/slot:2")).toMatchObject({ ok: true, cast: { dc: 17 } });
});

test("a multiclass Sorcerer uses its own spell attack. A different class cannot qualify by a forged name", () => {
  const build = mystic(6);
  const id = "sorcerer" as PcClassId;
  const cantrip = spell("spark");
  const origin = { name: "Sorcerer", catalogId: 12, choices: [], applied: [pcSpellMark(cantrip.id, "level", 1, "classLevel")] };
  build.classes.push({ id, level: 1, origin, hitDie: 6, rules: { spellcasting: { ability: "cha", progression: "full", preparation: "prepared" } } });
  build.spellSources.push({ id: "sorcerer" as PcSpellSourceId, origin, classId: id, spells: [cantrip] });
  const sheet = sheetOf(build);
  const command = { kind: "monk", action: "style", option: cantrip.id, expected: sheet.revisions } as const;
  expect(applyPcSheetCommand(sheet, command, { monkCasting: { sorcerers: new Set() } }).ok).toBe(false);
  expect(applyPcSheetCommand(sheet, command, { monkCasting: { sorcerers: new Set([12]) } })).toMatchObject({ ok: true, cast: { attack: 3, dc: 11 } });
});

test("Sorcerer subclass spells require a current grant, even on a list that also contains a feat spell", () => {
  const build = mystic(17);
  const id = "sorcerer" as PcClassId;
  const origin = { name: "Sorcerer", catalogId: 12, choices: [] };
  const mind = spell("mind");
  const echo = { ...spell("echo", 1), availability: "alwaysPrepared" as const };
  const late = spell("higher");
  const other = spell("feat");
  const subclass = { name: "Aberrant Sorcery", catalogId: 13, choices: [], applied: [
    pcSpellMark(mind.id, "psionics", 3, "classLevel"), pcSpellMark(echo.id, "echo", 3, "classLevel"),
    pcSpellMark(late.id, "higher", 5, "classLevel"),
  ] };
  build.classes.push({ id, level: 3, origin, subclass, hitDie: 6, rules: {
    spellcasting: { ability: "cha", progression: "full", preparation: "prepared" },
  } });
  build.spellSources.push({ id: "sorcerer" as PcSpellSourceId, origin, classId: id, spells: [mind, echo, late, other] });
  const sheet = sheetOf(build);
  expect(monkActions(sheet)?.actions.find(row => row.id === "style")?.options.map(row => row.id)).toEqual(["bolt", "mind"]);
  expect(attempt(sheet, "improvedStyle", "echo/slot:2")).toMatchObject({ ok: true, cast: { spellId: echo.id, castLevel: 2, dc: 14 } });
  const input = { kind: "monk", action: "style", option: mind.id, expected: sheet.revisions } as const;
  expect(applyPcSheetCommand(sheet, input, { monkCasting: { sorcerers: new Set([12]), sorcererSubclasses: new Set() } }).ok).toBe(false);
});

test("Improved Style pays one Flurry and a level 1 or 2 slot exactly once, including when the Flurry was already paid", () => {
  const build = mystic(17);
  const first = sheetOf(build);
  for (const invalid of ["fireball/slot:3", "missile/slot:3", "hold/slot:1", "shield/slot:1", "bolt/slot:1"]) {
    expect(attempt(first, "improvedStyle", invalid).ok).toBe(false);
  }
  const started = use(first, "improvedStyle", "missile/slot:2");
  expect(started.play.spent).toMatchObject({ [focusId]: 1, "slot:2": 1 });
  expect(started.play.monk?.effects).toMatchObject([{ key: "flurry", amount: 1 }]);
  expect(attempt(started, "improvedStyle", "missile/slot:1").ok).toBe(false);
  const paid = use(first, "flurry", "strike");
  const together = use(paid, "improvedStyle", "hold/slot:2");
  expect(together.play.spent).toEqual(started.play.spent);
  const empty = sheetOf(build, { play: play({ spent: { "slot:1": 4 } }) });
  expect(attempt(empty, "improvedStyle", "missile/slot:1").ok).toBe(false);
  expect(empty.play.spent[focusId]).toBeUndefined();
  const tired = sheetOf(build, { play: play({ spent: { [focusId]: 17 } }) });
  expect(attempt(tired, "improvedStyle", "missile/slot:1").ok).toBe(false);
  expect(tired.play.spent["slot:1"]).toBeUndefined();
});
