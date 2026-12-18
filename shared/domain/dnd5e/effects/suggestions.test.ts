import { expect, test } from "vitest";
import type { PcBuild, PcClassId, PcFeatureId, PcInventoryRow, PcSpellId, PcSpellSourceId } from "../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../../encounters/dnd5e/entity.js";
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
  const { grants } = sources(build);
  expect(grants.get("local:spell:20")).toEqual({ ability: "int", dc: 14 });
  expect(grants.get("local:spell:32")?.dc).toBe(15);
  expect(grants.has("local:spell:31")).toBe(false);
  expect(grants.has("local:spell:33")).toBe(false);
});

test("two eligible casting abilities conflict even with identical DCs, on both sheets and monster templates", () => {
  const { grants } = sources({ ...build, spellSources: [...build.spellSources, {
    id: "other" as PcSpellSourceId, origin: { name: "Charm" }, ability: "wis",
    spells: [{ id: "innate" as PcSpellId, spellId: 20, level: 1, name: "Mark", availability: "alwaysPrepared" }],
  }] });
  expect(grants.get("local:spell:20")).toBeNull();
  const spell = { name: "Mark", spellId: 20 };
  const monster = monsterEffectSources({ ...pc, role: "creature", spellcasting: [
    { name: "Book", descriptions: [], ability: "int", saveDc: 14, levels: [{ level: 1, spells: [spell] }] },
    { name: "Innate", descriptions: [], ability: "wis", saveDc: 14,
      frequencyGroups: [{ frequency: "will", spells: [spell, { name: "Hold", spellId: 22 }] }] },
  ] });
  expect(monster.grants.get("local:spell:20")).toBeNull();
  expect(monster.grants.get("local:spell:22")).toEqual({ ability: "wis", dc: 14 });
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
  const { grants } = sources(build, [{ ...item, copy: { attuned: true } }]);
  expect(grants.has("local:item:7")).toBe(true);
  expect(grants.get("local:spell:99")?.dc).toBe(14);
  const carried = { ...item, equipped: false, rules: { effects: [
    { kind: "saves", bonus: 1, requires: "carried" },
  ] } } satisfies PcInventoryRow;
  expect(sources(build, [carried]).grants.has("local:item:7")).toBe(true);
});
