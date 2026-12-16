import { expect, test } from "vitest";
import type { PcBuild, PcBuildOrigin, PcClass, PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcSpellListOwners } from "./pcSpellLists.js";

const origin = (catalogId: number, name: string): PcBuildOrigin => ({ name, catalogId, choices: [] });
const fighter: PcClass = { id: "fighter" as PcClassId, level: 1, hitDie: 10, origin: origin(1, "Fighter") };
const build: Pick<PcBuild, "background" | "features"> = {
  background: origin(2, "Lorehold"),
  features: [{
    id: "mark" as PcFeatureId, name: "Mark", category: "feat", source: origin(3, "Mark"), paragraphs: [],
    choices: [
      { key: "branch.spell-package", selections: [{ key: "fire", label: "Fire" }] },
      { key: "skill", selections: [{ key: "arcana", label: "Arcana" }] },
    ],
  }],
};

test("a background gives no list to a noncaster or a class written by hand", () => {
  expect(pcSpellListOwners(build, fighter)).toEqual([]);
  expect(pcSpellListOwners(build, { ...fighter, rules: { spellcasting: { progression: "none", preparation: "known" } } })).toEqual([]);
  expect(pcSpellListOwners(build, { ...fighter, origin: { name: "Mage" }, rules: { spellcasting: { progression: "full", preparation: "known" } } })).toEqual([]);
});

test("each caster uses its own class level and subclass, plus the shared background and selected feat package", () => {
  const knight = { ...fighter, level: 3, subclass: origin(4, "Eldritch Knight"), rules: { subclassSpellcasting: { progression: "third", preparation: "known" } } } satisfies PcClass;
  const bard = { ...fighter, id: "bard" as PcClassId, level: 10, origin: origin(5, "Bard"), rules: { spellcasting: { progression: "full", preparation: "known" } } } satisfies PcClass;
  const common = (classLevel: number) => [
    { kind: "background", optionId: 2, classLevel },
    { kind: "feat", optionId: 3, classLevel, branches: [{ groupId: "spell-package", alternativeId: "fire" }] },
  ];
  expect(pcSpellListOwners(build, knight)).toEqual([
    { kind: "class", optionId: 1, classLevel: 3 }, { kind: "subclass", optionId: 4, classLevel: 3 }, ...common(3),
  ]);
  expect(pcSpellListOwners(build, bard)).toEqual([{ kind: "class", optionId: 5, classLevel: 10 }, ...common(10)]);
});
