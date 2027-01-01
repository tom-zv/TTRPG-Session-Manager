import { spellAttackBonus } from "shared/domain/dnd5e/statChange.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogFeatureValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcCalculatedSheet, PcClassId, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { isPcFeatureValue, PC_FEATURE_VALUE_MARK, pcFeatureValueMark, pcMarkedValues } from "./pcFeatureValueMarks.js";
import { pcFeatureNumbers } from "./pcFeatureValues.js";

const fighter = "fighter" as PcClassId;
const numbers = (level: number, scores: Partial<Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>> = {}) => ({
  level, itemModifiers: [], proficiency: 2 + Math.floor((level - 1) / 4),
  abilities: Object.fromEntries((["str", "dex", "con", "int", "wis", "cha"] as const)
    .map(key => [key, { score: scores[key] ?? 10, modifier: Math.floor(((scores[key] ?? 10) - 10) / 2) }])),
}) as unknown as PcCalculatedSheet;

const feature = (values: PcCatalogFeatureValue[], patch: Partial<PcFeature> = {}): PcFeature => ({
  id: "f" as PcFeatureId, name: "Feature", category: "class", classId: fighter, level: 1, choices: [], paragraphs: [],
  source: { name: "Feature", applied: values.map(pcFeatureValueMark) }, ...patch,
});
const build = (features: PcFeature[], level = 5, patch: Partial<PcBuild> = {}) => ({
  classes: [{ id: fighter, origin: { name: "Fighter" }, level, hitDie: 10 }], features, ...patch,
}) as unknown as PcBuild;
const read = (entry: PcFeature, level = 5, scores?: Parameters<typeof numbers>[1], patch?: Partial<PcBuild>) =>
  pcFeatureNumbers(entry, build([entry], level, patch), numbers(level, scores));

const secondWind: PcCatalogFeatureValue = { kind: "dice", by: "classLevel", steps: [{ level: 1, count: 1, faces: 10 }], plus: "classLevel" };
const wisDice: PcCatalogFeatureValue = { kind: "dice", by: "classLevel", steps: [{ level: 3, count: 1, faces: 6 }], count: "wis" };

describe("feature values", () => {
  test("dice add a level or a modifier, and a count taken from a score is at least one", () => {
    expect(read(feature([secondWind]))).toEqual(["1d10+5"]);
    expect(read(feature([{ ...secondWind, plus: "wis" }]), 5, { wis: 8 })).toEqual(["1d10-1"]);
    expect(read(feature([{ ...secondWind, plus: "wis" }]))).toEqual(["1d10"]);
    expect(read(feature([wisDice]), 5, { wis: 8 })).toEqual(["1d6"]);
    expect(read(feature([wisDice]), 5, { wis: 16 })).toEqual(["3d6"]);
    expect(read(feature([{ kind: "dice", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 4 }], count: "proficiency" }]), 9)).toEqual(["4d4"]);
  });

  test("a class value needs its class link and the feature's level; a character value needs neither", () => {
    expect(read(feature([secondWind], { classId: undefined }))).toEqual([]);
    expect(read(feature([secondWind], { level: 6 }))).toEqual([]);
    expect(read(feature([wisDice]), 2)).toEqual([]);
    expect(read(feature([{ kind: "dc", abilities: ["con"], from: 3 }], { classId: undefined }), 2)).toEqual([]);
    expect(read(feature([{ kind: "dc", abilities: ["con"], from: 3 }], { classId: undefined }), 3)).toEqual(["DC 10"]);
  });

  test("a spell save DC is that of the class: with its items, by its own list's ability, or as typed there", () => {
    const entry = feature([{ kind: "dc", spell: true, abilities: ["wis"] }]);
    const cards = (list: object, itemModifiers: object[] = []) => pcFeatureNumbers(entry, build([entry], 5, { spellSources: [{ id: "list", classId: fighter, spells: [], ...list }] } as never), { ...numbers(5, { wis: 16, cha: 20 }), itemModifiers } as never);
    expect(cards({})).toEqual(["DC 14"]);
    expect(cards({}, [{ rowId: "focus", item: "Focus", effect: { kind: "add", to: "dc", amount: 1, only: { purpose: "spell" } } }, { rowId: "focus", item: "Focus", effect: spellAttackBonus(2) }])).toEqual(["DC 15"]);
    expect(cards({ ability: "cha" })).toEqual(["DC 16"]);
    expect(cards({ dcOverride: 19 })).toEqual(["DC 19"]);
  });

  test("a DC takes the higher ability; a chosen one shows only once it is answered", () => {
    expect(read(feature([{ kind: "dc", abilities: ["str", "dex"] }]), 5, { str: 18, dex: 13 })).toEqual(["DC 15"]);
    expect(read(feature([{ kind: "dc", abilities: ["str", "dex"] }]), 5, { str: 8, dex: 16 })).toEqual(["DC 14"]);
    expect(read(feature([{ kind: "attack", abilities: ["int"] }]), 5, { int: 16 })).toEqual(["Attack +6"]);
    const chosen = feature([{ kind: "dc", abilities: ["int", "wis", "cha"], answeredBy: "Scion" }]);
    expect(read(chosen)).toEqual([]);
    const scion = feature([], { id: "s" as PcFeatureId, source: { name: "Scion" },
      choices: [{ key: "spellcasting-ability-cantrip-x", selections: [{ key: "wis", label: "Wisdom" }] }] });
    expect(pcFeatureNumbers(chosen, build([chosen, scion]), numbers(5, { wis: 14, cha: 20 }))).toEqual(["DC 13"]);
  });

  test("a DC that names its own entry reads the ability that entry's increase went to", () => {
    const poisoner = (choices: PcFeature["choices"]) => feature([{ kind: "dc", abilities: ["dex", "int"], answeredBy: "Poisoner" }], { source: { name: "Poisoner", applied: [pcFeatureValueMark({ kind: "dc", abilities: ["dex", "int"], answeredBy: "Poisoner" })] }, choices });
    expect(read(poisoner([]))).toEqual([]);
    expect(read(poisoner([{ key: "ability-1", selections: [{ key: "int", label: "Intelligence" }] }]), 5, { int: 16, dex: 18 })).toEqual(["DC 14"]);
  });

  test("an upgrade raises the die of its label and shows nothing of its own", () => {
    const base = feature([{ kind: "dice", label: "Intuition", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 4 }] }]);
    const greater = feature([{ kind: "dice", label: "Intuition", by: "characterLevel", steps: [{ level: 1, count: 1, faces: 6 }], upgrade: true }], { id: "g" as PcFeatureId });
    expect(read(greater)).toEqual([]);
    expect(pcFeatureNumbers(base, build([base, greater]), numbers(5))).toEqual(["Intuition 1d6"]);
    expect(read(base)).toEqual(["Intuition 1d4"]);
  });

  const breath = (count: number): PcCatalogFeatureValue => ({ kind: "dice", label: "Breath", by: "characterLevel", steps: [{ level: 1, count, faces: 10 }] });
  const species = { name: "Dragonborn", catalogId: 1, choices: [], applied: [pcFeatureValueMark(breath(2)), pcFeatureValueMark({ kind: "dc", label: "Breath", abilities: ["con"] })] };
  const text = feature([], { id: "t" as PcFeatureId, category: "species", source: { name: "Dragonborn", catalogId: 1 } });
  const lineage = feature([breath(3)], { id: "l" as PcFeatureId, category: "species", from: { ref: "species", choice: "lineage" }, source: { name: "Red", catalogId: 2, applied: [pcFeatureValueMark(breath(3))] } });

  test("the species' values show on the entry with its text, else on its lineage, whose own value stands for the species'", () => {
    const patch = { species } as unknown as Partial<PcBuild>;
    expect(pcFeatureNumbers(text, build([text], 5, patch), numbers(5))).toEqual(["Breath 2d10", "Breath DC 11"]);
    expect(pcFeatureNumbers(lineage, build([lineage], 5, patch), numbers(5))).toEqual(["Breath 3d10", "Breath DC 11"]);
    // An entry the player changed stays beside the lineage, and leaves it what it prints itself.
    const both = build([text, lineage], 5, patch);
    expect(pcFeatureNumbers(lineage, both, numbers(5))).toEqual(["Breath 3d10"]);
    expect(pcFeatureNumbers(text, both, numbers(5))).toEqual(["Breath DC 11"]);
    expect(pcFeatureNumbers(feature([], { from: { ref: "species", choice: "lineage" } }), both, numbers(5))).toEqual([]);
    // An older sheet without the entry shows nothing until Update.
    expect(pcFeatureNumbers(feature([]), build([], 5, patch), numbers(5))).toEqual([]);
  });

  test("a Martial Arts die is that of the linked class's own Monk edition, and shows nothing without it", () => {
    const rolls = feature([{ kind: "dice", by: "classLevel", facesFrom: "martialArts", steps: [{ level: 3, count: 2 }, { level: 11, count: 3 }] }]);
    const arts = (rule: string, classId = fighter) => feature([], { id: rule as PcFeatureId, classId, source: { name: "Martial Arts", applied: [`effect.unarmed=${rule}`] } });
    const held = (other: PcFeature, level: number) => pcFeatureNumbers(rolls, build([rolls, other], level), numbers(level));
    expect([3, 5, 11, 17].flatMap(level => held(arts("monk2024"), level))).toEqual(["2d6", "2d8", "3d10", "3d12"]);
    expect([3, 5, 11, 17].flatMap(level => held(arts("monk2014"), level))).toEqual(["2d4", "2d6", "3d8", "3d10"]);
    expect(held(arts("monk2024", "other" as PcClassId), 5)).toEqual([]);
    expect(isPcFeatureValue({ kind: "dice", by: "classLevel", facesFrom: "martialArts", steps: [{ level: 1, count: 1, faces: 6 }] })).toBe(false);
    expect(isPcFeatureValue({ kind: "dice", by: "classLevel", steps: [{ level: 1, count: 1 }] })).toBe(false);
  });

  test("a malformed or unknown mark reads as none", () => {
    const marks = ["effect.value=", "effect.value=nonsense", `${PC_FEATURE_VALUE_MARK}{"kind":"formula","text":"level*2"}`,
      `${PC_FEATURE_VALUE_MARK}{"kind":"dc","abilities":["luck"]}`, `${PC_FEATURE_VALUE_MARK}{"kind":"dc","abilities":["str"],"extra":1}`];
    expect(pcMarkedValues({ applied: marks })).toEqual([]);
    expect(isPcFeatureValue({ kind: "dice", by: "classLevel", steps: [{ level: 5, count: 1, faces: 6 }, { level: 3, count: 1, faces: 8 }] })).toBe(false);
    expect(isPcFeatureValue({ kind: "dice", by: "classLevel", steps: [{ level: 1, count: 1, faces: 6 }], upgrade: true })).toBe(false);
  });
});
