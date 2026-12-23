import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureChoice, PcFeatureId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcObsoleteGrantMarks, pcPriorRanks, pcWithCarriedRanks, pcWithShareMarks } from "./marks.js";
import { pcAcquireChoices, pcDoubledSkills, pcExpertiseSkills, pcOpenSubstitutes, pcSubstitutesForReview } from "./choices.js";
import { pcBuildOrigin, pcCatalogOrigin } from "./origins.js";
import { resolveAcquirePlan, pcTrainingClaims } from "./plan.js";
import { refreshPcOrigin } from "./refresh.js";
import { applyAcquireLines } from "./apply.js";
import { calculatePcSheet, initialPcPlayState, pcAttunementLimit } from "../pcSheet.js";
import { pcWithoutReleasedTraining } from "../pcChangePlan.js";
import { entity, option, gains, ID, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

describe("Expertise, a choice among the skills the character is proficient in (N2)", () => {
  const SKILLS = ["acrobatics", "animal handling", "arcana", "athletics", "deception", "history", "insight", "intimidation", "investigation",
    "medicine", "nature", "perception", "performance", "persuasion", "religion", "sleight of hand", "stealth", "survival"];
  const expertise = option(70, "classFeature", "Expertise", { level: 2, choices: [
    { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 2, values: SKILLS.map(value => ({ value, label: value })) },
  ] });
  const picks = (...skills: string[]) => [{ key: "expertise-1", rank: "expertise" as const, selections: skills.map(key => ({ key, label: key })) }];
  const skilled = withClass(classOf(), { skills: {
    arcana: { rank: "proficient", adjustment: 1 }, history: { rank: "proficient" }, insight: { rank: "none" }, stealth: { rank: "expertise" },
  } });

  test("two proficient skills get Expertise, keep their other settings, and the feature keeps the answer", () => {
    const { build } = acquire(expertise, skilled, { selections: picks("arcana", "history") });
    expect(build.skills).toMatchObject({ arcana: { rank: "expertise", adjustment: 1 }, history: { rank: "expertise" } });
    expect(build.features.find(feature => feature.source.catalogId === 70)?.choices).toEqual(picks("arcana", "history"));
    expect(fresh(expertise, build, { selections: picks("arcana", "history") }).filter(line => line.kind === "skill")).toEqual([]);
  });

  test("a skill the character is not proficient in gives no line, so the choice stays open and nothing is raised", () => {
    const lines = fresh(expertise, skilled, { selections: picks("arcana", "insight") }).filter(line => line.kind === "skill").map(line => line.key);
    expect(lines).toEqual(["70:skill:choice.expertise-1.arcana", "70:skill:choice.expertise-1"]);
    expect(acquire(expertise, skilled, { selections: picks("arcana", "insight") }).build.skills.insight).toEqual({ rank: "none" });
  });

  test("Expertise set by hand can be named as the answer; Expertise another feature's answer gave cannot", () => {
    expect([...pcExpertiseSkills(skilled)].sort()).toEqual(["arcana", "history", "stealth"]);
    const answered: PcFeature = { id: "feature-rogue" as PcFeatureId, name: "Expertise", source: { name: "Expertise", catalogId: 71 }, category: "class",
      choices: picks("stealth"), paragraphs: [] };
    const held = { ...skilled, features: [answered] };
    expect(pcExpertiseSkills(held).has("stealth")).toBe(false);
    expect(pcExpertiseSkills(held, `feature:${answered.id}`).has("stealth")).toBe(true);
    const { lines } = resolveAcquirePlan(expertise, { build: skilled, entity, characterLevel: 3, selections: picks("stealth") });
    expect(lines.find(line => line.key === "70:skill:choice.expertise-1.stealth")).toMatchObject({ alreadyPresent: true });
  });

  test("Expertise a class stored as its answer cannot be named by another choice; the class's same choice is offered it again (10-cut)", () => {
    const stored = { ...skilled, classes: skilled.classes.map(entry => ({ ...entry, origin: { ...entry.origin, choices: [
      { key: "expertise-1", rank: "expertise" as const, selections: [{ key: "stealth", label: "Stealth" }] },
    ] } })) };
    expect(pcExpertiseSkills(stored).has("stealth")).toBe(false);
    expect(pcExpertiseSkills(stored, `class:${ID}`, "expertise-2").has("stealth")).toBe(false);
    expect(pcExpertiseSkills(stored, `class:${ID}`, "expertise-1").has("stealth")).toBe(true);
    // The plan of a feature's Expertise: the class's Stealth is not this answer's, so it raises nothing and the choice stays open.
    const { lines } = resolveAcquirePlan(expertise, { build: stored, entity, characterLevel: 3, selections: picks("stealth") });
    expect(lines.filter(line => line.kind === "skill").map(line => line.key)).toEqual(["70:skill:choice.expertise-1"]);
  });

  test("a feat's own skill pick counts as held for its Expertise, which is not raised without that proficiency", () => {
    const expert = option(72, "feat", "Skill Expert", { choices: [
      { key: "skill-1", label: "Choose skill proficiencies", kind: "skill", count: 1, values: SKILLS.map(value => ({ value, label: value })) },
      { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 1, values: SKILLS.map(value => ({ value, label: value })) },
    ] });
    const selections = [{ key: "skill-1", selections: [{ key: "insight", label: "Insight" }] }, { ...picks("insight")[0] }];
    expect(acquire(expert, skilled, { selections }).build.skills.insight).toEqual({ rank: "expertise" });
    const withoutSkill = acquire(expert, skilled, { selections }, key => key !== "72:skill:choice.skill-1.insight");
    expect(withoutSkill.build.skills.insight).toEqual({ rank: "none" });
  });
});

describe("a catalog imported before expanded spell lists were dropped", () => {
  test("its typed \"Choose spells\" for an expanded list is not asked, while a real pick still is", () => {
    const bard = option(60, "class", "Bard", { choices: [
      { key: "spells-1-expanded-10-1", label: "Choose spells", kind: "manual", text: "Use the spell selection rules.", level: 10 },
      { key: "spells-1-expanded-s6-1", label: "Choose spells", kind: "manual", text: "Use the spell selection rules." },
      { key: "spells-1-known-1-1", label: "Choose spells", kind: "manual", text: "Pick two." },
    ] });
    expect(pcAcquireChoices(bard, { build: withClass(), classId: ID, classLevel: 12, characterLevel: 12 }).map(choice => choice.key)).toEqual(["spells-1-known-1-1"]);
  });
});

describe("keyed feature benefits (15)", () => {
  // The shapes `featureBenefits.ts` writes for the reviewed records (case A, B, Iron Mind, Unfettered Mind, J).
  const tool = (label: string): PcCatalogValue => ({ category: "tool", value: `tool:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, eligibility: "untrained" });
  const save = (ability: string, label: string): PcCatalogValue => ({ category: "save", value: `save:${ability}`, label, eligibility: "untrained" });
  const [tinker, alchemistValue, smithValue, potter] = ["Tinker's Tools", "Alchemist's Supplies", "Smith's Tools", "Potter's Tools"].map(tool);
  const fixedTool = (label: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, source: "XPHB", grantId: `tool-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
  const armorer = option(1501, "subclassFeature", "Tools of the Trade", { level: 3, metadata: { proficiencies: [
    { kind: "armor", value: "heavy", label: "Heavy" }, fixedTool("Smith's Tools"),
  ] }, choices: [{ kind: "proficiency", key: "tool-instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools", values: [alchemistValue, tinker] }] });
  const alchemist = option(1502, "subclassFeature", "Tools of the Trade", { level: 3, metadata: { proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool("Herbalism Kit")] },
    choices: [
      { kind: "proficiency", key: "tool-instead-1", label: "Instead of Alchemist's Supplies", count: 1, substituteFor: "tool-alchemist-s-supplies", values: [smithValue, tinker, potter] },
      { kind: "proficiency", key: "tool-instead-2", label: "Instead of Herbalism Kit", count: 1, substituteFor: "tool-herbalism-kit", values: [alchemistValue, smithValue, tinker, potter] },
    ] });
  const ironMind = option(1503, "subclassFeature", "Iron Mind", { level: 7, metadata: { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom", grantId: "save-wis" }] },
    choices: [{ kind: "proficiency", key: "save-instead", label: "Instead of Wisdom", count: 1, substituteFor: "save-wis", values: [save("int", "Intelligence"), save("cha", "Charisma")] }] });
  const unfettered = option(1504, "subclassFeature", "Unfettered Mind", { level: 6, metadata: { proficiencies: [{ kind: "save", value: "int", label: "Intelligence", grantId: "save-int" }] },
    choices: [{ kind: "proficiency", key: "save-instead", label: "Instead of Intelligence", count: 1, substituteFor: "save-int",
      values: [save("str", "Strength"), save("dex", "Dexterity"), save("con", "Constitution"), save("wis", "Wisdom"), save("cha", "Charisma")] }] });
  const survivor = option(1505, "classFeature", "Disciplined Survivor", { level: 14, metadata: { proficiencies: (["str", "dex", "con", "int", "wis", "cha"] as const)
    .map(ability => ({ kind: "save" as const, value: ability, label: ability, grantId: `save-${ability}` })) } });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  const tools = (...names: string[]) => ({ training: { armor: [], weapons: [], tools: names, languages: [] } });
  const at = (level: number, patch: Partial<PcBuild> = {}) => withClass(classOf({ level }), patch);
  const subs = (detail: PcCatalogOptionDetail, build: PcBuild) => pcOpenSubstitutes(detail, { build, classId: ID, characterLevel: pcLevel(build) });
  const pcLevel = (build: PcBuild) => build.classes.reduce((sum, entry) => sum + entry.level, 0);
  const choiceLines = (detail: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[]) =>
    resolveAcquirePlan(detail, { build, entity, classId: ID, characterLevel: pcLevel(build), selections }).lines.filter(line => line.apply && line.key.includes(":choice."));

  test("case A: without Smith's Tools the Armorer gets them and heavy armor, and no substitute is asked", () => {
    const build = at(3);
    expect(subs(armorer, build)).toEqual([]);
    expect(choiceLines(armorer, build, [pick("tool-instead", tinker)])).toEqual([]);
    const taken = acquire(armorer, build, { classId: ID, selections: [pick("tool-instead", tinker)] });
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([["Heavy"], ["Smith's Tools"]]);
    const feature = taken.build.features.find(entry => entry.source.catalogId === armorer.id)!;
    expect(feature.source.applied).toEqual(["grant.tool-smith-s-tools=tool:smith-s-tools"]);
    // Reopening asks nothing: the option gave the tool itself.
    expect(subs(armorer, taken.build)).toEqual([]);
  });

  test("case A: with Smith's Tools held, one different artisan's tool, and Smith's Tools listed once", () => {
    const build = at(3, tools("Smith's Tools"));
    expect(subs(armorer, build)).toEqual(["tool-instead"]);
    // The primary itself is no substitute.
    expect(choiceLines(armorer, build, [pick("tool-instead", { ...smithValue, label: "Smithing" })])).toEqual([]);
    const taken = acquire(armorer, build, { classId: ID, selections: [pick("tool-instead", tinker)] });
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([["Heavy"], ["Smith's Tools", "Tinker's Tools"]]);
  });

  test.each([[[], 0], [["Alchemist's Supplies"], 1], [["Alchemist's Supplies", "Herbalism Kit"], 2]] as const)(
    "case B: with %j held, %i distinct substitute picks; both base tools are present once", (held, count) => {
      const build = at(3, tools(...held));
      expect(subs(alchemist, build)).toHaveLength(count);
      const selections = [pick("tool-instead-1", tinker), pick("tool-instead-2", potter)];
      const taken = acquire(alchemist, build, { classId: ID, selections });
      const added = ["Tinker's Tools", "Potter's Tools"].slice(0, count);
      expect([...taken.build.training.tools].sort()).toEqual([...new Set([...held, "Alchemist's Supplies", "Herbalism Kit", ...added])].sort());
      // Reopening the answered feature adds no picks.
      const owner = taken.build.features.find(entry => entry.source.catalogId === alchemist.id)!;
      const again = resolveAcquirePlan(alchemist, { build: taken.build, entity, classId: ID, featureId: owner.id, characterLevel: 3, selections, answered: true }).lines;
      expect(again.filter(line => line.apply && !line.alreadyPresent)).toEqual([]);
      expect(subs(alchemist, { ...taken.build })).toHaveLength(count);
    });

  test("case B: a duplicate substitute cannot fill two slots, and a held or just-granted tool is no substitute", () => {
    const build = at(3, tools("Alchemist's Supplies", "Herbalism Kit"));
    expect(choiceLines(alchemist, build, [pick("tool-instead-1", tinker), pick("tool-instead-2", tinker)]).map(line => line.label)).toEqual(["Tinker's Tools"]);
    expect(choiceLines(alchemist, build, [pick("tool-instead-2", alchemistValue)])).toEqual([]);
    // With only Herbalism Kit held, the Alchemist's Supplies this option grants first cannot be its substitute.
    expect(choiceLines(alchemist, at(3, tools("Herbalism Kit")), [pick("tool-instead-2", alchemistValue)])).toEqual([]);
  });

  test("Iron Mind with Wisdom saves held gives Intelligence or Charisma instead, never a second rank", () => {
    const held = at(7, { saves: { wis: { rank: "proficient" } } });
    expect(subs(ironMind, held)).toEqual(["save-instead"]);
    const taken = acquire(ironMind, held, { classId: ID, selections: [pick("save-instead", save("int", "Intelligence"))] });
    expect(taken.build.saves).toEqual({ wis: { rank: "proficient" }, int: { rank: "proficient" } });
    const fresh7 = acquire(ironMind, at(7), { classId: ID, selections: [pick("save-instead", save("cha", "Charisma"))] });
    expect(fresh7.build.saves).toEqual({ wis: { rank: "proficient" } });
    expect(subs(ironMind, fresh7.build)).toEqual([]);
  });

  test("Unfettered Mind with Intelligence held takes one missing save, never one held already", () => {
    const held = at(6, { saves: { int: { rank: "proficient" }, wis: { rank: "proficient" } } });
    expect(choiceLines(unfettered, held, [pick("save-instead", save("wis", "Wisdom"))])).toEqual([]);
    expect(choiceLines(unfettered, held, [pick("save-instead", save("con", "Constitution"))]).map(line => line.apply)).toEqual([{ kind: "save", ability: "con" }]);
  });

  test("Disciplined Survivor adds the missing saves and leaves held ones at their rank", () => {
    const held = at(14, { saves: { str: { rank: "proficient" }, dex: { rank: "expertise" } } });
    const lines = resolveAcquirePlan(survivor, { build: held, entity, classId: ID, characterLevel: 14 }).lines.filter(line => line.kind === "save");
    expect(lines.filter(line => !line.alreadyPresent).map(line => line.label)).toEqual(["CON saving throws", "INT saving throws", "WIS saving throws", "CHA saving throws"]);
    const taken = acquire(survivor, held, { classId: ID });
    expect(Object.fromEntries(Object.entries(taken.build.saves).map(([ability, input]) => [ability, input?.rank])))
      .toEqual({ str: "proficient", dex: "expertise", con: "proficient", int: "proficient", wis: "proficient", cha: "proficient" });
  });

  describe("attunement limits (case J)", () => {
    const limit = (id: number, name: string, attunementLimit: number, level = 10) => option(id, "classFeature", name, { level, metadata: { attunementLimit } });
    const adept = limit(1510, "Magic Item Adept", 4);
    const artifice = limit(1511, "Advanced Artifice", 5, 14);
    const master = limit(1512, "Magic Item Master", 6, 18);
    const homebrew = limit(1513, "Ringbearer", 4);
    const sheetLimit = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).attunement.limit;
    const take = (build: PcBuild, ...details: PcCatalogOptionDetail[]) => details.reduce((next, detail) => acquire(detail, next, { classId: ID }).build, build);

    test("limits 4, 5, 6 by level, then 5 without the 18th-level feature; equal limits never sum", () => {
      const ten = take(at(10), adept);
      expect(ten.features[0].source.applied).toEqual(["attunement.4"]);
      expect(sheetLimit(ten)).toBe(4);
      expect(sheetLimit(take(at(14), adept, artifice))).toBe(5);
      const eighteen = take(at(18), adept, artifice, master);
      expect(sheetLimit(eighteen)).toBe(6);
      expect(sheetLimit({ ...eighteen, features: eighteen.features.filter(feature => feature.source.catalogId !== master.id) })).toBe(5);
      expect(sheetLimit(take(at(10), adept, homebrew))).toBe(4);
    });

    test("a manual limit wins, a declined feature grants nothing, and refresh follows the catalog's limit", () => {
      const ten = take(at(10), adept);
      expect(sheetLimit({ ...ten, attunementLimit: 3 })).toBe(3);
      expect(sheetLimit(acquire(adept, at(10), { classId: ID }, () => false).build)).toBe(3);
      const feature = `feature:${ten.features[0].id}` as const;
      const raised = refreshPcOrigin(ten, feature, { ...adept, revision: 2, metadata: { attunementLimit: 5 } })!;
      expect(raised.features[0].source.applied).toEqual(["attunement.5"]);
      expect(sheetLimit(refreshPcOrigin(ten, feature, { ...adept, revision: 3, metadata: {} })!)).toBe(3);
    });

    test("15-R1: a feature the class's plan grants carries its own limit from creation, with no request of its own", () => {
      const artificer = option(1514, "class", "Artificer", { references: [gains(10, adept)] });
      const build = withClass(classOf({ level: 10, origin: { name: "Artificer", catalogId: artificer.id, choices: [] } }));
      const context = { build, entity, classId: ID, characterLevel: 10 };
      const lines = resolveAcquirePlan(artificer, context).lines.filter(line => line.key === `${artificer.id}:feature:${adept.id}`);
      const { build: next } = applyAcquireLines(artificer, context, lines, { recordAwards: true, options: new Map([[adept.id, adept]]), spells: new Map(), newId: prefix => `${prefix}-1` });
      expect(next.features.map(feature => feature.source.applied)).toEqual([["attunement.4", `award.class:${ID}`]]);
      expect(pcAttunementLimit(next)).toBe(4);
    });
  });

  describe("fix round 1 (15-R3, R4, R9)", () => {
    const held = (ironMindAnswer: string) => {
      const start = at(7, { saves: { wis: { rank: "proficient" } } });
      const selections = [pick("save-instead", save(ironMindAnswer, ironMindAnswer.toUpperCase()))];
      const taken = acquire(ironMind, start, { classId: ID, selections }).build;
      return { taken, featureId: taken.features[0].id, selections };
    };
    const replay = (build: PcBuild, featureId: PcFeatureId, selections: PcFeatureChoice[], answered = true) =>
      resolveAcquirePlan(ironMind, { build, entity, classId: ID, featureId, characterLevel: 7, selections, answered }).lines.filter(line => line.kind === "save").map(line => line.key);

    test("15-R3: a taken substitute stays its owner's claim after the trigger goes and is flagged; a new pick needs the trigger", () => {
      const { taken, featureId, selections } = held("int");
      const cleared = { ...taken, saves: { ...taken.saves, wis: { rank: "none" as const } } };
      expect(replay(cleared, featureId, selections)).toContain(`${ironMind.id}:save:choice.save-instead.save:int`);
      expect(pcTrainingClaims(cleared, new Map([[ironMind.id, ironMind]])).identities).toContain("save:int");
      expect(pcSubstitutesForReview(ironMind, { build: cleared, featureId, classId: ID, characterLevel: 7 })).toEqual(["save-instead"]);
      expect(pcSubstitutesForReview(ironMind, { build: taken, featureId, classId: ID, characterLevel: 7 })).toEqual([]);
      // A changed answer is judged now: without the trigger, Charisma makes no line.
      expect(replay(cleared, featureId, [pick("save-instead", save("cha", "Charisma"))], false)).not.toContain(`${ironMind.id}:save:choice.save-instead.save:cha`);
      // A substitute the option's own grant closed was never taken: a stray answer is neither replayed nor flagged.
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      const own = granted.features[0].id;
      expect(replay(granted, own, selections)).toEqual([`${ironMind.id}:save:wis`]);
      expect(pcSubstitutesForReview(ironMind, { build: granted, featureId: own, classId: ID, characterLevel: 7, selections })).toEqual([]);
    });

    test("15-R4: a grant mark names the training it gave; one the refreshed option no longer has is obsolete", () => {
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      const source = granted.features[0].source;
      expect(source.applied).toEqual(["grant.save-wis=save:wis"]);
      expect(pcObsoleteGrantMarks(source, ironMind)).toEqual([]);
      expect(pcObsoleteGrantMarks(source, { ...ironMind, metadata: {} })).toEqual([{ mark: "grant.save-wis=save:wis", identity: "save:wis" }]);
      expect(pcObsoleteGrantMarks(source, { ...ironMind, metadata: { proficiencies: [{ kind: "save", value: "cha", label: "Charisma", grantId: "save-wis" }] } }))
        .toEqual([{ mark: "grant.save-wis=save:wis", identity: "save:wis" }]);
    });

    test("15-R4 (Q57): a second claim's share mark names its fixed grant for refresh alone; the substitute's trigger still reads the grant mark", () => {
      const { taken, featureId } = held("int");
      const ref = `feature:${featureId}` as const;
      const wis = resolveAcquirePlan(ironMind, { build: taken, entity, classId: ID, featureId, characterLevel: 7, answered: true }).lines.filter(line => line.key === `${ironMind.id}:save:wis`);
      const shared = pcWithShareMarks(taken, ref, ironMind, wis);
      expect(shared.features[0].source.applied).toEqual(["share.save-wis=save:wis"]);
      expect(pcWithShareMarks(shared, ref, ironMind, wis)).toBe(shared);
      expect(pcOpenSubstitutes(ironMind, { build: shared, featureId, classId: ID, characterLevel: 7 })).toEqual(["save-instead"]);
      expect(pcSubstitutesForReview(ironMind, { build: shared, featureId, classId: ID, characterLevel: 7 })).toEqual([]);
      expect(pcObsoleteGrantMarks(shared.features[0].source, ironMind)).toEqual([]);
      expect(pcObsoleteGrantMarks(shared.features[0].source, { ...ironMind, metadata: {} })).toEqual([{ mark: "share.save-wis=save:wis", identity: "save:wis" }]);
      // The owner that gave the grant itself keeps its grant mark alone, and another option's owner is never marked.
      const granted = acquire(ironMind, at(7), { classId: ID }).build;
      expect(pcWithShareMarks(granted, `feature:${granted.features[0].id}`, ironMind, wis)).toBe(granted);
      expect(pcWithShareMarks(taken, ref, { ...ironMind, id: ironMind.id + 1 }, wis)).toBe(taken);
    });

    test("15-R9: a grant over a half save records the half rank; release gives it back and leaves Expertise set by hand", () => {
      const taken = acquire(ironMind, at(7, { saves: { wis: { rank: "half" } } }), { classId: ID }).build;
      expect(taken.saves.wis?.rank).toBe("proficient");
      const source = taken.features[0].source;
      expect(source.applied).toEqual(["grant.save-wis=save:wis", "rank.save:wis=half"]);
      const ranks = pcPriorRanks([source]);
      expect(pcWithoutReleasedTraining(taken, ["save:wis"], new Set(), ranks).saves.wis?.rank).toBe("half");
      expect(pcWithoutReleasedTraining({ ...taken, saves: { wis: { rank: "expertise" } } }, ["save:wis"], new Set(), ranks).saves.wis?.rank).toBe("expertise");
      expect(pcWithoutReleasedTraining(acquire(ironMind, at(7), { classId: ID }).build, ["save:wis"], new Set()).saves.wis?.rank).toBe("none");
    });

    test("15-R11: Implements of Mercy's Insight over a half rank records it; its Medicine, held at none, records nothing", () => {
      const named = (kind: "skill" | "tool", label: string) => ({ kind, value: label.toLowerCase(), label, grantId: `${kind}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
      const mercy = option(1506, "subclassFeature", "Implements of Mercy", { level: 3, metadata: { proficiencies: [named("skill", "Insight"), named("skill", "Medicine"), named("tool", "Herbalism Kit")] } });
      const taken = acquire(mercy, at(3, { skills: { insight: { rank: "half" } } }), { classId: ID }).build;
      expect([taken.skills.insight?.rank, taken.skills.medicine?.rank]).toEqual(["proficient", "proficient"]);
      const source = taken.features[0].source;
      expect(source.applied).toEqual(["grant.skill-insight=skill:insight", "grant.skill-medicine=skill:medicine", "grant.tool-herbalism-kit=tool:herbalism-kit", "rank.skill:insight=half"]);
      const released = pcWithoutReleasedTraining(taken, ["skill:insight", "skill:medicine"], new Set(), pcPriorRanks([source]));
      expect([released.skills.insight?.rank, released.skills.medicine?.rank]).toEqual(["half", "none"]);
      // Expertise set by hand after the grant stays when the grant goes.
      const expert = { ...taken, skills: { ...taken.skills, insight: { rank: "expertise" as const } } };
      expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(), pcPriorRanks([source])).skills.insight?.rank).toBe("expertise");
    });

    test("15-R9: a baseline rank moves to a surviving claimant, prefers a visible one, and goes when its value is no longer held", () => {
      const taken = acquire(ironMind, at(7, { saves: { wis: { rank: "half" } } }), { classId: ID }).build;
      const first = taken.features[0];
      const other = (id: string, name: string): PcFeature => ({ id: id as PcFeatureId, name, source: { name, catalogId: survivor.id }, category: "class", choices: [], paragraphs: [] });
      const both: PcBuild = { ...taken, features: [...taken.features, other("f-b", "Second"), other("f-c", "Third")] };
      const wis = new Set(["save:wis"]);
      const [b, c] = (["f-b", "f-c"] as PcFeatureId[]).map((id): PcOriginRef => `feature:${id}`);
      const marks = (build: PcBuild) => build.features.map(feature => [feature.name, (feature.source.applied ?? []).filter(mark => mark.startsWith("rank."))]);
      // The first owner leaves: the second, which claims Wisdom too, carries the baseline; unchanged otherwise.
      const left: PcBuild = { ...both, features: both.features.filter(feature => feature.id !== first.id) };
      const claims = new Map<PcOriginRef, ReadonlySet<string>>([[b, wis], [c, wis]]);
      const carried = pcWithCarriedRanks(both, left, claims);
      expect(marks(carried)).toEqual([["Second", ["rank.save:wis=half"]], ["Third", []]]);
      expect(pcWithCarriedRanks(both, carried, claims)).toBe(carried);
      // A preferred (visible) claimant is chosen over an earlier one.
      expect(marks(pcWithCarriedRanks(both, left, claims, owner => owner.ref === c))).toEqual([["Second", []], ["Third", ["rank.save:wis=half"]]]);
      // An owner that stays but loses its claim (a refresh) hands it over.
      const lost = new Map<PcOriginRef, ReadonlySet<string>>([[`feature:${first.id}`, new Set()], [b, wis], [c, new Set()]]);
      expect(marks(pcWithCarriedRanks(both, both, lost))).toEqual([["Iron Mind", []], ["Second", ["rank.save:wis=half"]], ["Third", []]]);
      // Released (back to half), lowered to none by hand, or claimed by nobody: the baseline goes.
      for (const rank of ["half", "none"] as const) {
        expect(marks(pcWithCarriedRanks(both, { ...carried, saves: { wis: { rank } } }, claims))).toEqual([["Second", []], ["Third", []]]);
      }
      expect(marks(pcWithCarriedRanks(both, carried, new Map()))).toEqual([["Second", []], ["Third", []]]);
      // Expertise set by hand is still held: the claimant keeps it. An owner not read moves nothing.
      expect(marks(pcWithCarriedRanks(both, { ...carried, saves: { wis: { rank: "expertise" } } }, claims))).toEqual([["Second", ["rank.save:wis=half"]], ["Third", []]]);
      expect(pcWithCarriedRanks(both, left, undefined)).toBe(left);
    });
  });
});

describe("a background leaves its feat only some packages", () => {
  const ids = ["bard", "cleric", "druid"];
  const initiate = option(1700, "feat", "Magic Initiate", {
    metadata: { groups: [{ id: "spell-package", label: "Spell package", alternatives: ids.map(id => ({ id, label: id })) }] },
    choices: ids.map(id => ({ kind: "spell" as const, key: `spells-${id}`, label: "Choose spells", count: 1, filter: {}, branch: { groupId: "spell-package", alternativeId: id } })),
  });
  const drifter = option(1701, "background", "Drifter", { metadata: { grantedPackages: ["cleric"] }, references: [{ relation: "grant", option: initiate }] });
  const holding = (applied: string[] | undefined, answered?: string) => withClass(classOf(), {
    background: pcBuildOrigin(drifter),
    features: [{ id: "initiate" as PcFeatureId, name: "Magic Initiate", category: "feat", paragraphs: [], source: { ...pcCatalogOrigin(initiate), ...(applied ? { applied } : {}) },
      choices: answered ? [{ key: "branch.spell-package", selections: [{ key: answered, label: answered }] }] : [] }],
  });
  const offered = (build: PcBuild, options = new Map([[drifter.id, drifter]])) => {
    const question = pcAcquireChoices(initiate, { build, options, featureId: "initiate" as PcFeatureId, characterLevel: 3 }).find(choice => choice.key === "branch.spell-package");
    return question && "values" in question ? question.values.map(value => value.value) : undefined;
  };

  test("the granted feat offers those, the same feat from elsewhere every one", () => {
    expect(offered(holding(["award.background"]))).toEqual(["cleric"]);
    expect(offered(holding(undefined))).toEqual(ids);
    expect(offered(holding(["award.species"]))).toEqual(ids);
    // A background that cannot be read limits nothing.
    expect(offered(holding(["award.background"]), new Map())).toEqual(ids);
  });

  test("a held answer outside them stays offered", () => {
    expect(offered(holding(["award.background"], "druid"))).toEqual(["cleric", "druid"]);
  });
});

describe("a feat that follows a held Magic Initiate", () => {
  const spells = (key: string, name: string, patch = {}) => ({ kind: "spell" as const, key, label: "Choose spells", count: 1, filter: { levels: [1], classes: [name] }, ...patch });
  const ability = (key: string) => ({ kind: "ability" as const, key, label: "Spellcasting ability", count: 1, context: "spellcasting" as const,
    values: ["int", "wis", "cha"].map(value => ({ value, label: value })) });
  const initiate = (id: number, name: string) => option(id, "feat", `Magic Initiate – ${name}`, { choices: [ability("spellcasting-ability"), spells("spell", name)] });
  const [druid, wizard, alert] = [initiate(1710, "Druid"), initiate(1711, "Wizard"), option(1712, "feat", "Alert")];
  const lists = ["Cleric", "Druid", "Wizard"];
  const connoisseur = option(1713, "feat", "Magic Connoisseur", {
    metadata: { groups: [{ id: "spell-package", label: "Spell package", alternatives: lists.map(name => ({ id: name, label: name })) }] },
    choices: [ability("initiate-ability"), ...lists.map(name => spells(`spells-${name}`, name, { branch: { groupId: "spell-package", alternativeId: name } }))],
    references: [druid, wizard].map(target => ({ relation: "mention" as const, option: target })),
  });
  const holding = (...held: [PcCatalogOptionDetail, string | undefined][]) => withClass(classOf(), { features: held.map(([feat, picked], index): PcFeature => ({
    id: `feat-${index}` as PcFeatureId, name: feat.name, category: "feat", paragraphs: [], source: pcCatalogOrigin(feat),
    choices: picked ? [{ key: "spellcasting-ability", selections: [{ key: picked, label: picked }] }] : [],
  })) });
  const offered = (build: PcBuild, list?: string, options = new Map([druid, wizard, alert].map(entry => [entry.id, entry]))) =>
    ["branch.spell-package", "initiate-ability"].map(key => {
      const selections = list ? [{ key: "branch.spell-package", selections: [{ key: list, label: list }] }] : [];
      const question = pcAcquireChoices(connoisseur, { build, options, characterLevel: 4, selections }).find(choice => choice.key === key);
      return question && "values" in question ? question.values.map(value => value.value) : undefined;
    });

  test("offers the lists and abilities of those held, and every one while none is known", () => {
    expect(offered(holding([druid, "wis"], [alert, undefined]))).toEqual([["Druid"], ["wis"]]);
    const both = holding([druid, "wis"], [wizard, "int"]);
    expect(offered(both)).toEqual([["Druid", "Wizard"], ["int", "wis"]]);
    expect(offered(both, "Wizard")).toEqual([["Druid", "Wizard"], ["int"]]);
    // An initiate whose own ability is still open leaves this one open.
    expect(offered(holding([druid, undefined]), "Druid")).toEqual([["Druid"], ["int", "wis", "cha"]]);
    const open = [lists, ["int", "wis", "cha"]];
    expect(offered(holding([alert, undefined]))).toEqual(open);
    expect(offered(both, undefined, new Map())).toEqual(open);
  });
});

describe("a skill pick that upgrades, and Expertise a fixed grant already gave", () => {
  const skills = ["arcana", "history"].map(value => ({ value, label: value }));
  const keen = option(300, "feat", "Keen Mind", { choices: [{ kind: "skill", key: "skill-1", label: "Skill", count: 1, upgrade: true, values: skills }] });
  const sage = option(301, "feat", "Sage", { metadata: { proficiencies: [{ kind: "skill", value: "history", label: "History", rank: "expertise" }] } });
  const studied = option(302, "feat", "Studied", { choices: [{ kind: "expertise", key: "raise", label: "Expertise", count: 1, values: skills }] });
  const pick = (rank?: "expertise"): PcFeatureChoice[] => [{ key: "skill-1", ...(rank ? { rank } : {}), selections: [{ key: "arcana", label: "arcana" }] }];
  const taken = (build: PcBuild) => acquire(keen, build, { selections: pick(), featureId: "keen" as PcFeatureId }).build.skills.arcana?.rank;
  const trained = (patch: PcBuild["skills"]) => withClass(classOf(), { skills: patch });

  test("an untrained pick becomes proficient, a proficient one gets Expertise instead", () => {
    expect(taken(trained({}))).toBe("proficient");
    expect(taken(trained({ arcana: { rank: "proficient" } }))).toBe("expertise");
  });

  test("a stored answer claims what it was taken as, however the skill stands now", () => {
    const claims = (rank?: "expertise") => {
      const build = withClass(classOf(), {
        skills: { arcana: { rank: "expertise" } },
        features: [{ id: "keen" as PcFeatureId, name: "Keen Mind", category: "feat", paragraphs: [], source: { name: "Keen Mind", catalogId: 300 }, choices: pick(rank) }],
      });
      return [...pcTrainingClaims(build, new Map([[300, keen]])).identities];
    };
    expect(claims("expertise")).toEqual(["expertise.skill:arcana"]);
    expect(claims()).toEqual(["skill:arcana"]);
  });

  test("an Expertise choice leaves out a skill a held option's grant already doubled, and keeps one doubled by hand", () => {
    const build = withClass(classOf(), {
      skills: { history: { rank: "expertise" }, arcana: { rank: "expertise" } },
      features: [{ id: "sage" as PcFeatureId, name: "Sage", category: "feat", paragraphs: [], source: { name: "Sage", catalogId: 301 }, choices: [] }],
    });
    const options = new Map([[301, sage]]);
    expect([...pcDoubledSkills(build, options)]).toEqual(["history"]);
    const offered = (key: string) => resolveAcquirePlan(studied, { build, entity, characterLevel: 3, doubled: pcDoubledSkills(build, options),
      selections: [{ key: "raise", selections: [{ key, label: key }] }] }).lines.some(line => line.apply?.kind === "skill" && line.apply.rank === "expertise" && line.apply.skill === key);
    expect([offered("history"), offered("arcana")]).toEqual([false, true]);
  });
});
