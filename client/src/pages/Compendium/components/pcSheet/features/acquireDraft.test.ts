import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeatureChoice, PcFeatureId, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcAttunementLimit } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcFeatureDice, pcFeatureDiceMark } from "shared/domain/encounters/dnd5e/pcFeatureDice.js";
import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { choiceDecisions, describeAnswer } from "../build/choiceDecisions.js";
import { pcWithReleasedLines } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { openDecisions } from "../build/buildStatus.js";
import { acquireItemId, keepRules, lostRules, previewAcquire, withTypedAnswers, type AcquireAnswers } from "./acquireDraft.js";
import { removeFeature } from "./buildChanges.js";
import { applyUses, poolSharers } from "./featureUses.js";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";

const SKILLS = ["arcana", "history", "insight", "stealth"].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
const skillExpert: PcCatalogOptionDetail = {
  id: 90, kind: "feat", name: "Skill Expert", source: "XPHB", origin: "imported", sections: [{ text: "Skill Expert rules." }], metadata: {}, references: [],
  choices: [
    { key: "skill-1", label: "Choose skill proficiencies", kind: "skill", count: 1, values: SKILLS },
    { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 1, values: SKILLS },
  ],
};
const build: PcBuild = { ...emptyCaster.build, skills: { arcana: { rank: "proficient" }, stealth: { rank: "expertise" } } };
const catalog = { options: new Map([[skillExpert.id, skillExpert]]), failed: new Set<number>() };
const answers = (picks: Record<string, string[]>): AcquireAnswers => ({
  ticks: {}, choices: { "90": Object.fromEntries(Object.entries(picks).map(([key, skills]) => [key, { picks: skills.map(skill => ({ key: skill, label: skill })), dirty: true }])) },
});
const preview = (picks: Record<string, string[]>) => previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: 90 }], answers(picks), catalog);
const offered = (picks: Record<string, string[]>) => {
  const choice = preview(picks).nodes[0].choices.find(entry => entry.key === "expertise-1");
  return choice && "values" in choice ? choice.values.map(value => value.value) : [];
};

test("an Expertise chooser offers the skills the character is proficient in, Expertise set by hand, and the feat's own skill pick", () => {
  expect(offered({})).toEqual(["arcana", "stealth"]);
  expect(offered({ "skill-1": ["insight"] })).toEqual(["arcana", "insight", "stealth"]);
});

test("an Expertise pick the character is not proficient in is an error and nothing is sent; a proficient one is sent as Expertise", () => {
  const refused = preview({ "expertise-1": ["history"] });
  expect(refused.invalid).toBe(true);
  expect(refused.nodes[0].errors["expertise-1"]).toBeDefined();

  const sent = preview({ "skill-1": ["insight"], "expertise-1": ["insight"] });
  expect(sent.invalid).toBe(false);
  expect(sent.requests[0].selections).toContainEqual({ key: "expertise-1", rank: "expertise", selections: [{ key: "insight", label: "insight" }] });
  expect(sent.build.skills.insight).toEqual({ rank: "expertise" });
});

test("unticking the feat's own proficiency line makes its Expertise pick an error that keeps the pick; ticking it again or a held skill is valid (F3-R1)", () => {
  const picks = { "skill-1": ["insight"], "expertise-1": ["insight"] };
  const lineId = preview(picks).nodes[0].lines.find(view => view.line.apply?.kind === "skill" && !view.line.apply.rank)?.id ?? "";
  const withTick = (ticked: boolean) => previewAcquire(
    { build, entity: emptyCaster.entity }, [{ optionId: 90 }], { ...answers(picks), ticks: { [lineId]: ticked } }, catalog,
  );

  const unticked = withTick(false);
  expect(unticked.invalid).toBe(true);
  expect(unticked.nodes[0].errors["expertise-1"]).toMatch(/tick it again/i);
  expect(unticked.nodes[0].drafts["expertise-1"].picks.map(pick => pick.key)).toEqual(["insight"]);
  expect(unticked.build.skills.insight).toBeUndefined();

  const ticked = withTick(true);
  expect(ticked.invalid).toBe(false);
  expect(ticked.build.skills.insight).toEqual({ rank: "expertise" });

  const held = previewAcquire(
    { build, entity: emptyCaster.entity }, [{ optionId: 90 }], { ...answers({ "skill-1": ["insight"], "expertise-1": ["arcana"] }), ticks: { [lineId]: false } }, catalog,
  );
  expect(held.invalid).toBe(false);
  expect(held.build.skills.arcana).toEqual({ rank: "expertise" });
});

describe("Expertise taken by one answer of a save is not offered to another (10cut-A1, A3)", () => {
  const origin = (id: number, kind: "background" | "species", name: string, choices: PcCatalogChoice[]): PcCatalogOptionDetail => ({
    id, kind, name, source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: `${name} rules.` }], metadata: {}, references: [], choices,
  });
  const expertise = (key: string, count = 1): PcCatalogChoice => ({ key, label: "Choose skills for Expertise", kind: "expertise", count, values: SKILLS });
  const linked = (option: PcCatalogOptionDetail, choices: PcFeatureChoice[] = []) => ({ name: option.name, book: "IRONVALE", catalogId: option.id, catalogRevision: 1, choices });
  const proficient: PcBuild["skills"] = { arcana: { rank: "proficient" }, insight: { rank: "proficient" } };
  const draft = (picks: Record<string, Record<string, string[]>>): AcquireAnswers => ({
    ticks: {},
    choices: Object.fromEntries(Object.entries(picks).map(([node, byKey]) => [node, Object.fromEntries(Object.entries(byKey)
      .map(([key, skills]) => [key, { picks: skills.map(skill => ({ key: skill, label: skill })), dirty: true }]))])),
  });
  const offeredIn = (result: ReturnType<typeof previewAcquire>, node: string, key: string) => {
    const choice = result.nodes.find(entry => entry.id === node)?.choices.find(entry => entry.key === key);
    return choice && "values" in choice ? choice.values.map(value => value.value) : [];
  };

  describe("A3: two Expertise choices of one background", () => {
    const twin = origin(91, "background", "Twin Scholar", [expertise("expertise-a"), expertise("expertise-b")]);
    const twinBuild: PcBuild = { ...emptyCaster.build, skills: proficient, background: linked(twin) };
    const run = (picks: Record<string, string[]>) => previewAcquire(
      { build: twinBuild, entity: emptyCaster.entity }, [{ optionId: twin.id }], draft({ "91": picks }), { options: new Map([[twin.id, twin]]), failed: new Set<number>() },
    );

    test("the second does not offer the skill the first took, both on one skill is an error on the second, and two skills are sent together", () => {
      expect(offeredIn(run({ "expertise-a": ["insight"] }), "91", "expertise-b")).toEqual(["arcana"]);
      const twice = run({ "expertise-a": ["insight"], "expertise-b": ["insight"] });
      expect(twice.invalid).toBe(true);
      expect(Object.keys(twice.nodes[0].errors)).toEqual(["expertise-b"]);

      const both = run({ "expertise-a": ["insight"], "expertise-b": ["arcana"] });
      expect(both.invalid).toBe(false);
      expect(both.requests).toEqual([expect.objectContaining({ keys: [`${twin.id}:skill:choice.expertise-a.insight`, `${twin.id}:skill:choice.expertise-b.arcana`] })]);
    });
  });

  describe("A3: a proficiency this plan gives does not free a skill another answer claims", () => {
    const scholar = origin(95, "background", "Scholar", [expertise("expertise")]);
    const kin = origin(96, "species", "Lorekin", [{ key: "skill-1", label: "Choose a skill proficiency", kind: "skill", count: 1, values: SKILLS }, expertise("expertise-1")]);
    const claim: PcFeatureChoice = { key: "expertise", rank: "expertise", selections: [{ key: "insight", label: "insight" }] };
    // Insight's rank was cleared in Details → Proficiencies; the background's stored answer still claims it. Stealth is
    // Expertise set by hand that nothing claims.
    const claimed: PcBuild = { ...emptyCaster.build, skills: { stealth: { rank: "expertise" } }, background: linked(scholar, [claim]), species: linked(kin) };
    const run = (picks: Record<string, string[]>, patch: Partial<PcBuild> = {}) => previewAcquire(
      { build: { ...claimed, ...patch }, entity: emptyCaster.entity }, [{ optionId: kin.id }], draft({ "96": picks }), { options: new Map([[kin.id, kin]]), failed: new Set<number>() },
    );

    test("a skill the background claims is not offered through the species' ticked proficiency, and both picks on it are an error that does not ask to tick it again", () => {
      expect(offeredIn(run({ "skill-1": ["insight"] }), "96", "expertise-1")).toEqual(["stealth"]);
      const twice = run({ "skill-1": ["insight"], "expertise-1": ["insight"] });
      expect(twice.invalid).toBe(true);
      expect(twice.nodes[0].errors["expertise-1"]).toBeDefined();
      expect(twice.nodes[0].errors["expertise-1"]).not.toMatch(/tick it again/i);
    });

    test("an unclaimed skill the species gives is offered and valid; the species' own half answer and hand-set Expertise stay offered", () => {
      expect(offeredIn(run({ "skill-1": ["arcana"] }), "96", "expertise-1")).toEqual(["arcana", "stealth"]);
      const taken = run({ "skill-1": ["arcana"], "expertise-1": ["arcana"] });
      expect(taken.invalid).toBe(false);
      expect(taken.requests[0].keys).toContain(`${kin.id}:skill:choice.expertise-1.arcana`);
      expect(taken.build.skills.arcana).toEqual({ rank: "expertise" });

      const half = run({}, {
        skills: { arcana: { rank: "expertise" }, stealth: { rank: "expertise" } },
        species: linked(kin, [{ key: "skill-1", selections: [{ key: "arcana", label: "arcana" }] }, { key: "expertise-1", rank: "expertise", selections: [{ key: "arcana", label: "arcana" }] }]),
      });
      expect(offeredIn(half, "96", "expertise-1")).toEqual(["arcana", "stealth"]);
    });
  });

  describe("A1: a held background and species, each with an Expertise choice, answered together at Origin", () => {
    const sage = origin(93, "background", "Sage", [expertise("expertise", 2)]);
    const elf = origin(94, "species", "Elf", [expertise("expertise")]);
    const options = { options: new Map([[sage.id, sage], [elf.id, elf]]), failed: new Set<number>() };
    // The background's request goes first, as Origin sends its held origins (background, then species).
    const run = (picks: Record<string, Record<string, string[]>>, patch: Partial<PcBuild> = {}) => previewAcquire(
      { build: { ...emptyCaster.build, skills: proficient, background: linked(sage), species: linked(elf), ...patch }, entity: emptyCaster.entity },
      [{ optionId: sage.id }, { optionId: elf.id }], draft(picks), options,
    );

    test("Insight taken by the background first is not offered to the species", () => {
      const result = run({ "93": { expertise: ["insight"] } });
      expect(offeredIn(result, "94", "expertise")).toEqual(["arcana"]);
      expect(result.invalid).toBe(false);
    });

    test("Insight picked on the species first and then on the background stays the background's: the species' pick is flagged before Confirm", () => {
      expect(run({ "94": { expertise: ["insight"] } }).invalid).toBe(false);
      const result = run({ "94": { expertise: ["insight"] }, "93": { expertise: ["insight"] } });
      expect(result.invalid).toBe(true);
      expect(result.nodes.find(node => node.id === "93")?.errors).toEqual({});
      expect(result.nodes.find(node => node.id === "94")?.errors.expertise).toBeDefined();
      // The pick stays drawn, so the player sees what to change.
      expect(offeredIn(result, "94", "expertise")).toEqual(["arcana", "insight"]);
      expect(run({ "94": { expertise: ["arcana"] }, "93": { expertise: ["insight"] } }).invalid).toBe(false);
    });

    test("a background's half answer keeps its own pick, which the species is not offered", () => {
      const half = { background: linked(sage, [{ key: "expertise", rank: "expertise", selections: [{ key: "insight", label: "insight" }] }]), skills: { ...proficient, insight: { rank: "expertise" as const } } };
      const result = run({}, half);
      expect(offeredIn(result, "93", "expertise")).toEqual(["arcana", "insight"]);
      expect(offeredIn(result, "94", "expertise")).toEqual(["arcana"]);
      const completed = run({ "93": { expertise: ["insight", "arcana"] } }, half);
      expect(completed.invalid).toBe(false);
      expect(offeredIn(completed, "94", "expertise")).toEqual([]);
    });
  });
});

describe("one answer for the whole feat award", () => {
  const values = ["str", "dex", "con", "wis"].map(value => ({ value, label: value }));
  const run = (choice: PcCatalogChoice, draft: AcquireAnswers["choices"][string][string], str = 10, ticks: AcquireAnswers["ticks"] = {}) => {
    const option = { ...skillExpert, choices: [choice] };
    const entity = { ...emptyCaster.entity, abilityScores: { ...emptyCaster.entity.abilityScores, str, dex: 10, con: 10, wis: 13 } };
    const features: PcBuild["features"] = [{ id: "feature-four" as PcFeatureId, category: "feat", name: option.name,
      source: { name: option.name, catalogId: option.id }, paragraphs: [], choices: [] }];
    return previewAcquire({ build: { ...build, features, saves: { dex: { rank: "proficient" } } }, entity }, [{ optionId: 90 }],
      { ticks, choices: { "90": { boost: draft } } }, { options: new Map([[90, option]]), failed: new Set() });
  };

  test("the ASI preview confirms exactly one split and refuses a partial tick or an increase over 20", () => {
    const choice: PcCatalogChoice = { kind: "weightedAbility", key: "boost", label: "Increase", distributions: [[2], [1, 1]], values, ceiling: 20 };
    const split = { picks: [], dirty: true, distribution: 1, weighted: ["dex", "con"] };
    const preview = run(choice, split);
    expect(preview.requests).toMatchObject([{ keys: ["90:abilityIncrease:choice.boost.dex", "90:abilityIncrease:choice.boost.con"] }]);
    expect(preview.entity.abilityScores).toMatchObject({ str: 10, dex: 11, con: 11 });
    expect(run(choice, split, 10, { "90|90:abilityIncrease:choice.boost.con": false })).toMatchObject({ invalid: true, requests: [] });
    const single = { ...split, distribution: 0, weighted: ["str"] };
    expect(run(choice, single).entity.abilityScores.str).toBe(12);
    expect(run(choice, single, 19)).toMatchObject({ invalid: true, requests: [] });
  });

  test("the Resilient preview excludes DEX, grants WIS and its save, and blocks a stale pick", () => {
    const choice: PcCatalogChoice = { kind: "ability", key: "boost", label: "Increase", count: 1, values, linkedSave: "untrained", ceiling: 20 };
    const pick = (key: string) => ({ picks: [{ key, label: key }], dirty: true });
    const preview = run(choice, pick("wis"));
    expect(preview.nodes[0].choices).toMatchObject([{ values: [{ value: "str" }, { value: "con" }, { value: "wis" }] }]);
    expect(preview.requests).toMatchObject([{ keys: ["90:abilityIncrease:choice.boost.wis", "90:save:choice.boost.wis"] }]);
    expect(preview.build.saves.wis?.rank).toBe("proficient");
    expect(preview.entity.abilityScores.wis).toBe(14);
    expect(run(choice, pick("dex"))).toMatchObject({ invalid: true, requests: [] });
    expect(run(choice, pick("wis"), 10, { "90|90:save:choice.boost.wis": false })).toMatchObject({ invalid: true, requests: [] });
  });
});

describe("an earlier level's pick taken in one save with a later feature's increase", () => {
  const classId = "titan" as PcClassId;
  const row = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail =>
    ({ id, kind, name, source: "XPHB", origin: "imported", sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [], ...patch });
  const capstone = row(401, "classFeature", "Titan Within", { level: 20, metadata: { abilityIncreases: [{ ability: "str", amount: 4, ceiling: 25 }] } });
  const boon = row(402, "feat", "Boon of Might", { choices: [{ kind: "ability", key: "boost", label: "Increase", count: 1, amount: 1, ceiling: 30, values: [{ value: "str", label: "Strength" }] }] });
  const titan = row(400, "class", "Titan", {
    references: [{ relation: "progression", level: 20, option: capstone }],
    choices: [{ kind: "feat", key: "award", label: "Epic Boon", count: 1, level: 19, filter: { families: [] } }],
  });
  const options = new Map([titan, capstone, boon].map(entry => [entry.id, entry]));
  const at = (level: number, patch: Partial<PcBuild> = {}): PcBuild => ({ ...emptyCaster.build, startingClassId: classId,
    classes: [{ id: classId, origin: { name: titan.name, catalogId: titan.id, choices: [] }, level, hitDie: 12 }],
    levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId, spells: [] })), ...patch });
  const root = `400@${classId}`;
  const pickBoon: AcquireAnswers["choices"] = { [root]: { award: { picks: [{ key: "boon", label: boon.name, catalogId: boon.id }], dirty: true } },
    [`${root}>400:feature:choice.award.402`]: { boost: { picks: [{ key: "str", label: "Strength" }], dirty: true } } };
  const run = (build: PcBuild, previous: PcBuild, str: number, choices: AcquireAnswers["choices"] = {}) => previewAcquire(
    { build, previous, entity: { ...emptyCaster.entity, abilityScores: { ...emptyCaster.entity.abilityScores, str } } }, [{ optionId: 400, classId }],
    { ticks: { [`${root}>400:feature:401|401:abilityIncrease:fixed.str`]: true }, choices }, { options, failed: new Set() });

  test.each([{ str: 20, total: 25 }, { str: 22, total: 25 }, { str: 18, total: 23 }])("Strength $str reaches $total in one save as in two", ({ str, total }) => {
    const together = run(at(20), at(18), str, pickBoon);
    expect(together.entity.abilityScores.str).toBe(total);
    expect(together.requests.map(request => request.optionId)).toEqual([400, 402, 401]);
    const first = run(at(19), at(18), str, pickBoon);
    expect(first.entity.abilityScores.str).toBe(str + 1);
    // Saved, the boon has an ID of its own, not the preview's stand-in.
    const saved = { ...first.build, features: first.build.features.map(entry => ({ ...entry, id: `saved-${entry.id}` as PcFeatureId })) };
    const second = run({ ...saved, classes: saved.classes.map(entry => ({ ...entry, level: 20 })), levels: at(20).levels }, saved, str + 1);
    expect(second.entity.abilityScores.str).toBe(total);
  });
});

// 15-R1, R2: a level that grants a feature with no line of its own left sends only the parent's request. The server must
// stamp and settle that feature itself (pcAcquireBenefits.int.test.ts proves it with these requests).
describe("a granted feature with nothing left to add gets no request of its own", () => {
  const classId = "vanguard" as PcClassId;
  const grantedAt2 = (granted: PcCatalogOptionDetail): PcCatalogOptionDetail => ({
    id: 300, kind: "class", name: "Vanguard", source: "XPHB", origin: "imported", sections: [{ text: "Vanguard rules." }], metadata: {}, choices: [],
    references: [{ relation: "progression", level: 2, option: { id: granted.id, name: granted.name, kind: granted.kind, source: granted.source, origin: granted.origin } }],
  });
  const feature = (id: number, name: string, metadata: PcCatalogOptionDetail["metadata"]): PcCatalogOptionDetail =>
    ({ id, kind: "classFeature", name, source: "XPHB", origin: "imported", level: 2, sections: [{ text: `${name} rules.` }], metadata, choices: [], references: [] });
  const levelTwo = (granted: PcCatalogOptionDetail, patch: Partial<PcBuild> = {}) => {
    const klass = grantedAt2(granted);
    const level = (n: number): PcBuild => ({ ...emptyCaster.build, ...patch, startingClassId: classId,
      classes: [{ id: classId, origin: { name: klass.name, catalogId: klass.id, choices: [] }, level: n, hitDie: 8 }],
      levels: Array.from({ length: n }, (_, i) => ({ level: i + 1, classId, spells: [] })) });
    return previewAcquire({ build: level(2), entity: emptyCaster.entity, previous: level(1) }, [{ optionId: klass.id, classId }], { ticks: {}, choices: {} },
      { options: new Map([[klass.id, klass], [granted.id, granted]]), failed: new Set() });
  };

  test("Magic Item Adept: the parent's request alone, and the preview's feature already holds the limit", () => {
    const preview = levelTwo(feature(301, "Magic Item Adept", { attunementLimit: 4 }));
    expect(preview.requests).toEqual([{ optionId: 300, classId, keys: ["300:feature:301"] }]);
    expect(preview.build.features.map(entry => entry.source.applied)).toEqual([["attunement.4", `award.class:${classId}`]]);
    expect(pcAttunementLimit(preview.build)).toBe(4);
  });

  test("Slippery Mind with Wisdom held: the parent's request alone; without Wisdom the feature asks for its save", () => {
    const slippery = feature(302, "Slippery Mind", { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom", grantId: "save-wis" }] });
    expect(levelTwo(slippery, { saves: { wis: { rank: "proficient" } } }).requests).toEqual([{ optionId: 300, classId, keys: ["300:feature:302"] }]);
    expect(levelTwo(slippery).requests).toEqual([{ optionId: 300, classId, keys: ["300:feature:302"] }, { optionId: 302, classId, keys: ["302:save:wis"] }]);
  });
});

describe("training substitutes are asked only while their primary is held (15, policy 1)", () => {
  const tool = (label: string) => ({ category: "tool" as const, value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" as const });
  const [tinker, potter] = ["Tinker's Tools", "Potter's Tools"].map(tool);
  const fixed = (label: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, source: "XPHB", grantId: `tool-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
  const trades: PcCatalogOptionDetail = {
    id: 1502, kind: "subclassFeature", name: "Tools of the Trade", source: "EFA", origin: "imported", sections: [{ text: "Tools." }], references: [], level: 3,
    metadata: { proficiencies: [fixed("Alchemist's Supplies"), fixed("Herbalism Kit")] },
    choices: [
      { kind: "proficiency", key: "alchemist-instead", label: "Instead of Alchemist's Supplies", count: 1, substituteFor: "tool-alchemist-s-supplies", values: [tinker, potter] },
      { kind: "proficiency", key: "herbalism-instead", label: "Instead of Herbalism Kit", count: 1, substituteFor: "tool-herbalism-kit", values: [tinker, potter] },
    ],
  };
  const tools = (...names: string[]): PcBuild => ({ ...emptyCaster.build, training: { armor: [], weapons: [], tools: names, languages: [] } });
  const preview = (base: PcBuild) => previewAcquire({ build: base, entity: emptyCaster.entity }, [{ optionId: trades.id }], { ticks: {}, choices: {} },
    { options: new Map([[trades.id, trades]]), failed: new Set<number>() });
  const asked = (base: PcBuild) => preview(base).nodes[0].choices.map(choice => choice.key);

  test("neither, one and both primaries held ask none, one and both substitutes", () => {
    expect(asked(tools())).toEqual([]);
    expect(asked(tools("Alchemist's Supplies"))).toEqual(["alchemist-instead"]);
    expect(asked(tools("Herbalism Kit"))).toEqual(["herbalism-instead"]);
    expect(asked(tools("Alchemist's Supplies", "Herbalism Kit"))).toEqual(["alchemist-instead", "herbalism-instead"]);
  });

  test("a fixed grant with no primary held asks nothing and leaves nothing open", () => {
    const node = preview(tools()).nodes[0];
    expect(node.choices).toEqual([]);
    expect(node.review).toEqual([]);
    expect(preview(tools()).invalid).toBe(false);
  });

  test("a held substitute whose primary was cleared stays as picked and is flagged for review, never replaced", () => {
    const held: PcBuild = {
      ...tools("Alchemist's Supplies", "Tinker's Tools"),
      features: [{ id: "feat-1" as PcFeatureId, name: "Tools of the Trade", source: { name: "Tools of the Trade", book: "EFA", catalogId: trades.id }, category: "subclass", paragraphs: [], choices: [
        { key: "alchemist-instead", selections: [{ key: tinker.value, label: tinker.label }] },
      ] }],
    };
    const base = { build: held, entity: emptyCaster.entity };
    const catalog = { options: new Map([[trades.id, trades]]), failed: new Set<number>() };
    const open = previewAcquire(base, [{ optionId: trades.id, answered: false }], { ticks: {}, choices: {} }, catalog).nodes[0];
    expect(open.review).toEqual([]);
    expect(open.drafts["alchemist-instead"].picks.map(pick => pick.key)).toEqual([tinker.value]);

    const cleared = previewAcquire({ build: { ...held, training: { ...held.training, tools: ["Tinker's Tools"] } }, entity: emptyCaster.entity },
      [{ optionId: trades.id }], { ticks: {}, choices: {} }, catalog).nodes[0];
    expect(cleared.review).toEqual(["alchemist-instead"]);
    expect(cleared.drafts["alchemist-instead"].picks.map(pick => pick.key)).toEqual([tinker.value]);
    const [row] = choiceDecisions({
      preview: previewAcquire({ build: { ...held, training: { ...held.training, tools: ["Tinker's Tools"] } }, entity: emptyCaster.entity },
        [{ optionId: trades.id }], { ticks: {}, choices: {} }, catalog),
      answers: { ticks: {}, choices: {} }, onAnswers: () => {},
    });
    expect(row.state).toBe("open");
    expect(row.answer).toMatch(/Tinker's Tools · Needs review/);
  });
});

describe("both training substitute slots while an answer is edited (Q62)", () => {
  const tool = (label: string) => ({ category: "tool" as const, value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" as const });
  const [tinker, potter, glass] = ["Tinker's Tools", "Potter's Tools", "Glassblower's Tools"].map(tool);
  const fixed = (label: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, source: "XPHB", grantId: `tool-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
  const trades: PcCatalogOptionDetail = {
    id: 1503, kind: "subclassFeature", name: "Tools of the Trade", source: "EFA", origin: "imported", sections: [{ text: "Tools." }], references: [], level: 3,
    metadata: { proficiencies: [fixed("Alchemist's Supplies"), fixed("Herbalism Kit")] },
    choices: [
      { kind: "proficiency", key: "alchemist-instead", label: "Instead of Alchemist's Supplies", count: 1, substituteFor: "tool-alchemist-s-supplies", values: [tinker, potter, glass] },
      { kind: "proficiency", key: "herbalism-instead", label: "Instead of Herbalism Kit", count: 1, substituteFor: "tool-herbalism-kit", values: [tinker, potter, glass] },
    ],
  };
  const catalog = { options: new Map([[trades.id, trades]]), failed: new Set<number>() };
  const held = (...names: string[]): PcBuild => ({
    ...emptyCaster.build, training: { armor: [], weapons: [], tools: names, languages: [] },
    features: [{ id: "feat-1" as PcFeatureId, name: "Tools of the Trade", source: { name: "Tools of the Trade", book: "EFA", catalogId: trades.id }, category: "subclass", paragraphs: [], choices: [
      { key: "alchemist-instead", selections: [{ key: tinker.value, label: tinker.label }] },
      { key: "herbalism-instead", selections: [{ key: potter.value, label: potter.label }] },
    ] }],
  });
  const edit = (build: PcBuild, picks: Record<string, string[]> = {}) => previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: trades.id }],
    { ticks: {}, choices: { [trades.id]: Object.fromEntries(Object.entries(picks).map(([key, keys]) => [key, { picks: keys.map(value => ({ key: value, label: value })), dirty: true }])) } }, catalog).nodes[0];

  test("both primaries held with both picks saved: both slots are asked, answered with their own picks, nothing flagged", () => {
    const node = edit(held("Alchemist's Supplies", "Herbalism Kit", "Tinker's Tools", "Potter's Tools"));
    expect(node.choices.map(choice => choice.key)).toEqual(["alchemist-instead", "herbalism-instead"]);
    expect(node.review).toEqual([]);
  });

  test("a value the other slot holds is not offered, while each slot keeps its own pick", () => {
    const node = edit(held("Alchemist's Supplies", "Herbalism Kit"), { "alchemist-instead": [tinker.value], "herbalism-instead": [potter.value] });
    const values = (key: string) => {
      const choice = node.choices.find(entry => entry.key === key);
      return choice?.kind === "proficiency" ? choice.values.map(value => value.value) : [];
    };
    expect(values("alchemist-instead")).toEqual([tinker.value, glass.value]);
    expect(values("herbalism-instead")).toEqual([potter.value, glass.value]);
  });

  test("one primary cleared keeps its pick flagged for review while the other slot stays open", () => {
    const node = edit(held("Herbalism Kit", "Tinker's Tools", "Potter's Tools"));
    expect(node.review).toEqual(["alchemist-instead"]);
    expect(node.choices.map(choice => choice.key)).toEqual(["alchemist-instead", "herbalism-instead"]);
    const both = edit(held("Tinker's Tools", "Potter's Tools"));
    expect(both.review).toEqual(["alchemist-instead", "herbalism-instead"]);
  });
});

describe("a two-value typed training answer through the real save input (Q39, Q62)", () => {
  const minstrel: PcCatalogOptionDetail = {
    id: 1600, kind: "species", name: "Minstrel", source: "EFA", origin: "imported", sections: [{ text: "Songs." }], references: [], metadata: {},
    choices: [
      { kind: "manual", key: "instruments", label: "Instruments", text: "Two instruments.", training: { kind: "tool", count: 2 } },
      { kind: "manual", key: "notes", label: "Notes", text: "A note." },
    ],
  };
  const catalog = { options: new Map([[minstrel.id, minstrel]]), failed: new Set<number>() };
  const species = (applied: string[]): PcBuild => ({ ...emptyCaster.build, classes: [], startingClassId: undefined as PcClassId | undefined, species: { name: "Minstrel", catalogId: minstrel.id, choices: [], applied } });
  const typed = (text: string, notes = ""): AcquireAnswers => ({ ticks: {}, choices: { [minstrel.id]: { instruments: { picks: [], text, dirty: true }, ...(notes ? { notes: { picks: [], text: notes, dirty: true } } : {}) } } });
  const save = (build: PcBuild, answers: AcquireAnswers, partial?: Record<string, { key: string; label: string }[]>) => {
    const preview = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: minstrel.id, ...(partial ? { partial } : {}) }], answers, catalog);
    return { preview, saved: withTypedAnswers(build, preview) };
  };
  const marks = (build: PcBuild) => build.species?.applied ?? [];
  const toolLines = (build: PcBuild) => resolveAcquirePlan(minstrel, { build, entity: emptyCaster.entity, characterLevel: 1 }).lines.filter(line => line.kind === "training");

  test("each line becomes its own mark and its own training line, and a third is left out", () => {
    const { saved } = save(species([]), typed("Drum\n Horn \nViol", "Remember"));
    expect(marks(saved)).toEqual(["choice.instruments.Drum", "choice.instruments.Horn", "choice.notes.Remember"]);
    expect(toolLines(saved).map(line => line.label)).toEqual(["Drum", "Horn"]);
  });

  test("giving up one value releases only its mark, reopens one pick with the other as its draft, and a replacement keeps it", () => {
    const { saved } = save(species([]), typed("Drum\nHorn", "Remember"));
    const drum = toolLines(saved).filter(line => line.label === "Drum");
    const released = pcWithReleasedLines(saved.species!, { lines: drum, option: minstrel });
    expect(released.applied).toEqual(expect.arrayContaining(["choice.instruments.Horn", "choice.notes.Remember"]));
    expect(released.applied).not.toContain("choice.instruments.Drum");
    const afterGiveUp = { ...saved, species: released };
    const status = openDecisions(afterGiveUp, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind === "manual" && decision.choice.key === "instruments");
    expect(status).toHaveLength(1);
    const reopened = status[0].kind === "manual" ? status[0].item : undefined;
    expect(reopened?.partial).toEqual({ instruments: [{ key: "Horn", label: "Horn" }] });
    // The chooser starts from the kept value; typing the replacement on a second line saves both.
    const node = previewAcquire({ build: afterGiveUp, entity: emptyCaster.entity }, [reopened!], { ticks: {}, choices: {} }, catalog).nodes[0];
    expect(node.drafts.instruments?.text).toBe("Horn");
    const replaced = save(afterGiveUp, typed("Horn\nViol"), reopened?.partial);
    expect(marks(replaced.saved)).toEqual(expect.arrayContaining(["choice.instruments.Horn", "choice.instruments.Viol", "choice.notes.Remember"]));
    expect(marks(replaced.saved).filter(mark => mark.startsWith("choice.instruments."))).toHaveLength(2);
    expect(openDecisions(replaced.saved, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind === "manual")).toEqual([]);
  });

  test("Horn kept, then Horn, horn and Viol typed: one Horn, one Viol, counted the same by draft, marks, plan and status (09-R1)", () => {
    const base = species(["choice.instruments.Horn", "choice.notes.Remember"]);
    const text = "Horn\nhorn\nViol";
    expect(describeAnswer(minstrel.choices[0], { picks: [], text })).toEqual({ text: "Horn, Viol · 2 of 2", done: true });
    const { preview, saved } = save(base, typed(text));
    expect(preview.invalid).toBe(false);
    expect(marks(saved)).toEqual(["choice.notes.Remember", "choice.instruments.Horn", "choice.instruments.Viol"]);
    expect(toolLines(saved).map(line => line.label)).toEqual(["Horn", "Viol"]);
    // Only Viol is new: Horn is already held by the build, so the plan has one line to tick.
    const held = { ...base, training: { ...base.training, tools: ["Horn"] } };
    const added = save(held, typed(text)).preview.nodes[0].lines.filter(view => view.state === "add" && view.line.kind === "training").map(view => view.line.label);
    expect(added).toEqual(["Viol"]);
    // The saved status counts the same two values and leaves nothing open.
    expect(openDecisions(saved, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind === "manual")).toEqual([]);
  });

  test("a line that is no value of a skill destination is an error row, never counted as the answer (09-R1)", () => {
    const study: PcCatalogChoice = { kind: "manual", key: "skills", label: "Skills", text: "Two skills.", training: { kind: "skill", count: 2 } };
    expect(describeAnswer(study, { picks: [], text: "Stealth\nUnderwater basket" })).toEqual({ text: "Stealth · Type a skill's name. · 1 of 2", done: false });
    expect(describeAnswer(study, { picks: [], text: "Stealth\nArcana" }).done).toBe(true);
    // A full count with one invalid line left over is not done: the editors refuse that answer too.
    expect(describeAnswer({ ...study, training: { kind: "skill", count: 1 } } as PcCatalogChoice, { picks: [], text: "Stealth\nUnderwater basket" }).done).toBe(false);
  });

  test("an unrelated typed note is kept when the training answer changes", () => {
    const { saved } = save(species(["choice.notes.Remember"]), typed("Lute"));
    expect(marks(saved)).toEqual(["choice.notes.Remember", "choice.instruments.Lute"]);
  });
});


describe("a substitute kept after its trigger went is open for review in the saved status (09-R3)", () => {
  const tool = (label: string) => ({ category: "tool" as const, value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" as const });
  const [harp, viol] = ["Harp", "Viol"].map(tool);
  const fixed = (label: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, source: "XPHB", grantId: `tool-${label.toLowerCase()}` });
  const feat: PcCatalogOptionDetail = {
    id: 1700, kind: "feat", name: "Luthier", source: "EFA", origin: "imported", sections: [{ text: "Strings." }], references: [], level: 1,
    metadata: { proficiencies: [fixed("Lute"), fixed("Drum")] },
    choices: [
      { kind: "proficiency", key: "lute-instead", label: "Instead of Lute", count: 1, substituteFor: "tool-lute", values: [harp, viol] },
      { kind: "proficiency", key: "drum-instead", label: "Instead of Drum", count: 1, substituteFor: "tool-drum", values: [harp, viol] },
    ],
  };
  const catalog = { options: new Map([[feat.id, feat]]), failed: new Set<number>() };
  const sheet = (...tools: string[]): PcBuild => ({
    ...emptyCaster.build, training: { armor: [], weapons: [], tools, languages: [] },
    features: [{ id: "feat-1" as PcFeatureId, name: "Luthier", source: { name: "Luthier", catalogId: feat.id }, category: "feat", paragraphs: [], choices: [
      { key: "lute-instead", selections: [{ key: harp.value, label: harp.label }] },
    ] }],
  });
  const reviewing = (build: PcBuild) => openDecisions(build, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind === "manual").map(decision => decision.choice.key);

  test("clearing Lute keeps Harp and lists it open on its stop; holding Lute again closes it", () => {
    expect(reviewing(sheet("Harp"))).toEqual(["lute-instead"]);
    expect(reviewing(sheet("Lute", "Harp"))).toEqual([]);
  });

  test("the other slot is not flagged, and a saved pick is not replaced by the review", () => {
    const build = sheet("Drum", "Harp");
    expect(reviewing(build)).toEqual(["lute-instead"]);
    const node = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: feat.id, featureId: "feat-1" as PcFeatureId }], { ticks: {}, choices: {} }, catalog).nodes[0];
    expect(node.review).toEqual(["lute-instead"]);
    expect(node.drafts["lute-instead"].picks.map(pick => pick.key)).toEqual([harp.value]);
    const [row] = choiceDecisions({ preview: previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: feat.id, featureId: "feat-1" as PcFeatureId }], { ticks: {}, choices: {} }, catalog), answers: { ticks: {}, choices: {} }, onAnswers: () => {}, disabled: false });
    expect(row.state).toBe("open");
  });
});

describe("Expertise raised by a rank value or a typed tool (09-R5)", () => {
  const thieves = { category: "tool" as const, value: "tool:thieves-tools", label: "Thieves' Tools" };
  const rogue: PcCatalogOptionDetail = {
    id: 1800, kind: "feat", name: "Cunning", source: "PHB", origin: "imported", sections: [{ text: "x" }], references: [], metadata: {},
    choices: [{ kind: "expertise", key: "expertise-1", label: "Expertise", count: 1, values: [thieves, { value: "stealth", label: "Stealth" }] }],
  };
  const arcana = { value: "skill:arcana", label: "Arcana", category: "skill" as const, rank: "expertise" as const };
  const knowledge: PcCatalogOptionDetail = {
    id: 1801, kind: "feat", name: "Blessings of Knowledge", source: "XPHB", origin: "imported", sections: [{ text: "x" }], references: [], metadata: {},
    choices: [{ kind: "skill", key: "skills-1", label: "Blessings of Knowledge", count: 1, values: [arcana] }],
  };
  const options = { options: new Map([[rogue.id, rogue], [knowledge.id, knowledge]]), failed: new Set<number>() };
  const tools = (...names: string[]) => ({ armor: [], weapons: [], tools: names, languages: [] });
  const run = (build: PcBuild, id: number, picks: AcquireAnswers["choices"][string] = {}, featureId?: PcFeatureId) =>
    previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: id, ...(featureId ? { featureId } : {}) }], { ticks: {}, choices: { [featureId ? `${id}@${featureId}` : String(id)]: picks } }, options);

  test("thieves' tools already at Expertise are not offered at level 6, and a pick of them is an error", () => {
    const expert: PcBuild = { ...emptyCaster.build, training: tools("Thieves' Tools"), toolExpertise: ["Thieves' Tools"], skills: { stealth: { rank: "proficient" } } };
    const values = (build: PcBuild) => {
      const choice = run(build, rogue.id).nodes[0].choices[0];
      return choice.kind === "expertise" ? choice.values.map(value => value.value) : [];
    };
    expect(values(expert)).toEqual(["stealth"]);
    expect(values({ ...expert, toolExpertise: [] })).toEqual(["tool:thieves-tools", "stealth"]);
    const refused = run(expert, rogue.id, { "expertise-1": { picks: [{ key: thieves.value, label: thieves.label }], dirty: true } });
    expect(refused.invalid).toBe(true);
    expect(refused.requests.flatMap(request => request.keys)).toEqual([]);
  });

  test("Blessings of Knowledge raises a trained Arcana to Expertise with a line, and one already expert adds nothing", () => {
    const trained: PcBuild = { ...emptyCaster.build, skills: { arcana: { rank: "proficient" } } };
    const sent = run(trained, knowledge.id, { "skills-1": { picks: [{ key: arcana.value, label: "Arcana" }], dirty: true } });
    expect(sent.invalid).toBe(false);
    expect(sent.requests[0].keys.join(",")).toMatch(/expertise/);
    const expert: PcBuild = { ...emptyCaster.build, skills: { arcana: { rank: "expertise" } } };
    expect(run(expert, knowledge.id, { "skills-1": { picks: [{ key: arcana.value, label: "Arcana" }], dirty: true } }).requests.flatMap(request => request.keys)).toEqual([]);
  });
});

describe("a new feature's typed training answer is requested as one pick and one line per value (09-R2)", () => {
  const kit: PcCatalogOptionDetail = {
    id: 1900, kind: "feat", name: "Field Kit", source: "HB", origin: "homebrew", sections: [{ text: "Tools." }], references: [], metadata: {},
    choices: [{ kind: "manual", key: "tools", label: "Field tools", text: "Name two tools.", training: { kind: "tool", count: 2 } }],
  };
  const options = { options: new Map([[kit.id, kit]]), failed: new Set<number>() };
  const request = (text: string) => previewAcquire({ build: emptyCaster.build, entity: emptyCaster.entity }, [{ optionId: kit.id, featureId: "feature-new" as PcFeatureId }],
    { ticks: {}, choices: { [`${kit.id}@feature-new`]: { tools: { picks: [], text, dirty: true } } } }, options).requests[0];

  test("Horn, horn and Viol send two selections under their own keys and a line for each", () => {
    expect(request("Horn\nhorn\nViol")).toMatchObject({
      selections: [{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }],
      keys: [`${kit.id}:training:choice.tools.horn`, `${kit.id}:training:choice.tools.viol`],
    });
  });
});

describe("Jack of All Trades from the class name (08-R6)", () => {
  const bardId = "bard" as PcClassId;
  /** A Bard 2 linked to the Compendium; without a rules block the class name still gives Jack. */
  const bard = (rules: PcBuild["classes"][number]["rules"], features: PcBuild["features"] = [], patch: Partial<PcBuild> = {}): PcBuild => ({
    ...emptyCaster.build, startingClassId: bardId, classes: [{ id: bardId, origin: { name: "Bard", catalogId: 700, choices: [] }, level: 2, hitDie: 8, rules }],
    levels: [1, 2].map(level => ({ level, classId: bardId, spells: [] })), features, ...patch,
  });
  const jack = { id: "feature-jack" as PcFeatureId, name: "Jack of All Trades", category: "class" as const, classId: bardId, level: 2, choices: [], paragraphs: [],
    source: { name: "Jack of All Trades", catalogId: 701, applied: ["effect.jack=skills"] } };

  test("is offered to keep only when the name rule gave it and nothing gives it after", () => {
    expect(lostRules(emptyCaster.entity, bard(undefined), bard({}))).toEqual([{ label: "Jack of All Trades" }]);
    // The accepted feature still gives it after the refresh: nothing is lost, and no setting would outlive the feature.
    expect(lostRules(emptyCaster.entity, bard(undefined, [jack]), bard({}, [jack]))).toEqual([]);
    // Neither a feature's mark nor the player's own setting came from the name.
    expect(lostRules(emptyCaster.entity, bard({}, [jack]), bard({}))).toEqual([]);
    expect(lostRules(emptyCaster.entity, bard(undefined, [], { jackOfAllTrades: true }), bard({}, [], { jackOfAllTrades: true }))).toEqual([]);
    expect(keepRules(bard({}), [{ label: "Jack of All Trades" }]).jackOfAllTrades).toBe(true);
  });
});

describe("a feat's spell packages are one question answered by ID (12)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const pick = (id: string, levels: number[]): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-1`, label: "Choose spells", count: 1, filter: { levels, classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const studied: PcCatalogOptionDetail = {
    id: 1800, kind: "feat", name: "Studied", source: "XPHB", origin: "imported", sections: [{ text: "Two traditions." }], references: [],
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "spells-1", label: "Spell package 1" }, { id: "spells-2", label: "Spell package 2" }] }],
      spellGroups: [{ id: "spells-1", label: "Spell package 1", branch: pkg("spells-1") }, { id: "spells-2", label: "Spell package 2", branch: pkg("spells-2") }],
    },
    choices: [pick("spells-1", [1]), pick("spells-2", [2])],
  };
  const catalog = { options: new Map([[studied.id, studied]]), failed: new Set<number>() };
  const featureId = "feat-1" as PcFeatureId;
  const held = (choices: PcFeatureChoice[]): PcBuild => ({
    ...emptyCaster.build, features: [{ id: featureId, name: "Studied", source: { name: "Studied", catalogId: studied.id }, category: "feat", paragraphs: [], choices }],
  });
  const answer = (id: string): PcFeatureChoice => ({ key: "branch.spell-package", selections: [{ key: id, label: "Spell package 2" }] });
  const spell = (id: string, spellId: number): PcFeatureChoice => ({ key: `${id}-known-1`, selections: [{ key: `new-spell-${spellId}`, label: "Held", spellId }] });
  const open = (build: PcBuild) => openDecisions(build, emptyCaster.entity, catalog).decisions.flatMap(decision => "choice" in decision && decision.choice ? [decision.choice.key] : []);

  test("an unanswered question is the only open decision; a selected package opens its own pick alone, and a finished one nothing", () => {
    expect(open(held([]))).toEqual(["branch.spell-package"]);
    expect(open(held([answer("spells-2")]))).toEqual(["spells-2-known-1"]);
    expect(open(held([answer("spells-2"), spell("spells-2", 105)]))).toEqual([]);
  });

  test("an answer of the package left behind is not an open decision of the one selected, and is not asked again", () => {
    expect(open(held([answer("spells-1"), spell("spells-2", 105)]))).toEqual(["spells-1-known-1"]);
  });

  test("a draft kept for the other package is not sent: only the selected package's pick goes with the answer", () => {
    const drafts = {
      "branch.spell-package": { picks: [{ key: "spells-2", label: "Spell package 2" }], dirty: true },
      "spells-1-known-1": { picks: [{ key: "new-spell-103", label: "Magic Missile", spellId: 103 }], dirty: true },
      "spells-2-known-1": { picks: [{ key: "new-spell-105", label: "Misty Step", spellId: 105 }], dirty: true },
    };
    const item = { optionId: studied.id, featureId };
    const planned = previewAcquire({ build: held([]), entity: emptyCaster.entity }, [item], { ticks: {}, choices: { [acquireItemId(item)]: drafts } }, catalog);
    const [node] = planned.nodes;
    expect(node.choices.map(choice => choice.key)).toEqual(["branch.spell-package", "spells-2-known-1"]);
    const sent = planned.requests.flatMap(request => request.selections ?? []).map(entry => entry.key);
    expect(sent).not.toContain("spells-1-known-1");
  });

  describe("a half-answered held spell pick finishes as one full answer (12-R2)", () => {
    const initiate: PcCatalogOptionDetail = {
      ...studied, id: 1802, name: "Initiate", metadata: {}, choices: [{ kind: "spell", key: "cantrips", label: "Cantrips", count: 2, filter: { levels: [0], classes: ["Wizard"] }, mode: "known" }],
    };
    const world = { options: new Map([[initiate.id, initiate]]), failed: new Set<number>() };
    const first: PcFeatureChoice = { key: "cantrips", selections: [{ key: "new-spell-1", label: "Light", spellId: 1 }] };
    const build: PcBuild = {
      ...emptyCaster.build, features: [{ id: featureId, name: "Initiate", source: { name: "Initiate", catalogId: initiate.id }, category: "feat", paragraphs: [], choices: [first] }],
    };
    const item = { optionId: initiate.id, featureId };

    test("the saved first pick seeds the draft; the second pick sends both, and an untouched draft sends nothing", () => {
      const quiet = previewAcquire({ build, entity: emptyCaster.entity }, [item], { ticks: {}, choices: {} }, world);
      expect(quiet.nodes[0].drafts.cantrips.picks.map(entry => entry.key)).toEqual(["new-spell-1"]);
      expect(quiet.requests.flatMap(request => request.selections ?? [])).toEqual([]);
      const picks = [...quiet.nodes[0].drafts.cantrips.picks, { key: "new-spell-2", label: "Shocking Grasp", spellId: 2 }];
      const done = previewAcquire({ build, entity: emptyCaster.entity }, [item], { ticks: {}, choices: { [acquireItemId(item)]: { cantrips: { picks, dirty: true } } } }, world);
      expect(done.requests.flatMap(request => request.selections ?? [])).toEqual([{ key: "cantrips", selections: picks }]);
    });
  });

  describe("a held subclass's package spell is answered by its own answer, not by another spell on the class (12-R3)", () => {
    const wizard = emptyCaster.build.classes[0].id;
    const subclass: PcCatalogOptionDetail = {
      ...studied, id: 1801, kind: "subclass", name: "Pickyborn", level: 3, parent: { id: 1700, name: "Wizard", kind: "class" },
      choices: [{ ...pick("spells-1", [1]), level: 3 }, { ...pick("spells-2", [2]), level: 3 }],
    } as PcCatalogOptionDetail;
    const known = { options: new Map([[subclass.id, subclass]]), failed: new Set([1700]) };
    const manualSpell = { id: "spell-manual" as PcSpellId, name: "Magic Missile", source: "XPHB", spellId: 103, level: 1, availability: "preparable" as const };
    const wizardAt = (choices: PcFeatureChoice[], spells: PcSpell[]): PcBuild => ({
      ...emptyCaster.build,
      classes: [{ id: wizard, origin: { name: "Wizard", catalogId: 1700, choices: [] }, subclass: { name: "Pickyborn", catalogId: subclass.id, choices }, level: 3, hitDie: 6, rulesClass: "wizard" }],
      spellSources: [{ id: "wizard-spells" as PcSpellSourceId, origin: { name: "Wizard", catalogId: 1700, choices: [] }, classId: wizard, spells }],
    });
    const asked = (build: PcBuild) => openDecisions(build, emptyCaster.entity, known).decisions.flatMap(decision => "choice" in decision && decision.choice ? [decision.choice.key] : []);

    test("another level 1 spell the player copied by hand leaves the package pick open", () => {
      expect(asked(wizardAt([answer("spells-1")], [manualSpell]))).toEqual(["spells-1-known-1"]);
    });

    test("the pick's own structured answer closes it, and a half answer keeps asking", () => {
      expect(asked(wizardAt([answer("spells-1"), spell("spells-1", 103)], [manualSpell]))).toEqual([]);
      const twoPicks = { ...subclass, choices: [{ ...pick("spells-1", [1]), count: 2, level: 3 }, { ...pick("spells-2", [2]), level: 3 }] } as PcCatalogOptionDetail;
      const two = { options: new Map([[twoPicks.id, twoPicks]]), failed: new Set([1700]) };
      expect(openDecisions(wizardAt([answer("spells-1"), spell("spells-1", 103)], [manualSpell]), emptyCaster.entity, two).decisions
        .flatMap(decision => "choice" in decision && decision.choice ? [decision.choice.key] : [])).toEqual(["spells-1-known-1"]);
    });
  });
});

// 02-R2: a pick replaced in the preview takes the selected formula with its last owner, as the save does, unless the new
// pick grants it again (pcAcquireCounters.int.test.ts proves the save).
describe("a replaced pick and the selected armor formula (catalog-vitals 02-R2)", () => {
  const classId = "boonguard" as PcClassId;
  const feat = (id: number, name: string, metadata: PcCatalogOptionDetail["metadata"] = {}): PcCatalogOptionDetail =>
    ({ id, kind: "feat", name, source: "XPHB", origin: "imported", sections: [{ text: `${name} rules.` }], metadata, choices: [], references: [] });
  const stillMind = feat(401, "Still Mind", { armorFormulas: [PC_ARMOR_FORMULAS.monk] });
  const plain = feat(402, "Plain Boon");
  const stillBody = feat(403, "Still Body", { armorFormulas: [PC_ARMOR_FORMULAS.monk] });
  const klass: PcCatalogOptionDetail = {
    id: 400, kind: "class", name: "Boonguard", source: "XPHB", origin: "imported", sections: [{ text: "Boonguard rules." }], metadata: {}, references: [],
    choices: [{ key: "boons", label: "Boons", kind: "feat", count: 1, filter: { families: [] } }],
  };
  const pick = (target: PcCatalogOptionDetail) => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id });
  const held: PcBuild = {
    ...emptyCaster.build, startingClassId: classId,
    classes: [{ id: classId, origin: { name: klass.name, catalogId: klass.id, choices: [{ key: "boons", selections: [pick(stillMind)] }] }, level: 1, hitDie: 8 }],
    levels: [{ level: 1, classId, spells: [] }],
    features: [{ id: "feature-still" as PcFeatureId, name: stillMind.name, category: "feat", from: { ref: `class:${classId}`, choice: "boons" },
      source: { name: stillMind.name, catalogId: stillMind.id, applied: ["effect.armor=formula:monk"] }, choices: [], paragraphs: [] }],
    armor: { options: [], selectedId: PC_ARMOR_FORMULAS.monk.id, manual: null },
  };
  const replaceWith = (target: PcCatalogOptionDetail) => {
    const item = { optionId: klass.id, classId };
    return previewAcquire({ build: held, entity: emptyCaster.entity, previous: held }, [item],
      { ticks: {}, choices: { [acquireItemId(item)]: { boons: { picks: [pick(target)], dirty: true } } } },
      { options: new Map([klass, stillMind, plain, stillBody].map(option => [option.id, option])), failed: new Set() });
  };

  test("a pick granting nothing clears the selection; one granting the same formula keeps it", () => {
    const cleared = replaceWith(plain);
    expect(cleared.build.features.map(entry => entry.source.catalogId)).toEqual([plain.id]);
    expect(cleared.build.armor).toEqual({ options: [], manual: null });
    const regranted = replaceWith(stillBody);
    expect(regranted.build.features.map(entry => entry.source.catalogId)).toEqual([stillBody.id]);
    expect(regranted.build.armor.selectedId).toBe("formula:monk");
  });
});

describe("a held substitute is read again as answered, and only as saved (catalog-effects-gaps 02)", () => {
  const tool = (label: string) => ({ category: "tool" as const, value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" as const });
  const [leather, tinker] = ["Leatherworker's Tools", "Tinker's Tools"].map(tool);
  const trades: PcCatalogOptionDetail = {
    id: 1950, kind: "subclassFeature", name: "Tools of the Trade", source: "EFA", origin: "imported", sections: [{ text: "Tools." }], references: [], level: 3,
    metadata: { proficiencies: [{ kind: "tool", value: "smith's tools", label: "Smith's Tools", source: "XPHB", grantId: "tool-smith-s-tools" }] },
    choices: [{ kind: "proficiency", key: "instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools", values: [leather, tinker] }],
  };
  const catalog = { options: new Map([[trades.id, trades]]), failed: new Set<number>() };
  const pick = (value: { value: string; label: string }) => ({ key: "instead", selections: [{ key: value.value, label: value.label }] });
  const copy = (id: string, choices: PcFeatureChoice[]) => (
    { id: id as PcFeatureId, name: trades.name, source: { name: trades.name, catalogId: trades.id }, category: "subclass" as const, paragraphs: [], choices });
  const tools = (...names: string[]) => ({ armor: [], weapons: [], tools: names, languages: [] });
  const saved: PcBuild = { ...emptyCaster.build, training: tools("Smith's Tools", "Leatherworker's Tools"), features: [copy("feat-1", [pick(leather)])] };
  const item = { optionId: trades.id, featureId: "feat-1" as PcFeatureId };
  const drafted = (key: string, value: { value: string; label: string }): AcquireAnswers =>
    ({ ticks: {}, choices: { [key]: { instead: { picks: [{ key: value.value, label: value.label }], dirty: true } } } });
  const open = (nodes: ReturnType<typeof previewAcquire>["nodes"]) => nodes.flatMap(node => node.lines.filter(view => view.state === "open"));

  test("the saved pick fills its line, the tool is stored once and nothing is sent; regaining the trigger reads the same", () => {
    const decided = (build: PcBuild) => openDecisions(build, emptyCaster.entity, catalog).decisions.filter(decision => decision.kind !== "origin");
    expect(decided(saved)).toEqual([]);
    const reread = previewAcquire({ build: saved, entity: emptyCaster.entity }, [item], { ticks: {}, choices: {} }, catalog);
    expect(open(reread.nodes)).toEqual([]);
    expect(reread.requests.flatMap(request => request.keys)).toEqual([]);
    expect(reread.build.training.tools).toEqual(["Smith's Tools", "Leatherworker's Tools"]);
    const lost: PcBuild = { ...saved, training: tools("Leatherworker's Tools") };
    expect(decided(lost).map(decision => [decision.kind, decision.label])).toEqual([["line", "Smith's Tools"], ["manual", "Instead of Smith's Tools"]]);
    expect(decided({ ...lost, training: saved.training })).toEqual([]);
  });

  test("editing the held answer replays it, takes an untrained replacement and refuses a trained one", () => {
    const edit = (value: typeof leather, build = saved) => previewAcquire(
      { build, entity: emptyCaster.entity, previous: build }, [{ ...item, editing: true }], drafted(`${trades.id}@feat-1`, value), catalog);
    expect(open(edit(leather).nodes)).toEqual([]);
    expect(edit(tinker).requests.flatMap(request => request.keys)).toEqual([`${trades.id}:training:choice.instead.tool:tinker-s-tools`]);
    const trained: PcBuild = { ...saved, training: tools("Smith's Tools", "Leatherworker's Tools", "Tinker's Tools") };
    expect(edit(tinker, trained).requests.flatMap(request => request.keys)).toEqual([]);
    expect(open(edit(tinker, trained).nodes)).toHaveLength(1);
  });

  test("an answer only drafted here, and a second copy's repeat of the first's, are not replayed", () => {
    // Held, but never answered: the trained tool cannot be drafted as its replacement. Its mark says the tool was held before.
    const unmarked = copy("feat-1", []);
    const unanswered: PcBuild = { ...saved, features: [{ ...unmarked, source: { ...unmarked.source, applied: ["prior.training:tool.smith's tools"] } }] };
    const first = previewAcquire({ build: unanswered, entity: emptyCaster.entity }, [item], drafted(`${trades.id}@feat-1`, leather), catalog);
    expect(open(first.nodes)).toHaveLength(1);
    const second = previewAcquire(
      { build: { ...saved, features: [...saved.features, copy("feat-2", [])] }, entity: emptyCaster.entity, stored: saved },
      [{ optionId: trades.id, featureId: "feat-2" as PcFeatureId, answered: true }], drafted(`${trades.id}@feat-2`, leather), catalog);
    expect(open(second.nodes)).toHaveLength(1);
    expect(second.requests.flatMap(request => request.keys)).not.toContain(`${trades.id}:training:choice.instead.tool:leatherworker-s-tools`);
  });
});

// catalog-effects-gaps 04-R1: Features → Add with the default "Its own class" names no class. A feature with dice by class
// level follows the one class holding its parent, as costs and counters do, so its dice read that class's level.
describe("a feature with dice added with its own class follows the sole class of its parent (catalog-effects-gaps 04-R1)", () => {
  const ROGUE = "rogue" as PcClassId;
  const OTHER = "second" as PcClassId;
  const rogueOption = { id: 1960, kind: "class" as const, name: "Rogue", source: "XPHB", origin: "imported" as const };
  const sneakDice = Array.from({ length: 20 }, (_, index) => ({ count: Math.ceil((index + 1) / 2), faces: 6 as const }));
  const sneak: PcCatalogOptionDetail = {
    id: 1961, kind: "classFeature", name: "Sneak Attack", source: "XPHB", origin: "imported", level: 1, sections: [{ text: "Extra damage." }],
    parent: rogueOption, metadata: { featureDice: sneakDice }, choices: [], references: [],
  };
  const catalog = { options: new Map([[sneak.id, sneak]]), failed: new Set<number>() };
  const rogueClass = (id: PcClassId, level: number): PcClass => ({ id, origin: { name: "Rogue", catalogId: rogueOption.id, choices: [] }, level, hitDie: 8 });
  const rogues = (...classes: PcClass[]): PcBuild => ({ ...emptyCaster.build, startingClassId: classes[0].id, classes,
    levels: classes.flatMap(entry => Array.from({ length: entry.level }, () => ({ classId: entry.id, spells: [] }))).map((entry, index) => ({ ...entry, level: index + 1 })) });
  const featureId = "feature-sneak" as PcFeatureId;
  /** The Add form's preview: the stored sheet, the feature appended as the form makes it, and its item. */
  const add = (stored: PcBuild, classId?: PcClassId) => {
    const feature = { id: featureId, name: sneak.name, category: "class" as const, level: 1, source: { name: sneak.name, book: sneak.source, catalogId: sneak.id },
      choices: [], paragraphs: [], ...(classId ? { classId } : {}) };
    const preview = previewAcquire({ build: { ...stored, features: [...stored.features, feature] }, entity: emptyCaster.entity, stored },
      [{ optionId: sneak.id, featureId, answered: true, ...(classId ? { classId } : {}) }], { ticks: {}, choices: {} }, catalog);
    const added = preview.build.features.find(entry => entry.id === featureId)!;
    return { preview, added, dice: pcFeatureDice(added, preview.build.classes) };
  };

  test("Rogue 5 without Sneak Attack: the default add links the Rogue, keeps the dice mark and reads 3d6", () => {
    const { preview, added, dice } = add(rogues(rogueClass(ROGUE, 5)));
    expect(preview.invalid).toBe(false);
    expect(added.classId).toBe(ROGUE);
    expect(added.source.applied).toEqual([pcFeatureDiceMark(sneakDice)]);
    expect(dice).toEqual({ count: 3, faces: 6 });
  });

  test("two classes holding the Rogue: the default add stays unlinked and reads no dice; an explicit class holds and reads its level", () => {
    const both = rogues(rogueClass(ROGUE, 5), rogueClass(OTHER, 2));
    const ambiguous = add(both);
    expect(ambiguous.added.classId).toBeUndefined();
    expect(ambiguous.added.source.applied).toEqual([pcFeatureDiceMark(sneakDice)]);
    expect(ambiguous.dice).toBeUndefined();
    const explicit = add(both, OTHER);
    expect(explicit.added.classId).toBe(OTHER);
    expect(explicit.dice).toEqual({ count: 1, faces: 6 });
  });
});

test.each([
  { level: 5, explicit: false, uses: 1 },
  { level: 17, explicit: true, uses: 2 },
])("Action Surge previews the applied pool at Fighter $level (explicit link: $explicit)", ({ level, explicit, uses }) => {
  const fighter = "fighter" as PcClassId;
  const featureId = "surge" as PcFeatureId;
  const option: PcCatalogOptionDetail = {
    id: 1971, kind: "classFeature", name: "Action Surge", source: "XPHB", origin: "imported", level: 2,
    parent: { id: 1970, kind: "class", name: "Fighter", source: "XPHB", origin: "imported" },
    sections: [], choices: [], references: [], metadata: { resources: [{
      key: "action-surge", label: "Action Surge", recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
      capacity: { kind: "table", by: "classLevel", table: [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2] },
    }] },
  };
  const stored: PcBuild = {
    ...emptyCaster.build, startingClassId: fighter,
    classes: [{ id: fighter, origin: explicit ? { name: "Fighter" } : { name: "Fighter", catalogId: 1970, choices: [] }, level, hitDie: 10 }],
    levels: Array.from({ length: level }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
  };
  const link = explicit ? { classId: fighter } : {};
  const feature = { id: featureId, name: option.name, category: "class" as const, level: 2, ...link,
    source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [] };
  const result = previewAcquire({ stored, build: { ...stored, features: [feature] }, entity: emptyCaster.entity },
    [{ optionId: option.id, featureId, answered: true, ...link }], { ticks: {}, choices: {} },
    { options: new Map([[option.id, option]]), failed: new Set() });
  const pool = reprojectSheet(emptyCaster, { build: result.build }).calculated.pools.find(entry => entry.label === option.name);
  expect(pool?.capacity).toBe(uses);
  expect(result.nodes[0].lines.find(view => view.line.apply?.kind === "pool")?.detail)
    .toBe(`${uses} ${uses === 1 ? "use" : "uses"} · Fighter level table`);
});

// X8 (07-R1): a granted pool feature in a nested preview, added with "Its own class" (no class on the item), previews the
// count its owning class gives, as the applied pool holds it: `capacityText` falls back to `pcOwningClassId`.
test("a nested granted pool previews the applied count through its owning class", () => {
  const fighter = "fighter" as PcClassId;
  const parent = { id: 1970, kind: "class" as const, name: "Fighter", source: "XPHB", origin: "imported" as const };
  const surge: PcCatalogOptionDetail = {
    id: 1971, kind: "classFeature", name: "Action Surge", source: "XPHB", origin: "imported", level: 2, parent,
    sections: [], choices: [], references: [], metadata: { resources: [{
      key: "action-surge", label: "Action Surge", recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
      capacity: { kind: "table", by: "classLevel", table: [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2] },
    }] },
  };
  const tactics: PcCatalogOptionDetail = {
    id: 1972, kind: "classFeature", name: "Battle Tactics", source: "HB", origin: "homebrew", level: 2, parent,
    sections: [{ text: "You gain Action Surge." }], choices: [], metadata: {},
    references: [{ relation: "feature", option: { id: surge.id, kind: surge.kind, name: surge.name, source: surge.source, origin: surge.origin } }],
  };
  const stored: PcBuild = {
    ...emptyCaster.build, startingClassId: fighter,
    classes: [{ id: fighter, origin: { name: "Fighter", catalogId: 1970, choices: [] }, level: 17, hitDie: 10 }],
    levels: Array.from({ length: 17 }, (_, index) => ({ level: index + 1, classId: fighter, spells: [] })),
  };
  const result = previewAcquire({ stored, build: stored, entity: emptyCaster.entity }, [{ optionId: tactics.id }], { ticks: {}, choices: {} },
    { options: new Map([[surge.id, surge], [tactics.id, tactics]]), failed: new Set() });
  const nested = result.nodes.find(node => node.option.id === surge.id);
  expect(nested?.depth).toBe(1);
  const pool = reprojectSheet(emptyCaster, { build: result.build }).calculated.pools.find(entry => entry.label === surge.name);
  expect(pool?.capacity).toBe(2);
  expect(nested?.lines.find(view => view.line.apply?.kind === "pool")?.detail).toBe("2 uses · Fighter level table");
});

test("a counter that follows the raised ability shows no number before the answer, then the uses the save gives", () => {
  const veil: PcCatalogOptionDetail = { id: 1975, kind: "feat", name: "Veil", source: "HB", origin: "homebrew", sections: [], references: [],
    choices: [{ kind: "ability", key: "ability-1", label: "Ability", count: 1, amount: 1, values: ["int", "wis"].map(value => ({ value, label: value })) }],
    metadata: { resources: [{ key: "veil", label: "Veil", capacity: { kind: "formula", by: "proficiency", factor: 0 }, recovery: [{ on: "long", kind: "all" }] }],
      poolRules: [{ resourceKey: "veil", uses: { abilityOf: "ability-1" } }] } };
  const entity = { ...emptyCaster.entity, abilityScores: { ...emptyCaster.entity.abilityScores, int: 15 } };
  const taken = (picks: { key: string; label: string }[]) => {
    // As the add form asks: the feature is in the build, its answers only in the draft.
    const featureId = "feature-veil" as PcFeatureId;
    const added: PcBuild = { ...emptyCaster.build, features: [{ id: featureId, name: veil.name, source: { name: veil.name, catalogId: veil.id }, category: "feat", choices: [], paragraphs: [] }] };
    const item = { optionId: veil.id, featureId, answered: true };
    const result = previewAcquire({ build: added, entity, stored: emptyCaster.build }, [item],
      { ticks: {}, choices: { [acquireItemId(item)]: { "ability-1": { picks, dirty: true } } } }, { options: new Map([[veil.id, veil]]), failed: new Set() });
    return { result, detail: result.nodes[0].lines.find(view => view.line.apply?.kind === "pool")?.detail };
  };
  expect(taken([]).detail).toBeUndefined();
  const { result, detail } = taken([{ key: "int", label: "Intelligence" }]);
  expect(detail).toBe("3 uses · INT modifier");
  const saved = reprojectSheet({ ...emptyCaster, entity: { ...entity, ...result.entity } }, { build: result.build });
  expect(saved.calculated.pools.find(pool => pool.label === "Veil")?.capacity).toBe(3);
});

// 09-R3: a feat's weapon mastery award held in part is asked again with its held pick, held or edited (Features → Edit
// choices), and the next pick sends the whole answer.
test.each([false, true])("a feat's partial mastery award keeps its held pick as its draft (editing %s)", editing => {
  const kinds = ["Maul", "Glaive", "Handaxe"].map(label => ({ label, value: `weapon:${label.toLowerCase()}` }));
  const award: PcCatalogChoice = { kind: "proficiency", mastery: true, key: "weapon-mastery", label: "Weapon Mastery", count: 2, values: kinds };
  const bladesmith: PcCatalogOptionDetail = { id: 1980, kind: "feat", name: "Bladesmith", source: "HB", origin: "homebrew", sections: [], metadata: {}, references: [], choices: [award] };
  const featureId = "feature-bladesmith" as PcFeatureId;
  const build: PcBuild = { ...emptyCaster.build, features: [{
    id: featureId, name: "Bladesmith", source: { name: "Bladesmith", catalogId: bladesmith.id }, category: "feat", acquiredAtLevel: 1,
    choices: [{ key: "weapon-mastery", selections: [{ key: "weapon:maul", label: "Maul" }] }], paragraphs: [],
  }] };
  const catalog = { options: new Map([[bladesmith.id, bladesmith]]), failed: new Set<number>() };
  const item = { optionId: bladesmith.id, featureId, ...(editing ? { editing: true } : {}) };
  const id = acquireItemId(item);
  const held = previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [item], { ticks: {}, choices: {} }, catalog);
  const node = held.nodes.find(entry => entry.id === id)!;
  expect(node.reached.map(choice => choice.key)).toEqual(["weapon-mastery"]);
  expect(node.drafts["weapon-mastery"]?.picks).toEqual([{ key: "weapon:maul", label: "Maul" }]);
  const picks = [{ key: "weapon:maul", label: "Maul" }, { key: "weapon:glaive", label: "Glaive" }];
  const finished = previewAcquire({ build, entity: emptyCaster.entity, previous: build }, [item],
    { ticks: {}, choices: { [id]: { "weapon-mastery": { picks, dirty: true } } } }, catalog);
  expect(finished.build.features[0].choices).toEqual([{ key: "weapon-mastery", selections: picks }]);
  expect(finished.build.training).toEqual(build.training);
});

describe("previewing paid spell awards", () => {
  const featureId = "gift" as PcFeatureId;
  const item = { optionId: skillExpert.id, featureId };
  const preview = (option: PcCatalogOptionDetail, key: string, pick: { key: string; label: string; spellId?: number }) =>
    previewAcquire({
      entity: emptyCaster.entity,
      build: { ...emptyCaster.build, features: [{
        id: featureId, category: "feat", name: option.name, source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [],
      }] },
    }, [item], { ticks: {}, choices: { [acquireItemId(item)]: { [key]: { picks: [pick], dirty: true } } } },
    { options: new Map([[option.id, option]]), failed: new Set<number>() });
  const group = { id: "spells-1", label: "Spell package 1" };
  const grant = { groupId: group.id, withSlot: true };

  function dragonmark() {
    const key = "spells-1-prepared-_-rest-1-1";
    const terms = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" } as const;
    const option: PcCatalogOptionDetail = {
      ...skillExpert, name: "Aberrant Dragonmark", metadata: { spellGroups: [{ ...group, ability: "con" }] },
      choices: [{ kind: "spell", key, label: "Choose spells", count: 1, filter: { levels: [1], classes: ["Sorcerer"] }, mode: "prepared", spellGrant: { ...grant, terms } }],
    };
    const result = preview(option, key, { key: "new-spell-103", label: "Shield", spellId: 103 });
    return { option, key, terms, result };
  }

  test("Dragonmark sends the chosen line and previews one short-rest allowance that leaves with the feat", () => {
    const { option, key, terms, result } = dragonmark();
    expect(result.requests[0].keys).toContain(`${option.id}:spell:choice.${key}.103`);
    const { spells, pools } = reprojectSheet(emptyCaster, { build: result.build }).calculated;
    const [pool] = result.build.pools;
    expect(spells).toMatchObject([{ spellId: 103, prepared: true, ability: "con", binding: { ...terms, poolId: pool.id }, rights: { withSlot: true, poolId: pool.id } }]);
    expect(pools.find(row => row.id === pool.id)).toMatchObject({ current: 1, recovery: [{ on: "short" }, { on: "long" }] });
    expect(removeFeature(result.build, featureId)).toMatchObject({ spellSources: [], pools: [] });
  });

  test("removing a hidden Dragonmark keeps a manual Shield on its list and retires only the granted copy", () => {
    const { option, result: { build } } = dragonmark();
    const [source] = build.spellSources;
    const manual: PcSpell = { id: "mine" as PcSpellId, name: "Shield", level: 1, availability: "preparable", note: "My copy" };
    source.spells.push(manual);
    const visible = removeFeature(build, featureId);
    build.features[0].source = { name: option.name };
    source.origin = { name: option.name };
    build.pools[0].source = { name: option.name };
    const hidden = removeFeature(build, featureId);
    expect(hidden.spellSources).toEqual(visible.spellSources);
    expect(hidden.spellSources[0].spells).toEqual([manual]);
    expect(hidden.spellSources[0].featureId).toBeUndefined();
    expect(hidden.pools).toEqual([]);
  });

  test("removing a legacy feature without spell grants still removes its entire list", () => {
    const { result: { build } } = dragonmark();
    build.features[0].source = { name: "Legacy" };
    build.spellSources[0].origin = { name: "Legacy" };
    build.spellSources[0].spells = [{ id: "legacy-spell" as PcSpellId, name: "Shield", level: 1, availability: "learned" }];
    build.pools = [];
    expect(removeFeature(build, featureId).spellSources).toEqual([]);
  });

  test("Forest Gnome uses the selected ability for casting and proficiency for its allowance", () => {
    const key = "spellcasting-ability";
    const result = preview({
      ...skillExpert, kind: "lineage", name: "Forest Gnome", metadata: {
        spellGroups: [{ ...group, abilityChoiceKey: key }],
        spellSuggestions: [{ name: "Speak with Animals", source: "XPHB", level: 1, mode: "prepared", spellGrant: {
          ...grant, levelBasis: "characterLevel", terms: { kind: "limited", capacity: { kind: "proficiency" }, recovery: "long", per: "spell" },
        } }],
      },
      choices: [{ kind: "ability", context: "spellcasting", key, label: "Ability", count: 1, values: [{ value: "wis", label: "Wisdom" }] }],
    }, key, { key: "wis", label: "Wisdom" });
    const { spells, pools, proficiency } = reprojectSheet(emptyCaster, { build: result.build }).calculated;
    expect(spells).toMatchObject([{ ability: "wis", prepared: true, rights: { withSlot: true, poolId: result.build.pools[0].id } }]);
    expect(pools.find(row => row.id === spells[0].rights?.poolId)?.capacity).toBe(proficiency);
  });

  test("stopping tracking or removing a feature keeps a class pool spent by a spell", () => {
    const { build } = pcCastingFixture("monk");
    const [pool] = build.pools;
    const [feature] = build.features;
    feature.poolIds = [pool.id];
    expect(poolSharers(build, pool.id, feature.id)).toEqual([build.spellSources[0].spells[0].name]);
    expect(applyUses(build, feature.id, pool.id).pools).toEqual([pool]);
    const removed = removeFeature(build, feature.id);
    expect(removed.pools).toEqual([pool]);
    expect(removed.spellSources.flatMap(source => source.spells)).toEqual([]);
  });
});

describe("a granted cantrip with a substitute starts on the package the rules give (C3b)", () => {
  const branch = (alternativeId: string) => ({ groupId: "granted-cantrip", alternativeId });
  const key = "branch.granted-cantrip";
  const feat: PcCatalogOptionDetail = {
    id: 95, kind: "feat", name: "Frost Gift", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Frost." }], references: [],
    metadata: {
      groups: [{ id: "granted-cantrip", label: "Cantrip", alternatives: [{ id: "named", label: "Minor Illusion" }, { id: "other", label: "A different cantrip" }] }],
      spellGroups: [{ id: "named", label: "Minor Illusion", branch: branch("named") }, { id: "other", label: "Other", branch: branch("other") }],
      spellSuggestions: [{ name: "minor illusion", source: "xphb", mode: "known", spellGrant: { groupId: "named" } }],
    },
    choices: [{ kind: "spell", key: "other-known", label: "Choose spells", count: 1, mode: "known", filter: { levels: [0] }, branch: branch("other"), spellGrant: { groupId: "other" } }],
  };
  const holding = (spells: PcSpell[]): PcBuild => ({ ...emptyCaster.build, spellSources: [{ id: "own" as PcSpellSourceId, origin: { name: "Mine" }, spells }] });
  const run = (spells: PcSpell[], typed?: string) => previewAcquire(
    { build: holding(spells), entity: emptyCaster.entity }, [{ optionId: feat.id }],
    { ticks: {}, choices: typed === undefined ? {} : { [String(feat.id)]: { [key]: { picks: [{ key: typed, label: typed }], dirty: true } } } },
    { options: new Map([[feat.id, feat]]), failed: new Set<number>() },
  ).nodes[0];
  const minor: PcSpell = { id: "m" as PcSpellId, name: "Minor Illusion", level: 0, availability: "learned" };

  test("the named package when nothing holds the cantrip, the substitute when something does, and the player can switch", () => {
    expect(run([]).drafts[key].picks).toEqual([{ key: "named", label: "Minor Illusion" }]);
    expect(run([]).lines.some(view => view.line.apply?.kind === "spell" && view.ticked)).toBe(true);
    const other = run([minor]);
    expect(other.drafts[key].picks).toEqual([{ key: "other", label: "A different cantrip" }]);
    expect(other.choices.map(choice => choice.key)).toContain("other-known");
    expect(run([minor], "named").drafts[key].picks.map(pick => pick.key)).toEqual(["named"]);
  });

  test("a player's record without the spell asks the same question, sends no spell line and leaves the switch open", () => {
    const label = "The spell this option names";
    const { groups, spellGroups } = feat.metadata;
    const record: PcCatalogOptionDetail = { ...feat, spellPairs: [{ groupId: "granted-cantrip", named: "named", other: "other" }], metadata: {
      groups: groups!.map(group => ({ ...group, alternatives: group.alternatives.map(entry => entry.id === "named" ? { ...entry, label } : entry) })),
      spellGroups: spellGroups!.map(group => group.id === "named" ? { ...group, label } : group), spellSuggestions: [],
    } };
    const read = (picks?: { key: string; label: string }[], previous?: PcBuild) => previewAcquire(
      { build: previous ?? holding([]), entity: emptyCaster.entity, previous }, [{ optionId: feat.id, featureId: previous?.features[0].id }],
      { ticks: {}, choices: picks ? { [String(feat.id)]: { [key]: { picks, dirty: true } } } : {} }, { options: new Map([[feat.id, record]]), failed: new Set<number>() },
    );
    const { nodes: [node], requests, invalid } = read();
    expect(node.drafts[key].picks).toEqual([{ key: "named", label }]);
    expect([invalid, node.errors, node.lines.filter(view => view.line.kind === "spell")]).toEqual([false, {}, []]);
    expect(JSON.stringify([requests, node]).toLowerCase()).not.toContain("minor illusion");
    expect(read([{ key: "other", label: "A different cantrip" }]).nodes[0].choices.map(choice => choice.key)).toContain("other-known");
    // Held and unanswered, the row reads the same.
    const open: PcBuild = { ...holding([]), features: [{ id: "feature-gift" as PcFeatureId, category: "feat", name: feat.name, source: { name: feat.name, catalogId: feat.id }, paragraphs: [], choices: [] }] };
    const asked = read(undefined, open).nodes[0];
    expect([...asked.choices, ...asked.earlierChoices].find(choice => choice.key === key)).toMatchObject({ values: [{ value: "named", label }, { value: "other", label: "A different cantrip" }] });
  });

  test("another owner's grant in the same save counts in either order, and a package switched by hand stays", () => {
    const teacher: PcCatalogOptionDetail = {
      id: 96, kind: "feat", name: "Illusion Lesson", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Lesson." }], references: [], choices: [],
      metadata: { spellGroups: [{ id: "lesson", label: "Lesson" }], spellSuggestions: [{ name: "Minor Illusion", source: "PHB", mode: "known", spellGrant: { groupId: "lesson" } }] },
    };
    const options = new Map([[feat.id, feat], [teacher.id, teacher]]);
    const taken = (ids: number[], typed?: string, spells?: string[]) => previewAcquire(
      { build: holding([]), entity: emptyCaster.entity, spells }, ids.map(optionId => ({ optionId })),
      { ticks: {}, choices: typed === undefined ? {} : { [String(feat.id)]: { [key]: { picks: [{ key: typed, label: typed }], dirty: true } } } },
      { options, failed: new Set<number>() },
    ).nodes.find(node => node.option.id === feat.id)!.drafts[key].picks.map(pick => pick.key);
    expect(taken([feat.id, teacher.id])).toEqual(["other"]);
    expect(taken([teacher.id, feat.id])).toEqual(["other"]);
    expect(taken([feat.id, teacher.id], "named")).toEqual(["named"]);
    // A pick the save takes, in another printing's casing, counts the same; without it the named package returns.
    expect(taken([feat.id], undefined, ["minor illusion"])).toEqual(["other"]);
    expect(taken([feat.id])).toEqual(["named"]);
  });

  test("a feature added from the catalog, whose answers ride its own request, starts on the same package", () => {
    const node = previewAcquire({ build: holding([minor]), entity: emptyCaster.entity }, [{ optionId: feat.id, answered: true }],
      { ticks: {}, choices: {} }, { options: new Map([[feat.id, feat]]), failed: new Set<number>() }).nodes[0];
    expect(node.drafts[key].picks.map(pick => pick.key)).toEqual(["other"]);
  });

  test("an answer the character holds is not replaced when the cantrip is learned later", () => {
    const held: PcBuild = { ...holding([minor]), features: [{
      id: "feature-gift" as PcFeatureId, category: "feat", name: feat.name, source: { name: feat.name, catalogId: feat.id }, paragraphs: [],
      choices: [{ key, selections: [{ key: "named", label: "Minor Illusion" }] }],
    }] };
    const node = previewAcquire({ build: held, entity: emptyCaster.entity, previous: held }, [{ optionId: feat.id, featureId: "feature-gift" as PcFeatureId }],
      { ticks: {}, choices: {} }, { options: new Map([[feat.id, feat]]), failed: new Set<number>() }).nodes[0];
    expect(node.drafts[key]?.picks.map(pick => pick.key) ?? ["named"]).toEqual(["named"]);
    // Unanswered and held already, it stays unanswered.
    const open = { ...held, features: [{ ...held.features[0], choices: [] }] };
    expect(previewAcquire({ build: open, entity: emptyCaster.entity, previous: open }, [{ optionId: feat.id, featureId: "feature-gift" as PcFeatureId }],
      { ticks: {}, choices: {} }, { options: new Map([[feat.id, feat]]), failed: new Set<number>() }).nodes[0].drafts[key]).toBeUndefined();
  });
});

test("a background's feat starts on the one package the background leaves it, and asks when it leaves two", () => {
  const packages = ["cleric", "druid", "wizard"];
  const base = { source: "IRONVALE", origin: "homebrew" as const, sections: [], references: [] };
  const initiate: PcCatalogOptionDetail = { ...base, id: 1700, kind: "feat", name: "Initiate",
    metadata: { groups: [{ id: "list", label: "Spell list", alternatives: packages.map(id => ({ id, label: id })) }] },
    choices: packages.map(id => ({ key: `skill-${id}`, label: "Skill", kind: "skill" as const, count: 1, values: SKILLS, branch: { groupId: "list", alternativeId: id } })) };
  const asked = (grantedPackages: string[]) => {
    const drifter: PcCatalogOptionDetail = { ...base, id: 1701, kind: "background", name: "Drifter", metadata: { grantedPackages }, choices: [],
      references: [{ relation: "grant", option: { id: initiate.id, kind: "feat", name: initiate.name, source: initiate.source, origin: initiate.origin } }] };
    const taken: PcBuild = { ...emptyCaster.build, features: [], background: { name: "Drifter", catalogId: drifter.id, choices: [] } };
    const { nodes } = previewAcquire({ build: taken, entity: emptyCaster.entity }, [{ optionId: drifter.id }], { ticks: {}, choices: {} },
      { options: new Map([[drifter.id, drifter], [initiate.id, initiate]]), failed: new Set() });
    return nodes.find(node => node.option.id === initiate.id)?.drafts["branch.list"]?.picks.map(pick => pick.key);
  };
  expect(asked(["cleric"])).toEqual(["cleric"]);
  expect(asked(["cleric", "druid"])).toBeUndefined();
});

test("a cantrip question that starts on a printed cantrip is answered with it until the player picks another or clears it", () => {
  const lineage: PcCatalogOptionDetail = { ...skillExpert, id: 91, kind: "lineage", name: "High Elf", choices: [
    { key: "cantrip", label: "Cantrip", kind: "spell", count: 1, startsAs: { name: "Prestidigitation", source: "XPHB" }, filter: { levels: [0], classes: ["Wizard"] } },
  ] };
  const cantrips = [{ id: 7, name: "Prestidigitation", source: "PHB" }, { id: 8, name: "Prestidigitation", source: "XPHB" }];
  const picked = (drafted?: AcquireAnswers["choices"][string], held?: boolean) => previewAcquire({
    build: held ? { ...build, species: { name: lineage.name, catalogId: 91, choices: [] } } : build, entity: emptyCaster.entity, cantrips,
    ...(held ? { previous: { ...build, species: { name: lineage.name, catalogId: 91, choices: [] } } } : {}),
  }, [{ optionId: 91 }], { ticks: {}, choices: drafted ? { "91": drafted } : {} }, { options: new Map([[91, lineage]]), failed: new Set() })
    .nodes[0].drafts.cantrip?.picks.map(pick => pick.spellId) ?? [];
  expect(picked()).toEqual([8]);
  expect(picked({ cantrip: { picks: [{ key: "new-spell-3", label: "Fire Bolt", spellId: 3 }], dirty: true } })).toEqual([3]);
  expect(picked({ cantrip: { picks: [], dirty: true } })).toEqual([]);

  // Another printing or a homebrew spell of the name is not that cantrip: the question is open and says so.
  const node = (visible: typeof cantrips) => previewAcquire({ build, entity: emptyCaster.entity, cantrips: visible }, [{ optionId: 91 }], { ticks: {}, choices: {} },
    { options: new Map([[91, lineage]]), failed: new Set() }).nodes[0];
  for (const visible of [[cantrips[0]], [{ id: 9, name: "Prestidigitation", source: "IRONVALE" }], []]) {
    expect(node(visible).drafts.cantrip).toBeUndefined();
    expect(node(visible).choices).toMatchObject([{ key: "cantrip", missingDefault: true }]);
  }
  expect(node(cantrips).choices[0]).not.toHaveProperty("missingDefault");
});

test("levelled starting spells preselect on fresh and later levels with PHB-to-XPHB fallback, and stay blank when reopened unchosen", () => {
  const CLASS_ID = "class-sorc" as PcClassId;
  const sorcClass: PcCatalogOptionDetail = {
    ...skillExpert, id: 190, kind: "class", name: "Sorcerer", choices: [],
    metadata: { hitDie: { count: 1, faces: 6 }, spellcasting: { ability: "cha", progression: "full", preparation: "prepared", countByLevel: [2, 3, 4, 5, 6] } },
  };
  const subclass: PcCatalogOptionDetail = {
    ...skillExpert, id: 191, kind: "subclass", name: "Clockwork Soul", choices: [
      { key: "spells-1-known-1-1", label: "Clockwork Magic · Level 1 spell", kind: "spell", count: 1, level: 3, mode: "known",
        startsAs: { name: "Alarm", source: "PHB" }, spellGrant: { groupId: "spells-1", levelBasis: "classLevel" },
        filter: { levels: [1], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["abjuration", "transmutation"] } },
      { key: "spells-1-known-5-1", label: "Clockwork Magic · Level 3 spell", kind: "spell", count: 1, level: 5, mode: "known",
        startsAs: { name: "Dispel Magic", source: "PHB" }, spellGrant: { groupId: "spells-1", levelBasis: "classLevel" },
        filter: { levels: [3], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["abjuration", "transmutation"] } },
    ],
    metadata: { spellGroups: [{ id: "spells-1", label: "Spell package 1" }] },
  };
  const spells = [
    { id: 301, name: "Alarm", source: "XPHB" },
    { id: 302, name: "Dispel Magic", source: "XPHB" },
  ];
  const makeBuild = (level: number, withSub: boolean, choices: PcFeatureChoice[] = []): PcBuild => ({
    ...emptyCaster.build,
    classes: [{
      id: CLASS_ID, level, hitDie: 6,
      origin: { name: "Sorcerer", catalogId: 190, choices: [] },
      rules: { spellcasting: sorcClass.metadata.spellcasting },
      ...(withSub ? { subclass: { name: "Clockwork Soul", catalogId: 191, choices } } : {}),
    }],
  });
  const cat = { options: new Map([[190, sorcClass], [191, subclass]]), failed: new Set<number>() };

  // Taking the subclass at Sorcerer 3 preselects only the reached level 3 choice, falling back from PHB to XPHB.
  const fresh = previewAcquire({ build: makeBuild(3, true), previous: makeBuild(2, false), entity: emptyCaster.entity, cantrips: spells },
    [{ optionId: 191, classId: CLASS_ID }], { ticks: {}, choices: {} }, cat).nodes[0];
  expect(fresh.drafts["spells-1-known-1-1"]?.picks.map(pick => pick.spellId)).toEqual([301]);
  expect(fresh.drafts["spells-1-known-5-1"]).toBeUndefined();

  // Levelling from 4 to 5 on the already-held subclass preselects the newly reached level 5 choice.
  const savedAt3: PcFeatureChoice[] = [{ key: "spells-1-known-1-1", selections: [{ key: "pick-1", label: "Alarm", spellId: 301 }] }];
  const at5 = previewAcquire({ build: makeBuild(5, true, savedAt3), previous: makeBuild(4, true, savedAt3), entity: emptyCaster.entity, cantrips: spells },
    [{ optionId: 191, classId: CLASS_ID }], { ticks: {}, choices: {} }, cat).nodes[0];
  expect(at5.drafts["spells-1-known-5-1"]?.picks.map(pick => pick.spellId)).toEqual([302]);

  // Reading a saved build without `previous` (as openDecisions does) leaves an unanswered choice blank.
  const reopened = previewAcquire({ build: makeBuild(5, true, savedAt3), entity: emptyCaster.entity, cantrips: spells },
    [{ optionId: 191, classId: CLASS_ID }], { ticks: {}, choices: {} }, cat).nodes[0];
  expect(reopened.drafts["spells-1-known-5-1"]).toBeUndefined();

  // SL-R6: a hidden PHB printing (visible only to the GM) is ignored so preselection picks the visible XPHB printing.
  const gmSpells = [
    { id: 300, name: "Alarm", source: "PHB", gm: { hidden: true } },
    { id: 301, name: "Alarm", source: "XPHB", gm: { hidden: false } },
  ];
  const gmFresh = previewAcquire({ build: makeBuild(3, true), previous: makeBuild(2, false), entity: emptyCaster.entity, cantrips: gmSpells },
    [{ optionId: 191, classId: CLASS_ID }], { ticks: {}, choices: {} }, cat).nodes[0];
  expect(gmFresh.drafts["spells-1-known-1-1"]?.picks.map(pick => pick.spellId)).toEqual([301]);
  const onlyHidden = previewAcquire({ build: makeBuild(3, true), previous: makeBuild(2, false), entity: emptyCaster.entity, cantrips: [gmSpells[0]] },
    [{ optionId: 191, classId: CLASS_ID }], { ticks: {}, choices: {} }, cat).nodes[0];
  expect(onlyHidden.drafts["spells-1-known-1-1"]).toBeUndefined();
});

test("a saved Expertise pick stays eligible while its question is edited, after a fixed grant doubles that skill", () => {
  const studied: PcCatalogOptionDetail = { ...skillExpert, choices: [{ key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 2, values: SKILLS }] };
  const anatomy: PcCatalogOptionDetail = { ...skillExpert, id: 92, name: "Aberrant Anatomy", choices: [],
    metadata: { proficiencies: [{ kind: "skill", value: "perception", label: "Perception", rank: "expertise" }] } };
  const picks = (...skills: string[]) => skills.map(skill => ({ key: skill, label: skill }));
  const feature = (id: string, option: PcCatalogOptionDetail, choices: PcFeatureChoice[]) =>
    ({ id: id as PcFeatureId, name: option.name, category: "feat" as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices });
  const held: PcBuild = { ...emptyCaster.build,
    skills: { perception: { rank: "expertise" }, stealth: { rank: "expertise" }, acrobatics: { rank: "proficient" } },
    features: [feature("studied", studied, [{ key: "expertise-1", selections: picks("perception", "stealth"), rank: "expertise" }]), feature("anatomy", anatomy, [])] };
  const node = previewAcquire({ build: held, previous: held, entity: emptyCaster.entity }, [{ optionId: studied.id, featureId: "studied" as PcFeatureId, editing: true }],
    { ticks: {}, choices: { [`${studied.id}@studied`]: { "expertise-1": { picks: picks("perception", "acrobatics"), dirty: true } } } },
    { options: new Map([[studied.id, studied], [anatomy.id, anatomy]]), failed: new Set() }).nodes[0];
  expect(node.errors).toEqual({});
});
