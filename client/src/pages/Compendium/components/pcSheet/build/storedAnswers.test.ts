import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcWithoutLostPicks } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import type { AcquireCatalog } from "../features/acquireDraft.js";
import { removeFeature } from "../features/buildChanges.js";
import { gmContext } from "../testSupport/fixtures.js";
import { acquireAsServer, realOption, realOptions, realSheet } from "../testSupport/realShapes.js";
import { buildStatus, decisionsOn, isOriginFeature, openDecisions, stopKey, type StopKey } from "./buildStatus.js";

// Step 10-r7: a class's, subclass's, species' or background's answers are stored on it, and the stops read them before
// any inference. These cases are the wrong attributions the matching made (P5-U3, P5-U4, X43, F2-R2, F2-R3, X42), each
// on characters saved through the real build save and read back by the real player read (`realShapes`).

const options = realOptions();
const catalogOf = (from: ReadonlyMap<number, PcCatalogOptionDetail> = options): AcquireCatalog => ({ options: from, failed: new Set() });
const BARD = realOption("class", "Bard").id;
const SKILLED = realOption("feat", "Skilled");
const MUSICIAN = realOption("feat", "Musician");
const CLASS = "class-1" as PcClassId;

/** What the Build view reads from a sheet: its open decisions, answered rows and the track's counts. */
function read(sheet: PcSheet, build: PcBuild = sheet.build, catalog = catalogOf()) {
  const found = openDecisions(build, sheet.entity, catalog);
  expect(found.loading).toBe(false);
  const status = buildStatus(build, sheet.play, found);
  return { found, status };
}
type Read = ReturnType<typeof read>;

/** The answer a stop shows for one choice of one option, or undefined when that choice is not answered there. */
const answered = ({ found }: Read, stop: StopKey, source: string, key: string) =>
  found.answered.find(entry => entry.stop === stop && entry.source === source && entry.choice?.key === key)?.values;
/** The open decision a stop shows for one choice of one option. */
const open = ({ found }: Read, stop: StopKey, source: string, key: string) =>
  found.decisions.find(decision => decision.stop === stop && "source" in decision && decision.source === source && "choice" in decision && decision.choice?.key === key);

/** D17: each open decision is counted once, on a stop the track draws, and the sheet's total is the sum of its stops. */
function countsOnce({ status }: Read) {
  const keys = status.decisions.map(decision => decision.key);
  expect(new Set(keys).size).toBe(keys.length);
  const stops: StopKey[] = ["origin", ...status.stops.flatMap(stop => stopKey(stop) ?? [])];
  expect(stops.reduce((sum, stop) => sum + decisionsOn(status, stop).length, 0)).toBe(status.open);
}

const viewers = [["a player", (name: "humanBard" | "bountyHunterMonk") => realSheet(name)], ["the GM", (name: "humanBard" | "bountyHunterMonk") => realSheet(name, gmContext())]] as const;

describe("P5-U3: each skill choice reads the skills it was given", () => {
  test.each(viewers)("a Human Entertainer Bard read by %s: Persuasion is Human's, Deception, Insight and Stealth are the Bard's", (_viewer, sheetOf) => {
    const sheet = sheetOf("humanBard");
    const view = read(sheet);
    expect(answered(view, "origin", "Human", "skill-1")).toEqual(["Persuasion"]);
    expect(answered(view, "level:1", "Bard", "starting-skill-1")).toEqual(["Deception", "Insight", "Stealth"]);
    expect(answered(view, "origin", "Human", "feats-1")).toEqual(["Alert"]);
    countsOnce(view);
  });
});

describe("P5-U4: a half-answered skill choice stays half answered after a reload", () => {
  test.each(viewers)("an Urban Bounty Hunter Monk read by %s: Stealth is the background's, Athletics the Monk's, each 1 of 2", (_viewer, sheetOf) => {
    const sheet = sheetOf("bountyHunterMonk");
    const view = read(sheet);
    const monk = open(view, "level:1", "Monk", "starting-skill-1");
    const background = open(view, "origin", "Urban Bounty Hunter", "skill-1");
    expect(monk?.kind === "line" && monk.item.partial?.["starting-skill-1"]).toEqual([{ key: "athletics", label: "Athletics" }]);
    expect(background?.kind === "line" && background.item.partial?.["skill-1"]).toEqual([{ key: "stealth", label: "Stealth" }]);
    expect(answered(view, "level:1", "Monk", "starting-skill-1")).toBeUndefined();
    expect(answered(view, "origin", "Urban Bounty Hunter", "skill-1")).toBeUndefined();
    countsOnce(view);
  });
});

// A Bard whose class asks for a feat at Level 1 and again at Level 2, from the same list (the catalog's own feat choice
// shape, as Human's): the case X43 found with two choices that share a feat.
const FEAT_AT = (level: number): PcCatalogChoice => ({ key: `feat-at-${level}`, kind: "feat", count: 1, label: "Choose feats", level, filter: { families: ["O"] } });
const twoFeatBard = (): PcCatalogOptionDetail => {
  const bard = realOption("class", "Bard");
  return { ...bard, choices: [...bard.choices, FEAT_AT(1), FEAT_AT(2)] };
};
const withOption = (option: PcCatalogOptionDetail) => new Map([...options, [option.id, option]]);

/** The Human Bard taken to Bard 2, its Level 2 record saved with hit points, as the Level stop saves a level. */
const atBard2 = (build: PcBuild): PcBuild => ({
  ...build, classes: build.classes.map(entry => ({ ...entry, level: 2 })),
  levels: [...build.levels ?? [], { level: 2, classId: CLASS, hp: { method: "average", value: 5 }, spells: [] }],
});

/** The keys of a plan's lines for one choice's picks, as the client sends them for its answer. */
const pickKeys = (option: PcCatalogOptionDetail, build: PcBuild, sheet: PcSheet, selections: PcFeatureChoice[]) =>
  resolveAcquirePlan(option, { build, entity: sheet.entity, classId: CLASS, characterLevel: 2, selections }).lines
    .filter(line => line.apply && !line.alreadyPresent && selections.some(answer => line.key.includes(`choice.${answer.key}.`))).map(line => line.key);

describe("X43: two feat choices that share a feat each read their own answer", () => {
  test("answering Level 2's while Level 1's is open shows Level 1 open and Level 2 answered", () => {
    const sheet = realSheet("humanBard");
    const bard = twoFeatBard();
    const build = atBard2(sheet.build);
    const selections: PcFeatureChoice[] = [{ key: "feat-at-2", selections: [{ key: `new-${SKILLED.id}`, label: SKILLED.name, catalogId: SKILLED.id }] }];
    const request: PcAcquireRequest = { optionId: BARD, classId: CLASS, classLevel: 2, selections, keys: pickKeys(bard, build, sheet, selections) };
    const saved = acquireAsServer(build, sheet.entity, [request], withOption(bard));
    expect(saved.features.find(feature => feature.source.catalogId === SKILLED.id)?.from).toEqual({ ref: `class:${CLASS}`, choice: "feat-at-2" });

    const view = read(sheet, saved, catalogOf(withOption(bard)));
    expect(open(view, "level:1", "Bard", "feat-at-1")).toBeDefined();
    expect(answered(view, "level:1", "Bard", "feat-at-1")).toBeUndefined();
    expect(answered(view, "level:2", "Bard", "feat-at-2")).toEqual(["Skilled"]);
    expect(open(view, "level:2", "Bard", "feat-at-2")).toBeUndefined();
    expect(answered(view, "origin", "Human", "feats-1")).toEqual(["Alert"]);
    countsOnce(view);
  });
});

describe("F2-R2: a feat added in Features does not become an Origin feat", () => {
  test("a Musician placed automatically beside a Human whose feat is Alert is not Origin's, and answers no Origin choice", () => {
    const sheet = realSheet("humanBard");
    // The background is Urban Bounty Hunter now, so the held Musician is the one the player added in Features
    // (automatic placement: no level), not the Entertainer's.
    const musician = sheet.build.features.find(feature => feature.source.catalogId === MUSICIAN.id)!;
    expect(musician.acquiredAtLevel).toBeUndefined();
    const build: PcBuild = { ...sheet.build, background: pcBuildOrigin(realOption("background", "Urban Bounty Hunter")) };

    expect(isOriginFeature(build, musician, options)).toBe(false);
    const view = read(sheet, build);
    // It asks only its own instrument, which D17 counts at Origin (10r7-R3), and Origin lists nothing it answered.
    expect(view.found.decisions.flatMap(decision => "source" in decision && decision.source === "Musician" ? [decision.choice?.key] : []))
      .toEqual(["tool-1-anyMusicalInstrument"]);
    expect(view.found.answered.filter(entry => entry.source === "Musician")).toEqual([]);
    expect(answered(view, "origin", "Human", "feats-1")).toEqual(["Alert"]);
  });
});

describe("10r7-R1: a feature acquired for a choice and removed in Features reopens that choice", () => {
  test.each(viewers)("Alert removed from a Human Entertainer Bard read by %s: Human's feat is open at Origin, its skill stays answered", (_viewer, sheetOf) => {
    const sheet = sheetOf("humanBard");
    const alert = sheet.build.features.find(feature => feature.name === "Alert")!;
    expect(alert.from).toEqual({ ref: "species", choice: "feats-1" });
    // The Features tab's Remove feature, then the build save, which drops the pick its answer held (`pcBuildResolver.build`).
    const saved = pcWithoutLostPicks(sheet.build, removeFeature(sheet.build, alert.id));
    const view = read(sheet, saved);
    expect(answered(view, "origin", "Human", "feats-1")).toBeUndefined();
    expect(open(view, "origin", "Human", "feats-1")).toBeDefined();
    expect(answered(view, "origin", "Human", "skill-1")).toEqual(["Persuasion"]);
    expect(view.status.open).toBe(read(sheet).status.open + 1);
    countsOnce(view);
  });
});

describe("10r7-R3 (D17): a feature taken with no level puts its open decisions on Origin, so the total is the sum of the drawn stops", () => {
  /** The open decisions a feature's own source puts on the sheet, each with its stop. */
  const asked = ({ found }: Read, source: string) => found.decisions.flatMap(decision => "source" in decision && decision.source === source ? [decision.stop] : []);

  test("a Musician kept after its Entertainer was replaced: its instrument is asked at Origin, not on an undrawn stop", () => {
    const sheet = realSheet("humanBard");
    const build: PcBuild = { ...sheet.build, background: pcBuildOrigin(realOption("background", "Urban Bounty Hunter")) };
    const view = read(sheet, build);
    expect(asked(view, "Musician")).toEqual(["origin"]);
    countsOnce(view);
  });

  test("a feat added in Features before any class: its open choice is asked at Origin and counted once", () => {
    const sheet = realSheet("highElfHeld");
    expect(sheet.build.classes).toEqual([]);
    const build = acquireAsServer(sheet.build, sheet.entity, [{ optionId: MUSICIAN.id, keys: [`${MUSICIAN.id}:feature:${MUSICIAN.id}`] }], options);
    const musician = build.features.find(feature => feature.source.catalogId === MUSICIAN.id);
    expect(musician).toBeDefined();
    expect(musician?.acquiredAtLevel).toBeUndefined();
    const view = read(sheet, build);
    expect(asked(view, "Musician")).toEqual(["origin"]);
    countsOnce(view);
  });
});

describe("10r7-R6 (D17): a class feature added after a later level was taken asks its decisions on a drawn stop", () => {
  test("the Bard's Level 2 Expertise filled in on a Bard 3: its choice is asked at Level 2, and the total is the sum of the drawn stops", () => {
    const sheet = realSheet("humanBard");
    const bard = realOption("class", "Bard");
    const expertise = realOption("classFeature", "Expertise");
    const atBard3: PcBuild = { ...atBard2(sheet.build), classes: sheet.build.classes.map(entry => ({ ...entry, level: 3 })),
      levels: [...atBard2(sheet.build).levels ?? [], { level: 3, classId: CLASS, hp: { method: "average", value: 5 }, spells: [] }] };
    // The hole filled from a later stop: the class's line is acquired with no class level, as the client sends it.
    const build = acquireAsServer(atBard3, sheet.entity, [{ optionId: bard.id, classId: CLASS, keys: [`${bard.id}:feature:${expertise.id}`] }], options);
    const held = build.features.find(feature => feature.source.catalogId === expertise.id);
    expect(held).toMatchObject({ classId: CLASS, level: 2 });
    expect(held?.acquiredAtLevel).toBeUndefined();

    const view = read(sheet, build);
    const stops = view.found.decisions.flatMap(decision => "source" in decision && decision.source === expertise.name ? [decision.stop] : []);
    expect(stops).toEqual(["level:2"]);
    countsOnce(view);
  });
});

describe("F2-R3: an Expertise answer lists only the skills it raised", () => {
  test("a Bard asked for Expertise at Level 1 and at Level 2 reads Persuasion at 1 and Deception at 2, not both at each", () => {
    const sheet = realSheet("humanBard");
    // The real Expertise feature's choice, asked by the class itself once at each level (a class's own Expertise answer
    // is not a feature's, so the preview's eligibility does not tell the two apart).
    const [own] = realOption("classFeature", "Expertise").choices;
    if (own.kind !== "expertise") throw new Error("The real Expertise feature asks no Expertise choice");
    const at = (level: number): PcCatalogChoice => ({ ...own, key: `expertise-at-${level}`, count: 1, level });
    const bard = { ...realOption("class", "Bard"), choices: [...realOption("class", "Bard").choices, at(1), at(2)] };
    const answer = (build: PcBuild, key: string, skill: string, label: string) => {
      const selections: PcFeatureChoice[] = [{ key, rank: "expertise", selections: [{ key: skill, label }] }];
      return acquireAsServer(build, sheet.entity, [{ optionId: BARD, classId: CLASS, classLevel: 2, selections, keys: pickKeys(bard, build, sheet, selections) }], withOption(bard));
    };
    const saved = answer(answer(atBard2(sheet.build), "expertise-at-1", "persuasion", "Persuasion"), "expertise-at-2", "deception", "Deception");
    expect([saved.skills.persuasion?.rank, saved.skills.deception?.rank]).toEqual(["expertise", "expertise"]);

    const view = read(sheet, saved, catalogOf(withOption(bard)));
    expect(answered(view, "level:1", "Bard", "expertise-at-1")).toEqual(["Persuasion"]);
    expect(answered(view, "level:2", "Bard", "expertise-at-2")).toEqual(["Deception"]);
    countsOnce(view);
  });
});

describe("X42: an outside feat deleted while its note stands leaves another feat choice alone", () => {
  test("the Bard's Level 1 feat answered outside its list, that feat since deleted: Human's feat stays answered with Alert", () => {
    const sheet = realSheet("humanBard");
    const build: PcBuild = {
      ...atBard2(sheet.build),
      // The outside pick's feature was deleted from the Features tab; its note stands.
      customNotes: [{ decision: `level:1:line:${BARD}:feature:choice.feat-at-1`, kind: "outsideList", label: "Bard · Choose feats: a feat from elsewhere" }],
    };
    const view = read(sheet, build, catalogOf(withOption(twoFeatBard())));
    expect(answered(view, "origin", "Human", "feats-1")).toEqual(["Alert"]);
    expect(open(view, "origin", "Human", "feats-1")).toBeUndefined();
    expect(open(view, "level:1", "Bard", "feat-at-1")).toBeUndefined();
    expect(answered(view, "level:1", "Bard", "feat-at-1")).toBeUndefined();
    expect(view.found.setAside.map(decision => decision.key)).toEqual([`level:1:line:${BARD}:feature:choice.feat-at-1`]);
    expect(open(view, "level:2", "Bard", "feat-at-2")).toBeDefined();
    countsOnce(view);
  });

  test("P8-speed: a Dragonborn (Red) and a High Elf with walk speed raised to 40 open no walk decision", () => {
    for (const name of ["dragonbornRed", "highElfHeld"] as const) {
      const sheet = realSheet(name);
      expect(sheet.build.species?.applied).toContain("speed.walk.30");
      const raised = { ...sheet, entity: { ...sheet.entity, speeds: { ...sheet.entity.speeds, walk: 40 } } };
      const view = read(raised, sheet.build);
      expect(view.found.decisions.filter(decision => decision.kind === "line" && decision.line.kind === "speed")).toEqual([]);
      expect(raised.entity.speeds.walk).toBe(40);
      countsOnce(view);
    }
  });
});
