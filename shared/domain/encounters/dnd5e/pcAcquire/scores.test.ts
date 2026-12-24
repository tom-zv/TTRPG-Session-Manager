import { describe, expect, test } from "vitest";
import type { PcBuild, PcFeatureChoice, PcFeatureId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcReleaseAbilityAnswers, pcReleaseIncreaseMarks } from "./scores.js";
import { resolveAcquirePlan } from "./plan.js";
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

  test("the answer naming the feat's own package leaves the increase standing; one to a choice it does not have refuses it", () => {
    const packaged = option(95, "feat", "Boon", {
      metadata: { groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "fire", label: "Fire" }] }] },
      choices: [{ key: "boost", label: "Increase", kind: "ability", count: 1, amount: 1, values, ceiling: 30 }],
    });
    const take = (key: string) => acquire(packaged, withClass(), {
      entity: base, selections: [{ key, selections: [{ key: "fire", label: "Fire" }] }, ...boost(["str"])],
    }).entity.abilityScores.str;
    expect(take("branch.spell-package")).toBe(11);
    expect(take("branch.other")).toBe(10);
    expect(take("ability-2")).toBe(10);
  });

  test("a chosen increase fits under its ceiling on top of the fixed one taken with it, and alone when that is declined", () => {
    const titan = option(94, "feat", "Titan's Heir", { metadata: { abilityIncreases: [{ ability: "str", amount: 2, ceiling: 20 }] },
      choices: [{ key: "boost", label: "Increase", kind: "ability", count: 1, amount: 1, values, ceiling: 20 }] });
    const take = (str: number, include?: (key: string) => boolean) => acquire(titan, withClass(), {
      entity: { ...base, abilityScores: { ...base.abilityScores, str } }, selections: boost(["str"]),
    }, include).entity.abilityScores.str;
    expect(take(17)).toBe(20);
    expect(take(19)).toBe(19);
    expect(take(19, key => !key.includes(":fixed."))).toBe(20);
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

  // DMG p282: a Bullywug's penalties are increases below 0, and go when the background takes over (species-1068).
  test("a released penalty comes back, whatever the request lowered", () => {
    const bullywug = option(261, "species", "Bullywug", { metadata: { abilityIncreases: [{ ability: "int", amount: -2 }, { ability: "cha", amount: -2 }] } });
    const build = holder(["fixed.int", "fixed.cha"]);
    const lowered = { ...scores, abilityScores: { ...scores.abilityScores, int: 8, cha: 8 } };
    const released = pcReleaseIncreaseMarks({ build, entity: lowered }, BOON, build.features[0].source, bullywug, [], new Map([["cha", 1]]));
    expect(released.entity.abilityScores).toMatchObject({ int: 10, cha: 10 });
    expect(released.build.features[0].source.applied).toBeUndefined();
  });

  // The plan raised CHA by the penalty's 2 already; a raise of 1 leaves the other point to come back.
  test.each([[-2, 8, 0], [-1, 7, 0], [-3, 9, -1]])("a raise of %i in the request stands for a penalty's points once", (decrease, sent, left) => {
    const frail = option(262, "species", "Frail", { metadata: { abilityIncreases: [{ ability: "cha", amount: -2 }] } });
    const build = holder(["fixed.cha"]);
    const shared = new Map([["cha", decrease]] as const);
    const released = pcReleaseIncreaseMarks({ build, entity: { ...scores, abilityScores: { ...scores.abilityScores, cha: sent } } }, BOON, build.features[0].source, frail, [], shared);
    expect(released.entity.abilityScores.cha).toBe(sent === 7 ? 8 : sent);
    expect(shared.get("cha")).toBe(left);
  });

  test.each([[2, 1, ["fixed.int", "capped.int=-1"]], [1, 1, ["fixed.int", "capped.int=0"]], [10, 8, ["fixed.int"]]])(
    "a -2 taken at %i leaves %i and gives back only what it took", (from, to, applied) => {
      const frail = option(263, "feat", "Frail", { metadata: { abilityIncreases: [{ ability: "int", amount: -2 }] } });
      const start = { ...entity, abilityScores: { ...entity.abilityScores, int: from } };
      const taken = acquire(frail, withClass(), { entity: start });
      const [{ id, source }] = taken.build.features;
      expect(taken.entity.abilityScores.int).toBe(to);
      expect(source.applied).toEqual(applied);
      expect(validatePcBuild(taken.build)).toEqual([]);
      expect(pcReleaseIncreaseMarks(taken, `feature:${id}`, source, frail, []).entity.abilityScores.int).toBe(from);
    });
});

describe("a fixed increase stops at its printed maximum", () => {
  const capstone = option(270, "classFeature", "Titan Within", { level: 20, metadata: { abilityIncreases: ["str", "con"].map(ability => ({ ability, amount: 4, ceiling: 25 })) } });
  const at = (str: number, con: number) => ({ ...entity, abilityScores: { ...entity.abilityScores, str, con } });
  const TITAN = "feature:titan" as PcOriginRef;
  const holder = (applied?: string[]): PcBuild => withClass(classOf(), {
    features: [{ id: "titan" as PcFeatureId, name: capstone.name, category: "class", paragraphs: [], source: { name: capstone.name, catalogId: capstone.id, ...(applied ? { applied } : {}) }, choices: [] }],
  });
  const increases = (build: PcBuild, scores: ReturnType<typeof at>, detail = capstone) =>
    resolveAcquirePlan(detail, { build, entity: scores, characterLevel: 20, featureId: "titan" as PcFeatureId }).lines.filter(line => line.kind === "abilityIncrease");
  const take = (scores: ReturnType<typeof at>, build = holder()) => acquire(capstone, build, { entity: scores, featureId: "titan" as PcFeatureId });
  const marks = (build: PcBuild) => build.features[0].source.applied;

  // [before], [after], the marks. 4 of 4, 2 of 4, 1 of 4, 0 of 4 at the maximum, and a score raised above it by hand.
  test.each([
    { from: [21, 20], to: [25, 24], applied: ["fixed.str", "fixed.con"] },
    { from: [23, 20], to: [25, 24], applied: ["fixed.str", "capped.str=2", "fixed.con"] },
    { from: [25, 24], to: [25, 25], applied: ["fixed.con", "capped.con=1"] },
    { from: [27, 23], to: [27, 25], applied: ["fixed.con", "capped.con=2"] },
  ])("$from becomes $to, and giving the feature up returns $from", ({ from, to, applied }) => {
    const taken = take(at(from[0], from[1]));
    expect([taken.entity.abilityScores.str, taken.entity.abilityScores.con]).toEqual(to);
    expect(marks(taken.build)).toEqual(applied);
    expect(validatePcBuild(taken.build)).toEqual([]);
    // Taken again it adds nothing.
    expect(take({ ...entity, abilityScores: taken.entity.abilityScores }, taken.build)).toEqual(taken);
    const released = pcReleaseIncreaseMarks(taken, TITAN, taken.build.features[0].source, capstone, []);
    expect([released.entity.abilityScores.str, released.entity.abilityScores.con]).toEqual(from);
    expect(marks(released.build)).toBeUndefined();
  });

  test("the plan offers the part that fits, and shows a held increase as the points it gave", () => {
    expect(increases(holder(), at(23, 25)).map(line => line.label)).toEqual(["STR +2"]);
    const held = increases(holder(["fixed.str", "capped.str=2", "fixed.con"]), at(25, 24));
    expect(held.map(line => [line.label, line.alreadyPresent])).toEqual([["STR +2", true], ["CON +4", true]]);
  });

  test("the points given stay as recorded when the option's own increase is edited or dropped", () => {
    const build = holder(["fixed.str", "capped.str=2"]);
    for (const abilityIncreases of [[{ ability: "str", amount: 6, ceiling: 30 }], []]) {
      const edited = { ...capstone, metadata: { abilityIncreases } };
      expect(pcReleaseIncreaseMarks({ build, entity: at(25, 20) }, TITAN, build.features[0].source, edited, []).entity.abilityScores.str).toBe(23);
    }
  });

  test("a half feat's +1 at 20 is still left off", () => {
    const actor = { ...capstone, metadata: { abilityIncreases: [{ ability: "str", amount: 1, ceiling: 20 }] } };
    expect(increases(holder(), at(20, 10), actor)).toEqual([]);
    expect(increases(holder(), at(19, 10), actor).map(line => line.label)).toEqual(["STR +1"]);
  });
});

// XPHB: a background raises three named abilities by +2/+1 or +1/+1/+1, none above 20.
describe("a background's increases at the maximum waste a point instead of having no answer", () => {
  const soldier = option(280, "background", "Soldier", { choices: [
    { key: "boost", label: "Increases", kind: "weightedAbility", distributions: [[2, 1], [1, 1, 1]], ceiling: 20,
      values: ["str", "dex", "con"].map(value => ({ value, label: value })) },
  ] });
  const answer = (abilities: string[], weights: number[]): PcFeatureChoice[] => [{ key: "boost", distribution: weights,
    selections: abilities.map((key, i) => ({ key, label: key, weight: weights[i] })) }];
  const held = (applied?: string[]) => withClass(classOf(), { background: { name: "Soldier", catalogId: 280, choices: [], ...(applied ? { applied } : {}) } });
  const take = (from: number[], abilities: string[], weights: number[]) => acquire(soldier, held(), {
    entity: { ...entity, abilityScores: { ...entity.abilityScores, str: from[0], dex: from[1], con: from[2] } }, selections: answer(abilities, weights),
  });
  const three = ({ abilityScores: { str, dex, con } }: Pick<typeof entity, "abilityScores">) => [str, dex, con];

  test.each([
    { from: [20, 20, 14], abilities: ["str", "dex", "con"], weights: [1, 1, 1], to: [20, 20, 15], capped: ["capped.choice.boost.str=0", "capped.choice.boost.dex=0"] },
    { from: [20, 20, 14], abilities: ["con", "str"], weights: [2, 1], to: [20, 20, 16], capped: ["capped.choice.boost.str=0"] },
    { from: [19, 20, 20], abilities: ["str", "dex"], weights: [2, 1], to: [20, 20, 20], capped: ["capped.choice.boost.str=1", "capped.choice.boost.dex=0"] },
    { from: [22, 20, 14], abilities: ["con", "str"], weights: [2, 1], to: [22, 20, 16], capped: ["capped.choice.boost.str=0"] },
  ])("$abilities $weights from $from becomes $to, and the release returns $from", ({ from, abilities, weights, to, capped }) => {
    const taken = take(from, abilities, weights);
    expect(three(taken.entity)).toEqual(to);
    const background = taken.build.background!;
    expect(background.applied?.filter(mark => mark.startsWith("capped."))).toEqual(capped);
    expect(validatePcBuild(taken.build)).toEqual([]);
    const released = pcReleaseIncreaseMarks(taken, "background", background, soldier, answer(abilities, weights));
    expect(three(released.entity)).toEqual(from);
    expect(released.build.background?.applied).toBeUndefined();
  });

  test.each([
    { why: "+2 on an ability at 20 while another has room for it", from: [20, 20, 14], abilities: ["str", "con"], weights: [2, 1] },
    { why: "+1 at 20 while the third ability has room", from: [20, 14, 14], abilities: ["dex", "str"], weights: [2, 1] },
  ])("refused as before: $why", ({ from, abilities, weights }) => {
    expect(three(take(from, abilities, weights).entity)).toEqual(from);
  });
});
