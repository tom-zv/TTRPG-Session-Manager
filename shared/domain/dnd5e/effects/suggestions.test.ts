import { expect, test } from "vitest";
import type { PcBuild, PcClassId, PcFeatureId, PcInventoryRow, PcSpellId, PcSpellSourceId } from "../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../../encounters/dnd5e/entity.js";
import { pcCastingFixture } from "../../encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "../../encounters/dnd5e/pcSheet.js";
import { effectContext, monsterEffectSources, pcEffectSources } from "./suggestions.js";

const pc: DnD5eEntityDetails = {
  templateId: 1, name: "Elara", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 15,
  abilityScores: { str: 10, dex: 14, con: 12, int: 16, wis: 16, cha: 8 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const classId = "caster" as PcClassId;
const build: PcBuild = {
  ...initialPcBuild(pc),
  classes: [{ id: classId, origin: { name: "Caster", catalogId: 5, choices: [] }, level: 5, hitDie: 6,
    rules: { spellcasting: { progression: "full", preparation: "known", ability: "int" } } }],
  spellSources: [{ id: "book" as PcSpellSourceId, origin: { name: "Caster" }, classId, spells: [
    { id: "31" as PcSpellId, spellId: 20, level: 1, name: "Mark", availability: "learned" },
    { id: "copy" as PcSpellId, spellId: 31, level: 1, name: "Mark", availability: "preparable" },
    { id: "extra" as PcSpellId, spellId: 32, level: 1, name: "Mark", availability: "alwaysPrepared", dcOverride: 15 },
    { id: "later" as PcSpellId, spellId: 33, level: 9, name: "Mark", availability: "alwaysPrepared" },
  ] }],
};

function sources(value: PcBuild, items: PcInventoryRow[] = []) {
  return pcEffectSources({ build: value, calculated: calculatePcSheet(pc, value, initialPcPlayState(), items),
    inventory: { items, revision: 1 } });
}

test("known and always-prepared spells use catalog IDs and the sheet's DC, never a namesake or local ID", () => {
  const { spells } = sources(build);
  expect(spells.get(20)).toEqual({ ability: "int", dc: 14 });
  expect(spells.get(32)?.dc).toBe(15);
  expect(spells.has(31)).toBe(false);
  expect(spells.has(33)).toBe(false);
});

test("two eligible casting abilities conflict even with identical DCs, on both sheets and monster templates", () => {
  const { spells } = sources({ ...build, spellSources: [...build.spellSources, {
    id: "other" as PcSpellSourceId, origin: { name: "Charm" }, ability: "wis",
    spells: [{ id: "innate" as PcSpellId, spellId: 20, level: 1, name: "Mark", availability: "alwaysPrepared" }],
  }] });
  expect(spells.get(20)).toBeNull();
  const spell = { name: "Mark", spellId: 20 };
  const monster = monsterEffectSources({ ...pc, role: "creature", spellcasting: [
    { name: "Book", descriptions: [], ability: "int", saveDc: 14, levels: [{ level: 1, spells: [spell] }] },
    { name: "Innate", descriptions: [], ability: "wis", saveDc: 14,
      frequencyGroups: [{ frequency: "will", spells: [spell, { name: "Hold", spellId: 22 }] }] },
  ] });
  expect(monster.spells.get(20)).toBeNull();
  expect(monster.spells.get(22)).toEqual({ ability: "wis", dc: 14 });
});

test("a linked choice inherits its feature's class DC, but a redacted parent cannot grant even a visible pick", () => {
  const feature = { id: "gift" as PcFeatureId, classId, category: "class" as const, name: "Gift", paragraphs: [],
    choices: [{ key: "branch", selections: [{ key: "pick", label: "Choice", catalogId: 9 }] }] };
  const actor = sources({ ...build, features: [{ ...feature, source: { name: "Gift", catalogId: 6 } }] });
  const casting = actor.grants.get("local:option:9");
  if (!casting) throw new Error("Missing choice");
  const context = effectContext(actor, [{ kind: "option", source: { candidateId: "pack-gift" }, casting }]);
  expect(context).toMatchObject({ sourceDC: 14, proficiency: 3 });
  expect(context.features?.get("pack-gift")).toBe(14);
  expect(context.features?.has("Gift")).toBe(false);
  const redacted = sources({ ...build, features: [{ ...feature, source: { name: "Gift" } }] });
  expect(redacted.grants.has("local:option:9")).toBe(false);
});

test("active copies follow the sheet's attunement and explicit carried rules, including item spells", () => {
  const item: PcInventoryRow = { rowId: "wand", itemId: 7, name: "Wand", quantity: 1, equipped: true,
    item: { name: "Wand", source: "HB" }, rules: { requiresAttunement: true, effects: [
      { kind: "spell", name: "Hold", spellId: 99, cost: { kind: "atWill" } },
    ] } };
  expect(sources(build, [item]).grants.has("local:item:7")).toBe(false);
  const { grants, spells } = sources(build, [{ ...item, copy: { attuned: true } }]);
  expect(grants.has("local:item:7")).toBe(true);
  expect(spells.get(99)?.dc).toBe(14);
  const carried = { ...item, equipped: false, rules: { effects: [
    { kind: "add", to: "save", amount: 1, requires: "carried" },
  ] } } satisfies PcInventoryRow;
  expect(sources(build, [carried]).grants.has("local:item:7")).toBe(true);
});

test("an item's printed save DC replaces the wearer's, even with several abilities, and still conflicts with other grants", () => {
  const holding = (rowId: string, saveDc?: number, spellId = 99): PcInventoryRow => ({ rowId, itemId: 7, name: "Staff", quantity: 1, equipped: true,
    item: { name: "Staff", source: "HB" }, rules: { effects: [
      { kind: "spell", name: "Hold", spellId, ...(saveDc ? { saveDc } : {}), cost: { kind: "atWill" } },
    ] } });
  const held = (value: PcBuild, ...items: PcInventoryRow[]) => sources(value, items).spells.get(99);
  const two: PcBuild = { ...build, spellSources: [...build.spellSources,
    { id: "gift" as PcSpellSourceId, origin: { name: "Gift" }, ability: "cha", spells: [] }] };
  expect(held(build, holding("own"))?.dc).toBe(14);
  expect(held(build, holding("staff", 12))?.dc).toBe(12);
  expect(held(two, holding("staff", 12))?.dc).toBe(12);
  // Two abilities and no printed DC: the wearer still has the spell, and a class that grants it says nothing about the item's DC.
  expect(held(two, holding("own"))).toBeNull();
  expect(sources(two).spells.get(20)?.dc).toBe(14);
  expect(sources(two, [holding("own", undefined, 20)]).spells.get(20)).toBeNull();

  // The class grants spell 20 at DC 14. Another item can cast with the wearer's own DC.
  expect(sources(build, [holding("staff", 12, 20)]).spells.get(20)).toBeNull();
  for (const wearer of [build, two]) {
    expect(held(wearer, holding("staff", 12), holding("own"))).toBeNull();
    expect(held(wearer, holding("own"), holding("staff", 12))).toBeNull();
  }
  expect(held(build, holding("staff", 12), holding("other", 13))).toBeNull();
  expect(held(build, { ...holding("staff", 12), equipped: false })).toBeUndefined();
});

test("a hidden casting subclass cannot supply class or wand DCs, but base casting still can", () => {
  const item: PcInventoryRow = { rowId: "wand", itemId: 7, name: "Wand", quantity: 1, equipped: true,
    item: { name: "Wand", source: "HB" }, rules: { effects: [
      { kind: "spell", name: "Hold", spellId: 99, cost: { kind: "atWill" } },
    ] } };
  const entry = { ...build.classes[0], subclass: { name: "Knight" } };
  const subclassSpellcasting = { progression: "third", preparation: "known", ability: "wis" } as const;
  function projected(base: boolean) {
    const value = { ...build, classes: [{ ...entry, rules: {
      spellcasting: base ? entry.rules?.spellcasting : { progression: "none" as const, preparation: "none" as const },
      subclassSpellcasting,
    } }] };
    return pcEffectSources({ build: value, calculated: calculatePcSheet(pc, value, initialPcPlayState(), [item]),
      inventory: { items: [item], revision: 1 }, catalogStates: { [`subclass:${classId}`]: "current" as const } });
  }
  const hidden = projected(false);
  expect(hidden.grants.get("local:option:5")).toEqual({});
  expect(hidden.spells.get(99)).toEqual({});
  const visible = projected(true);
  for (const casting of [visible.grants.get("local:option:5"), visible.spells.get(20), visible.spells.get(99)]) {
    expect(casting).toEqual({ ability: "int", dc: 14 });
  }
});

test.each(["archfey", "wild", "chain"] as const)("a %s grant can still use its alternative casting rights without a pool", key => {
  const { build } = pcCastingFixture(key);
  build.spellSources[0].spells[0].spellId = 44;
  expect(sources({ ...build, pools: [] }).spells.has(44)).toBe(true);
});

test("a spent allowance still grants a suggestion, but a missing allowance alone cannot", () => {
  const { build } = pcCastingFixture("guardian");
  build.spellSources[0].spells[0].spellId = 44;
  const play = { ...initialPcPlayState(), spent: { [build.pools[0].id]: 1 } };
  const actor = pcEffectSources({ build, calculated: calculatePcSheet(pc, build, play, []), inventory: { items: [], revision: 0 } });
  expect(actor.spells.has(44)).toBe(true);
  expect(sources({ ...build, pools: [] }).spells.has(44)).toBe(false);
});

test("a slot-only alternative needs a high enough slot rank", () => {
  const { build } = pcCastingFixture("archfey");
  build.spellSources[0].spells[0].spellId = 44;
  build.classes[0].spellcasting = "none";
  expect(sources({ ...build, pools: [] }).spells.has(44)).toBe(false);
});

test("a spell source follows its feature's award back through the owner's original choice", () => {
  const { build } = pcCastingFixture("gnome");
  const feature = build.features[0];
  const parent = "parent" as PcFeatureId;
  build.features.push({ ...feature, id: parent, source: { name: "Gift", catalogId: 25 },
    from: { ref: "background", choice: "gift" } });
  feature.source.applied!.push(`award.feature:${parent}`);
  build.spellSources[0].spells[0].spellId = 44;
  build.background = { name: "Training", catalogId: 30, choices: [] };
  expect(sources(build).spells.has(44)).toBe(true);
  build.background = { name: "Training" };
  const { grants, spells } = sources(build);
  expect(spells.has(44)).toBe(false);
  expect(grants.has("local:option:20")).toBe(false);
});

test("a pick held as its own feature grants its effect once, with its own casting, and two copies of it conflict only by ability", () => {
  const feat = (id: string, catalogId: number, patch: Partial<PcBuild["features"][number]> = {}): PcBuild["features"][number] =>
    ({ id: id as PcFeatureId, category: "feat", name: id, paragraphs: [], choices: [], source: { name: id, catalogId }, ...patch });
  const answer = [{ key: "variant", selections: [{ key: "pick", label: "Cleric", catalogId: 9 }] }];
  const copy = (id: string) => [feat(id, 6, { choices: answer }), feat(`${id}-list`, 9, { from: { ref: `feature:${id as PcFeatureId}`, choice: "variant" } })];
  const casts = (id: string, ability: "int" | "wis" | "cha") => ({ id: `${id}-source` as PcSpellSourceId, origin: { name: id, catalogId: 9 }, featureId: `${id}-list` as PcFeatureId, ability, spells: [] });
  const granted = (second: "wis" | "cha") => sources({ ...build, features: [...copy("first"), ...copy("second")],
    spellSources: [...build.spellSources, casts("first", "wis"), casts("second", second)] }).grants.get("local:option:9");
  expect(granted("wis")).toEqual({ ability: "wis", dc: 14 });
  expect(granted("cha")).toBeNull();
  // The answer alone, without its feature, still grants it.
  expect(sources({ ...build, features: [copy("first")[0]] }).grants.has("local:option:9")).toBe(true);
});

test("an invocation picked inside a class's feature casts as that class", () => {
  const parent = { id: "gift" as PcFeatureId, classId, category: "class" as const, name: "Gift", paragraphs: [], source: { name: "Gift", catalogId: 6 }, choices: [] };
  const child = { ...parent, id: "pick" as PcFeatureId, classId: undefined, source: { name: "Pick", catalogId: 9 }, from: { ref: "feature:gift" as `feature:${PcFeatureId}`, choice: "branch" } };
  expect(sources({ ...build, features: [parent, child] }).grants.get("local:option:9")).toEqual({ ability: "int", dc: 14 });
});
