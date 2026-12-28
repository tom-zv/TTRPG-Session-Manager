import { expect, test } from "vitest";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import { held } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { classSpellAsk, spellsToPrepare, withClassSpells } from "../build/classSpells.js";

const mods = { str: 1, dex: 3, con: 2, int: 0, wis: 2, cha: -1 };
function mystic() {
  const build = held(3, "mystic", ["casting"]);
  const entry = build.classes[0];
  entry.origin = { ...entry.origin, name: "Renamed class", catalogId: 77, choices: [] };
  entry.subclass = { ...entry.subclass!, catalogId: 78, choices: [] };
  entry.rules = { subclassSpellcasting: {
    progression: "third", preparation: "prepared", ability: "wis",
    cantripsByLevel: [0, 0, 2, 2], countByLevel: [0, 0, 3, 4],
  } };
  return build;
}

const pick = (spellId: number, label: string, level: number) => ({
  spellId, key: String(spellId), label, spell: { level, source: "XPHB" },
});
const picks = {
  cantrips: [pick(1, "Fire Bolt", 0), pick(2, "Ray of Frost", 0)],
  spells: [pick(3, "Shield", 1), pick(4, "Magic Missile", 1), pick(5, "Thunderwave", 1)],
};

test("the first Mystic Arts picks and later additions still save without a second request to prepare them", () => {
  const preview = mystic();
  const ask = classSpellAsk(preview.classes[0], preview, held(2), mods, [])!;
  expect(ask).toMatchObject({ spells: 3, cantrips: 2 });
  expect(spellsToPrepare(ask, picks)).toEqual([]);
  const after = withClassSpells(preview, ask, picks);
  const source = after.spellSources[0];
  expect(source.spells.map(row => row.availability)).toEqual(["learned", "learned", "preparable", "preparable", "preparable"]);
  after.classes[0].origin.applied!.push(...source.spells.map(spell => pcSpellMark(spell.id, "level", 3, "classLevel")));
  const next = structuredClone(after);
  next.classes[0].level = 4;
  const more = classSpellAsk(next.classes[0], next, after, mods, [])!;
  expect(more).toMatchObject({ spells: 1, cantrips: 0 });
  expect(more.reusable).toBeUndefined();
  expect(classSpellAsk(next.classes[0], next, after, mods, source.spells.slice(2).map(row => row.id)))
    .toMatchObject({ spells: 1, cantrips: 0 });
  const added = { cantrips: [], spells: [pick(6, "Chromatic Orb", 1)] };
  expect(spellsToPrepare(more, added)).toEqual([]);
  expect(withClassSpells(next, more, added).spellSources[0].spells.at(-1)).toMatchObject({ name: "Chromatic Orb", availability: "preparable" });
});

test("a second prepared caster on the same sheet sends its preparations even if named Monk", () => {
  const preview = mystic();
  const second = { ...preview.classes[0], id: "second" as PcClassId, origin: { name: "Monk", catalogId: 99, choices: [] },
    subclass: { name: "Warrior of the Mystic Arts", catalogId: 100, choices: [] } };
  preview.classes.push(second);
  const ask = classSpellAsk(second, preview, held(2), mods, [])!;
  expect(ask).toMatchObject({ spells: 3 });
  expect(spellsToPrepare(ask, picks)).toEqual([3, 4, 5]);
});
