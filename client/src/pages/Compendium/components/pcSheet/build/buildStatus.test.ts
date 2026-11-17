import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { AcquireCatalog } from "../features/acquireDraft.js";
import { RUNE_IDS, runeguard as runeguardOption, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { withFinishedOrigin } from "../testSupport/fixtures.js";
import { buildStatus, openDecisions } from "./buildStatus.js";

// Tamsin is a milestone Runeguard 3 with no level records. Her Origin has nothing left to choose (a background and a
// species from a book, Common and two languages), so these tests count only what her class and options leave open (D17).
const build = withFinishedOrigin(runeguardTamsin.build);
const runeguard = build.classes[0].id;
const play = (patch: Partial<PcPlayState> = {}): PcPlayState => ({ ...initialPcPlayState(), ...patch });
const atLevel = (level: number, patch: Partial<PcBuild> = {}): PcBuild =>
  ({ ...build, classes: [{ ...build.classes[0], level }], ...patch });

describe("which level a character may take", () => {
  test("a milestone character without a grant has nothing available", () => {
    const status = buildStatus(build, play());
    expect(status).toMatchObject({ total: 3, available: false, open: 0, custom: 0 });
    expect(status.nextLevel).toBeUndefined();
    expect(status.stops.map(stop => stop.kind)).toEqual(["untracked"]);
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
  test("a build without records is one untracked stop for all its levels", () => {
    expect(buildStatus(build, play()).stops).toEqual([
      { kind: "untracked", from: 1, to: 3, label: "Levels 1–3 (built before level tracking)" },
    ]);
  });

  test("records from level 4 leave levels 1–3 untracked, then one stop per recorded level", () => {
    const levels = [
      { level: 4, classId: runeguard, hp: { method: "average" as const, value: 7 } },
      { level: 5, classId: runeguard },
    ];
    const status = buildStatus(atLevel(5, { levels }), play({ grantedLevel: 6 }));
    expect(status.stops).toEqual([
      { kind: "untracked", from: 1, to: 3, label: "Levels 1–3 (built before level tracking)" },
      { kind: "recorded", level: 4, classId: runeguard, label: "Level 4 · Runeguard" },
      { kind: "recorded", level: 5, classId: runeguard, label: "Level 5 · Runeguard" },
      { kind: "next", level: 6, label: "Level 6" },
    ]);
  });

  test("records from level 2 leave level 1 alone untracked", () => {
    const levels = [2, 3].map(level => ({ level, classId: runeguard }));
    expect(buildStatus(atLevel(3, { levels }), play()).stops[0]).toEqual(
      { kind: "untracked", from: 1, to: 1, label: "Level 1 (built before level tracking)" },
    );
  });

  test("records from level 1 leave nothing untracked", () => {
    const levels = [1, 2, 3].map(level => ({ level, classId: runeguard }));
    expect(buildStatus(atLevel(3, { levels }), play()).stops.map(stop => stop.kind)).toEqual(["recorded", "recorded", "recorded"]);
  });

  test("a build without classes may take level 1 without a grant", () => {
    const status = buildStatus({ ...build, classes: [], startingClassId: undefined as PcClassId | undefined }, play());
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
const records = (levels: number[]) => levels.map(level => ({ level, classId: runeguardClass, hp: { method: "average" as const, value: 7 } }));
const open = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, catalog);
const where = (found: ReturnType<typeof open>) => found.decisions.map(decision => [decision.stop, decision.key]);

describe("open decisions and the stop each belongs to", () => {
  test("with records, a skipped level-1 skill choice is open on Level 1 and a skipped subclass on Level 3", () => {
    const found = open({ ...build, levels: records([1, 2, 3]) });
    expect(found.loading).toBe(false);
    expect(where(found)).toEqual([
      ["level:3", "level:3:subclass"],
      ["level:1", `level:1:line:${RUNE_IDS.runeguard}:skill:choice.skills`],
    ]);
    expect(buildStatus({ ...build, levels: records([1, 2, 3]) }, play(), found).open).toBe(2);
  });

  test("without records both are on the levels built before tracking", () => {
    expect(where(open(build)).map(([stop]) => stop)).toEqual(["untracked", "untracked"]);
  });

  test("records from level 3 leave the level-1 choice untracked and put the subclass on Level 3", () => {
    expect(where(open({ ...build, levels: records([3]) }))).toEqual([
      ["level:3", "level:3:subclass"],
      ["untracked", `untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`],
    ]);
  });

  test("a multiclass character without records gets every open line on the untracked stop", () => {
    const second = { ...build.classes[0], id: "runeguard-2" as PcClassId, level: 1 };
    const multiclass = { ...build, classes: [{ ...build.classes[0], level: 2 }, second] };
    expect(open(multiclass).decisions.every(decision => decision.stop === "untracked")).toBe(true);
  });

  test("an answered class choice is not open: the build holds the skills it gave (X35)", () => {
    const answered = { ...build, skills: { ...build.skills, athletics: { rank: "proficient" as const }, religion: { rank: "proficient" as const } } };
    expect(where(open(answered)).map(([, key]) => key)).toEqual(["untracked:subclass:" + runeguardClass]);
  });

  test("an Expertise answer on one of the class's skills keeps the class choice answered; a skill pick on it does not (N2)", () => {
    const skills = { ...build.skills, athletics: { rank: "expertise" as const }, religion: { rank: "proficient" as const } };
    const feature = (rank?: "expertise"): PcBuild["features"][number] => ({
      id: "feature-expertise" as PcBuild["features"][number]["id"], name: "Expertise", category: "class", paragraphs: [], source: { name: "Expertise" },
      choices: [{ key: "expertise-1", ...(rank ? { rank } : {}), selections: [{ key: "athletics", label: "Athletics" }] }],
    });
    const classChoice = `untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`;
    expect(where(open({ ...build, skills, features: [feature("expertise")] })).map(([, key]) => key)).not.toContain(classChoice);
    expect(where(open({ ...build, skills, features: [feature()] })).map(([, key]) => key)).toContain(classChoice);
  });

  test("a record saved without hit points keeps Hit points open on its level", () => {
    const levels = [...records([1, 2]), { level: 3, classId: runeguardClass }];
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

// ─── 08-R1: what another held option gives outright is not a pick ───────────────

const ORIGIN_IDS = { wayfarer: 701, alert: 702, human: 703, lucky: 704 } as const;
const originOption = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail => ({
  source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], metadata: {}, choices: [], references: [], ...detail,
});
const alert = originOption({ id: ORIGIN_IDS.alert, kind: "feat", name: "Alert" });
const lucky = originOption({ id: ORIGIN_IDS.lucky, kind: "feat", name: "Lucky" });
/** A background that gives Stealth and Athletics and the Alert feat outright. */
const wayfarer = originOption({
  id: ORIGIN_IDS.wayfarer, kind: "background", name: "Wayfarer",
  metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "skill", value: "athletics", label: "Athletics" }] },
  references: [{ relation: "grant", option: { id: alert.id, kind: "feat", name: "Alert", source: "IRONVALE", origin: "homebrew" } }],
});
/** A species that asks for any one skill and one origin feat. */
const human = originOption({
  id: ORIGIN_IDS.human, kind: "species", name: "Human",
  choices: [
    { kind: "skill", key: "skillful", label: "Skillful", count: 1, values: [] },
    { kind: "feat", key: "versatile", label: "Versatile", count: 1, filter: { families: ["O"] } },
  ],
});
// The class asks no skills here, so the only skills held are the background's.
const origins = catalogOf([runeguardOption, runeSight, runeWard, runicSurge, wayfarer, alert, human, lucky]);
const featHeld = (option: PcCatalogOptionDetail, id: string) => ({
  id: id as PcBuild["features"][number]["id"], name: option.name, category: "feat" as const, choices: [], paragraphs: [],
  source: { name: option.name, book: "IRONVALE", catalogId: option.id, catalogRevision: 1 },
});
/** A Human Wayfarer Runeguard holding the background's two skills and Alert, and nothing else. */
const humanWayfarer = (patch: Partial<PcBuild> = {}): PcBuild => ({
  ...build,
  species: { name: "Human", catalogId: ORIGIN_IDS.human },
  background: { name: "Wayfarer", catalogId: ORIGIN_IDS.wayfarer },
  skills: { stealth: { rank: "proficient" }, athletics: { rank: "proficient" } },
  features: [...build.features, featHeld(alert, "feature-alert")],
  ...patch,
});
const originKeys = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, origins).decisions
  .filter(decision => decision.stop === "origin").map(decision => decision.key);

describe("an origin choice is not answered by what another held option gives (08-R1)", () => {
  test("a Human's any-skill and feat choices stay open beside a background that gives skills and a feat", () => {
    expect(originKeys(humanWayfarer())).toEqual([
      `origin:line:${ORIGIN_IDS.human}:skill:choice.skillful`,
      `origin:line:${ORIGIN_IDS.human}:feature:choice.versatile`,
    ]);
  });

  test("they read answered once a skill and a feat beyond the background's are held", () => {
    const answered = humanWayfarer();
    expect(originKeys({
      ...answered,
      skills: { ...answered.skills, perception: { rank: "proficient" } },
      features: [...answered.features, featHeld(lucky, "feature-lucky")],
    })).toEqual([]);
  });

  test("a class skill choice whose list overlaps the background's skills is open until the class's own picks are held", () => {
    const overlap = { ...runeguardWithChoices, choices: [{ ...SKILLS, values: [...SKILLS.values, { value: "stealth", label: "Stealth" }] }] };
    const catalogWith = catalogOf([overlap, runeSight, runeWard, runicSurge, wayfarer, alert, human, lucky]);
    const classKeys = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, catalogWith).decisions.map(decision => decision.key);
    // Stealth and Athletics come from the background, so the class's two picks are not held yet.
    expect(classKeys(humanWayfarer())).toContain(`untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`);
    const answered = humanWayfarer();
    expect(classKeys({ ...answered, skills: { ...answered.skills, insight: { rank: "proficient" }, religion: { rank: "proficient" } } }))
      .not.toContain(`untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`);
  });
});

describe("skill, proficiency and feat choices are judged together over what no option gives outright (08-R1)", () => {
  const fighterCatalog = catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, wayfarer, alert, human, lucky]);
  const keys = (subject: PcBuild) => openDecisions(subject, runeguardTamsin.entity, fighterCatalog).decisions.map(decision => decision.key);
  const classChoice = `untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`;
  const skillful = `origin:line:${ORIGIN_IDS.human}:skill:choice.skillful`;
  const versatile = `origin:line:${ORIGIN_IDS.human}:feature:choice.versatile`;
  const withSkills = (...skills: string[]) => {
    const base = humanWayfarer();
    return { ...base, skills: { ...base.skills, ...Object.fromEntries(skills.map(skill => [skill, { rank: "proficient" as const }])) } };
  };

  test("a Human with the class's two skill picks held and Skillful skipped reads Skillful open and the class choice answered", () => {
    const found = keys(withSkills("insight", "religion"));
    expect(found).not.toContain(classChoice);
    expect(found).toContain(skillful);
    expect(keys(withSkills("insight", "religion", "perception"))).not.toContain(skillful);
  });

  test("a species pick from the class's list does not answer the class's skipped pick", () => {
    // The class asks one skill of three; the species asks one of two, and the build holds only Insight.
    const keen = { ...human, choices: [{ kind: "skill" as const, key: "keen", label: "Keen senses", count: 1, values: [{ value: "insight", label: "Insight" }, { value: "perception", label: "Perception" }] }] };
    const oneSkill = { ...runeguardWithChoices, choices: [{ ...SKILLS, count: 1 }] };
    const found = openDecisions(withSkills("insight"), runeguardTamsin.entity, catalogOf([oneSkill, runeSight, runeWard, runicSurge, wayfarer, alert, keen, lucky]))
      .decisions.map(decision => decision.key);
    expect(found).toContain(classChoice);
    expect(found).not.toContain(`origin:line:${ORIGIN_IDS.human}:skill:choice.keen`);
  });

  test("a feat picked through another feature's choice does not answer the origin-feat choice", () => {
    const base = humanWayfarer();
    const style = {
      id: "feature-style" as PcBuild["features"][number]["id"], name: "Fighting Style", category: "class" as const, paragraphs: [],
      source: { name: "Fighting Style", book: "IRONVALE" },
      choices: [{ key: "style", selections: [{ key: "lucky", label: "Lucky", catalogId: lucky.id }] }],
    };
    expect(keys({ ...base, features: [...base.features, style, featHeld(lucky, "feature-lucky")] })).toContain(versatile);
    expect(keys({ ...base, features: [...base.features, featHeld(lucky, "feature-lucky")] })).not.toContain(versatile);
  });
});

describe("a half-answered choice reopens with the picks no other claim holds (F2-R1)", () => {
  test("the class's two-skill choice holding one pick keeps it; fixed lines, another answered choice and a feature pick keep theirs", () => {
    const base = humanWayfarer();
    // Religion is a feature's pick; Insight and Perception are left for Skillful (any skill) and the class's half answer.
    const lore = {
      id: "feature-lore" as PcBuild["features"][number]["id"], name: "Old Lore", category: "class" as const, paragraphs: [],
      source: { name: "Old Lore", book: "IRONVALE" }, choices: [{ key: "lore", selections: [{ key: "religion", label: "Religion" }] }],
    };
    const subject = {
      ...base, features: [...base.features, lore],
      skills: { ...base.skills, insight: { rank: "proficient" as const }, perception: { rank: "proficient" as const }, religion: { rank: "proficient" as const } },
    };
    const found = openDecisions(subject, runeguardTamsin.entity, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, wayfarer, alert, human, lucky]));
    const classChoice = found.decisions.find(decision => decision.key === `untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`);
    expect(classChoice?.kind === "line" && classChoice.item.partial).toEqual({ skills: [{ key: "insight", label: "Insight" }] });
    expect(found.decisions.map(decision => decision.key)).not.toContain(`origin:line:${ORIGIN_IDS.human}:skill:choice.skillful`);
    expect(found.answered.find(answer => answer.choice?.key === "skillful")?.values).toEqual(["Perception"]);
  });

  test("a choice none of whose values is left over reopens with no picks", () => {
    const found = openDecisions(humanWayfarer(), runeguardTamsin.entity, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, wayfarer, alert, human, lucky]));
    const classChoice = found.decisions.find(decision => decision.key === `untracked:line:${RUNE_IDS.runeguard}:skill:choice.skills`);
    expect(classChoice?.kind === "line" ? classChoice.item.partial : "missing").toBeUndefined();
  });
});

describe("a feat the text only mentions is a pick, not a grant (X40)", () => {
  test("a Human who takes Skilled through Versatile, whose text recommends Skilled, reads Versatile answered", () => {
    const mentioning = { ...human, references: [{ relation: "mention" as const, option: { id: lucky.id, kind: "feat" as const, name: "Lucky", source: "IRONVALE", origin: "homebrew" as const } }] };
    const catalogWith = catalogOf([runeguardOption, runeSight, runeWard, runicSurge, wayfarer, alert, mentioning, lucky]);
    const versatile = `origin:line:${ORIGIN_IDS.human}:feature:choice.versatile`;
    const base = humanWayfarer();
    const taken = { ...base, skills: { ...base.skills, perception: { rank: "proficient" as const } }, features: [...base.features, featHeld(lucky, "feature-lucky")] };
    expect(openDecisions(taken, runeguardTamsin.entity, catalogWith).decisions.map(decision => decision.key)).not.toContain(versatile);
    // A grant, by contrast, is the species' own and answers nothing.
    const granting = { ...human, references: [{ ...mentioning.references[0], relation: "grant" as const }] };
    const catalogGranting = catalogOf([runeguardOption, runeSight, runeWard, runicSurge, wayfarer, alert, granting, lucky]);
    expect(openDecisions(taken, runeguardTamsin.entity, catalogGranting).decisions.map(decision => decision.key)).toContain(versatile);
  });
});

describe("a feat taken at an Ability Score Improvement level answers that line only (09-U4)", () => {
  test("it does not answer an origin's open feat choice, while a feat taken any other way does", () => {
    const mentioning = { ...human, references: [{ relation: "mention" as const, option: { id: lucky.id, kind: "feat" as const, name: "Lucky", source: "IRONVALE", origin: "homebrew" as const } }] };
    const catalogWith = catalogOf([runeguardOption, runeSight, runeWard, runicSurge, wayfarer, alert, mentioning, lucky]);
    const versatile = `origin:line:${ORIGIN_IDS.human}:feature:choice.versatile`;
    const base = humanWayfarer();
    const withFeat = (id: string): PcBuild => ({
      ...base, skills: { ...base.skills, perception: { rank: "proficient" as const } }, features: [...base.features, featHeld(lucky, id)],
    });
    const keysOf = (subjectBuild: PcBuild) => openDecisions(subjectBuild, runeguardTamsin.entity, catalogWith).decisions.map(decision => decision.key);
    expect(keysOf(withFeat("feature-feat-at-level-4"))).toContain(versatile);
    expect(keysOf(withFeat("feature-lucky"))).not.toContain(versatile);
  });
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
    ...atLevel(4, { features: [...build.features, ...features], levels: [1, 2, 3, 4].map(level => ({ level, classId: runeguard, hp: { method: "average" as const, value: 6 } })) }),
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
    species: { name: "Elf", catalogId: ELF }, training: { ...build.training, languages: ["Common"] }, ...patch,
  });
  const found = (subject: PcBuild, catalogWith = elfCatalog) => openDecisions(subject, runeguardTamsin.entity, catalogWith);
  /** Each open decision on Origin: a row of its own by its key, a plan line by its choice. */
  const named = (subject: PcBuild, catalogWith = elfCatalog) => found(subject, catalogWith).decisions.filter(decision => decision.stop === "origin")
    .map(decision => decision.kind === "origin" ? decision.row : decision.kind === "line" ? `line:${decision.choice?.key ?? decision.line.key}` : decision.key);
  const total = (subject: PcBuild) => buildStatus(subject, play(), found(subject)).open;

  test("a confirmed Elf with nothing else answered has four: its lineage, its skill, Languages and Ability scores", () => {
    expect(named(confirmedElf())).toEqual(["languages", "scores", "line:lineage", "line:skill-1"]);
    expect(total(confirmedElf())).toBe(4);
  });

  test("each answer saved takes one off, and a half answer stays one", () => {
    // One standard language of two is half answered: Languages is still one open row.
    expect(named(confirmedElf({ training: { ...build.training, languages: ["Common", "Dwarvish"] } }))).toEqual(["languages", "scores", "line:lineage", "line:skill-1"]);
    const languages = { training: { ...build.training, languages: ["Common", "Dwarvish", "Giant"] } };
    expect(total(confirmedElf(languages))).toBe(3);
    const scores = { ...languages, originScores: { method: "array" as const, base: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 } } };
    expect(total(confirmedElf(scores))).toBe(2);
    const skill = { ...scores, skills: { perception: { rank: "proficient" as const } } };
    expect(named(confirmedElf(skill))).toEqual(["line:lineage"]);
    const lineage = { ...skill, features: [featHeld(highElf, "feature-high-elf")] };
    expect(total(confirmedElf(lineage))).toBe(0);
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
    // Saved as Origin saves a lineage picked on its row: a species feature named as the build's lineage, taken before any level.
    const held = confirmedElf({ lineage: "High Elf", features: [{ ...featHeld(oneChoice, "feature-high-elf"), category: "species" }] });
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
  /** Saved as Origin saves a lineage picked on its row: a species feature named as the build's lineage, taken before any level. */
  const heldHighElf = (choices: PcBuild["features"][number]["choices"] = []) => ({ ...featHeld(castingHighElf, "feature-high-elf"), category: "species" as const, choices });
  const languagesDone = { training: { ...build.training, languages: ["Common", "Dwarvish", "Giant"] } };
  const castingKey = "origin:choice:feature-high-elf:spellcasting-ability";

  test("P6-N1b: a held lineage's spellcasting ability is an Origin row in place of its spells line, and stays one once its spells were added without it", () => {
    const held = confirmedElf({ ...languagesDone, lineage: "High Elf", skills: { perception: { rank: "proficient" } }, features: [heldHighElf()] });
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

  test("P6-N2: a player's sheet keeps a hidden lineage without its catalog link; it still answers the lineage, and a typed feature does not", () => {
    // The server drops the id of an option the viewer cannot see, and keeps its name and book (pcSheetView redactOrigin).
    const redacted = { ...featHeld(highElf, "feature-high-elf"), category: "species" as const, source: { name: "High Elf", book: "IRONVALE" } };
    const playerElf = { ...elf, choices: elf.choices.map(choice => choice.kind === "lineage" ? { ...choice, options: [] } : choice) };
    const playerCatalog: AcquireCatalog = { options: new Map([...catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, playerElf]).options]), failed: new Set([HIGH_ELF]) };
    const held = confirmedElf({ ...languagesDone, lineage: "High Elf", features: [redacted] });
    expect(named(held, playerCatalog)).toEqual(["scores", "line:skill-1"]);
    expect(found(held, playerCatalog).answered.find(entry => entry.choice?.kind === "lineage")?.values).toEqual(["High Elf"]);
    // A feature the player typed under that name has no book: the name stays only named, and open (P5c-R1).
    const typed = confirmedElf({ ...languagesDone, lineage: "High Elf", features: [{ ...redacted, source: { name: "High Elf" } }] });
    expect(named(typed, playerCatalog)).toEqual(["scores", "line:lineage", "line:skill-1"]);
  });

  test("P6-N6: scores nobody chose stay open after a class level; typed scores, or chosen ones, are kept", () => {
    const leveled = { ...languagesDone, lineage: "High Elf", features: [{ ...featHeld(highElf, "feature-high-elf"), category: "species" as const }],
      skills: { perception: { rank: "proficient" as const } }, classes: build.classes, startingClassId: build.startingClassId };
    const scoresOpen = (subject: PcBuild, scores: Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>) =>
      openDecisions(subject, { ...runeguardTamsin.entity, abilityScores: scores }, elfCatalog).decisions.some(decision => decision.kind === "origin" && decision.row === "scores");
    const untouched = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    expect(scoresOpen(confirmedElf(leveled), untouched)).toBe(true);
    // The species' +1 to Strength was applied to untouched scores: still nobody chose them.
    const increased = originOption({ ...elf, metadata: { abilityIncreases: [{ ability: "str", amount: 1 }] } });
    const withIncrease = confirmedElf({ ...leveled, species: { name: "Elf", catalogId: ELF, applied: ["fixed.str"] } });
    expect(openDecisions(withIncrease, { ...runeguardTamsin.entity, abilityScores: { ...untouched, str: 11 } }, catalogOf([runeguardWithChoices, runeSight, runeWard, runicSurge, increased, highElf]))
      .decisions.some(decision => decision.kind === "origin" && decision.row === "scores")).toBe(true);
    // Typed before Origin (one score off the default), or chosen at Origin: kept, as before (p4e-R7, D17).
    expect(scoresOpen(confirmedElf(leveled), { ...untouched, int: 16 })).toBe(false);
    expect(scoresOpen(confirmedElf({ ...leveled, originScores: { method: "manual", base: untouched } }), untouched)).toBe(false);
    // Before any class level, scores nobody chose are open too.
    expect(scoresOpen(confirmedElf({ ...leveled, classes: [], startingClassId: undefined }), untouched)).toBe(true);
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
