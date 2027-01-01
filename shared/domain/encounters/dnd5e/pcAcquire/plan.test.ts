import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, type PcAcquireContext } from "./origins.js";
import { pcUnownedLines } from "./marks.js";
import { pcFeatureChoiceAnswered } from "./casting.js";
import { pcAcquireChoices, pcExpertiseOffers, pcExpertiseSkills } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { detachRemovedClasses, refreshPcOrigin } from "./refresh.js";
import { pcOtherGrants } from "./background.js";
import { applyAcquireLines } from "./apply.js";
import { pcSaveOf, pcTypedFallback } from "../pcTraining.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, validatePcBuild } from "../pcSheet.js";
import { entity, option, gains, rules, runeguard, ID, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

describe("a class's acquire plan", () => {
  test("each line says the level it arrives at: a level-3 feature is marked 3, a saving throw has no level", () => {
    const lines = fresh(runeguard, withClass(), { classId: ID });
    const levelOf = (key: string) => lines.find(line => line.key === key)?.level;
    expect(levelOf("10:feature:11")).toBe(1);
    expect(levelOf("10:feature:12")).toBe(3);
    expect(lines.find(line => line.key === "10:save:con")).not.toHaveProperty("level");
    expect(lines.find(line => line.key === "10:hitDie:class")).not.toHaveProperty("level");
  });

  test("a pick made in a level-4 choice arrives at level 4, like the choice it answers", () => {
    const levelled = option(10, "class", "Runeguard", { choices: [
      { key: "asi-4", label: "Ability increase", kind: "ability", count: 1, amount: 2, level: 4, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
      { key: "skill-4", label: "Choose a skill", kind: "skill", count: 2, level: 4, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
    ] });
    const selections = [
      { key: "asi-4", selections: [{ key: "str", label: "Strength" }] },
      { key: "skill-4", selections: [{ key: "arcana", label: "Arcana" }] },
    ];
    const lines = fresh(levelled, withClass(classOf({ level: 4 })), { classId: ID, characterLevel: 4, selections });
    const levels = Object.fromEntries(lines.map(line => [line.key, line.level]));
    expect(levels).toMatchObject({ "10:abilityIncrease:choice.asi-4.str": 4, "10:skill:choice.skill-4.arcana": 4, "10:skill:choice.skill-4": 4 });
  });

  test("a caster at level 3 gets its die, rules, saves, class spells, scaled uses and features; level 4 adds only what is new", () => {
    const lines = fresh(runeguard, withClass(), { classId: ID });
    expect(lines.map(line => line.key)).toEqual([
      "10:hitDie:class", "10:classRules:class", "10:save:con", "10:save:wis", "10:training:armor.heavy",
      "10:feature:11", "10:feature:12", "10:spellSource:class", "10:skill:choice.starting-skill-1", "10:pool:runes",
    ]);

    const { build } = acquire(runeguard, withClass(), { classId: ID });
    expect(validatePcBuild(build)).toEqual([]);
    expect(build.classes[0]).toMatchObject({ hitDie: 12, rules: { spellcasting: rules.spellcasting } });
    expect(build.spellSources).toEqual([expect.objectContaining({ classId: ID })]);
    const sheet = calculatePcSheet(entity, build, initialPcPlayState());
    expect(sheet.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Rune Charges", capacity: 6 }), expect.objectContaining({ id: "slot:1", capacity: 3 }),
    ]));
    expect(sheet.spellPreparation[0].limit).toBe(4);
    expect(build.features.find(feature => feature.name === "Rune Charge")?.poolIds).toEqual([build.pools[0].id]);

    const repeated = acquire(runeguard, build, { classId: ID });
    expect(repeated.build).toEqual(build);

    const levelled = { ...build, classes: [{ ...build.classes[0], level: 4 }] };
    expect(fresh(runeguard, levelled, { classId: ID }).filter(line => line.unticked === undefined).map(line => line.key)).toEqual(["10:feature:13"]);
  });

  test("a second class brings its multiclass proficiencies and no saving throws", () => {
    const first = classOf({ id: "first" as PcClassId, origin: { name: "Fighter" }, level: 1 });
    const keys = fresh(runeguard, { ...withClass(), classes: [first, classOf()], startingClassId: first.id }, { classId: ID }).map(line => line.key);
    expect(keys).toContain("10:training:armor.light");
    expect(keys.filter(key => /save|heavy|starting/.test(key))).toEqual([]);
  });

  test("an open choice is listed unticked with nothing to apply, and an answer turns it into lines", () => {
    const open = fresh(runeguard, withClass(), { classId: ID }).find(line => line.kind === "skill");
    expect(open).toMatchObject({ unticked: "choice" });
    expect(open).not.toHaveProperty("apply");

    const selections = [{ key: "starting-skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "insight", label: "Insight" }] }];
    expect(fresh(runeguard, withClass(), { classId: ID, selections }).filter(line => line.kind === "skill").map(line => line.label)).toEqual(["Arcana", "Insight"]);
    expect(acquire(runeguard, withClass(), { classId: ID, selections }).build.skills).toMatchObject({ arcana: { rank: "proficient" }, insight: { rank: "proficient" } });
  });

  test("a class spell list made before class links existed is linked, not doubled", () => {
    const old = { id: "old" as PcSpellSourceId, origin: { name: "Runeguard" }, ability: "wis" as const, spells: [] };
    expect(acquire(runeguard, withClass(classOf(), { spellSources: [old] }), { classId: ID }).build.spellSources).toEqual([{ ...old, classId: ID }]);
  });

  test("spells already in a class list made before class links existed are not added again", () => {
    const life = option(21, "subclass", "Life Domain", { metadata: {
      spellSuggestions: ["Bless", "Cure Wounds", "Aid"].map(name => ({ name, source: "XPHB", mode: "prepared" })),
    } });
    const old: PcSpellSource = { id: "old" as PcSpellSourceId, origin: { name: "Cleric" }, ability: "wis", spells: ["Bless", "Cure Wounds"]
      .map(name => ({ id: name as PcSpellId, name, level: 1, availability: "preparable" })) };
    const build = withClass(classOf({ origin: { name: "Cleric" }, rulesClass: "cleric", level: 5, subclass: { name: "Life Domain", catalogId: 21, choices: [] } }), { spellSources: [old] });
    expect(fresh(life, build, { classId: ID }).map(line => line.label)).toEqual(["Aid"]);

    const acquired = acquire(life, build, { classId: ID }).build;
    expect(acquired.spellSources).toEqual([{ ...old, classId: ID, spells: [...old.spells, expect.objectContaining({ name: "Aid" })] }]);
    expect(acquire(life, acquired, { classId: ID }).build).toEqual(acquired);
  });

  test("a subclass's casting reaches a class that does not cast, and never replaces the spell slots of an explicit Wizard override", () => {
    const stonebound = option(20, "subclass", "Stonebound", { metadata: { spellcasting: { ability: "int", progression: "third", preparation: "known" } } });
    const subclass = { name: "Stonebound", catalogId: 20, choices: [] };
    const slots = (rulesClass: "fighter" | "wizard") => {
      const build = withClass(classOf({ origin: { name: "Guard" }, rulesClass, subclass }));
      return calculatePcSheet(entity, acquire(stonebound, build, { classId: ID }).build, initialPcPlayState()).pools
        .filter(pool => pool.kind === "slot").map(pool => pool.capacity);
    };
    expect(slots("fighter")).toEqual([2]);
    expect(slots("wizard")).toEqual([4, 2]);
  });
});

describe("a feature one option gives at several class levels, such as Ability Score Improvement", () => {
  const improvement = option(20, "classFeature", "Ability Score Improvement");
  const fighter = option(21, "class", "Fighter", { references: [4, 6, 8].map(level => gains(level, improvement)) });
  const FIGHTER = "fighter" as PcClassId;
  const atLevel = (level: number, build = withClass()): PcBuild =>
    ({ ...build, levels: classRecords({ id: FIGHTER, level }), classes: [classOf({ id: FIGHTER, origin: { name: "Fighter", catalogId: 21, choices: [] }, level })] });
  const levelUp = (build: PcBuild) => {
    const input = { build, entity, classId: FIGHTER, characterLevel: build.classes[0].level };
    const lines = resolveAcquirePlan(fighter, input).lines.filter(line => line.kind === "feature");
    let next = build.features.length;
    const applied = applyAcquireLines(fighter, input, lines, { options: new Map([[improvement.id, improvement]]), spells: new Map(), newId: prefix => `${prefix}-${next += 1}` });
    return { added: lines.filter(line => !line.alreadyPresent).map(line => line.key), build: applied.build };
  };

  test("a single class gains it once at each of its levels, and a level-up adds only the copy of the new level", () => {
    const first = levelUp(atLevel(4));
    expect(first.added).toEqual(["21:feature:20"]);
    expect(first.build.features.map(feature => [feature.source.catalogId, feature.level])).toEqual([[20, 4]]);
    const later = levelUp(atLevel(8, first.build));
    expect(later.added).toEqual(["21:feature:20.2", "21:feature:20.3"]);
    expect(later.build.features.map(feature => feature.level)).toEqual([4, 6, 8]);
    expect(validatePcBuild(later.build)).toEqual([]);
    expect(levelUp(atLevel(12, later.build)).added).toEqual([]);
  });

  describe("held by several classes", () => {
    const wizard = option(22, "class", "Wizard", { references: [4, 8].map(level => gains(level, improvement)) });
    const WIZARD = "wizard" as PcClassId;
    const multiclass = (fighterLevel: number, wizardLevel: number, features: PcFeature[] = []): PcBuild => ({
      ...initialPcBuild(entity), features, levels: classRecords({ id: FIGHTER, level: fighterLevel }, { id: WIZARD, level: wizardLevel }),
      classes: [
        classOf({ id: FIGHTER, origin: { name: "Fighter", catalogId: 21, choices: [] }, level: fighterLevel }),
        classOf({ id: WIZARD, origin: { name: "Wizard", catalogId: 22, choices: [] }, level: wizardLevel }),
      ],
    });
    const plan = (detail: PcCatalogOptionDetail, classId: PcClassId, build: PcBuild) => {
      const input = { build, entity, classId, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0) };
      const lines = resolveAcquirePlan(detail, input).lines.filter(line => line.kind === "feature");
      let next = build.features.length;
      const applied = applyAcquireLines(detail, input, lines, { options: new Map([[improvement.id, improvement]]), spells: new Map(), newId: prefix => `${prefix}-${next += 1}` });
      return { added: lines.filter(line => !line.alreadyPresent).map(line => line.key), build: applied.build };
    };
    const held = (build: PcBuild) => build.features.map(feature => [feature.source.catalogId, feature.level, feature.classId]);
    const unlinked = (id: string, level: number): PcFeature => ({
      id: id as PcFeatureId, name: improvement.name, source: { name: improvement.name, catalogId: improvement.id }, category: "class", level, choices: [], paragraphs: [],
    });

    test("a Fighter 4 / Wizard 4 is offered each class's own copy, and neither class is offered one it holds", () => {
      const fighterFirst = plan(fighter, FIGHTER, multiclass(4, 4));
      expect(fighterFirst.added).toEqual(["21:feature:20"]);
      const both = plan(wizard, WIZARD, fighterFirst.build);
      expect(both.added).toEqual(["22:feature:20"]);
      expect(held(both.build)).toEqual([[20, 4, FIGHTER], [20, 4, WIZARD]]);
      expect(plan(fighter, FIGHTER, both.build).added).toEqual([]);
      expect(plan(wizard, WIZARD, both.build).added).toEqual([]);
      expect(validatePcBuild(both.build)).toEqual([]);

      const later = plan(wizard, WIZARD, { ...both.build, classes: both.build.classes.map(entry => entry.id === WIZARD ? { ...entry, level: 8 } : entry) });
      expect(later.added).toEqual(["22:feature:20.2"]);
      expect(held(later.build).at(-1)).toEqual([20, 8, WIZARD]);
    });

    test("a subclass plan links its features to its class", () => {
      const champion = option(23, "subclass", "Champion", { references: [gains(4, improvement)] });
      const build = multiclass(4, 4);
      const withSubclass = { ...build, classes: build.classes.map(entry => entry.id === FIGHTER ? { ...entry, subclass: { name: "Champion", catalogId: 23, choices: [] } } : entry) };
      expect(held(plan(champion, FIGHTER, withSubclass).build)).toEqual([[20, 4, FIGHTER]]);
    });

    test("an unlinked copy from a build saved before class links counts for every class, so it is never offered twice", () => {
      const legacy = multiclass(4, 4, [unlinked("feature-old", 4)]);
      expect(plan(fighter, FIGHTER, legacy).added).toEqual([]);
      expect(plan(wizard, WIZARD, legacy).added).toEqual([]);
      const fighterSix = { ...legacy, classes: legacy.classes.map(entry => entry.id === FIGHTER ? { ...entry, level: 6 } : entry) };
      expect(plan(fighter, FIGHTER, fighterSix).added).toEqual(["21:feature:20.2"]);
      expect(calculatePcSheet(entity, legacy, initialPcPlayState())).toEqual(calculatePcSheet(entity, {
        ...legacy, features: legacy.features.map(feature => ({ ...feature, classId: WIZARD })),
      }, initialPcPlayState()));
    });

    test("removing a class leaves its copies without the link, and the remaining class keeps its own", () => {
      const both = plan(wizard, WIZARD, plan(fighter, FIGHTER, multiclass(4, 4)).build).build;
      const after = detachRemovedClasses(both, { ...both, levels: classRecords(both.classes[0]), classes: both.classes.filter(entry => entry.id !== WIZARD) }, entity);
      expect(held(after)).toEqual([[20, 4, FIGHTER], [20, 4, undefined]]);
      expect(after.features[1]).not.toHaveProperty("classId");
      expect(validatePcBuild(after)).toEqual([]);
    });

    test("refreshing a copy keeps its class link", () => {
      const both = plan(wizard, WIZARD, plan(fighter, FIGHTER, multiclass(4, 4)).build).build;
      const wizardCopy = both.features[1];
      const refreshed = refreshPcOrigin(both, `feature:${wizardCopy.id}`, { ...improvement, revision: 2, sections: [{ text: "New rules." }] })!;
      expect(refreshed.features[1]).toMatchObject({ classId: WIZARD, paragraphs: ["New rules."], source: { catalogRevision: 2 } });
    });

    test("a class link must name one of the character's classes", () => {
      const build = multiclass(4, 4, [{ ...unlinked("feature-old", 4), classId: "rogue" as PcClassId }]);
      expect(validatePcBuild(build)).toEqual([{ field: "features.classId", message: "Unknown class." }]);
      expect(validatePcBuild({ ...build, features: [{ ...build.features[0], classId: WIZARD }] })).toEqual([]);
    });
  });
});

// 02 (design §2): each typed value goes to its own destination, only real eligible answers count, and the option keeps
// what the character already had (`prior.`) and which named grant it gave itself (`grant.`).
describe("training by destination (02)", () => {
  const typed = (category: "skill" | "tool" | "language" | "save", key: string, label: string, patch: Partial<PcCatalogValue> = {}): PcCatalogValue =>
    ({ value: `${category}:${key}`, label, category: category === "save" ? "save" : category, ...patch });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  const arcana = typed("skill", "arcana", "Arcana");
  const lute = typed("tool", "lute", "Lute");
  const elvish = typed("language", "elvish", "Elvish");
  const smith = typed("tool", "smith-s-tools", "Smith's Tools");
  const skilled = option(60, "background", "Wanderer", { choices: [
    { key: "skill-tool-language-1", label: "Choose 3 skill, tool or language proficiencies", kind: "proficiency", count: 3, values: [arcana, lute, elvish, smith] },
  ] });
  const held = (detail: PcCatalogOptionDetail, patch: Partial<PcBuild> = {}, applied?: string[]) =>
    withClass(classOf(), { background: { ...pcBuildOrigin(detail), ...(applied ? { applied } : {}) }, ...patch });

  test("three picks of one mixed choice each go to their own destination", () => {
    const { build } = acquire(skilled, held(skilled), { selections: [pick("skill-tool-language-1", arcana, lute, elvish)] });
    expect(build.skills.arcana).toEqual({ rank: "proficient" });
    expect(build.training.tools).toEqual(["Lute"]);
    expect(build.training.languages).toEqual(["Elvish"]);
    // Another origin's mixed choice offers its skills and its tools to a background's custom parts, each by destination.
    const species = { ...skilled, kind: "species" as const };
    const others = pcOtherGrants(withClass(classOf(), { species: pcBuildOrigin(species) }), new Map([[species.id, species]]));
    expect(others.choices).toEqual([{ skills: ["arcana"], tools: ["Lute", "Smith's Tools"], count: 3 }]);
  });

  test("a fabricated key, a value already held under its untrained rule, and a repeat are not answers", () => {
    const untrained = option(61, "background", "Wanderer", { choices: [{ ...skilled.choices[0], values: [{ ...arcana, eligibility: "untrained" }, lute] } as PcCatalogChoice] });
    const build = held(untrained, { skills: { arcana: { rank: "proficient" } } });
    const { lines } = resolveAcquirePlan(untrained, { build, entity, characterLevel: 3, selections: [{ key: "skill-tool-language-1", selections: [
      { key: "tool:made-up", label: "Made-up Kit" }, { key: arcana.value, label: "Arcana" }, { key: lute.value, label: "Lute" }, { key: lute.value, label: "Lute" },
    ] }] });
    expect(lines.filter(line => line.apply && line.key.includes(":choice.")).map(line => line.label)).toEqual(["Lute"]);
  });

  test("an older untyped saving-throw choice gives a save, never a tool (07-F002)", () => {
    const resilient = option(62, "background", "Steadfast", { choices: [
      { key: "save-1", label: "Choose a saving throw proficiency", kind: "proficiency", count: 1, values: [{ value: "wis", label: "Wisdom" }, { value: "con", label: "Constitution" }] },
    ] });
    const { build } = acquire(resilient, held(resilient), { selections: [{ key: "save-1", selections: [{ key: "wis", label: "Wisdom" }] }] });
    expect(build.saves.wis?.rank).toBe("proficient");
    expect(build.training.tools).toEqual([]);
  });

  test("fixed Expertise grants the proficiency first, then the rank, and raises one already held", () => {
    const terror = option(63, "background", "Dread", { metadata: { proficiencies: [{ kind: "skill", value: "intimidation", label: "Intimidation", rank: "expertise" }] } });
    expect(acquire(terror, held(terror)).build.skills.intimidation).toEqual({ rank: "expertise" });
    expect(acquire(terror, held(terror, { skills: { intimidation: { rank: "proficient" } } })).build.skills.intimidation).toEqual({ rank: "expertise" });
  });

  test("tool Expertise goes to a tool the character is proficient in, and to no other", () => {
    const thieves = typed("tool", "thieves-tools", "Thieves' Tools");
    const expert = option(64, "background", "Burglar", { choices: [
      { key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves, typed("skill", "stealth", "Stealth")] },
    ] });
    const selections = [{ key: "expertise-1", rank: "expertise" as const, selections: [{ key: thieves.value, label: thieves.label }] }];
    const trained = held(expert, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    expect(acquire(expert, trained, { selections }).build.toolExpertise).toEqual(["Thieves' Tools"]);
    expect(acquire(expert, held(expert), { selections }).build).not.toHaveProperty("toolExpertise");
    expect(fresh(expert, held(expert), { selections }).filter(line => line.apply)).toEqual([]);
  });

  test("a replay counts an answer's own expert tool, and not one another owner's answer raised", () => {
    const thieves = typed("tool", "thieves-tools", "Thieves' Tools");
    const answer = { key: "expertise-1", rank: "expertise" as const, selections: [{ key: thieves.value, label: thieves.label }] };
    const burglar = option(64, "background", "Burglar", { choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves] }] });
    const expert = { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] }, toolExpertise: ["Thieves' Tools"] };
    const short = (build: PcBuild) => resolveAcquirePlan(burglar, { build, entity, characterLevel: 3, selections: [answer] }).lines
      .filter(line => line.key.endsWith(":choice.expertise-1"));
    const own = held(burglar, expert);
    own.background!.choices = [answer];
    expect(short(own)).toEqual([]);
    expect(short({ ...own, species: { name: "Other", choices: [answer] } })).toHaveLength(1);
    expect(short(held(burglar, expert))).toHaveLength(1);
  });

  // The curated 02-R10 shapes as the converter writes them.
  test("Royal Envoy gives Persuasion at Expertise; held already, one other skill instead, and Persuasion still at Expertise", () => {
    const insight = typed("skill", "insight", "Insight", { eligibility: "untrained" });
    const envoy = option(67, "background", "Envoy", {
      metadata: { proficiencies: [{ kind: "skill", value: "persuasion", label: "Persuasion", grantId: "royal-envoy" }, { kind: "skill", value: "persuasion", label: "Persuasion", rank: "expertise" }] },
      choices: [{ key: "skill-instead", label: "Instead", kind: "proficiency", count: 1, substituteFor: "royal-envoy", values: [insight] }],
    });
    expect(acquire(envoy, held(envoy)).build.skills).toEqual({ persuasion: { rank: "expertise" } });
    const { build } = acquire(envoy, held(envoy, { skills: { persuasion: { rank: "proficient" } } }), { taking: true, selections: [pick("skill-instead", insight)] });
    expect(build.skills).toEqual({ persuasion: { rank: "expertise" }, insight: { rank: "proficient" } });
  });

  test("a ranked skill pick (Blessings of Knowledge) gives the proficiency and then Expertise, held or not", () => {
    const [arcanaExpert, history] = [typed("skill", "arcana", "Arcana", { rank: "expertise" }), typed("skill", "history", "History", { rank: "expertise" })];
    const knowing = option(68, "background", "Knowing", { choices: [{ key: "skill-1", label: "Skills", kind: "skill", count: 2, values: [arcanaExpert, history] }] });
    const { build } = acquire(knowing, held(knowing, { skills: { history: { rank: "proficient" } } }), { selections: [pick("skill-1", arcanaExpert, history)] });
    expect(build.skills).toEqual({ arcana: { rank: "expertise" }, history: { rank: "expertise" } });
  });

  test("PHB Rogue's typed Expertise raises a proficient skill and thieves' tools, and offers only what the character holds", () => {
    const [stealth, thieves] = [typed("skill", "stealth", "Stealth"), typed("tool", "thieves-tools", "Thieves' Tools")];
    const rogue = option(69, "background", "Sneak", { choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 2, values: [stealth, typed("skill", "arcana", "Arcana"), thieves] }] });
    const trained = held(rogue, { skills: { stealth: { rank: "proficient" } }, training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    const { build } = acquire(rogue, trained, { selections: [{ key: "expertise-1", rank: "expertise", selections: [{ key: stealth.value, label: "Stealth" }, { key: thieves.value, label: "Thieves' Tools" }] }] });
    expect([build.skills.stealth, build.toolExpertise]).toEqual([{ rank: "expertise" }, ["Thieves' Tools"]]);
    const offered = (from: PcBuild, given?: string[]) => rogue.choices[0].kind === "expertise"
      ? rogue.choices[0].values.filter(value => pcExpertiseOffers(value, pcExpertiseSkills(from), from, given)).map(value => value.value) : [];
    expect(offered(trained)).toEqual(["skill:stealth", "tool:thieves-tools"]);
    expect(offered(held(rogue))).toEqual([]);
    expect(offered(held(rogue), ["Thieves' Tools"])).toEqual(["tool:thieves-tools"]);
  });

  test("thieves' tools already at Expertise are not offered again, unless the answer being edited raised them (09-R5)", () => {
    const thieves = typed("tool", "thieves-tools", "Thieves' Tools");
    const rogue = option(71, "background", "Sneak 2", { choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves] }] });
    const expert = held(rogue, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] }, toolExpertise: ["Thieves' Tools"] });
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(expert), expert)).toBe(false);
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(expert), expert, [], [thieves.value])).toBe(true);
    const trained = held(rogue, { training: { armor: [], weapons: [], tools: ["Thieves' Tools"], languages: [] } });
    expect(pcExpertiseOffers(thieves, pcExpertiseSkills(trained), trained)).toBe(true);
  });

  test("a typed answer counts real, distinct values before its quota, as the plan and the status do (09-R1)", () => {
    const horns = option(72, "background", "Horns", { choices: [{ key: "tools", label: "Tools", kind: "manual", text: "Two tools.", training: { kind: "tool", count: 2 } }] });
    const lines = (...labels: string[]) => resolveAcquirePlan(horns, {
      build: held(horns), entity, characterLevel: 1, selections: [{ key: "tools", selections: labels.map(label => ({ key: label.toLowerCase(), label })) }],
    }).lines.filter(line => line.kind === "training").map(line => line.label);
    expect(lines("Horn", "horn", "Viol")).toEqual(["Horn", "Viol"]);
    expect(lines("Horn", "Viol", "Lute")).toEqual(["Horn", "Viol"]);
    // The stored marks are read the same way.
    expect(resolveAcquirePlan(horns, { build: held(horns, {}, ["choice.tools.Horn", "choice.tools.horn", "choice.tools.Viol"]), entity, characterLevel: 1 })
      .lines.filter(line => line.kind === "training").map(line => line.label)).toEqual(["Horn", "Viol"]);
  });

  test("a held feature's typed answer closes its question only at its count of real values (09-R6)", () => {
    const kit = option(73, "feat", "Kit", { choices: [{ key: "tools", label: "Tools", kind: "manual", text: "Two tools.", training: { kind: "tool", count: 2 } }, { key: "note", label: "Note", kind: "manual", text: "A note." }] });
    const [tools, note] = kit.choices;
    const featureWith = (choices: PcFeatureChoice[]): PcFeature => ({ id: "feature-kit" as PcFeatureId, name: "Kit", source: { name: "Kit", catalogId: kit.id }, category: "feat", choices, paragraphs: [] });
    const answered = (choices: PcFeatureChoice[], choice: PcCatalogChoice) => {
      const feature = featureWith(choices);
      return pcFeatureChoiceAnswered({ ...held(kit), features: [feature] }, kit, feature, choice);
    };
    expect(answered([], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }] }], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "horn", label: "horn" }] }], tools)).toBe(false);
    expect(answered([{ key: "tools", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }], tools)).toBe(true);
    expect(answered([{ key: "tools", selections: [{ key: "manual", label: "Done" }] }], tools)).toBe(false);
    // A plain note is answered by any text.
    expect(answered([{ key: "note", selections: [{ key: "manual", label: "x" }] }], note)).toBe(true);
  });

  test("a typed fallback writes a checked value from the answer or from its stored mark, and nothing for an unknown skill", () => {
    const other = option(65, "background", "Far Traveller", { choices: [
      { key: "language-other", label: "Other language", kind: "manual", text: "One other language.", training: { kind: "language", count: 1 } },
      { key: "skill-other", label: "A skill", kind: "manual", text: "One skill.", training: { kind: "skill", count: 1 } },
    ] });
    const typedLanguage = { key: "language-other", selections: [{ key: "draconic", label: "  Draconic " }] };
    expect(acquire(other, held(other), { selections: [typedLanguage] }).build.training.languages).toEqual(["Draconic"]);
    expect(acquire(other, held(other, {}, ["choice.language-other.Sylvan"])).build.training.languages).toEqual(["Sylvan"]);
    const skill = { key: "skill-other", selections: [{ key: "x", label: "Juggling" }] };
    expect(acquire(other, held(other), { selections: [skill] }).build.skills).toEqual({});
    expect(acquire(other, held(other), { selections: [{ ...skill, selections: [{ key: "x", label: "perception" }] }] }).build.skills.perception).toEqual({ rank: "proficient" });
  });

  describe("a substitute for a named fixed grant", () => {
    const flute = typed("tool", "flute", "Flute");
    const bard = option(66, "background", "Minstrel", {
      metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", grantId: "lute" }] },
      choices: [{ key: "lute-substitute", label: "Another instrument", kind: "proficiency", count: 1, substituteFor: "lute", values: [lute, flute] }],
    });
    const withLute = (applied?: string[]) => held(bard, { training: { armor: [], weapons: [], tools: ["Lute"], languages: [] } }, applied);

    test("is asked only when the character held the primary before; the option's own grant leaves it closed", () => {
      const first = acquire(bard, held(bard));
      expect(first.build.training.tools).toEqual(["Lute"]);
      expect(first.build.background?.applied).toEqual(["grant.lute=tool:lute"]);
      const again = fresh(bard, first.build, { selections: [pick("lute-substitute", flute)] });
      expect(again.some(line => line.label === "Flute")).toBe(false);
      expect(fresh(bard, withLute(), { taking: true, selections: [pick("lute-substitute", flute)] }).map(line => line.label)).toContain("Flute");
      // Of an owner already held, only a mark saying the value came from elsewhere asks: its own never does, and no mark is no evidence.
      for (const [applied, asked] of [[undefined, false], [["own.training:tool.lute"], false], [["prior.training:tool.lute"], true], [["share.lute=tool:lute"], true]] as const) {
        const lines = fresh(bard, withLute(applied && [...applied]), { selections: [pick("lute-substitute", flute)] });
        expect([applied, lines.some(line => line.label === "Flute")]).toEqual([applied, asked]);
      }
    });

    test("replays the saved pick whose own training it reads, and judges any other answer", () => {
      const build = held(bard, { training: { armor: [], weapons: [], tools: ["Lute", "Flute"], languages: [] } });
      const saved = [pick("lute-substitute", flute)];
      const lines = (context: Partial<PcAcquireContext>) => resolveAcquirePlan(bard, { build, entity, characterLevel: 3, selections: saved, taking: true, ...context })
        .lines.filter(line => line.key.includes(":choice."));
      expect(lines({ saved }).map(line => [line.label, line.alreadyPresent])).toEqual([["Flute", true]]);
      // Without the saved answer the flute is already trained, so the slot is open.
      expect(lines({}).map(line => line.apply)).toEqual([undefined]);
      expect(lines({ saved: [pick("lute-substitute", lute)] }).map(line => line.apply)).toEqual([undefined]);
    });

    test("a half answer to two picks stays open, and one saved slot never fills another's", () => {
      const [viol, horn] = [typed("tool", "viol", "Viol"), typed("tool", "horn", "Horn")];
      const pair = option(70, "background", "Troupe", {
        metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", grantId: "lute" }, { kind: "tool", value: "drum", label: "Drum", grantId: "drum" }] },
        choices: [
          { key: "lute-substitute", label: "For the lute", kind: "proficiency", count: 2, substituteFor: "lute", values: [flute, viol, horn] },
          { key: "drum-substitute", label: "For the drum", kind: "proficiency", count: 1, substituteFor: "drum", values: [flute, viol, horn] },
        ],
      });
      const build = held(pair, { training: { armor: [], weapons: [], tools: ["Lute", "Drum", "Flute", "Viol"], languages: [] } });
      const open = (answers: PcFeatureChoice[]) => resolveAcquirePlan(pair, { build, entity, characterLevel: 3, selections: answers, saved: answers })
        .lines.filter(line => line.key.includes(":choice.") && !line.apply).map(line => line.key.split("choice.")[1]);
      expect(open([pick("lute-substitute", flute)])).toContain("lute-substitute");
      expect(open([pick("lute-substitute", flute, viol), pick("drum-substitute", horn)])).toEqual([]);
      expect(open([pick("lute-substitute", flute, viol), pick("drum-substitute", flute)])).toEqual(["drum-substitute"]);
    });

    test("never offers the primary itself, by identity, whether its value is typed or not", () => {
      const chosen = (detail: PcCatalogOptionDetail) => resolveAcquirePlan(detail, { build: withLute(), entity, characterLevel: 3, selections: [pick("lute-substitute", lute)] })
        .lines.filter(line => line.apply && line.key.includes(":choice."));
      expect(chosen(bard)).toEqual([]);
      expect(chosen({ ...bard, metadata: { proficiencies: [{ kind: "tool", value: "LUTE", label: "Lute", grantId: "lute" }] } })).toEqual([]);
    });

    test("never offers the primary under another label: identity is the stable key (02-R11)", () => {
      const smithing = option(68, "background", "Smith", {
        metadata: { proficiencies: [{ kind: "tool", value: "smith's tools", label: "Smith's Tools", grantId: "smith" }] },
        choices: [{ key: "smith-substitute", label: "Another tool", kind: "proficiency", count: 1, substituteFor: "smith", values: [
          { ...smith, label: "Smithing Kit", eligibility: "untrained" }, { ...lute, eligibility: "untrained" },
        ] }],
      });
      const build = held(smithing, { training: { armor: [], weapons: [], tools: ["Smith's Tools"], languages: [] } });
      const lines = (value: PcCatalogValue) => resolveAcquirePlan(smithing, { build, entity, characterLevel: 3, taking: true, selections: [pick("smith-substitute", value)] })
        .lines.filter(line => line.apply && line.key.includes(":choice."));
      expect(lines({ ...smith, label: "Smithing Kit" })).toEqual([]);
      expect(lines(lute).map(line => line.label)).toEqual(["Lute"]);
    });
  });

  test("a typed skill choice follows the same eligibility and rank rule as a proficiency choice (02-R7)", () => {
    const sharpen = option(69, "background", "Scholar", { choices: [
      { key: "skill-1", label: "Sharpen a skill", kind: "skill", count: 1, values: [typed("skill", "arcana", "Arcana", { eligibility: "proficient", rank: "expertise" })] },
    ] });
    const selections = [pick("skill-1", arcana)];
    expect(acquire(sharpen, held(sharpen), { selections }).build.skills.arcana?.rank ?? "none").toBe("none");
    expect(fresh(sharpen, held(sharpen), { selections }).filter(line => line.apply && line.key.includes(":choice."))).toEqual([]);
    expect(acquire(sharpen, held(sharpen, { skills: { arcana: { rank: "proficient" } } }), { selections }).build.skills.arcana).toEqual({ rank: "expertise" });
    // A plain skill value of an older choice still gives the proficiency.
    const plain = option(70, "background", "Sage", { choices: [{ key: "skill-1", label: "Skill", kind: "skill", count: 1, values: [{ value: "arcana", label: "Arcana" }] }] });
    expect(acquire(plain, held(plain), { selections: [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] }] }).build.skills.arcana).toEqual({ rank: "proficient" });
  });

  test("a saving throw is named exactly: its code or its ability, never a word starting like one (02-R12)", () => {
    expect([pcSaveOf("wis"), pcSaveOf(" Wisdom "), pcSaveOf("wish"), pcSaveOf("wisdom saving throws")]).toEqual(["wis", "wis", undefined, undefined]);
    expect(pcTypedFallback("save", "wish", 64)).toBeUndefined();
    const brave = option(71, "background", "Brave", { choices: [{ key: "save-other", label: "Saving throw", kind: "manual", text: "Type it.", training: { kind: "save", count: 1 } }] });
    expect(acquire(brave, held(brave, {}, ["choice.save-other.wish"])).build.saves).toEqual({});
    expect(acquire(brave, held(brave, {}, ["choice.save-other.Wisdom"])).build.saves.wis?.rank).toBe("proficient");
  });

  test("a class's starting-only fallback is not asked of a multiclass character (02-R12)", () => {
    const firearms: PcCatalogChoice = { key: "starting-weapon-2-optional", label: "Optional firearms", kind: "manual", text: "Firearms.", training: { kind: "weapon", count: 1 }, context: "starting" };
    const tinker = option(72, "class", "Tinker", { choices: [firearms] });
    const second = "tinker" as PcClassId;
    const build = { ...withClass(), classes: [classOf(), { id: second, origin: pcBuildOrigin(tinker), level: 1, hitDie: 8 as const }] };
    expect(pcAcquireChoices(tinker, { build, classId: second, characterLevel: 4 })).toEqual([]);
    const starting = { ...initialPcBuild(entity), classes: [{ id: second, origin: pcBuildOrigin(tinker), level: 1, hitDie: 8 as const }], startingClassId: second };
    expect(pcAcquireChoices(tinker, { build: starting, classId: second, characterLevel: 1 })).toEqual([firearms]);
    const marked = { ...build, classes: build.classes.map(entry => entry.id === second ? { ...entry, origin: { ...entry.origin, applied: ["choice.starting-weapon-2-optional.Musket"] } } : entry) };
    expect(resolveAcquirePlan(tinker, { build: marked, entity, classId: second, characterLevel: 4 }).lines.filter(line => line.kind === "training")).toEqual([]);
  });

  test("a held value no other owner claims, and a declined line, are marked as not the owner's; an applied line loses its mark", () => {
    const elf = option(67, "background", "Keen", { metadata: { proficiencies: [
      { kind: "skill", value: "perception", label: "Perception" }, { kind: "save", value: "wis", label: "Wisdom" }, { kind: "tool", value: "lute", label: "Lute" },
    ] } });
    const build = held(elf, { skills: { perception: { rank: "proficient" } } });
    const input = { build, entity, characterLevel: 3 };
    const { lines } = resolveAcquirePlan(elf, input);
    const confirmed = lines.filter(line => line.apply && !line.alreadyPresent && line.label !== "Lute");
    const unowned = pcUnownedLines(lines, new Set(confirmed.map(line => line.key)), () => true, new Set());
    const applied = applyAcquireLines(elf, input, confirmed, { options: new Map(), spells: new Map(), newId: prefix => `${prefix}-1` }, unowned);
    expect(applied.build.background?.applied).toEqual(["prior.skill:perception", "prior.training:tool.lute"]);
    expect(applied.build.saves.wis?.rank).toBe("proficient");
    // Perception another owner claims is a second claim, not the character's own.
    expect(pcUnownedLines(lines, new Set(), line => line.label === "Perception", new Set(["skill:perception"]))).toEqual([]);
    // Ticking the declined Lute later applies it and drops its mark.
    const later = { ...input, build: applied.build };
    const lute = resolveAcquirePlan(elf, later).lines.filter(line => line.label === "Lute");
    expect(applyAcquireLines(elf, later, lute, { options: new Map(), spells: new Map(), newId: prefix => `${prefix}-2` }).build.background?.applied)
      .toEqual(["prior.skill:perception"]);
  });
});
