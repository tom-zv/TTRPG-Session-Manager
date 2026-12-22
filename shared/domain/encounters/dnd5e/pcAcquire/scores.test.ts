import { describe, expect, test } from "vitest";
import type { PcBuild, PcFeatureChoice, PcFeatureId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcReleaseAbilityAnswers, pcReleaseIncreaseMarks } from "./scores.js";
import { validatePcBuild } from "../pcSheet.js";
import { entity, option, classOf, withClass, acquire } from "./fixtures.testSupport.js";

describe("feat increases are one legal award", () => {
  const values = ["str", "dex", "con", "wis"].map(value => ({ value, label: value }));
  const asi = option(88, "feat", "Ability Score Improvement", { choices: [
    { key: "boost", label: "Increase", kind: "weightedAbility", distributions: [[2], [1, 1]], values, ceiling: 20 },
  ] });
  const resilient = option(89, "feat", "Resilient", { choices: [
    { key: "boost", label: "Increase", kind: "ability", count: 1, linkedSave: "untrained", amount: 1, values, ceiling: 20 },
  ] });
  const base = { ...entity, abilityScores: { ...entity.abilityScores, str: 10, dex: 10, con: 10, wis: 13 } };
  const boost = (keys: string[], distribution?: number[]): PcFeatureChoice[] => [{
    key: "boost", ...(distribution ? { distribution } : {}),
    selections: keys.map((key, i) => ({ key, label: key, ...(distribution ? { weight: distribution[i] } : {}) })),
  }];

  test("ASI spends two points one way, never four, a partial split or a score above 20", () => {
    const take = (keys: string[], weights: number[], str = 10, omit = "") => acquire(asi, withClass(), {
      entity: { ...base, abilityScores: { ...base.abilityScores, str } }, selections: boost(keys, weights),
    }, key => !omit || !key.endsWith(omit)).entity.abilityScores;
    expect(take(["str"], [2])).toMatchObject({ str: 12, dex: 10, con: 10 });
    expect(take(["dex", "con"], [1, 1])).toMatchObject({ str: 10, dex: 11, con: 11 });
    expect(take(["str", "dex", "con"], [2, 1, 1])).toEqual(base.abilityScores);
    const both = [...boost(["str"], [2]), { ...boost(["dex", "con"], [1, 1])[0], key: "ability-2" }];
    expect(acquire(asi, withClass(), { entity: base, selections: both }).entity.abilityScores).toEqual(base.abilityScores);
    expect(take(["dex", "con"], [1, 1], 10, ".con")).toEqual(base.abilityScores);
    expect(take(["str"], [2], 19).str).toBe(19);
    expect(take(["str"], [2], 18).str).toBe(20);
    const boon = { ...asi, choices: asi.choices.map(choice => ({ ...choice, ceiling: 30 })) };
    expect(acquire(boon, withClass(), { entity: { ...base, abilityScores: { ...base.abilityScores, str: 20 } },
      selections: boost(["str"], [2]) }).entity.abilityScores.str).toBe(22);
  });

  test("Resilient grants WIS 14 and the WIS save from one answer or neither, including after eligibility changes", () => {
    const context = { entity: base, selections: boost(["wis"]) };
    const split = [...boost(["str"]), { key: "save-1", selections: [{ key: "save:wis", label: "Wisdom" }] }];
    const refused = acquire(resilient, withClass(), { ...context, selections: split });
    expect(refused.entity.abilityScores).toEqual(base.abilityScores);
    expect(refused.build.saves).toEqual({});
    const taken = acquire(resilient, withClass(), context);
    expect(taken.entity.abilityScores.wis).toBe(14);
    expect(taken.build.saves.wis?.rank).toBe("proficient");
    expect(taken.build.training.tools).toEqual([]);
    expect(validatePcBuild(taken.build)).toEqual([]);
    expect(acquire(resilient, withClass(), context, key => !key.includes(":save:")).entity.abilityScores.wis).toBe(13);
    const held = withClass(classOf(), { saves: { wis: { rank: "proficient" } } });
    expect(acquire(resilient, held, context).entity.abilityScores.wis).toBe(13);
    const classic = option(90, "feat", "Resilient", { choices: [
      { key: "boost", label: "Increase", kind: "ability", count: 1, linkedSave: "any", values, ceiling: 20 },
    ] });
    expect(acquire(classic, held, context).entity.abilityScores.wis).toBe(14);
  });

  test("Potent Dragonmark takes a single held casting ability, never an unrelated or ambiguous one", () => {
    const potent = option(91, "feat", "Potent Dragonmark", { choices: [
      { key: "dragonmark-ability", label: "Dragonmark", kind: "ability", count: 1, values, ceiling: 20 },
    ] });
    const mark = option(92, "feat", "Mark of Healing", { families: ["D"], choices: [
      { key: "casting", label: "Casting", kind: "ability", context: "spellcasting", count: 1, values },
    ] });
    const aberrant = option(93, "feat", "Aberrant Dragonmark", { families: ["D"], metadata: { spellcastingAbility: "con" } });
    const options = new Map([mark, aberrant].map(entry => [entry.id, entry]));
    const first = acquire(mark, withClass(), { selections: [{ key: "casting", selections: [{ key: "wis", label: "Wisdom" }] }] });
    const take = (build: PcBuild, key: string) => acquire(potent, build, {
      options, entity: base, selections: [{ key: "dragonmark-ability", selections: [{ key, label: key }] }],
    }).entity.abilityScores;
    expect(take(first.build, "wis").wis).toBe(14);
    expect(take(first.build, "str")).toEqual(base.abilityScores);
    expect(take(withClass(), "wis")).toEqual(base.abilityScores);
    expect(take(acquire(aberrant, first.build).build, "wis")).toEqual(base.abilityScores);
  });
});

describe("points released once per decrease (14-R1, 14b)", () => {
  const values = ["str", "dex"].map(value => ({ value, label: value }));
  const boon = option(260, "feat", "Plain Boon", { metadata: { abilityIncreases: [{ ability: "dex", amount: 1 }] }, choices: [
    { key: "boost", label: "Increase", kind: "ability", count: 1, amount: 2, values },
  ] });
  const answer: PcFeatureChoice = { key: "boost", selections: [{ key: "str", label: "str" }] };
  const BOON = "feature:boon" as PcOriginRef;
  const holder = (applied: string[]): PcBuild => withClass(classOf(), {
    originScores: { method: "manual", base: { str: 8, dex: 10, con: 12, int: 10, wis: 16, cha: 10 } },
    features: [{ id: "boon" as PcFeatureId, name: "Plain Boon", category: "feat", paragraphs: [], source: { name: "Plain Boon", catalogId: 260, applied }, choices: [answer] }],
  });
  const scores = { ...entity, abilityScores: { ...entity.abilityScores, str: 12, dex: 11 } };

  test("a plain ability answer without a cap or linked save gives its points back only when all answers are released", () => {
    const build = holder(["choice.boost.str"]);
    expect(pcReleaseAbilityAnswers({ build, entity: scores }, BOON, build.features[0].source, boon, [answer]).entity.abilityScores.str).toBe(12);
    expect(pcReleaseAbilityAnswers({ build, entity: scores }, BOON, build.features[0].source, boon, [answer], undefined, true).entity.abilityScores.str).toBe(10);
  });

  test("an unrelated lowering of the same ability is not taken for the award: only the decrease beyond the award's points", () => {
    const build = holder(["choice.boost.str", "fixed.dex"]);
    const lowered = { ...scores, abilityScores: { ...scores.abilityScores, str: 11 } };
    const decrease = new Map([["str", 1]] as const);
    const released = pcReleaseIncreaseMarks({ build, entity: lowered }, BOON, build.features[0].source, boon, [answer], new Map(decrease));
    expect(released.entity.abilityScores).toMatchObject({ str: 10, dex: 10 });
    // A decrease of the whole award takes nothing more, and each point counts once across two releases.
    const shared = new Map([["str", 2]] as const);
    const once = pcReleaseIncreaseMarks({ build, entity: { ...scores, abilityScores: { ...scores.abilityScores, str: 10 } } }, BOON, build.features[0].source, boon, [answer], shared);
    expect(once.entity.abilityScores).toMatchObject({ str: 10, dex: 10 });
    expect(shared.get("str")).toBe(0);
  });
});
