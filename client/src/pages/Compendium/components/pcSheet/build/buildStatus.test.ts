import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { initialPcPlayState, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { type AcquireCatalog, previewAcquire } from "../features/acquireDraft.js";
import { RUNE_IDS, runeguard as runeguardOption, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { withFinishedOrigin } from "../testSupport/fixtures.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { buildStatus, openDecisions } from "./buildStatus.js";

// Tamsin is a milestone Runeguard 3 with no level records. Her Origin has nothing left to choose (a background and a
// species from a book, Common and two languages), so these tests count only what her class and options leave open (D17).
const build = withFinishedOrigin(runeguardTamsin.build);
const runeguard = build.classes[0].id;
const play = (patch: Partial<PcPlayState> = {}): PcPlayState => ({ ...initialPcPlayState(), ...patch });
const atLevel = (level: number, patch: Partial<PcBuild> = {}): PcBuild =>
  ({ ...build, levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: runeguard, spells: [] })), classes: [{ ...build.classes[0], level }], ...patch });

describe("which level a character may take", () => {
  test("a milestone character without a grant has nothing available", () => {
    const status = buildStatus(build, play());
    expect(status).toMatchObject({ total: 3, available: false, open: 0, custom: 0 });
    expect(status.nextLevel).toBeUndefined();
    expect(status.stops.map(stop => stop.kind)).toEqual(["recorded", "recorded", "recorded"]);
  });

  test("a GM's grant above the total makes the next level available as a stop", () => {
    const status = buildStatus(build, play({ grantedLevel: 4 }));
    expect(status).toMatchObject({ available: true, nextLevel: 4 });
    expect(status.stops.at(-1)).toEqual({ kind: "next", level: 4, label: "Level 4" });
  });

  test("a grant at or below the current level means nothing is available", () => {
    expect(buildStatus(build, play({ grantedLevel: 3 })).available).toBe(false);
  });

  test("an XP character takes the level its XP gives; a milestone character ignores XP", () => {
    expect(buildStatus({ ...build, advancement: "xp" }, play({ xp: 2700 }))).toMatchObject({ available: true, nextLevel: 4 });
    expect(buildStatus({ ...build, advancement: "xp" }, play({ xp: 2699 })).available).toBe(false);
    expect(buildStatus(build, play({ xp: 2700 })).available).toBe(false);
  });

  test("a level-20 character has nothing available, whatever the grant", () => {
    const status = buildStatus(atLevel(20), play({ grantedLevel: 20 }));
    expect(status).toMatchObject({ total: 20, available: false });
    expect(status.stops.some(stop => stop.kind === "next")).toBe(false);
  });
});

describe("the stops of the track", () => {
  test("one stop per level followed by the next available level", () => {
    expect(buildStatus(build, play({ grantedLevel: 4 })).stops).toEqual([
      ...[1, 2, 3].map(level => ({ kind: "recorded", level, classId: runeguard, label: `Level ${level} · Runeguard` })),
      { kind: "next", level: 4, label: "Level 4" },
    ]);
  });

  test("a build without classes may take level 1 without a grant", () => {
    const status = buildStatus({ ...build, classes: [], levels: [], startingClassId: undefined as PcClassId | undefined }, play());
    expect(status).toMatchObject({ total: 0, available: true, nextLevel: 1 });
    expect(status.stops).toEqual([{ kind: "next", level: 1, label: "Level 1" }]);
  });
});

// ─── Open decisions (design §4.1) ─────────────────────────────────────────────

/** Runeguard asks two skills from three at level 1, and its subclass arrives at 3. */
const SKILLS: PcCatalogChoice = {
  key: "skills", label: "Choose skill proficiencies", kind: "skill", count: 2,
  values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
};
const runeguardWithChoices: PcCatalogOptionDetail = {
  ...runeguardOption, metadata: { ...runeguardOption.metadata, subclassEntryLevel: 3 }, choices: [SKILLS],
};
const catalogOf = (options: PcCatalogOptionDetail[]): AcquireCatalog =>
  ({ options: new Map(options.map(option => [option.id, option])), failed: new Set() });
const catalog = catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge]);
const runeguardClass = build.classes[0].id;
const records = (levels: number[]) => levels.map(level => ({ level, classId: runeguardClass, hp: { method: "average" as const, value: 7 }, spells: [] }));
const open = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, catalog);
const where = (found: ReturnType<typeof open>) => found.decisions.map(decision => [decision.stop, decision.key]);

test("a class feature a hidden subclass leaves out is no open decision", () => {
  // The viewer's own sheet: the subclass keeps its name and loses its link, and the read names what it leaves out.
  const hidden: PcBuild = { ...build, classes: [{ ...build.classes[0], subclass: { name: "Stonebound" } }], features: [] };
  const offered = (leftOut?: Parameters<typeof openDecisions>[3]) => openDecisions(hidden, runeguardTamsin.entity, catalog, leftOut)
    .decisions.map(decision => decision.label);
  expect(offered()).toContain("Rune Ward");
  expect(offered({ [runeguardClass]: [RUNE_IDS.runeWard] })).not.toContain("Rune Ward");
});

test("a granted spell the player's record leaves out is no open decision, and one row once the record names it", () => {
  const grant = (name: string) => ({ name, source: "HB", mode: "known" as const });
  const record = (...names: string[]): PcCatalogOptionDetail => ({ ...runeguardOption, metadata: { ...runeguardOption.metadata, spellSuggestions: names.map(grant) } });
  const rows = (option: PcCatalogOptionDetail) => openDecisions(build, runeguardTamsin.entity, catalogOf([option, runeSight, runeWard, runicSurge])).decisions.map(decision => decision.label);
  const before = rows(record());
  expect(rows(record("Hidden Rune")).filter(label => !before.includes(label))).toEqual(["Hidden Rune"]);
  expect(before).not.toContain("Hidden Rune");
});

describe("open decisions and the stop each belongs to", () => {
  test("a feature marked as granting the subclass opens it at that feature's level, whatever entry level the class names", () => {
    const marked = { ...runeguardWithChoices, references: runeguardWithChoices.references.map(reference =>
      reference.option.id === RUNE_IDS.runeWard ? { ...reference, level: 2, grantsSubclass: true } : reference) };
    const stops = (level: number) => openDecisions({ ...build, classes: [{ ...build.classes[0], level }], levels: records([1, 2, 3].slice(0, level)) },
      runeguardTamsin.entity, catalogOf([marked, runeSight, runeWard, runicSurge])).decisions.filter(decision => decision.kind === "subclass").map(decision => decision.stop);
    expect([stops(1), stops(2), stops(3)]).toEqual([[], ["level:2"], ["level:2"]]);
  });

  test("with records, a skipped level-1 skill choice is open on Level 1 and a skipped subclass on Level 3", () => {
    const found = open({ ...build, levels: records([1, 2, 3]) });
    expect(found.loading).toBe(false);
    expect(where(found)).toEqual([
      ["level:3", "level:3:subclass"],
      ["level:1", `level:1:line:${RUNE_IDS.runeguard}:skill:choice.skills`],
    ]);
    expect(buildStatus({ ...build, levels: records([1, 2, 3]) }, play(), found).open).toBe(2);
  });

  test("an answered class choice is not open: the class stores its answer (X35)", () => {
    const answers = [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "religion", label: "Religion" }] }];
    const skills = { ...build.skills, athletics: { rank: "proficient" as const }, religion: { rank: "proficient" as const } };
    const answered = { ...build, skills, classes: build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, catalogId: RUNE_IDS.runeguard, choices: answers } })) };
    expect(where(open(answered)).map(([, key]) => key)).toEqual(["level:3:subclass"]);
    // The skills alone, without the stored answer, answer nothing.
    expect(where(open({ ...build, skills })).map(([, key]) => key)).toContain(`level:1:line:${RUNE_IDS.runeguard}:skill:choice.skills`);
  });

  test("a record saved without hit points keeps Hit points open on its level", () => {
    const levels = [...records([1, 2]), { level: 3, classId: runeguardClass, spells: [] }];
    expect(where(open({ ...build, levels }))).toContainEqual(["level:3", "level:3:hp"]);
  });

  test("while an option is not read the status is loading and counts nothing", () => {
    const found = openDecisions(build, runeguardTamsin.entity, { options: new Map(), failed: new Set() });
    expect(found.loading).toBe(true);
    expect(buildStatus(build, play(), found).open).toBe(0);
  });

  test("an option the Compendium no longer shows is unavailable, not open", () => {
    const found = openDecisions(build, runeguardTamsin.entity, { options: new Map(), failed: new Set([RUNE_IDS.runeguard, RUNE_IDS.runeSight, RUNE_IDS.runeWard]) });
    expect(found).toMatchObject({ loading: false, decisions: [] });
  });

  test("a feature the class adds at a recorded level and the build lacks is open on that level", () => {
    const withoutWard = { ...build, features: build.features.filter(feature => feature.source.catalogId !== RUNE_IDS.runeWard), levels: records([1, 2, 3]) };
    expect(where(open(withoutWard))).toContainEqual(["level:3", `level:3:line:${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`]);
  });

  test("a recorded level with nothing in the class plan and no feature taken there is a hole", () => {
    // Runeguard adds nothing at class level 2.
    expect(open({ ...build, levels: records([1, 2, 3]) }).holes).toEqual(["level:2"]);
  });
});

const originOption = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail => ({
  source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], metadata: {}, choices: [], references: [], ...detail,
});
const lucky = originOption({ id: 704, kind: "feat", name: "Lucky" });
const featHeld = (option: PcCatalogOptionDetail, id: string) => ({
  id: id as PcBuild["features"][number]["id"], name: option.name, category: "feat" as const, choices: [], paragraphs: [],
  source: { name: option.name, book: "IRONVALE", catalogId: option.id, catalogRevision: 1 },
});

describe("an Ability Score Improvement line is answered by a feat held at that level (work item 6)", () => {
  const ASI_FEATURE = 215;
  const asiFeat = originOption({ id: 302, kind: "feat", name: "Ability Score Improvement" });
  const asiFeature = originOption({
    id: ASI_FEATURE, kind: "classFeature", name: "Ability Score Improvement", level: 4,
    references: [{ relation: "mention", option: { id: asiFeat.id, kind: "feat", name: asiFeat.name, source: "IRONVALE", origin: "homebrew" } }],
  });
  const klass = { ...runeguardOption, references: [...runeguardOption.references.filter(reference => reference.option.id !== RUNE_IDS.runicSurge), { relation: "progression" as const, option: { id: ASI_FEATURE, kind: "classFeature" as const, name: "Ability Score Improvement", source: "IRONVALE", origin: "homebrew" as const }, level: 4 }] };
  const subject = catalogOf([klass, runeSight, runeWard, asiFeature, asiFeat]);
  const level4 = (features: PcBuild["features"]): PcBuild => ({
    ...atLevel(4, { features: [...build.features, ...features], levels: [1, 2, 3, 4].map(level => ({ level, classId: runeguard, hp: { method: "average" as const, value: 6 }, spells: [] })) }),
  });
  const keys = (subjectBuild: PcBuild) => openDecisions(subjectBuild, runeguardTamsin.entity, subject).decisions.map(decision => decision.key);
  const line = `level:4:line:${RUNE_IDS.runeguard}:feature:${ASI_FEATURE}`;

  test("the class-feature line is open until a feat is held for that level, then it is not", () => {
    expect(keys(level4([]))).toContain(line);
    expect(keys(level4([{ ...featHeld(asiFeat, "feature-feat-at-level-4"), acquiredAtLevel: 4 }]))).not.toContain(line);
    // A feat taken at another level does not stand in for it.
    expect(keys(level4([{ ...featHeld(asiFeat, "feature-feat-at-level-2"), acquiredAtLevel: 2 }]))).toContain(line);
    // Nor does a feat that arrived at that level some other way (09-R5): only the stop's own feat answers the line.
    expect(keys(level4([{ ...featHeld(asiFeat, "feature-asi"), acquiredAtLevel: 4 }]))).toContain(line);
  });

  test("one shared feature asks at each of its levels, and a copy held from an earlier save answers only the first", () => {
    const twice = { ...klass, references: [...klass.references, { relation: "progression" as const, option: klass.references.at(-1)!.option, level: 8 }] };
    const catalog = catalogOf([twice, runeSight, runeWard, asiFeature, asiFeat]);
    const second = `level:8:line:${RUNE_IDS.runeguard}:feature:${ASI_FEATURE}.2`;
    const first = line;
    const asked = (features: PcBuild["features"]) => openDecisions(atLevel(8, { features: [...build.features, ...features],
      levels: Array.from({ length: 8 }, (_, i) => ({ level: i + 1, classId: runeguard, spells: [] })) }), runeguardTamsin.entity, catalog)
      .decisions.map(decision => decision.key).filter(key => key === first || key === second);
    expect(asked([])).toEqual([first, second]);
    expect(asked([{ ...featHeld(asiFeat, "feature-feat-at-level-4"), acquiredAtLevel: 4 }])).toEqual([second]);
    expect(asked([{ ...featHeld(asiFeature, "feature-old"), category: "class", classId: runeguard, acquiredAtLevel: 4 }])).toEqual([second]);
  });
});

// After "Change class" of one level: `r` a Runeguard level, `m` a Mage level, both with an improvement at 4.
test.each([
  ["a held improvement is not offered again on its new level", "rrrmr", 5, 4, "r", []],
  ["nor is one the left over feat took over", "mmmrrrr", 7, 4, "m", []],
  ["nor is the one the change added on a later level, which it took too", "rrmrrmm", 5, 2, "m", []],
  ["and the one that is really free is open", "rrrrmmmr", 4, 8, "m", ["level:8"]],
] as const)("%s", (_, order, feat, level, to, open) => {
  const asiFeat = originOption({ id: 302, kind: "feat", name: "Ability Score Improvement" });
  const asi = originOption({ id: 215, kind: "classFeature", name: "Ability Score Improvement", level: 4,
    references: [{ relation: "mention", option: { id: 302, kind: "feat", name: asiFeat.name, source: "IRONVALE", origin: "homebrew" } }] });
  const classes = { r: 216, m: 217 };
  const options = Object.entries(classes).map(([letter, id]) => originOption({ id, kind: "class", name: letter,
    references: [{ relation: "progression", level: 4, option: { id: 215, kind: "classFeature", name: asi.name, source: "IRONVALE", origin: "homebrew" } }] }));
  const catalog = catalogOf([...options, asi, asiFeat]);
  const held: PcBuild = { ...build, startingClassId: undefined, features: [{ ...featHeld(asiFeat, `feature-feat-at-level-${feat}`), acquiredAtLevel: feat }],
    classes: options.map(option => ({ id: option.name as PcClassId, origin: pcBuildOrigin(option), hitDie: 8, level: [...order].filter(letter => letter === option.name).length })),
    levels: [...order].map((letter, index) => ({ level: index + 1, classId: letter as PcClassId, spells: [], hp: { method: "average", value: 5 } })) };
  const plan = resolveChangePlan({ build: held, entity: runeguardTamsin.entity, play: play() }, { kind: "class", level, toClassId: to as PcClassId }, catalog.options);
  expect(openDecisions(plan.build, runeguardTamsin.entity, catalog).decisions.flatMap(({ key }) => /:feature:215/.test(key) ? [key.split(":line")[0]] : [])).toEqual(open);
});

// ─── D17: Origin's own rows count with its plan's lines ─────────────────────────

describe("every unfinished Origin row is counted once (D17, P5-U12)", () => {
  const ELF = 760;
  const HIGH_ELF = 761;
  const highElf = originOption({ id: HIGH_ELF, kind: "lineage", name: "High Elf", parent: { id: ELF, kind: "species", name: "Elf", source: "IRONVALE", origin: "homebrew" } });
  /** The 2024 Elf: its lineage and a Keen Senses skill are its choices. */
  const elf = originOption({
    id: ELF, kind: "species", name: "Elf",
    choices: [
      { kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [{ id: HIGH_ELF, kind: "lineage", name: "High Elf", source: "IRONVALE", origin: "homebrew" }] },
      { kind: "skill", key: "skill-1", label: "Keen Senses", count: 1, values: [{ value: "insight", label: "Insight" }, { value: "perception", label: "Perception" }] },
    ],
  });
  const elfCatalog = catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, elf, highElf]);
  /** A character whose Origin was confirmed as a Sage Elf, with nothing else answered, before any class. */
  const confirmedElf = (patch: Partial<PcBuild> = {}): PcBuild => ({
    ...build, classes: [], features: [], pools: [], spellSources: [], startingClassId: undefined as PcClassId | undefined, skills: {},
    species: { name: "Elf", catalogId: ELF, choices: [] }, training: { ...build.training, languages: ["Common"] }, ...patch,
  });
  const found = (subject: PcBuild, catalogWith = elfCatalog) => openDecisions(subject, runeguardTamsin.entity, catalogWith);
  /** Each open decision on Origin: a row of its own by its key, a plan line by its choice. */
  const named = (subject: PcBuild, catalogWith = elfCatalog) => found(subject, catalogWith).decisions.filter(decision => decision.stop === "origin")
    .map(decision => decision.kind === "origin" ? decision.row : decision.kind === "line" ? `line:${decision.choice?.key ?? decision.line.key}` : decision.key);
  const total = (subject: PcBuild) => buildStatus(subject, play(), found(subject)).open;
  /** The Elf as its saves store it: the answers given to its choices (10-r7). */
  const elfAnswers = (answers: { skill?: string; lineage?: { label: string; catalogId?: number } }) => ({
    name: "Elf", catalogId: ELF, choices: [
      ...(answers.lineage ? [{ key: "lineage", selections: [{ key: "pick-1", ...answers.lineage }] }] : []),
      ...(answers.skill ? [{ key: "skill-1", selections: [{ key: answers.skill.toLowerCase(), label: answers.skill }] }] : []),
    ],
  });
  /** A lineage feature as the species' lineage choice acquires it: it names the choice it answers. */
  const asLineage = <T extends PcBuild["features"][number]>(feature: T): T => ({ ...feature, category: "species", from: { ref: "species", choice: "lineage" } });

  test("a confirmed Elf with nothing else answered has four: its lineage, its skill, Languages and Ability scores", () => {
    expect(named(confirmedElf())).toEqual(["languages", "scores", "line:lineage", "line:skill-1"]);
    expect(total(confirmedElf())).toBe(4);
  });

  test("the entry that shows the Elf's text asks none of the Elf's choices again", () => {
    const text = { ...featHeld(elf, "feature-elf-text"), category: "species" as const };
    expect(named(confirmedElf({ features: [text] }))).toEqual(named(confirmedElf()));
    expect(total(confirmedElf({ features: [text] }))).toBe(4);
  });

  test("each answer saved takes one off, and a half answer stays one", () => {
    // One standard language of two is half answered: Languages is still one open row.
    expect(named(confirmedElf({ training: { ...build.training, languages: ["Common", "Dwarvish"] } }))).toEqual(["languages", "scores", "line:lineage", "line:skill-1"]);
    const languages = { training: { ...build.training, languages: ["Common", "Dwarvish", "Giant"] } };
    expect(total(confirmedElf(languages))).toBe(3);
    const scores = { ...languages, originScores: { method: "array" as const, base: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 } } };
    expect(total(confirmedElf(scores))).toBe(2);
    const skill = { ...scores, skills: { perception: { rank: "proficient" as const } }, species: elfAnswers({ skill: "Perception" }) };
    expect(named(confirmedElf(skill))).toEqual(["line:lineage"]);
    const lineage = { ...skill, species: elfAnswers({ skill: "Perception", lineage: { label: "High Elf", catalogId: HIGH_ELF } }), features: [asLineage(featHeld(highElf, "feature-high-elf"))] };
    expect(total(confirmedElf(lineage))).toBe(0);
  });

  test("a background whose printed feat is not available opens nothing: there is nothing to answer", () => {
    const background = { name: "Wildspacer", catalogId: 903, choices: [] };
    const [plain, missing] = [{}, { unavailableFeat: true as const }].map(patch => {
      const spacer = originOption({ id: 903, kind: "background", name: "Wildspacer", ...patch });
      return named(confirmedElf({ background }), catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, elf, highElf, spacer]));
    });
    expect(missing).toEqual(plain);
  });

  test("what a background prints none of is open until answered, and an answer is not counted as custom", () => {
    const HERMIT = 901;
    const human = originOption({ id: 902, kind: "species", name: "Human", edition: "2024" });
    const hermit = originOption({ id: HERMIT, kind: "background", name: "Hermit", edition: "2014", metadata: { owes: ["abilities", "feat"] } });
    const catalogWith = catalogOf([human, hermit, lucky]);
    const held = (custom?: NonNullable<PcBuild["background"]>["custom"]) => confirmedElf({
      species: { name: "Human", catalogId: human.id, choices: [] }, background: { name: "Hermit", catalogId: HERMIT, choices: [], ...(custom ? { custom } : {}) },
      training: { ...build.training, languages: ["Common", "Dwarvish", "Giant"] },
      originScores: { method: "array", base: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 } },
      ...(custom?.feat ? { features: [featHeld(lucky, custom.feat)] } : {}),
    });
    const status = (subject: PcBuild) => buildStatus(subject, play(), found(subject, catalogWith));
    expect(named(held(), catalogWith)).toEqual(["custom:abilities", "custom:feat"]);
    const abilities = [{ ability: "con" as const, amount: 2 as const }, { ability: "wis" as const, amount: 1 as const }];
    expect(named(held({ abilities }), catalogWith)).toEqual(["custom:feat"]);
    const answered = held({ abilities, feat: "feature-lucky" as PcFeatureId });
    expect(status(answered).open).toBe(0);
    expect(status(answered).marks).toEqual([]);
    // Without the marker the entry says nothing, so nothing is asked.
    const unmarked = catalogOf([human, { ...hermit, metadata: {} }]);
    expect(named(held(), unmarked)).toEqual([]);
  });

  test("P5c-R3: stored scores are judged as the stop's row judges them: point buy with points left stays open, spent it is done", () => {
    const pointBuy = (con: number) => confirmedElf({ originScores: { method: "pointBuy", base: { str: 15, dex: 15, con, int: 8, wis: 8, cha: 8 } } });
    expect(named(pointBuy(14))).toContain("scores");
    expect(named(pointBuy(15))).not.toContain("scores");
  });

  test("a character with class levels from before origin scores keeps its scores: Ability scores is not open", () => {
    const withClass = confirmedElf({ classes: build.classes, startingClassId: build.startingClassId });
    expect(named(withClass)).not.toContain("scores");
    expect(named(confirmedElf())).toContain("scores");
  });

  test("P6-N1: a held lineage's own choice is Origin's, counted once there, and stays there once levels are taken", () => {
    const oneChoice = { ...highElf, choices: [{ kind: "manual" as const, key: "casting", label: "Spellcasting ability", text: "Intelligence, Wisdom or Charisma" }] };
    const catalogWith = catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, elf, oneChoice]);
    // Saved as Origin saves a lineage picked on its row: the species' answer, and a species feature acquired for it before any level.
    const held = confirmedElf({ species: elfAnswers({ lineage: { label: "High Elf", catalogId: HIGH_ELF } }), features: [asLineage(featHeld(oneChoice, "feature-high-elf"))] });
    expect(named(held, catalogWith)).toEqual(["languages", "scores", "line:skill-1", "origin:choice:feature-high-elf:casting"]);
    expect(found(held, catalogWith).decisions.filter(decision => decision.stop !== "origin")).toEqual([]);
    expect(buildStatus(held, play(), found(held, catalogWith)).open).toBe(4);
    const leveled = { ...held, classes: build.classes, startingClassId: build.startingClassId, levels: records([1, 2, 3]) };
    expect(found(leveled, catalogWith).decisions.find(decision => decision.key.endsWith(":casting"))?.stop).toBe("origin");
  });

  /** The real catalog's High Elf, as a player reads it: its own spellcasting ability, a cantrip and a skill, and spells from level 3. */
  const castingHighElf: PcCatalogOptionDetail = {
    ...highElf,
    metadata: { spellSuggestions: [{ name: "Detect Magic", source: "XPHB", level: 3, mode: "innate" }] },
    choices: [
      { kind: "ability", key: "spellcasting-ability", label: "Spellcasting ability", count: 1, context: "spellcasting",
        values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }] },
      { kind: "spell", key: "spells-1-known-1", label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, level: 1 },
      { kind: "skill", key: "skill-1", label: "Keen Senses", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
    ],
  };
  const castingCatalog = catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, elf, castingHighElf]);
  /** Saved as Origin saves a lineage picked on its row: a species feature acquired for its lineage choice before any level. */
  const heldHighElf = (choices: PcBuild["features"][number]["choices"] = []) => ({ ...asLineage(featHeld(castingHighElf, "feature-high-elf")), choices });
  const languagesDone = { training: { ...build.training, languages: ["Common", "Dwarvish", "Giant"] } };
  const castingKey = "origin:choice:feature-high-elf:spellcasting-ability";

  test("P6-N1b: a held lineage's spellcasting ability is an Origin row in place of its spells line, and stays one once its spells were added without it", () => {
    const held = confirmedElf({ ...languagesDone, species: elfAnswers({ skill: "Perception", lineage: { label: "High Elf", catalogId: HIGH_ELF } }),
      skills: { perception: { rank: "proficient" } }, features: [heldHighElf()] });
    // Its ability, cantrip and skill are asked; its spells come with the ability, not as a row of their own.
    expect(named(held, castingCatalog)).toEqual(["scores", "line:spells-1-known-1", "line:skill-1", castingKey]);
    expect(found(held, castingCatalog).decisions.some(decision => decision.kind === "line" && decision.line.apply?.kind === "spellSource")).toBe(false);
    // The cantrip and skill answered, and its spells added with no ability (the reported state): the ability alone is open, on Origin.
    const answered = heldHighElf([
      { key: "spells-1-known-1", selections: [{ key: "1", label: "Fire Bolt", spellId: 1 }] },
      { key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] },
    ]);
    const added = { ...held, skills: { ...held.skills, arcana: { rank: "proficient" as const } }, features: [answered],
      spellSources: [{ id: "source-high-elf" as PcBuild["spellSources"][number]["id"], origin: { name: "High Elf", book: "IRONVALE", catalogId: HIGH_ELF }, featureId: answered.id,
        spells: [{ id: "spell-fire-bolt" as PcBuild["spellSources"][number]["spells"][number]["id"], name: "Fire Bolt", level: 0, availability: "learned" as const }] }] };
    expect(named(added, castingCatalog)).toEqual(["scores", castingKey]);
    expect(buildStatus(added, play(), found(added, castingCatalog)).open).toBe(2);
    // Class levels taken since leave it Origin's, counted once.
    const leveled = { ...added, classes: build.classes, startingClassId: build.startingClassId, levels: records([1, 2, 3]) };
    expect(found(leveled, castingCatalog).decisions.filter(decision => decision.key.endsWith("spellcasting-ability")).map(decision => decision.stop)).toEqual(["origin"]);
    // Answered on the feature while its spell source still has no ability, it stays open, so answering it again repairs the source (P7-origin-R1).
    const withAnswer = { ...added, features: [{ ...answered, choices: [...answered.choices, { key: "spellcasting-ability", selections: [{ key: "int", label: "Intelligence" }] }] }] };
    expect(named(withAnswer, castingCatalog)).toEqual(["scores", castingKey]);
    expect(found(withAnswer, castingCatalog).answered.some(entry => entry.key.endsWith("spellcasting-ability"))).toBe(false);
    // With the ability on the source as well, it is open nowhere.
    const withAbility = { ...withAnswer, spellSources: withAnswer.spellSources.map(source => ({ ...source, ability: "int" as const })) };
    expect(named(withAbility, castingCatalog)).toEqual(["scores"]);
  });

  test("P6-N2: a player's sheet keeps a hidden lineage without its catalog link; its stored answer still answers the lineage, and a typed feature does not", () => {
    // The server drops the id of an option the viewer cannot see, and keeps its name and book (pcSheetView redactOrigin), and the stored pick's label.
    const redacted = { ...asLineage(featHeld(highElf, "feature-high-elf")), source: { name: "High Elf", book: "IRONVALE" } };
    const playerElf = { ...elf, choices: elf.choices.map(choice => choice.kind === "lineage" ? { ...choice, options: [] } : choice) };
    const playerCatalog: AcquireCatalog = { options: new Map([...catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, playerElf]).options]), failed: new Set([HIGH_ELF]) };
    const held = confirmedElf({ ...languagesDone, species: elfAnswers({ lineage: { label: "High Elf" } }), features: [redacted] });
    expect(named(held, playerCatalog)).toEqual(["scores", "line:skill-1"]);
    expect(found(held, playerCatalog).answered.find(entry => entry.choice?.kind === "lineage")?.values).toEqual(["High Elf"]);
    // A feature the player typed under that name answers no choice: the lineage stays open (P5c-R1).
    const typed = confirmedElf({ ...languagesDone, features: [{ ...featHeld(highElf, "feature-high-elf"), category: "species" as const, source: { name: "High Elf" } }] });
    expect(named(typed, playerCatalog)).toEqual(["scores", "line:lineage", "line:skill-1"]);
  });

  test("P6-N6: scores nobody chose stay open after a class level; typed scores, or chosen ones, are kept", () => {
    const leveled = { ...languagesDone, species: elfAnswers({ skill: "Perception", lineage: { label: "High Elf", catalogId: HIGH_ELF } }),
      features: [asLineage(featHeld(highElf, "feature-high-elf"))],
      skills: { perception: { rank: "proficient" as const } }, classes: build.classes, startingClassId: build.startingClassId };
    const scoresOpen = (subject: PcBuild, scores: Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>) =>
      openDecisions(subject, { ...runeguardTamsin.entity, abilityScores: scores }, elfCatalog).decisions.some(decision => decision.kind === "origin" && decision.row === "scores");
    const untouched = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    expect(scoresOpen(confirmedElf(leveled), untouched)).toBe(true);
    // The species' +1 to Strength was applied to untouched scores: still nobody chose them.
    const increased = originOption({ ...elf, metadata: { abilityIncreases: [{ ability: "str", amount: 1 }] } });
    const withIncrease = confirmedElf({ ...leveled, species: { ...leveled.species, applied: ["fixed.str"] } });
    expect(openDecisions(withIncrease, { ...runeguardTamsin.entity, abilityScores: { ...untouched, str: 11 } }, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, increased, highElf]))
      .decisions.some(decision => decision.kind === "origin" && decision.row === "scores")).toBe(true);
    // Typed before Origin (one score off the default), or chosen at Origin: kept, as before (p4e-R7, D17).
    expect(scoresOpen(confirmedElf(leveled), { ...untouched, int: 16 })).toBe(false);
    expect(scoresOpen(confirmedElf({ ...leveled, originScores: { method: "manual", base: untouched } }), untouched)).toBe(false);
    // Before any class level, scores nobody chose are open too.
    expect(scoresOpen(confirmedElf({ ...leveled, classes: [], levels: [], startingClassId: undefined }), untouched)).toBe(true);
  });

  test("a new character's Background and Species are open until chosen, and a typed background asks each of its parts until it holds them", () => {
    expect(named(confirmedElf({ background: undefined, species: undefined }))).toEqual(["background", "species", "languages", "scores"]);
    const typed = confirmedElf({ background: { name: "Lamplighter" } });
    expect(named(typed)).toEqual(["custom:abilities", "custom:feat", "custom:skills", "custom:tools", "languages", "scores", "line:lineage", "line:skill-1"]);
    const feat = featHeld(lucky, "feature-lamplighter-feat");
    const held = confirmedElf({
      background: { name: "Lamplighter", custom: { abilities: [{ ability: "dex", amount: 2 }, { ability: "wis", amount: 1 }], feat: feat.id, skills: ["stealth", "insight"], tools: ["Tinker's Tools"] } },
      features: [feat],
    });
    expect(named(held, catalogOf([...elfCatalog.options.values(), lucky]))).toEqual(["languages", "scores", "line:lineage", "line:skill-1"]);
  });

  test("a choice set aside is not counted, and a 2014 species' language choice is its line alone, not Languages as well", () => {
    const aside = confirmedElf({ customNotes: [{ decision: `origin:line:${ELF}:skill:choice.skill-1`, kind: "ruleAside", label: "Keen Senses: left out" }] });
    expect(named(aside)).toEqual(["languages", "scores", "line:lineage"]);
    expect(found(aside).setAside.map(decision => decision.key)).toEqual([`origin:line:${ELF}:skill:choice.skill-1`]);

    const oldElf = originOption({
      id: ELF, kind: "species", name: "Elf", edition: "2014",
      choices: [{ kind: "proficiency", key: "language-1", label: "Choose a language", count: 1, values: [{ value: "dwarvish", label: "Dwarvish" }, { value: "giant", label: "Giant" }] }],
    });
    expect(named(confirmedElf(), catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, oldElf]))).toEqual(["scores", "line:language-1"]);
  });
});

// ─── One answer per optional-feature progression (05) ─────────────────────────

/**
 * The XPHB Battle Master as the import gives it since step 05, written out: the subclass asks Maneuvers (MV:B) 3, 2, 2, 2
 * at 3, 7, 10 and 15, and its Maneuver Options names the maneuvers as mentions and asks nothing. `listedBefore` is that
 * feature as the import gave it before: a second choice of three from the same maneuvers.
 */
describe("a held Battle Master asks its maneuvers once (05)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const identity = ({ id, kind, name, source, origin, level }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin, ...(level !== undefined ? { level } : {}) });
  const fighter = originOption({ id: 760, kind: "class", name: "Fighter", source: "XPHB", metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 10 } } });
  const maneuvers = ["Ambush", "Parry", "Rally", "Riposte", "Trip Attack"].map((name, index) => originOption({ id: 761 + index, kind: "optionalFeature", name, source: "XPHB", families: ["MV:B"] }));
  const listed = originOption({ id: 766, kind: "subclassFeature", name: "Maneuver Options", source: "XPHB", level: 3,
    references: maneuvers.map(target => ({ relation: "mention" as const, option: identity(target) })) });
  const listedBefore: PcCatalogOptionDetail = { ...listed,
    choices: [{ kind: "catalog", key: "options-2", label: "Choose features", count: 3, options: maneuvers.map(identity) }],
    references: maneuvers.map(target => ({ relation: "feature" as const, option: identity(target) })) };
  const combat = originOption({ id: 767, kind: "subclassFeature", name: "Combat Superiority", source: "XPHB", level: 3 });
  const heading = originOption({ id: 768, kind: "subclassFeature", name: "Battle Master", source: "XPHB", level: 3,
    references: [combat, listed].map(child => ({ relation: "feature" as const, option: identity(child) })) });
  const master = originOption({ id: 771, kind: "subclass", name: "Battle Master", source: "XPHB", parent: identity(fighter),
    references: [{ relation: "progression", option: identity(heading), level: 3 }],
    choices: [[3, 3], [7, 2], [10, 2], [15, 2]].map(([level, count]) =>
      ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Maneuvers", count, filter: { families: ["MV:B"] }, level })) });
  // 05-R2: the same heading with a separately named drill of three from the same maneuvers, its own decision.
  const drilled: PcCatalogOptionDetail = { ...heading,
    choices: [{ kind: "catalog", key: "options-5", label: "Drill", count: 3, options: maneuvers.map(identity) }],
    references: [...heading.references, ...maneuvers.map(target => ({ relation: "feature" as const, option: identity(target) }))] };
  const options = (list = listed, head = heading) => [fighter, ...maneuvers, list, combat, head, master];
  const threePicks = [{ key: "optionalfeatureProgression-1-3", selections: maneuvers.slice(0, 3).map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) }];

  /** Fighter 3 · Battle Master with Ambush, Parry and Rally, saved as the Level 3 stop saves it (every ticked line). */
  function battleMaster(level: number, list = listed, head = heading): PcBuild {
    const byId = new Map(options(list, head).map(entry => [entry.id, entry]));
    const classes = [{ id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(master), level: 3, hitDie: 10 as const }];
    let current: PcBuild = { ...build, startingClassId: FIGHTER, classes, features: [], spellSources: [], pools: [],
      levels: [1, 2, 3].map(at => ({ level: at, classId: FIGHTER, hp: { method: "average" as const, value: 6 }, spells: [] })) };
    for (const [option, selections] of [[master, threePicks], [head, undefined], [combat, undefined], [list, undefined]] as const) {
      const context = { build: current, entity: runeguardTamsin.entity, classId: FIGHTER, characterLevel: 3, ...(selections ? { selections } : {}) };
      const keys = resolveAcquirePlan(option, context).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      current = acquireAsServer(current, runeguardTamsin.entity, [{ optionId: option.id, classId: FIGHTER, keys, ...(selections ? { selections } : {}) }], byId);
      // Each call numbers its new IDs from one: keep them apart.
      current = { ...current, features: current.features.map(feature => feature.id.startsWith("saved-") ? { ...feature, id: `held-${option.id}-${feature.id}` as PcFeatureId } : feature) };
    }
    expect(validatePcBuild(current)).toEqual([]);
    return { ...current, classes: current.classes.map(entry => ({ ...entry, level })),
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: FIGHTER, hp: { method: "average" as const, value: 6 }, spells: [] })) };
  }
  const openIn = (subject: PcBuild, list = listed, head = heading) => openDecisions(subject, runeguardTamsin.entity, catalogOf(options(list, head)))
    .decisions.map(decision => [decision.stop, decision.label]);

  test("Fighter 3 holds three maneuvers and nothing is open; at Fighter 7 Maneuvers is open once", () => {
    const three = battleMaster(3);
    const held = three.features.filter(feature => maneuvers.some(target => target.id === feature.source.catalogId));
    expect(held.map(feature => [feature.name, feature.from?.choice])).toEqual(["Ambush", "Parry", "Rally"].map(name => [name, "optionalfeatureProgression-1-3"]));
    expect(openIn(three)).toEqual([]);
    expect(openIn(battleMaster(7))).toEqual([["level:7", "Maneuvers"]]);
  });

  test("the maneuvers of a Martial Adept take none of the Battle Master's places", () => {
    const adept = originOption({ id: 780, kind: "feat", name: "Martial Adept", choices: [{ kind: "optionalFeature", key: "adept", label: "Maneuvers", count: 2, filter: { families: ["MV:B"] } }] });
    const picked = maneuvers.slice(3);
    const parent = { ...featHeld(adept, "feature-adept"), acquiredAtLevel: 4, choices: [{ key: "adept", selections: picked.map(target => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id })) }] };
    const learned = picked.map(target => ({ ...featHeld(target, `feature-${target.id}`), from: { ref: `feature:${parent.id}` as const, choice: "adept" } }));
    const seven = battleMaster(7);
    const found = openDecisions({ ...seven, features: [...seven.features, parent, ...learned] }, runeguardTamsin.entity, catalogOf([...options(), adept]));
    expect(found.decisions.map(decision => [decision.stop, decision.label])).toEqual([["level:7", "Maneuvers"]]);
  });

  test("the list as imported before 05 asks a second time on the same stop", () => {
    expect(openIn(battleMaster(3, listedBefore), listedBefore)).toEqual([["level:3", "Choose features"]]);
  });

  test("a separately named drill of the same maneuvers is still open after Maneuvers is answered", () => {
    const three = battleMaster(3, listed, drilled);
    expect(three.features.filter(feature => feature.from?.choice === "optionalfeatureProgression-1-3").map(feature => feature.name)).toEqual(["Ambush", "Parry", "Rally"]);
    expect(openIn(three, listed, drilled)).toEqual([["level:3", "Drill"]]);
  });
});

describe("a Mystic from before its talents and disciplines were imported", () => {
  const MYSTIC = "mystic" as PcClassId;
  const source = "UATheMysticClass";
  const [beacon, celerity, crown, mantle] = ([["Beacon", "PSI:T"], ["Celerity", "PSI:D"], ["Crown of Rage", "PSI:D"], ["Mantle of Joy", "PSI:D"]] as const)
    .map(([name, family], index) => originOption({ id: 790 + index, kind: "optionalFeature", name, source, families: [family] }));
  const step = (key: string, label: string, family: string, level: number): PcCatalogChoice => ({ kind: "optionalFeature", key, label, count: 1, filter: { families: [family] }, level });
  const mystic = originOption({ id: 795, kind: "class", name: "Mystic", source, metadata: { subclassEntryLevel: 1 }, choices: [
    step("t-1", "Psionic talents", "PSI:T", 1), step("t-3", "Psionic talents", "PSI:T", 3), step("d-1", "Psionic disciplines", "PSI:D", 1), step("d-3", "Psionic disciplines", "PSI:D", 3), step("d-5", "Psionic disciplines", "PSI:D", 5),
  ] });
  const avatar = originOption({ id: 796, kind: "subclass", name: "Order of the Avatar", source, choices: [
    { kind: "catalog", key: "bonus-disciplines", label: "Bonus Disciplines", count: 2, level: 1, options: [crown, mantle].map(({ id, kind, name, origin }) => ({ id, kind, name, source, origin })) },
  ] });
  const held: PcBuild = { ...build, startingClassId: MYSTIC, features: [], spellSources: [], pools: [],
    classes: [{ id: MYSTIC, origin: pcBuildOrigin(mystic), subclass: pcBuildOrigin(avatar), level: 3, hitDie: 8 }],
    levels: [1, 2, 3].map(level => ({ level, classId: MYSTIC, hp: { method: "average" as const, value: 5 }, spells: [] })) };
  const openIn = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, catalogOf([mystic, avatar, beacon, celerity, crown, mantle]))
    .decisions.map(decision => `${decision.stop} ${decision.label}`).sort();
  const pick = (target: PcCatalogOptionDetail, ref: "class" | "subclass", choice: string) => ({ ...featHeld(target, `feature-${target.id}`), from: { ref: `${ref}:${MYSTIC}` as const, choice } });

  test("every pick its level and order print is open on its stop, and none of a later level", () => {
    expect(openIn(held)).toEqual(["level:1 Bonus Disciplines", "level:1 Psionic disciplines", "level:1 Psionic talents", "level:3 Psionic disciplines", "level:3 Psionic talents"]);
  });

  test("the class's own discipline takes no bonus place, and the order's two take none of the class's", () => {
    expect(openIn({ ...held, features: [pick(celerity, "class", "d-1")] })).toContain("level:1 Bonus Disciplines");
    const bonus = [pick(crown, "subclass", "bonus-disciplines"), pick(mantle, "subclass", "bonus-disciplines")];
    expect(openIn({ ...held, features: bonus })).toEqual(["level:1 Psionic disciplines", "level:1 Psionic talents", "level:3 Psionic disciplines", "level:3 Psionic talents"]);
  });
});

/**
 * The 2014 Way of the Four Elements as the import gives it after 05-R5, written out: Elemental Attunement is a level-3
 * grant, and each free pick (one at 3, 6, 11 and 17) is the live ED family. The Monk has another choice of its own over
 * the same family (05-R6), whose pick is not the tradition's answer.
 */
describe("a held Way of the Four Elements credits each free discipline to its own level (05)", () => {
  const MONK = "monk" as PcClassId;
  const identity = ({ id, kind, name, source, origin, level, families }: PcCatalogOptionDetail) =>
    ({ id, kind, name, source, origin, ...(level !== undefined ? { level } : {}), ...(families ? { families } : {}) });
  const family = (key: string, label: string, level?: number): PcCatalogChoice =>
    ({ kind: "optionalFeature", key, label, count: 1, filter: { families: ["ED"] }, ...(level !== undefined ? { level } : {}) });
  const monk = originOption({ id: 780, kind: "class", name: "Monk", source: "PHB", metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 8 } },
    choices: [family("other", "Other discipline")] });
  const [attunement, fangs, whip] = ["Elemental Attunement", "Fangs of the Fire Snake", "Water Whip"]
    .map((name, index) => originOption({ id: 781 + index, kind: "optionalFeature", name, source: "PHB", families: ["ED"] }));
  const tradition = originOption({ id: 784, kind: "subclass", name: "Way of the Four Elements", source: "PHB", parent: identity(monk),
    references: [{ relation: "grant", option: identity(attunement), level: 3 }],
    choices: [3, 6, 11, 17].map(level => family(`optionalfeatureProgression-1-${level}`, "Elemental Disciplines", level)) });
  const options = [monk, attunement, fangs, whip, tradition];
  const byId = new Map(options.map(entry => [entry.id, entry]));
  const pick = (key: string, target: PcCatalogOptionDetail) => ({ key, selections: [{ key: `new-${target.id}`, label: target.name, catalogId: target.id }] });
  const records = (level: number) => Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: MONK, hp: { method: "average" as const, value: 5 }, spells: [] }));
  /**
   * Monk at `level`, Way of the Four Elements, its level-3 discipline (and level-6 one, when given), and the Monk's
   * other choice when given, saved as the Level stop saves them.
   */
  function fourElements(level: number, at6?: PcCatalogOptionDetail, other?: PcCatalogOptionDetail): PcBuild {
    const classes = [{ id: MONK, origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(tradition), level, hitDie: 8 as const }];
    const current: PcBuild = { ...build, startingClassId: MONK, classes, features: [], spellSources: [], pools: [], levels: records(level) };
    const answers: [PcCatalogOptionDetail, ReturnType<typeof pick>[]][] = [
      [tradition, [pick("optionalfeatureProgression-1-3", fangs), ...(at6 ? [pick("optionalfeatureProgression-1-6", at6)] : [])]],
      ...(other ? [[monk, [pick("other", other)]] as [PcCatalogOptionDetail, ReturnType<typeof pick>[]]] : []),
    ];
    const requests = answers.map(([option, selections]) => {
      const context = { build: current, entity: runeguardTamsin.entity, classId: MONK, characterLevel: level, selections };
      const keys = resolveAcquirePlan(option, context).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      return { optionId: option.id, classId: MONK, keys, selections };
    });
    const saved = acquireAsServer(current, runeguardTamsin.entity, requests, byId);
    expect(validatePcBuild(saved)).toEqual([]);
    return saved;
  }
  const atSix = (subject: PcBuild): PcBuild => ({ ...subject, classes: subject.classes.map(entry => ({ ...entry, level: 6 })), levels: records(6) });
  const openIn = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, catalogOf(options)).decisions
    .filter(decision => decision.stop !== "level:1").map(decision => [decision.stop, decision.label]);

  test("Monk 3 holds Attunement once and one pick, and nothing of the tradition is open", () => {
    const three = fourElements(3);
    expect(three.features.map(feature => [feature.name, feature.from?.choice])).toEqual([
      ["Elemental Attunement", undefined], ["Fangs of the Fire Snake", "optionalfeatureProgression-1-3"],
    ]);
    expect(openIn(three)).toEqual([]);
  });

  test("at Monk 6 the level-3 pick does not answer the level-6 discipline; a level-6 pick does", () => {
    expect(openIn(atSix(fourElements(3)))).toEqual([["level:6", "Elemental Disciplines"]]);
    expect(openIn(fourElements(6, whip))).toEqual([]);
  });

  test("05-R4: a free Attunement picked before the tradition granted it is kept once as the grant after a refresh, and level 3 reopens", () => {
    // Revision 1 granted nothing, so Attunement was a valid free pick at 3; Water Whip answers 6.
    const before = originOption({ ...tradition, references: [] });
    const v1 = [monk, attunement, fangs, whip, before];
    const classes = [{ id: MONK, origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(before), level: 6, hitDie: 8 as const }];
    const empty: PcBuild = { ...build, startingClassId: MONK, classes, features: [], spellSources: [], pools: [], levels: records(6) };
    const take = (subject: PcBuild, option: PcCatalogOptionDetail, selections: ReturnType<typeof pick>[], catalog: PcCatalogOptionDetail[]) => {
      const context = { build: subject, entity: runeguardTamsin.entity, classId: MONK, characterLevel: 6, selections };
      const keys = resolveAcquirePlan(option, context).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      return acquireAsServer(subject, runeguardTamsin.entity, [{ optionId: option.id, classId: MONK, keys, selections }], new Map(catalog.map(entry => [entry.id, entry])));
    };
    const taken = take(empty, before, [pick("optionalfeatureProgression-1-3", attunement), pick("optionalfeatureProgression-1-6", whip)], v1);
    // Each save numbers its new features from 1, so the earlier ones are told apart here.
    const held = { ...taken, features: taken.features.map(feature => ({ ...feature, id: `v1-${feature.id}` as PcFeatureId })) };
    const named = (subject: PcBuild) => subject.features.map(feature => [feature.id, feature.name, feature.from?.choice ?? "granted"]);
    expect(openDecisions(held, runeguardTamsin.entity, catalogOf(v1)).decisions.filter(decision => decision.stop !== "level:1")).toEqual([]);

    const refreshed = refreshPcOrigin(held, `subclass:${MONK}`, tradition)!;
    expect(validatePcBuild(refreshed)).toEqual([]);
    const [attuned, whipped] = held.features;
    expect(named(refreshed)).toEqual([[attuned.id, "Elemental Attunement", "granted"], [whipped.id, "Water Whip", "optionalfeatureProgression-1-6"]]);
    expect(openIn(refreshed)).toEqual([["level:3", "Elemental Disciplines"]]);
    // A repeat refresh changes nothing.
    expect(refreshPcOrigin(refreshed, `subclass:${MONK}`, tradition)).toEqual(refreshed);

    // Another discipline then answers level 3, beside the grant and the kept level-6 answer.
    const answered = take(refreshed, tradition, [pick("optionalfeatureProgression-1-3", fangs)], options);
    expect(validatePcBuild(answered)).toEqual([]);
    expect(named(answered).map(([, name, choice]) => [name, choice])).toEqual([
      ["Elemental Attunement", "granted"], ["Water Whip", "optionalfeatureProgression-1-6"], ["Fangs of the Fire Snake", "optionalfeatureProgression-1-3"],
    ]);
    expect(openIn(answered)).toEqual([]);
  });

  test("Water Whip that the Monk's other choice picked does not answer the level-6 discipline (05-R6)", () => {
    const foreign = fourElements(6, undefined, whip);
    expect(foreign.features.map(feature => [feature.name, feature.from && `${feature.from.ref} ${feature.from.choice}`])).toEqual([
      ["Elemental Attunement", undefined], ["Fangs of the Fire Snake", "subclass:monk optionalfeatureProgression-1-3"], ["Water Whip", "class:monk other"],
    ]);
    expect(openIn(foreign)).toEqual([["level:6", "Elemental Disciplines"]]);
  });
});

// ─── Q39 / Q62: typed training answers and released Expertise through the status ───────────────

describe("a typed training answer is open until it holds its count of real values (Q39)", () => {
  const BARD = 780;
  const typedChoice = (training: { kind: "tool" | "skill"; count: number }): PcCatalogChoice => ({ kind: "manual", key: "instruments", label: "Instruments", text: "Type them.", training });
  const species = (choice: PcCatalogChoice) => originOption({ id: BARD, kind: "species", name: "Minstrel", choices: [choice, { kind: "manual", key: "notes", label: "Notes", text: "A note." }] });
  const held = (applied: string[], extra: Partial<PcBuild> = {}): PcBuild => ({
    ...build, classes: [], features: [], pools: [], spellSources: [], startingClassId: undefined as PcClassId | undefined, skills: {},
    training: { ...build.training, languages: ["Common"] }, species: { name: "Minstrel", catalogId: BARD, choices: [], applied }, ...extra,
  });
  const decisionsOf = (subject: PcBuild, option: PcCatalogOptionDetail) =>
    openDecisions(subject, runeguardTamsin.entity, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, option])).decisions
      .filter(decision => decision.kind === "manual" && decision.choice.key === "instruments");

  test("two values answer a count-two choice, one leaves it open with the held value kept for the chooser", () => {
    const option = species(typedChoice({ kind: "tool", count: 2 }));
    expect(decisionsOf(held(["choice.instruments.Drum", "choice.instruments.Horn", "choice.notes.Remember"]), option)).toEqual([]);
    const half = openDecisions(held(["choice.instruments.Horn", "choice.notes.Remember"]), runeguardTamsin.entity, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, option]));
    const found = half.decisions.find(decision => decision.kind === "manual" && decision.choice.key === "instruments");
    expect(found?.kind === "manual" ? found.item.partial : undefined).toEqual({ instruments: [{ key: "Horn", label: "Horn" }] });
  });

  test("a repeat, a blank and an unknown skill do not count, and a count-one answer or an unrelated note behaves as before", () => {
    const twoTools = species(typedChoice({ kind: "tool", count: 2 }));
    expect(decisionsOf(held(["choice.instruments.Drum", "choice.instruments.drum", "choice.instruments. "]), twoTools)).toHaveLength(1);
    const skill = species(typedChoice({ kind: "skill", count: 1 }));
    expect(decisionsOf(held(["choice.instruments.Basket weaving"]), skill)).toHaveLength(1);
    expect(decisionsOf(held(["choice.instruments.Stealth"]), skill)).toEqual([]);
    const one = species(typedChoice({ kind: "tool", count: 1 }));
    expect(decisionsOf(held(["choice.instruments.Lute"]), one)).toEqual([]);
    const note = species({ kind: "manual", key: "instruments", label: "Instruments", text: "A note." });
    expect(decisionsOf(held(["choice.instruments.anything at all"]), note)).toEqual([]);
    expect(decisionsOf(held([]), note)).toHaveLength(1);
  });

  test("Horn, horn and Viol count as two values whichever way they are stored, and one Horn with a repeat of it reopens (09-R1)", () => {
    const option = species(typedChoice({ kind: "tool", count: 2 }));
    expect(decisionsOf(held(["choice.instruments.Horn", "choice.instruments.horn", "choice.instruments.Viol"]), option)).toEqual([]);
    expect(decisionsOf(held(["choice.instruments.Horn", "choice.instruments.horn"]), option)).toHaveLength(1);
    const stored = held([], { species: { name: "Minstrel", catalogId: BARD, choices: [{ key: "instruments", selections: [{ key: "horn", label: "Horn" }, { key: "horn", label: "horn" }] }] } });
    expect(decisionsOf(stored, option)).toHaveLength(1);
  });

  test("a stored answer counts through the same check: a stored value answers, a half one reopens", () => {
    const option = species(typedChoice({ kind: "tool", count: 2 }));
    const stored = (labels: string[]) => held([], { species: { name: "Minstrel", catalogId: BARD, choices: [{ key: "instruments", selections: labels.map(label => ({ key: "manual", label })) }] } });
    expect(decisionsOf(stored(["Drum", "Horn"]), option)).toEqual([]);
    expect(decisionsOf(stored(["Drum"]), option)).toHaveLength(1);
  });

  test("a released Expertise stays open while its base proficiency is held, the retained base never completing it", () => {
    const stealth = { value: "stealth", label: "Stealth", category: "skill" as const };
    const background = originOption({ id: 781, kind: "background", name: "Sneak", choices: [{ kind: "expertise", key: "expertise-1", label: "Expertise", count: 1, values: [stealth] }] });
    const subject = (selections: { key: string; label: string }[]): PcBuild => ({
      ...build, classes: [], features: [], pools: [], spellSources: [], startingClassId: undefined as PcClassId | undefined,
      skills: { stealth: { rank: "proficient" } }, training: { ...build.training, languages: ["Common"] },
      background: { name: "Sneak", catalogId: 781, choices: selections.length ? [{ key: "expertise-1", rank: "expertise", selections }] : [], applied: ["claim.skill:stealth"] },
    });
    const open = (b: PcBuild) => openDecisions(b, runeguardTamsin.entity, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, background])).decisions
      .filter(decision => decision.stop === "origin" && decision.kind !== "origin");
    expect(open(subject([])).length).toBeGreaterThan(0);
    expect(open(subject([{ key: "skill:stealth", label: "Stealth" }]))).toEqual([]);
  });
});

// Training "you lack" is held by the saved pick itself once saved, so that pick must not count against itself. A feature
// keeps its answer on itself (Whispers of the Dead); a species keeps it on its origin (Trance).
describe("a saved pick of training the character lacked", () => {
  const value = (category: "skill" | "tool", key: string, label: string) => ({ category, value: `${category}:${key}`, label, eligibility: "untrained" as const });
  const [arcana, religion, disguise] = [value("skill", "arcana", "Arcana"), value("skill", "religion", "Religion"), value("tool", "disguise-kit", "Disguise Kit")];
  const asking = (id: number, kind: "subclassFeature" | "species", name: string, key: string, count: number): PcCatalogOptionDetail => ({
    id, kind, name, source: "HB", origin: "imported", sections: [{ text: name }], references: [], metadata: {},
    choices: [{ kind: "proficiency", key, label: `${name}: choose training you lack`, count, values: [arcana, religion, disguise] }],
  });
  const answers = (key: string, chosen: (typeof arcana | typeof disguise)[]) => [{ key, selections: chosen.map(pick => ({ key: pick.value, label: pick.label })) }];
  const catalogWith = (option: PcCatalogOptionDetail) => ({ options: new Map([...catalog.options, [option.id, option]]), failed: new Set<number>() });
  const religious = (subject: PcBuild): PcBuild => ({ ...subject, skills: { ...subject.skills, religion: { rank: "proficient" } } });
  const requested = (result: ReturnType<typeof previewAcquire>) => result.requests.flatMap(request => request.keys);

  // The catalog writes a choice of skills and tools as a proficiency, and one of skills alone as a skill choice.
  test.each(["proficiency", "skill"] as const)("on a feature's %s choice is open until picked, then answered, and a swapped pick must still be lacked", kind => {
    const mixed = asking(1970, "subclassFeature", "Whispers of the Dead", "whispers-1", 1);
    const option: PcCatalogOptionDetail = kind === "proficiency" ? mixed
      : { ...mixed, choices: [{ kind, key: "whispers-1", label: "Choose a skill you lack", count: 1, values: [arcana, religion] }] };
    const featureId = "feature-whispers" as PcFeatureId;
    const held: PcBuild = { ...build, features: [...build.features, {
      id: featureId, name: option.name, category: "subclass", classId: runeguardClass, paragraphs: [], choices: [], source: { name: option.name, catalogId: option.id },
    }] };
    const options = catalogWith(option);
    const decided = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, options).decisions.filter(decision => "source" in decision && decision.source === option.name);
    expect(decided(held)).toHaveLength(1);

    const selections = answers("whispers-1", [arcana]);
    const keys = resolveAcquirePlan(option, { build: held, characterLevel: 3, featureId, selections }).lines.map(line => line.key);
    const saved = acquireAsServer(held, runeguardTamsin.entity, [{ optionId: option.id, featureId, selections, keys }], options.options);
    expect(decided(saved)).toEqual([]);

    const swap = (subject: PcBuild) => previewAcquire(
      { build: subject, entity: runeguardTamsin.entity, previous: subject }, [{ optionId: option.id, featureId, classId: runeguardClass, editing: true }],
      { ticks: {}, choices: { [`${option.id}@${runeguardClass}@${featureId}`]: { "whispers-1": { picks: answers("whispers-1", [religion])[0].selections, dirty: true } } } }, options);
    expect(requested(swap(saved))).toEqual([`${option.id}:skill:choice.whispers-1.skill:religion`]);
    expect(requested(swap(religious(saved)))).toEqual([]);
  });

  test("on a species keeps the retained half when the other is swapped", () => {
    const option = asking(1971, "species", "Trance", "trance-1", 2);
    const held: PcBuild = { ...build, species: { name: option.name, catalogId: option.id, choices: [] } };
    const options = catalogWith(option);
    const selections = answers("trance-1", [arcana, disguise]);
    const keys = resolveAcquirePlan(option, { build: held, characterLevel: 3, selections }).lines.map(line => line.key);
    const saved = acquireAsServer(held, runeguardTamsin.entity, [{ optionId: option.id, selections, keys }], options.options);

    const swap = (subject: PcBuild) => previewAcquire(
      { build: subject, entity: runeguardTamsin.entity, previous: subject }, [{ optionId: option.id, editing: true }],
      { ticks: {}, choices: { [`${option.id}`]: { "trance-1": { picks: answers("trance-1", [religion, disguise])[0].selections, dirty: true } } } }, options);
    const change = swap(saved);
    expect(change.nodes.flatMap(node => node.lines).filter(view => view.state === "held").map(view => view.line.label)).toEqual(["Disguise Kit"]);
    expect(requested(change)).toEqual([`${option.id}:skill:choice.trance-1.skill:religion`]);
    expect(requested(swap(religious(saved)))).toEqual([]);
  });
});

// A pick that raises a skill to Expertise (Blessings of Knowledge) made its own Expertise, so once saved that is no reason to ask again.
describe("a saved pick that gave Expertise", () => {
  const value = (key: string, label: string) => ({ category: "skill" as const, value: `skill:${key}`, label, rank: "expertise" as const });
  const [arcana, history, religion] = [value("arcana", "Arcana"), value("history", "History"), value("religion", "Religion")];
  const option: PcCatalogOptionDetail = {
    id: 1972, kind: "subclassFeature", name: "Blessings", source: "HB", origin: "imported", sections: [{ text: "Two skills." }], references: [], metadata: {}, level: 3,
    choices: [{ kind: "skill", key: "skill-1", label: "Choose skills with Expertise", count: 2, values: [arcana, history, religion] }],
  };
  const featureId = "feature-blessings" as PcFeatureId;
  const empty: PcBuild = atLevel(3, { features: [...build.features, {
    id: featureId, name: option.name, category: "subclass", classId: runeguardClass, acquiredAtLevel: 3, paragraphs: [], choices: [], source: { name: option.name, catalogId: option.id },
  }] });
  const options = { options: new Map([...catalog.options, [option.id, option]]), failed: new Set<number>() };
  const picked = (...chosen: (typeof arcana)[]) => [{ key: "skill-1", selections: chosen.map(pick => ({ key: pick.value, label: pick.label })) }];
  const opened = (subject: PcBuild) => {
    const { decisions, answered } = openDecisions(subject, runeguardTamsin.entity, options);
    return { open: decisions.filter(row => "source" in row && row.source === option.name), answered: answered.filter(row => row.source === option.name) };
  };
  const change = (subject: PcBuild, ...chosen: (typeof arcana)[]) => previewAcquire(
    { build: subject, entity: runeguardTamsin.entity, previous: subject }, [{ optionId: option.id, featureId, classId: runeguardClass, editing: true }],
    { ticks: {}, choices: { [`${option.id}@${runeguardClass}@${featureId}`]: { "skill-1": { picks: picked(...chosen)[0].selections, dirty: true } } } }, options);
  const take = (subject: PcBuild, ...chosen: (typeof arcana)[]) =>
    acquireAsServer(subject, runeguardTamsin.entity, change(subject, ...chosen).requests, options.options);

  test("is answered on its level with the chosen skills, and one of them can be changed", () => {
    expect(opened(empty)).toMatchObject({ open: [{ stop: "level:3" }], answered: [] });
    const saved = take(empty, arcana, history);
    expect(saved.skills).toMatchObject({ arcana: { rank: "expertise" }, history: { rank: "expertise" } });
    expect(opened(saved)).toMatchObject({ open: [], answered: [{ stop: "level:3", values: ["Arcana", "History"], featureId }] });

    const next = change(saved, arcana, religion);
    expect(next.invalid).toBe(false);
    expect(next.requests.flatMap(request => request.keys)).toEqual([`${option.id}:skill:choice.skill-1.skill:religion`, `${option.id}:skill:choice.skill-1.skill:religion.expertise`]);
  });

  test("a skill a later level asks for is answered on that level, and the question of a package on none", () => {
    const later: PcCatalogOptionDetail = {
      ...option, metadata: { groups: [{ id: "study", label: "Choose a study", alternatives: [{ id: "plain", label: "Plain" }, { id: "deep", label: "Deep" }] }] },
      choices: [{ kind: "skill", key: "skill-10", label: "Choose a skill", count: 1, level: 10, values: [religion] }],
    };
    const held: PcBuild = atLevel(10, { features: [...build.features, {
      id: featureId, name: option.name, category: "subclass", classId: runeguardClass, acquiredAtLevel: 3, paragraphs: [],
      choices: [{ key: "branch.study", selections: [{ key: "plain", label: "Plain" }] }, { key: "skill-10", selections: [{ key: religion.value, label: "Religion" }] }],
      source: { name: option.name, catalogId: option.id },
    }], skills: { ...build.skills, religion: { rank: "expertise" } } });
    const { answered } = openDecisions(held, runeguardTamsin.entity, { ...options, options: new Map([...options.options, [option.id, later]]) });
    expect(answered.filter(row => row.source === option.name)).toMatchObject([{ stop: "level:10", values: ["Religion"] }]);
  });

  test("a new pick of a skill that is at Expertise already still counts for nothing", () => {
    const expert: PcBuild = { ...empty, skills: { ...empty.skills, religion: { rank: "expertise" } } };
    const saved = take(expert, arcana, history);
    expect(change(saved, arcana, religion).requests.flatMap(request => request.keys)).toEqual([]);
  });
});
