import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity, PcCatalogReference } from "shared/DTO/pcCatalog/types.js";
import type { PcChange, PcChangeInput, PcChangePlan } from "shared/DTO/pcSheets/changePlan.js";
import type {
  PcAbility, PcAttack, PcAttackId, PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcLevelRecord, PcManualPoolId, PcPlayState, PcPoolDefinition,
  PcInventoryRow, PcPoolId, PcSpellId, PcSpellSource, PcSpellSourceId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { pcBuildOrigin, pcCatalogOrigin, pcWithOriginAnswers, type PcAcquireContext } from "./pcAcquire/origins.js";
import { pcPriorRanks, pcUnownedLines } from "./pcAcquire/marks.js";
import { pcReconcileTraits } from "./pcAcquire/traits.js";
import { pcTrainingClaims, resolveAcquirePlan } from "./pcAcquire/plan.js";
import { applyAcquireLines } from "./pcAcquire/apply.js";
import {
  answersThroughLevel, outsideFeatureId, pcAcquiredTrim, pcPlanUnprepared, pcWithoutLostAwards, pcWithoutReleasedTraining, pcConstitutionHitPoints, pcSpeciesThroughLevel, pcWithMovedOutsidePicks, resolveChangePlan,
} from "./pcChangePlan.js";
import { asiFeatId, pcTotalLevel } from "./pcLevels.js";
import { pcTrainingKey } from "./pcTraining.js";
import { pcExcessPreparations, pcSpellMark } from "./pcSpellGrants.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, validatePcBuild } from "./pcSheet.js";
import { PC_ARMOR_FORMULAS, pcDerivedSize, pcHitPointBonus, pcVitalEffects, pcWithRebasedCovered } from "./pcVitals.js";
import { pcFeatureDice } from "./pcFeatureDice.js";

// ─── Catalog ──────────────────────────────────────────────────────────────────

const identity = ({ id, kind, name, source, origin, level }: PcCatalogOptionDetail): PcCatalogOptionIdentity =>
  ({ id, kind, name, source, origin, ...(level !== undefined ? { level } : {}) });
const option = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail => ({
  id, kind, name, source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: `${name}: rules.` }], metadata: {}, choices: [], references: [], ...patch,
});
const gains = (level: number, target: PcCatalogOptionDetail): PcCatalogReference => ({ relation: "progression", option: identity(target), level });
const feature = (id: number, name: string, level: number, kind: PcCatalogOptionDetail["kind"] = "classFeature") => option(id, kind, name, { level });

// The Runeguard of the client's acquire fixtures (testSupport/acquireFixtures.ts): a homebrew d12 half caster.
const runeSight = feature(211, "Rune Sight", 1);
const runeWard = feature(213, "Rune Ward", 3);
const runicSurge = feature(214, "Runic Surge", 4);
const runeguard = option(201, "class", "Runeguard", {
  metadata: {
    hitDie: { count: 1, faces: 12 }, savingThrows: ["con", "wis"], subclassEntryLevel: 3,
    spellcasting: { ability: "wis", progression: "half", preparation: "prepared" },
    resources: [{ key: "rune-charges", label: "Rune Charges", capacity: { kind: "formula", by: "classLevel", factor: 2 }, recovery: [{ on: "long", kind: "all" }] }],
  },
  references: [gains(1, runeSight), gains(3, runeWard), gains(4, runicSurge)],
});

const stoneCharge = feature(221, "Stone Charge", 3, "subclassFeature");
const earthenGrasp = feature(222, "Earthen Grasp", 7, "subclassFeature");
const stonebound = option(202, "subclass", "Stonebound", {
  parent: identity(runeguard),
  metadata: {
    resources: [{ key: "stone-charges", label: "Stone Charges", capacity: { kind: "fixed", amount: 2 }, recovery: [{ on: "long", kind: "all" }] }],
    spellSuggestions: [{ name: "Shield", source: "XPHB", level: 3, mode: "prepared" }],
  },
  references: [gains(3, stoneCharge), gains(7, earthenGrasp)],
});
const skyStep = feature(231, "Sky Step", 3, "subclassFeature");
const skyward = option(203, "subclass", "Skyward", { parent: identity(runeguard), references: [gains(3, skyStep)] });

const CATALOG = new Map([runeguard, runeSight, runeWard, runicSurge, stonebound, stoneCharge, earthenGrasp, skyward, skyStep].map(entry => [entry.id, entry]));

// ─── Building characters ──────────────────────────────────────────────────────

const ENTITY: DnD5eEntityDetails = {
  templateId: 7, name: "Tamsin", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 40, ac: 13,
  abilityScores: { str: 10, dex: 14, con: 14, int: 10, wis: 16, cha: 10 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};

interface State { build: PcBuild; entity: DnD5eEntityDetails; play: PcPlayState }

let nextId = 0;
/** Acquires every line of an option's plan that can be applied, as a confirmed level-up would. */
function acquire(detail: PcCatalogOptionDetail, state: State, context: Partial<PcAcquireContext> = {}, catalog = CATALOG): State {
  const input = { build: state.build, entity: state.entity, characterLevel: pcTotalLevel(state.build), ...context };
  const { lines } = resolveAcquirePlan(detail, input);
  const applied = applyAcquireLines(detail, input, lines.filter(line => line.apply), {
    options: catalog,
    spells: new Map(lines.filter(line => line.kind === "spell").map(line => [line.key, { name: line.label, level: 1 }])),
    newId: prefix => `${prefix}-${nextId += 1}`,
  });
  return { ...state, build: applied.build, entity: { ...state.entity, ...applied.entity } };
}

const RG = "runeguard" as PcClassId;
const withClasses = (classes: PcBuild["classes"], patch: Partial<PcBuild> = {}): PcBuild =>
  ({ ...initialPcBuild(ENTITY), classes, levels: classRecords(...classes), startingClassId: classes[0]?.id, ...patch });

/** Tamsin, Runeguard 3 of the Stonebound: the class's features, Rune Charges, class spells, and the subclass's feature, uses and Shield. */
function stoneboundTamsin(): State {
  const start: State = {
    build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState(),
  };
  const withClass = acquire(runeguard, start, { classId: RG });
  const build = { ...withClass.build, classes: withClass.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(stonebound) })) };
  return acquire(stonebound, { ...withClass, build }, { classId: RG });
}

test("Undo uses accepted school award levels even after the catalog question changes, leaving the earlier and copied spells prepared", () => {
  const spell = (name: string, spellId: number) => ({
    id: name as PcSpellId, name, spellId, level: 1, availability: "preparable" as const, inSpellbook: true,
  });
  const early = spell("First", 17);
  const late = spell("Second", 18);
  const copy = spell("Copy", 18);
  const answers = [early, late].map((row, index) => ({
    key: `savant-${3 + index * 2}`, selections: [{ key: "pick-1", label: row.name, spellId: row.spellId }],
  }));
  const subclass = { ...pcBuildOrigin(stonebound), choices: answers, applied: [
    pcSpellMark(early.id, "book", 3, "classLevel", answers[0].key), pcSpellMark(late.id, "book", 5, "classLevel", answers[1].key),
  ] };
  const build = withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), subclass, level: 5, hitDie: 8 }], {
    spellSources: [{ id: "book" as PcSpellSourceId, classId: RG, origin: pcCatalogOrigin(runeguard), spells: [early, late, copy] }],
  });
  const play = { ...initialPcPlayState(), preparedSpellIds: [early.id, late.id, copy.id] };
  const edited = option(stonebound.id, "subclass", "Stonebound", { choices: [{
    kind: "spell", destination: "book", level: 7, key: "savant-3", label: "Revised", count: 1,
    filter: { levels: [1], schools: ["divination"], classes: ["Wizard"] },
  }] });
  const undo = resolveChangePlan({ build, entity: ENTITY, play }, { kind: "removeLevels", fromLevel: 5 }, new Map(CATALOG).set(edited.id, edited));
  expect(undo.build.classes[0].subclass?.choices).toEqual([answers[0]]);
  expect(undo.build.spellSources[0].spells).toEqual([early, copy]);
  expect(undo.drops.preparedSpellIds).toEqual([late.id]);
  expect(undo.removes.filter(row => row.what === "spell")).toMatchObject([{ id: late.id }]);
});

// ─── Reading results ──────────────────────────────────────────────────────────

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/** Every call runs on frozen inputs and must leave them as they were. */
function plan(state: Parameters<typeof resolveChangePlan>[0], change: PcChange, catalog: ReadonlyMap<number, PcCatalogOptionDetail> = CATALOG) {
  const before = structuredClone({ state, catalog: [...catalog] });
  deepFreeze(state);
  catalog.forEach(deepFreeze);
  const result = resolveChangePlan(state, change, catalog);
  expect({ state, catalog: [...catalog] }).toEqual(before);
  return result;
}

const labels = (entries: PcChangePlan["removes"], what?: string) => entries.filter(entry => !what || entry.what === what).map(entry => entry.label);
function withoutKey<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy = { ...value };
  delete copy[key];
  return copy;
}
const featureNames = (build: PcBuild) => build.features.map(entry => entry.name);
const applyPlan = (state: State, result: PcChangePlan): State => ({ ...state, build: result.build, entity: { ...state.entity, ...result.entity } });

/** The build as the player sees it, without the local IDs a new acquisition draws again. */
function shape({ build, entity }: State) {
  const poolLabel = (id: PcPoolId) => build.pools.find(pool => pool.id === id)?.label ?? id;
  return {
    classes: build.classes.map(entry => !entry.subclass ? entry : {
      ...entry, subclass: { ...entry.subclass, applied: entry.subclass.applied?.map(mark => mark.replace(/spell-\d+$/, "spell")) },
    }),
    features: build.features.map(({ name, source, classId, level, acquiredAtLevel, poolIds, paragraphs }) =>
      ({ name, source, classId, level, acquiredAtLevel, paragraphs, pools: poolIds?.map(poolLabel) })),
    pools: build.pools.map(({ label, scaling, source, resourceKey }) => ({ label, scaling, source, resourceKey })),
    spellSources: build.spellSources.map(({ origin, classId, spells }) => ({ origin, classId, spells: spells.map(spell => [spell.name, spell.availability]) })),
    scores: entity.abilityScores,
    hp: entity.hp,
  };
}

test("Undo releases the starting saves only when the starting class leaves, keeping a feat's save", () => {
  const guard = option(901, "feat", "Guard", { metadata: { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom" }] } });
  const catalog = new Map(CATALOG).set(guard.id, guard);
  const second = "second" as PcClassId;
  const state = stoneboundTamsin();
  const classes = [...state.build.classes, { id: second, origin: { name: "Scout" }, level: 1, hitDie: 8 as const }];
  const multi = { ...state, build: { ...state.build, classes, levels: classRecords(...classes) } };
  for (const change of [{ kind: "removeLevels", fromLevel: 4 }, { kind: "class", level: 4, toClassId: RG }] as const) {
    const result = plan(multi, change);
    expect(result.build.saves).toEqual(state.build.saves);
    expect(labels(result.removes, "class")).toEqual(["Scout"]);
  }
  const held = acquire(guard, state, {}, catalog);
  const undo = plan(held, { kind: "removeLevels", fromLevel: 1 }, catalog);
  expect(undo.build.saves.con?.rank).toBe("none");
  expect(undo.build.saves.wis?.rank).toBe("proficient");
  expect(labels(undo.removes, "training")).toContain("CON saving throws");
  expect(labels(undo.removes, "training")).not.toContain("WIS saving throws");
});

test("Undo and moving a level name the subclass that leaves", () => {
  const state = stoneboundTamsin();
  const other = "other" as PcClassId;
  const classes = [...state.build.classes, { id: other, origin: { name: "Scout" }, level: 1, hitDie: 8 as const }];
  const multi = { ...state, build: { ...state.build, classes, levels: classRecords(...classes) } };
  expect(labels(plan(state, { kind: "removeLevels", fromLevel: 3 }).removes, "subclass")).toEqual(["Stonebound"]);
  expect(labels(plan(multi, { kind: "class", level: 3, toClassId: other }).removes, "subclass")).toEqual(["Stonebound"]);
});

// ─── A subclass ───────────────────────────────────────────────────────────────

test.each([
  { marked: 2, entry: 3, stays: 2, leaves: 1 },
  { marked: 3, entry: 2, stays: 3, leaves: 2 },
])("a subclass goes below the level $marked its class marks, not the entry level $entry it names", ({ marked, entry, stays, leaves }) => {
  const oath = feature(215, "Runic Oath", marked);
  const oathbound = { ...runeguard, metadata: { ...runeguard.metadata, subclassEntryLevel: entry },
    references: [...runeguard.references, { ...gains(marked, oath), grantsSubclass: true }] };
  const catalog = new Map([...CATALOG, [oath.id, oath], [oathbound.id, oathbound]]);
  const at = (level: number): State => ({
    build: withClasses([{ id: RG, origin: pcBuildOrigin(oathbound), subclass: pcBuildOrigin(stonebound), level, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState(),
  });
  const subclassAfterUndo = (level: number) => plan(at(level), { kind: "removeLevels", fromLevel: level }, catalog).build.classes[0].subclass?.name;
  expect(subclassAfterUndo(stays + 1)).toBe("Stonebound");
  expect(subclassAfterUndo(leaves + 1)).toBeUndefined();
});

describe("replacing a subclass", () => {
  test("changing Champion removes its nested grants and undoing Battle Master takes the saved maneuvers with it", () => {
    const classId = "fighter" as PcClassId;
    const fighter = option(730, "class", "Fighter", { metadata: { subclassEntryLevel: 3 } });
    const critical = feature(731, "Improved Critical", 3, "subclassFeature");
    const athlete = feature(732, "Remarkable Athlete", 3, "subclassFeature");
    const maneuvers = feature(733, "Maneuver Options", 3, "subclassFeature");
    const combat = feature(734, "Combat Superiority", 3, "subclassFeature");
    const student = feature(735, "Student of War", 3, "subclassFeature");
    // The XPHB progression points at a heading feature which in turn grants the actual features.
    const heading = (id: number, name: string, children: PcCatalogOptionDetail[]) => option(id, "subclassFeature", name, {
      level: 3, references: children.map(child => ({ relation: "feature", option: identity(child) })),
    });
    const old = heading(736, "Champion", [critical, athlete]);
    const next = heading(737, "Battle Master", [combat, student, maneuvers]);
    const champion = option(738, "subclass", old.name, { parent: identity(fighter), references: [gains(3, old)] });
    const master = option(739, "subclass", next.name, { parent: identity(fighter), references: [gains(3, next)] });
    const catalog = new Map([fighter, champion, master, old, next, critical, athlete, combat, student, maneuvers].map(row => [row.id, row]));
    const build = withClasses([{ id: classId, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(champion), level: 3, hitDie: 10 }]);
    const take = (state: State, subclass: PcCatalogOptionDetail, group: PcCatalogOptionDetail) =>
      acquire(group, acquire(subclass, state, { classId }, catalog), { classId }, catalog);
    const before = take({ build, entity: ENTITY, play: initialPcPlayState() }, champion, old);
    const change = plan(before, { kind: "subclass", classId, to: pcCatalogOrigin(master) }, catalog);
    expect(labels(change.removes, "feature")).toEqual(["Champion", "Improved Critical", "Remarkable Athlete"]);
    const after = take(applyPlan(before, change), master, next);
    expect(featureNames(after.build)).toEqual(["Battle Master", "Combat Superiority", "Student of War", "Maneuver Options"]);
    expect(after.build.features.every(row => row.classId === classId)).toBe(true);
    const picks = ["Ambush", "Parry", "Rally"].map(label => ({ key: label, label }));
    after.build.features.at(-1)!.choices = [{ key: "maneuvers", selections: picks }];
    const undo = plan(after, { kind: "removeLevels", fromLevel: 3 }, catalog);
    expect(labels(undo.removes, "feature")).toEqual(featureNames(after.build));
    expect(undo.build.features).toEqual([]);
    expect(undo.build.classes[0].subclass).toBeUndefined();
    expect(validatePcBuild(undo.build)).toEqual([]);
  });

  test("its features, uses and the spell it added to the class list go; the class and its own features stay", () => {
    const tamsin = stoneboundTamsin();
    expect(featureNames(tamsin.build)).toEqual(["Rune Sight", "Rune Ward", "Stone Charge"]);
    const result = plan(tamsin, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) });

    expect(labels(result.removes)).toEqual(["Stone Charge", "Stone Charges", "Shield"]);
    expect(result.removes.map(entry => entry.what)).toEqual(["feature", "pool", "spell"]);
    expect(featureNames(result.build)).toEqual(["Rune Sight", "Rune Ward"]);
    expect(result.build.pools.map(pool => pool.label)).toEqual(["Rune Charges"]);
    expect(result.build.spellSources).toEqual([{ ...tamsin.build.spellSources[0], spells: [] }]);
    expect(result.build.classes).toEqual([{ ...tamsin.build.classes[0], subclass: pcBuildOrigin(skyward) }]);
    expect(result.build.features).toEqual(tamsin.build.features.slice(0, 2));
    expect(result.keeps).toEqual([]);
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("09a-R1: changing subclass checks a hidden award on save without its catalog detail", () => {
    const state = stoneboundTamsin();
    const charge = state.build.features[2];
    const hidden = { ...charge, source: { name: charge.name } };
    const build = { ...state.build, features: [...state.build.features.slice(0, 2), hidden] };
    const catalog = new Map(CATALOG);
    catalog.delete(stoneCharge.id);
    const result = plan({ ...state, build, catalogStates: { [`feature:${hidden.id}`]: "current" as const } },
      { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) }, catalog);

    expect(result.pending).toEqual([{ what: "feature", id: hidden.id, label: "Stone Charge" }]);
    expect(labels(result.removes)).toEqual(["Stone Charges", "Shield"]);
    expect(result.keeps).toEqual([]);
    expect(result.build.features).toContainEqual({ ...hidden, poolIds: [] });
  });

  test("09a-R2: a subclass change leaves a hidden feat with no class link to its own owner", () => {
    const state = stoneboundTamsin();
    const charge = state.build.features[2];
    const hidden = { ...charge, source: { name: charge.name } };
    const hide: PcFeature = { id: "feature-hide" as PcFeatureId, name: "Tough Hide", source: { name: "Tough Hide" }, category: "feat", choices: [], paragraphs: ["Hard."] };
    const build = { ...state.build, features: [...state.build.features.slice(0, 2), hidden, hide] };
    const catalog = new Map(CATALOG);
    catalog.delete(stoneCharge.id);
    const result = plan({ ...state, build, catalogStates: { [`feature:${hidden.id}`]: "current" as const, [`feature:${hide.id}`]: "current" as const } },
      { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) }, catalog);

    expect(result.pending).toEqual([{ what: "feature", id: hidden.id, label: "Stone Charge" }]);
    expect(result.build.features).toContainEqual(hide);
    expect(labels(result.keeps)).toEqual([]);
  });

  test("08-R4: clearing a subclass checks a hidden feat its feature granted in turn, which the save removes", () => {
    const alert = option(241, "feat", "Alert");
    const readiness = option(242, "subclassFeature", "Readiness", { level: 3, references: [{ relation: "grant", option: identity(alert) }] });
    const vigil = option(243, "subclass", "Vigil", { parent: identity(runeguard), references: [gains(3, readiness)] });
    const full = new Map([...CATALOG, ...[alert, readiness, vigil].map(entry => [entry.id, entry] as const)]);
    const start: State = { build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    const withClass = acquire(runeguard, start, { classId: RG }, full);
    const subclassed = acquire(vigil, { ...withClass, build: { ...withClass.build, classes: withClass.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(vigil) })) } },
      { classId: RG }, full);
    // Readiness's own plan grants Alert, as the server records it: the award names Readiness, and Alert carries no class.
    const ready = subclassed.build.features.find(entry => entry.name === "Readiness")!;
    const context = { build: subclassed.build, entity: subclassed.entity, featureId: ready.id, characterLevel: 3 };
    const lines = resolveAcquirePlan(readiness, context).lines.filter(line => line.apply?.kind === "feature" && line.apply.optionId === alert.id);
    const stored = applyAcquireLines(readiness, context, lines, { recordAwards: true, options: full, spells: new Map(), newId: () => "feature-alert" }).build;
    const held = stored.features.find(entry => entry.name === "Alert")!;
    expect([ready.classId, held.classId, held.source.applied]).toEqual([RG, undefined, [`award.feature:${ready.id}`]]);

    // The player reads Alert hidden: no link, no marks, and Readiness's detail without the hidden grant.
    const redacted = { ...held, source: { name: "Alert" } };
    const visible = new Map([...full].filter(([id]) => id !== alert.id).map(([id, detail]) =>
      [id, id === readiness.id ? { ...detail, references: [] } : detail] as const));
    const state = { ...subclassed, build: { ...stored, features: stored.features.map(entry => entry.id === held.id ? redacted : entry) },
      catalogStates: { [`feature:${held.id}`]: "current" as const } };
    const result = plan(state, { kind: "subclass", classId: RG }, visible);
    expect(labels(result.removes, "feature")).toEqual(["Readiness"]);
    expect(result.pending).toEqual([{ what: "feature", id: held.id, label: "Alert" }]);
    // The save, judged on the locked sheet, removes it too.
    const saved = pcWithoutLostAwards(stored, { ...result.build, features: result.build.features.map(entry => entry.id === held.id ? held : entry) },
      new Set(stored.features.map(entry => entry.id)), full);
    expect(featureNames(saved)).not.toContain("Alert");
    // Undo 3 → 2 takes the subclass with Readiness: the same check.
    const undo = plan(state, { kind: "removeLevels", fromLevel: 3 }, visible);
    expect(undo.build.classes[0].subclass).toBeUndefined();
    expect(undo.pending).toEqual([{ what: "feature", id: held.id, label: "Alert" }]);
  });

  test("08-R8: Undo of the level that brought a granting feature checks its hidden award while the subclass stays", () => {
    const alert = option(244, "feat", "Alert");
    const readiness = option(245, "subclassFeature", "Readiness", { level: 4, references: [{ relation: "grant", option: identity(alert) }] });
    const vigil = option(246, "subclass", "Vigil", { parent: identity(runeguard), references: [gains(4, readiness)] });
    const full = new Map([...CATALOG, ...[alert, readiness, vigil].map(entry => [entry.id, entry] as const)]);
    const start: State = { build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 5, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    const withClass = acquire(runeguard, start, { classId: RG }, full);
    const subclassed = acquire(vigil, { ...withClass, build: { ...withClass.build, classes: withClass.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(vigil) })) } },
      { classId: RG }, full);
    const ready = subclassed.build.features.find(entry => entry.name === "Readiness")!;
    const context = { build: subclassed.build, entity: subclassed.entity, featureId: ready.id, characterLevel: 5 };
    const lines = resolveAcquirePlan(readiness, context).lines.filter(line => line.apply?.kind === "feature" && line.apply.optionId === alert.id);
    const stored = applyAcquireLines(readiness, context, lines, { recordAwards: true, options: full, spells: new Map(), newId: () => "feature-alert" }).build;
    const held = stored.features.find(entry => entry.name === "Alert")!;
    expect([ready.classId, held.classId, held.source.applied]).toEqual([RG, undefined, [`award.feature:${ready.id}`]]);

    const redacted = { ...held, source: { name: "Alert" } };
    const visible = new Map([...full].filter(([id]) => id !== alert.id).map(([id, detail]) =>
      [id, id === readiness.id ? { ...detail, references: [] } : detail] as const));
    const state = { ...subclassed, build: { ...stored, features: stored.features.map(entry => entry.id === held.id ? redacted : entry) },
      catalogStates: { [`feature:${held.id}`]: "current" as const } };
    const settle = (build: PcBuild) => pcWithoutLostAwards(stored, { ...build, features: build.features.map(entry => entry.id === held.id ? held : entry) },
      new Set(stored.features.map(entry => entry.id)), full);

    // 5 → 4: no linked feature leaves, so the hidden feat stays quiet, and the save keeps it.
    const quiet = plan(state, { kind: "removeLevels", fromLevel: 5 }, visible);
    expect([labels(quiet.removes, "feature"), quiet.pending, quiet.keeps]).toEqual([[], [], []]);
    expect(featureNames(settle(quiet.build))).toContain("Alert");

    // 4 → 3: Readiness and Runic Surge leave while Vigil stays at 3. Alert is checked on save, and the locked save removes it.
    const result = plan(state, { kind: "removeLevels", fromLevel: 4 }, visible);
    expect(labels(result.removes, "feature")).toEqual(["Runic Surge", "Readiness"]);
    expect(result.build.classes[0].subclass).toEqual(subclassed.build.classes[0].subclass);
    expect(result.pending).toEqual([{ what: "feature", id: held.id, label: "Alert" }]);
    expect(featureNames(settle(result.build))).not.toContain("Alert");
  });

  test("a subclass that made its class cast takes its spell list, its casting and the slots with it", () => {
    const ironclad = option(301, "class", "Ironclad", { metadata: { hitDie: { count: 1, faces: 10 } } });
    const runeKnight = option(302, "subclass", "Rune Knight", { metadata: {
      spellcasting: { ability: "int", progression: "third", preparation: "known" },
      spellSuggestions: [{ name: "Shield", source: "XPHB", mode: "known" }],
    } });
    const catalog = new Map([ironclad, runeKnight].map(entry => [entry.id, entry]));
    const IC = "ironclad" as PcClassId;
    const start: State = { build: withClasses([{ id: IC, origin: pcBuildOrigin(ironclad), level: 3, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    const withClass = acquire(ironclad, start, { classId: IC }, catalog);
    const knight = acquire(runeKnight, {
      ...withClass, build: { ...withClass.build, classes: withClass.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(runeKnight) })) },
    }, { classId: IC }, catalog);
    const shieldId = knight.build.spellSources[0].spells[0].id;
    const state = { ...knight, play: { ...knight.play, preparedSpellIds: [shieldId], spent: { "slot:1": 1 } } };
    expect(state.build.spellSources).toEqual([expect.objectContaining({ classId: IC, origin: expect.objectContaining({ catalogId: 302 }) })]);

    const result = plan(state, { kind: "subclass", classId: IC }, catalog);
    expect(result.removes.map(entry => [entry.what, entry.label])).toEqual([["spellSource", "Rune Knight"], ["spell", "Shield"]]);
    expect(result.build.spellSources).toEqual([]);
    expect(result.build.classes[0]).not.toHaveProperty("subclass");
    expect(result.build.classes[0].rules).toEqual({});
    expect(result.drops).toEqual({ preparedSpellIds: [shieldId], spentPoolIds: ["slot:1"] });
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test.each<[string, (state: State) => PcChange]>([
    ["replaced by the same subclass", () => ({ kind: "subclass", classId: RG, to: pcCatalogOrigin(stonebound) })],
    ["cleared, then chosen again", () => ({ kind: "subclass", classId: RG })],
  ])("round trip: %s and acquired again gives back the same features, uses, links and scores", (_, change) => {
    const tamsin = stoneboundTamsin();
    const away = applyPlan(tamsin, plan(tamsin, change(tamsin)));
    const chosen = { ...away, build: { ...away.build, classes: away.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(stonebound) })) } };
    const back = acquire(stonebound, chosen, { classId: RG });
    expect(shape(back)).toEqual(shape(tamsin));
    expect(validatePcBuild(back.build)).toEqual([]);
  });

  test("a feature whose text the player changed and one the player typed stay, listed under keeps", () => {
    const tamsin = stoneboundTamsin();
    const custom = tamsin.build.features[2];
    const typed: PcFeature = { id: "feature-typed" as PcFeatureId, name: "Granite Fist", source: { name: "Stonebound" }, category: "subclass", classId: RG, choices: [], paragraphs: ["Punch."] };
    const elsewhere: PcFeature = { id: "feature-own" as PcFeatureId, name: "Lucky", source: { name: "Custom" }, category: "other", choices: [], paragraphs: [] };
    const state = { ...tamsin, build: { ...tamsin.build, features: [
      ...tamsin.build.features.slice(0, 2), { ...custom, paragraphs: ["My stone."], sourceParagraphs: custom.paragraphs }, typed, elsewhere,
    ] } };

    const result = plan(state, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) });
    expect(result.keeps).toEqual([
      { what: "feature", id: custom.id, label: "Stone Charge", kept: "customText" },
      { what: "feature", id: typed.id, label: "Granite Fist", kept: "custom" },
    ]);
    expect(featureNames(result.build)).toEqual(["Rune Sight", "Rune Ward", "Stone Charge", "Granite Fist", "Lucky"]);
    expect(labels(result.removes, "feature")).toEqual([]);
  });

  test("a single feature granted by both the class and its subclass stays in Keeps on a subclass change", () => {
    const shared = { ...stonebound, references: [...stonebound.references, gains(3, runeWard)] };
    const state = stoneboundTamsin();
    const result = plan(state, { kind: "subclass", classId: RG }, new Map([...CATALOG, [shared.id, shared]]));
    expect(featureNames(result.build)).toEqual(["Rune Sight", "Rune Ward"]);
    expect(labels(result.keeps, "feature")).toEqual(["Rune Ward"]);
    const alsoSight = { ...shared, references: [...shared.references, gains(3, runeSight)] };
    const undo = plan(state, { kind: "removeLevels", fromLevel: 3 }, new Map([...CATALOG, [shared.id, alsoSight]]));
    expect(featureNames(undo.build)).toEqual(["Rune Sight"]);
    expect(labels(undo.keeps, "feature")).toEqual(["Rune Sight"]);
  });

  test("a feature the subclass shares with another class goes only for the class that changes", () => {
    const keen = feature(240, "Keen Eye", 3);
    const sharing = { ...stonebound, references: [...stonebound.references, gains(3, keen)] };
    const catalog = new Map([...CATALOG, [sharing.id, sharing], [keen.id, keen]]);
    const tamsin = acquire(sharing, stoneboundTamsin(), { classId: RG }, catalog);
    const OTHER = "other" as PcClassId;
    const otherCopy: PcFeature = { id: "feature-other-keen" as PcFeatureId, name: "Keen Eye", source: pcCatalogOrigin(keen), category: "class", level: 3, classId: OTHER, choices: [], paragraphs: [] };
    const state = { ...tamsin, build: { ...tamsin.build,
      levels: classRecords(...tamsin.build.classes, { id: OTHER, level: 3 }),
      classes: [...tamsin.build.classes, { id: OTHER, origin: { name: "Scout" }, level: 3, hitDie: 8 as const }],
      features: [...tamsin.build.features, otherCopy] } };

    const result = plan(state, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) }, catalog);
    expect(labels(result.removes, "feature")).toEqual(["Stone Charge", "Keen Eye"]);
    expect(result.build.features.filter(entry => entry.name === "Keen Eye")).toEqual([otherCopy]);

    // Without a copy of its own, the changing class takes none of the other class's.
    const ownGone = { ...state, build: { ...state.build, features: state.build.features.filter(entry => entry.name !== "Keen Eye" || entry.classId !== RG) } };
    const alone = plan(ownGone, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) }, catalog);
    expect(labels(alone.removes, "feature")).toEqual(["Stone Charge"]);
    expect(alone.build.features.filter(entry => entry.name === "Keen Eye")).toEqual([otherCopy]);
  });

  test("clearing the subclass of a class that never had one is an empty plan", () => {
    const state: State = { build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 2, hitDie: 12 }]), entity: ENTITY, play: initialPcPlayState() };
    const result = plan(state, { kind: "subclass", classId: RG });
    expect(result).toEqual({
      build: state.build, entity: { abilityScores: ENTITY.abilityScores, speeds: ENTITY.speeds, hp: ENTITY.hp },
      removes: [], keeps: [], pending: [], touchedLevels: [], drops: { preparedSpellIds: [], spentPoolIds: [] },
    });
  });
});

describe("custom choices of a replaced answer", () => {
  const aside = (decision: string) => ({ decision, kind: "ruleAside" as const, label: "Left out" });

  const outside = (decision: string, name: string, acquiredAtLevel?: number) => ({
    note: { decision, kind: "outsideList" as const, label: name },
    pick: {
      id: outsideFeatureId(decision), name, source: { name, catalogId: 900 }, category: "feat", choices: [], paragraphs: [], acquiredAtLevel,
    } satisfies PcFeature,
  });
  const bard = "bard" as PcClassId;
  const otherClass = { id: bard, level: 1, hitDie: 8 as const, origin: { name: "Bard" } };

  test("changing Stonebound removes Stone Charge's outside pick even without its detail, leaving an independent copy", () => {
    const state = stoneboundTamsin();
    const { note, pick } = outside("level:3:line:221:feature:choice.pick", "Lucky", 3);
    const independent = { ...pick, id: "feature-lucky" as PcFeatureId };
    const ward = aside("level:3:line:213:feature:choice.pick");
    state.build = { ...state.build, features: [...state.build.features, pick, independent], customNotes: [note, ward] };
    const catalog = new Map(CATALOG);
    catalog.delete(stoneCharge.id);
    const result = plan(state, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) }, catalog);
    expect(result.build.customNotes).toEqual([ward]);
    expect(result.build.features.filter(row => row.name === "Lucky")).toEqual([independent]);
    expect(labels(result.removes, "feature")).toEqual(["Stone Charge", "Lucky"]);
  });

  test("a granted origin feat loses its outside answer with the background, but customized text stays in Keeps", () => {
    const gift = option(88, "feat", "Gift", {
      choices: [{ kind: "feat", key: "pick", label: "Gift", count: 1, level: 1, filter: { families: ["O"] } }],
    });
    const roads = option(89, "background", "Roadborn", { references: [{ relation: "grant", option: identity(gift) }] });
    const catalog = new Map([gift, roads].map(row => [row.id, row]));
    const state = acquire(roads, { build: withClasses([otherClass], { background: pcBuildOrigin(roads) }), entity: ENTITY, play: initialPcPlayState() }, {}, catalog);
    const { note, pick } = outside("origin:line:88:feature:choice.pick", "Lucky");
    state.build = { ...state.build, features: [...state.build.features, pick], customNotes: [note] };
    const change = { kind: "background" as const, to: { name: "Scribe" } };
    const result = plan(state, change, catalog);
    expect(result.build.customNotes).toBeUndefined();
    expect(labels(result.removes, "feature")).toEqual(["Gift", "Lucky"]);
    const custom = { ...pick, sourceParagraphs: ["Original"], paragraphs: ["My words"] };
    const kept = plan({ ...state, build: { ...state.build, features: [state.build.features[0], custom] } }, change, catalog);
    expect(kept.build.customNotes).toBeUndefined();
    expect(kept.build.features).toEqual([custom]);
    expect(labels(kept.keeps, "feature")).toEqual(["Lucky"]);
  });

  test.each(["class", "subclass"] as const)("moving an earlier record keeps the %s level-two pick with its links and removes both lost decisions", kind => {
    const style = (level: number) => ({ kind: "feat" as const, level, key: `style.${level}`, label: "Style", count: 1, filter: { families: ["T"] } });
    const owner = kind === "class" ? runeguard : stonebound;
    const catalog = new Map(CATALOG);
    catalog.set(runeguard.id, { ...runeguard, metadata: { subclassEntryLevel: 2 } });
    catalog.set(owner.id, { ...catalog.get(owner.id)!, choices: [style(2), style(3)] });
    const state = stoneboundTamsin();
    const decision = (at: number, rank: number) => `level:${at}:line:${owner.id}:feature:choice.style.${rank}`;
    const kept = outside(decision(2, 2), "Defense", 2);
    const lost = outside(decision(4, 3), "Dueling", 4);
    const nested = outside("level:4:line:221:feature:choice.pick", "Lucky", 4);
    const unrelated = aside("origin:line:81:feature:choice.gift");
    state.build = {
      ...state.build, classes: [...state.build.classes, otherClass],
      levels: [RG, RG, bard, RG].map((classId, i) => ({ classId, level: i + 1, spells: [] })),
      customNotes: [kept.note, lost.note, nested.note, unrelated],
      playChoices: {
        actions: { [kept.pick.id]: false, [outsideFeatureId(decision(4, 2))]: true, [lost.pick.id]: true, other: true },
        limitedUses: { [outsideFeatureId(decision(4, 2))]: false },
      },
      featurePlacements: [{ key: kept.pick.id, hidden: true, level: 1 }, { key: outsideFeatureId(decision(4, 2)), level: 3 }, { key: nested.pick.id, hidden: false }],
      features: [...state.build.features.map(row => row.level === 3 ? { ...row, acquiredAtLevel: 4 } : row), kept.pick, lost.pick, nested.pick],
      attacks: [{ id: "attack-style" as PcAttackId, name: "Strike", timing: "action", roll: { kind: "manual", text: "Strike" }, damage: [], featureId: kept.pick.id }],
      spellSources: [{ id: "source-style" as PcSpellSourceId, origin: kept.pick.source, featureId: kept.pick.id, spells: [] }],
    };
    const result = plan(state, { kind: "class", level: 2, toClassId: bard }, catalog);
    const moved = decision(4, 2);
    expect(result.build.customNotes).toEqual([{ ...kept.note, decision: moved }, unrelated]);
    expect(labels(result.removes, "feature")).toEqual(["Rune Ward", "Stone Charge", "Dueling", "Lucky"]);
    expect(result.build.features.find(row => row.name === "Defense")?.id).toBe(outsideFeatureId(moved));
    expect(result.build.playChoices).toEqual({ actions: { [outsideFeatureId(moved)]: false, other: true }, limitedUses: {} });
    expect(result.build.featurePlacements).toEqual([{ key: outsideFeatureId(moved), hidden: true, level: 1 }]);
    expect(labels(result.keeps, "feature")).toContain("Defense · Level 4");
    expect(result.build.attacks[0].featureId).toBe(outsideFeatureId(moved));
    expect(result.build.spellSources[0].featureId).toBe(outsideFeatureId(moved));
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("a move cannot overwrite another customized copy at the destination id", () => {
    const state = stoneboundTamsin();
    const { note, pick } = outside("level:2:line:201:feature:choice.style", "Defense", 2);
    const occupied = { ...pick, name: "My style", id: outsideFeatureId("level:3:line:201:feature:choice.style"), sourceParagraphs: ["Original"] };
    const classes = [...state.build.classes, otherClass];
    state.build = { ...state.build, classes, levels: classRecords(...classes), customNotes: [note], features: [...state.build.features, pick, occupied] };
    const result = plan(state, { kind: "class", level: 2, toClassId: bard });
    expect(result.build).toEqual(state.build);
    expect(result.keeps).toMatchObject([{ what: "level", label: expect.stringMatching(/custom choices/) }]);
  });

  test("replacing Human takes its outside feat and note, while replacing the background leaves them alone", () => {
    const human = option(81, "species", "Human", { choices: [{ kind: "feat", key: "gift", label: "Gift", count: 1, filter: { families: ["O"] } }] });
    const roads = option(810, "background", "Roadborn");
    const feat = option(82, "feat", "Grappler");
    const catalog = new Map([human, roads, feat].map(row => [row.id, row]));
    const decision = "origin:line:81:feature:choice.gift";
    const outside = { decision, kind: "outsideList" as const, label: "Gift: Grappler" };
    const background = aside("origin:line:810:feature:choice.roads");
    const build = withClasses([], {
      species: pcBuildOrigin(human), background: pcBuildOrigin(roads), customNotes: [outside, background],
      features: [{ id: `feature-outside-${decision}` as PcFeatureId, category: "feat", name: feat.name, source: pcCatalogOrigin(feat), choices: [], paragraphs: [] }],
    });
    const state = { build, entity: ENTITY, play: initialPcPlayState() };
    const changed = plan(state, { kind: "species", to: { name: "Elf" } }, catalog);
    expect(changed.build.customNotes).toEqual([background]);
    expect(changed.build.features).toEqual([]);
    expect(labels(changed.removes, "feature")).toEqual(["Grappler"]);
    const other = plan(state, { kind: "background", to: { name: "Scribe" } }, catalog);
    expect(other.build.customNotes).toEqual([outside]);
    expect(other.build.features).toEqual(build.features);
  });

  test("a subclass change drops only its notes, a moved level drops its old class and subclass notes", () => {
    const state = stoneboundTamsin();
    const other = "bard" as PcClassId;
    const classes = [...state.build.classes, { id: other, level: 1, hitDie: 8 as const, origin: { name: "Bard" } }];
    const earlier = aside("level:1:line:201:skill:choice.first");
    const own = aside("level:3:line:201:feature:213");
    const subclass = aside("level:3:choice:202:stone");
    const separate = aside("level:3:line:2010:feature:choice.other");
    state.build = { ...state.build, classes, levels: classRecords(...classes), customNotes: [earlier, own, subclass, separate] };
    const changed = plan(state, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) });
    expect(changed.build.customNotes).toEqual([earlier, own, separate]);
    const moved = plan(state, { kind: "class", level: 3, toClassId: other });
    expect(moved.build.customNotes).toEqual([earlier, separate]);
  });
});

// ─── An origin and its ability increases ──────────────────────────────────────

describe("replacing a background or species", () => {
  const toughHide = option(402, "feat", "Tough Hide", { metadata: {
    abilityIncreases: [{ ability: "con", amount: 1 }],
    resources: [{ key: "hide", label: "Hide", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] }],
  } });
  const quarryHand = option(401, "background", "Quarry Hand", {
    metadata: { proficiencies: [{ kind: "skill", value: "athletics", label: "Athletics" }, { kind: "tool", value: "masons", label: "Mason's Tools" }] },
    choices: [{ key: "scores", label: "Ability scores", kind: "weightedAbility", distributions: [[2, 1], [1, 1, 1]],
      values: [{ value: "str", label: "Strength" }, { value: "con", label: "Constitution" }, { value: "wis", label: "Wisdom" }] }],
    references: [{ relation: "grant", option: identity(toughHide) }],
  });
  const scribe = option(403, "background", "Scribe");
  const catalog = new Map([...CATALOG, ...[toughHide, quarryHand, scribe].map(entry => [entry.id, entry] as const)]);
  const BASE: Record<PcAbility, number> = { str: 15, dex: 14, con: 13, int: 10, wis: 12, cha: 8 };
  const picks: PcFeatureChoice[] = [{ key: "scores", distribution: [2, 1], selections: [{ key: "str", label: "Strength", weight: 2 }, { key: "con", label: "Constitution", weight: 1 }] }];

  /** A Runeguard 3 who took Quarry Hand with STR +2 and CON +1, and its granted feat's CON +1. */
  function quarryTamsin(originScores = true): State {
    const start: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], {
        background: pcBuildOrigin(quarryHand), ...(originScores ? { originScores: { method: "array", base: BASE } } : {}),
      }),
      entity: { ...ENTITY, abilityScores: BASE }, play: initialPcPlayState(),
    };
    const taken = acquire(quarryHand, start, { selections: picks }, catalog);
    const hide = taken.build.features.find(entry => entry.name === "Tough Hide")!;
    return acquire(toughHide, taken, { featureId: hide.id }, catalog);
  }

  test("its increases and its feat's are subtracted once, back to the base scores, and its feat and uses go", () => {
    const quarry = quarryTamsin();
    expect(quarry.entity.abilityScores).toEqual({ ...BASE, str: 17, con: 15 });
    expect(quarry.build.background?.applied).toEqual(["choice.scores.str", "choice.scores.con"]);

    const result = plan(quarry, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(result.entity.abilityScores).toEqual(BASE);
    expect(result.build.background).toEqual(pcBuildOrigin(scribe));
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Quarry Hand: STR +2", "Quarry Hand: CON +1", "Tough Hide: CON +1"]);
    expect(labels(result.removes, "feature")).toEqual(["Tough Hide"]);
    expect(labels(result.removes, "pool")).toEqual(["Hide"]);
    expect(result.build.features).toEqual([]);
    expect(result.build.pools).toEqual([]);
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("09a-R1: changing background checks its hidden feat but leaves a hidden class feature alone", () => {
    const state = quarryTamsin();
    const hide = state.build.features[0];
    const ward = stoneboundTamsin().build.features[1];
    const features = [hide, ward].map(row => ({ ...row, source: { name: row.name } }));
    const visible = new Map([[quarryHand.id, quarryHand], [scribe.id, scribe]]);
    const result = plan({
      ...state, build: { ...state.build, features }, catalogStates: { [`feature:${hide.id}`]: "current" as const, [`feature:${ward.id}`]: "current" as const },
    }, { kind: "background", to: pcCatalogOrigin(scribe) }, visible);

    expect(labels(result.pending, "feature")).toEqual(["Tough Hide"]);
    expect(labels([...result.removes, ...result.keeps], "feature")).toEqual([]);
    expect(result.build.features).toEqual(features);
  });

  test("a score already lowered by hand never goes below the base it started from", () => {
    const stoneborn = option(460, "species", "Stoneborn", { metadata: { abilityIncreases: [{ ability: "str", amount: 2 }] } });
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], {
        species: { ...pcBuildOrigin(stoneborn), applied: ["fixed.str"] }, originScores: { method: "manual", base: BASE },
      }),
      // STR was 17 with the increase; the player lowered it by one since.
      entity: { ...ENTITY, abilityScores: { ...BASE, str: 16 } }, play: initialPcPlayState(),
    };
    const result = plan(state, { kind: "species" }, new Map([[stoneborn.id, stoneborn]]));
    expect(result.entity.abilityScores).toEqual(BASE);
    expect(labels(result.removes)).toEqual(["Stoneborn: STR +2"]);
  });

  test("an increase cut short by its maximum gives back the points it gave, also once its option no longer names it", () => {
    const titan = option(461, "classFeature", "Titan Within", { level: 3, metadata: { abilityIncreases: ["str", "con"].map(ability => ({ ability, amount: 4, ceiling: 25 })) } });
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], { features: [{
        id: "titan" as PcFeatureId, name: titan.name, category: "class", level: 3, acquiredAtLevel: 3, classId: RG, paragraphs: [], choices: [],
        source: { ...pcCatalogOrigin(titan), applied: ["fixed.str", "capped.str=2", "fixed.con"] },
      }] }),
      entity: { ...ENTITY, abilityScores: { ...BASE, str: 25, con: 24 } }, play: initialPcPlayState(),
    };
    const gone = (detail: PcCatalogOptionDetail) => plan(state, { kind: "removeLevels", fromLevel: 3 }, new Map([[runeguard.id, runeguard], [detail.id, detail]]));
    const result = gone(titan);
    expect(result.entity.abilityScores).toMatchObject({ str: 23, con: 20 });
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Titan Within: STR +2", "Titan Within: CON +4"]);
    const edited = gone({ ...titan, metadata: { abilityIncreases: [{ ability: "con", amount: 4, ceiling: 25 }] } });
    expect(edited.entity.abilityScores).toMatchObject({ str: 23, con: 20 });
    expect(edited.keeps).toEqual([]);
  });

  test("fixed proficiencies go when no other answer grants them", () => {
    const quarry = quarryTamsin();
    const state = { ...quarry, build: { ...quarry.build, skills: { athletics: { rank: "proficient" as const } }, training: { ...quarry.build.training, tools: ["Mason's Tools"] } } };
    const result = plan(state, { kind: "background" }, catalog);
    expect(labels(result.removes, "training")).toEqual(["Athletics", "Mason's Tools"]);
    expect(result.build.skills.athletics?.rank).toBe("none");
    expect(result.build.training.tools).toEqual([]);
    expect(result.build).not.toHaveProperty("background");
  });

  test("a background replaced before setting base scores releases the saved split and its feat once", () => {
    const quarry = quarryTamsin(false);
    quarry.build.background = { ...quarry.build.background!, choices: picks };
    const result = plan(quarry, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(result.entity.abilityScores).toEqual(BASE);
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Quarry Hand: STR +2", "Quarry Hand: CON +1", "Tough Hide: CON +1"]);
  });

  test("without base scores or a saved answer a +2/+1 split is kept rather than guessed", () => {
    const quarry = quarryTamsin(false);
    const result = plan(quarry, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(result.entity.abilityScores).toEqual({ ...BASE, str: 17, con: 14 });
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Tough Hide: CON +1"]);
    expect(labels(result.keeps, "abilityIncrease")).toEqual(["Quarry Hand: STR increase", "Quarry Hand: CON increase"]);
    expect(result.build.background).toEqual(pcBuildOrigin(scribe));
  });

  test("its custom parts go with it: the custom increases come off once, its custom skills, tool and feat go", () => {
    const alert: PcFeature = { id: "feature-alert" as PcFeatureId, name: "Alert", source: { name: "Alert", catalogId: 499 }, category: "feat", choices: [], paragraphs: [] };
    const custom = { abilities: [{ ability: "dex" as const, amount: 2 as const }, { ability: "int" as const, amount: 1 as const }], skills: ["stealth" as const], tools: ["Thieves' Tools"], feat: alert.id };
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], {
        background: { ...pcBuildOrigin(quarryHand), custom }, originScores: { method: "array", base: BASE },
        skills: { stealth: { rank: "proficient" } }, features: [alert],
      }),
      entity: { ...ENTITY, abilityScores: { ...BASE, dex: BASE.dex + 2, int: BASE.int + 1 } }, play: initialPcPlayState(),
    };
    state.build = { ...state.build, training: { ...state.build.training, tools: ["Thieves' Tools"] } };
    const result = plan(state, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(result.entity.abilityScores).toEqual(BASE);
    expect(result.build.background).toEqual(pcBuildOrigin(scribe));
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Quarry Hand: DEX +2", "Quarry Hand: INT +1"]);
    expect(result.build.skills.stealth?.rank ?? "none").toBe("none");
    expect(result.build.training.tools).not.toContain("Thieves' Tools");
    expect(featureNames(result.build)).not.toContain("Alert");
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("round trip: replaced by itself and taken again gives back the same feat, uses and scores", () => {
    const quarry = quarryTamsin();
    const away = applyPlan(quarry, plan(quarry, { kind: "background", to: pcCatalogOrigin(quarryHand) }, catalog));
    const taken = acquire(quarryHand, away, { selections: picks }, catalog);
    const back = acquire(toughHide, taken, { featureId: taken.build.features.find(entry => entry.name === "Tough Hide")!.id }, catalog);
    expect(shape(back)).toEqual(shape(quarry));
    expect(back.build.background).toEqual(quarry.build.background);
  });
});

test("the text of a replaced background is named among what goes; an edited one is kept as the player's own", () => {
  const [hand, scribe] = [option(411, "background", "Quarry Hand"), option(412, "background", "Scribe")];
  const entry: PcFeature = { id: "text" as PcFeatureId, name: hand.name, source: pcCatalogOrigin(hand), category: "background", choices: [], paragraphs: ["Quarry Hand: rules."] };
  const held = (feature: PcFeature): State => ({ build: { ...withClasses([]), background: pcBuildOrigin(hand), features: [feature] }, entity: ENTITY, play: initialPcPlayState() });
  const swap = (feature: PcFeature) => plan(held(feature), { kind: "background", to: pcCatalogOrigin(scribe) }, new Map([[hand.id, hand], [scribe.id, scribe]]));
  expect([labels(swap(entry).removes, "feature"), swap(entry).build.features]).toEqual([["Quarry Hand"], []]);
  const edited = swap({ ...entry, paragraphs: ["Mine."], sourceParagraphs: entry.paragraphs });
  expect(labels(edited.removes, "feature")).toEqual([]);
  expect(edited.keeps).toContainEqual({ what: "feature", id: "text", label: "Quarry Hand", kept: "customText" });
  expect(edited.build.features).toEqual([{ ...entry, paragraphs: ["Mine."], source: { name: "Quarry Hand", book: "IRONVALE" } }]);
});

describe("what an old origin gave beside the player's own", () => {
  const magicInitiate = option(470, "feat", "Magic Initiate", { families: ["O"], choices: [
    { key: "asi", label: "Increase", kind: "ability", count: 1, amount: 1, values: [{ value: "wis", label: "Wisdom" }] },
  ] });
  const skilled = option(471, "feat", "Skilled", { families: ["O"] });
  const alert = option(472, "feat", "Alert", { families: ["O"] });
  const sage = option(480, "background", "Sage", { references: [{ relation: "grant", option: identity(magicInitiate) }] });
  const scribe = option(481, "background", "Scribe");
  const woodElf = option(490, "species", "Wood Elf", { metadata: { speeds: { walk: 35 }, senses: { darkvision: 60 } } });
  const human = option(491, "species", "Human", {
    metadata: { speeds: { walk: 30 } },
    choices: [{ key: "origin-feat", label: "Origin feat", kind: "feat", count: 1, filter: { families: ["O"] } }],
  });
  const dwarf = option(492, "species", "Dwarf", { metadata: { speeds: { walk: 30 }, senses: { darkvision: 120 } } });
  const tidekin = option(493, "species", "Tidekin", { metadata: { speeds: { walk: 30, swim: 30 }, senses: { darkvision: 60, tremorsense: 10 } } });
  const umbralEyes = option(494, "feat", "Umbral Eyes", { metadata: { senses: { darkvision: 60 } } });
  const catalog = new Map([...CATALOG, ...[magicInitiate, skilled, alert, sage, scribe, woodElf, human, dwarf, tidekin, umbralEyes].map(entry => [entry.id, entry] as const)]);
  const start = (patch: Partial<PcBuild>): State => ({
    build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 4, hitDie: 12 }], patch), entity: ENTITY, play: initialPcPlayState(),
  });

  test.each([["after", false], ["before", true]])("the copy the old background gave goes, not the one the player took at level 4 (listed %s it)", (_, reversed) => {
    const sageTamsin = acquire(sage, start({ background: pcBuildOrigin(sage) }), {}, catalog);
    const granted = sageTamsin.build.features[0];
    expect(granted).toMatchObject({ name: "Magic Initiate", choices: [] });
    expect(granted).not.toHaveProperty("acquiredAtLevel");
    // Magic Initiate (Cleric) taken again at level 4, with WIS +1 and its own spell list.
    const own: PcFeature = {
      id: "feature-own" as PcFeatureId, name: "Magic Initiate", source: { ...pcCatalogOrigin(magicInitiate), applied: ["choice.asi.wis"] }, category: "feat",
      acquiredAtLevel: 4, choices: [{ key: "asi", selections: [{ key: "wis", label: "Wisdom" }] }], paragraphs: [],
    };
    const spells: PcSpellSource = {
      id: "source-own" as PcSpellSourceId, origin: pcBuildOrigin(magicInitiate), featureId: own.id,
      spells: [{ id: "spell-guidance" as PcSpellId, name: "Guidance", level: 0, availability: "learned" }],
    };
    const state: State = {
      ...sageTamsin, entity: { ...sageTamsin.entity, abilityScores: { ...sageTamsin.entity.abilityScores, wis: 17 } },
      build: { ...sageTamsin.build, features: reversed ? [own, granted] : [granted, own], spellSources: [...sageTamsin.build.spellSources, spells] },
    };

    const result = plan(state, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(result.removes).toEqual([{ what: "feature", id: granted.id, label: "Magic Initiate" }]);
    expect(result.build.features).toEqual([own]);
    expect(result.build.spellSources).toContainEqual(spells);
    expect(result.entity.abilityScores.wis).toBe(17);

    // With the background's copy deleted, the player's copy is not taken in its place.
    const alone = plan({ ...state, build: { ...state.build, features: [own] } }, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(alone.removes).toEqual([]);
    expect(alone.build.features).toEqual([own]);

    // A copy saved before levels were recorded still has its picks: the copy without picks goes.
    const untracked = withoutKey(own, "acquiredAtLevel");
    const older = plan({ ...state, build: { ...state.build, features: reversed ? [untracked, granted] : [granted, untracked] } }, { kind: "background", to: pcCatalogOrigin(scribe) }, catalog);
    expect(older.build.features).toEqual([untracked]);
  });

  test("Wood Elf to Human: the elf's darkvision goes, its walking speed is listed, and Human's acquire sets the walking speed", () => {
    const elf = acquire(woodElf, start({ species: pcBuildOrigin(woodElf) }), {}, catalog);
    expect(elf.entity).toMatchObject({ speeds: { walk: 35 }, senses: ["darkvision 60 ft."] });

    const result = plan(elf, { kind: "species", to: pcCatalogOrigin(human) }, catalog);
    expect(result.removes).toEqual([{ what: "sense", id: "darkvision", label: "Darkvision 60 ft." }]);
    expect(result.keeps).toEqual([{ what: "speed", id: "walk", label: "Walk speed 35 ft." }]);
    expect(result.entity).toMatchObject({ speeds: { walk: 35 }, senses: [] });

    const humanTamsin = acquire(human, applyPlan(elf, result), {}, catalog);
    expect(humanTamsin.entity.speeds).toEqual({ walk: 30 });
    expect(humanTamsin.entity.senses).toEqual([]);
  });

  test("a sense another answer names, or that now has another distance, stays listed; a speed only the old species named goes", () => {
    const tide = acquire(tidekin, start({ species: pcBuildOrigin(tidekin) }), {}, catalog);
    const eyes = acquire(umbralEyes, tide, {}, catalog);
    // The player widened tremorsense by hand since.
    const state: State = { ...eyes, entity: { ...eyes.entity, senses: ["darkvision 60 ft.", "tremorsense 30 ft."] } };
    expect(state.entity.speeds).toEqual({ walk: 30, swim: 30 });

    const result = plan(state, { kind: "species" }, catalog);
    expect(result.removes).toEqual([{ what: "speed", id: "swim", label: "Swim speed 30 ft." }]);
    expect(result.keeps).toEqual([
      { what: "speed", id: "walk", label: "Walk speed 30 ft." },
      { what: "sense", id: "darkvision", label: "Darkvision 60 ft." },
      { what: "sense", id: "tremorsense", label: "Tremorsense 30 ft." },
    ]);
    expect(result.entity).toMatchObject({ speeds: { walk: 30 }, senses: ["darkvision 60 ft.", "tremorsense 30 ft."] });

    // An answer that stays is not in `options`: it could name the swim speed, so nothing is removed by guess.
    const unknown = new Map([...catalog].filter(([id]) => id !== umbralEyes.id));
    const guarded = plan(state, { kind: "species" }, unknown);
    expect(guarded.removes).toEqual([]);
    expect(labels(guarded.keeps)).toContain("Swim speed 30 ft.");
    expect(guarded.entity.speeds).toEqual({ walk: 30, swim: 30 });
  });

  test("Human to Dwarf: the feat linked to Human’s filtered pick goes while the other feats stay", () => {
    const picks: PcFeatureChoice[] = [{ key: "origin-feat", selections: [{ key: "skilled", label: "Skilled", catalogId: skilled.id }] }];
    const withSage = acquire(sage, start({ species: pcBuildOrigin(human), background: pcBuildOrigin(sage) }), {}, catalog);
    const humanTamsin = acquire(human, withSage, { selections: picks }, catalog);
    const picked = humanTamsin.build.features.find(entry => entry.name === "Skilled")!;
    expect(picked).toMatchObject({ category: "feat" });
    expect(picked).not.toHaveProperty("acquiredAtLevel");
    const taken: PcFeature = { id: "feature-alert" as PcFeatureId, name: "Alert", source: pcCatalogOrigin(alert), category: "feat", acquiredAtLevel: 4, choices: [], paragraphs: [] };
    const state = { ...humanTamsin, build: { ...humanTamsin.build, features: [...humanTamsin.build.features, taken] } };

    const result = plan(state, { kind: "species", to: pcCatalogOrigin(dwarf) }, catalog);
    expect(featureNames(result.build)).toEqual(["Magic Initiate", "Alert"]);
    expect(labels(result.removes, "feature")).toEqual(["Skilled"]);
    expect(result.keeps.filter(entry => entry.what === "feature")).toEqual([]);

    const ambiguous = { ...state, build: { ...state.build, features: state.build.features.map(entry => withoutKey(entry, "from")) } };
    expect(plan(ambiguous, { kind: "species" }, catalog).keeps).toContainEqual({ what: "feature", id: picked.id, label: "Skilled", kept: "unattributed" });
  });
});

test("a typed choice ending in an ability and a walking speed mark are not increases", () => {
  const kin = option(700, "species", "Kin", { choices: [{ key: "gift", label: "Gift", kind: "manual", text: "Name your gift" }] });
  const species = { ...pcBuildOrigin(kin), applied: ["choice.gift.str", "speed.walk.30"] };
  const state = { entity: ENTITY, play: initialPcPlayState(), build: withClasses([], { species }) };
  const result = plan(state, { kind: "species" }, new Map([[kin.id, kin]]));
  expect(result.entity.abilityScores).toEqual(ENTITY.abilityScores);
  expect(result.keeps).toEqual([]);
  expect(result.removes).toEqual([]);
});

describe("Expertise when changing a background", () => {
  const insight = { kind: "skill" as const, value: "insight", label: "Insight" };
  const expert = { kind: "expertise" as const, key: "expert", label: "Expertise", count: 1, values: [] };
  const claim: PcFeatureChoice = { key: expert.key, rank: "expertise", selections: [{ key: "insight", label: "Insight" }] };
  const guard = { ...runeguard, choices: [expert] };
  const acolyte = option(701, "background", "Acolyte", { metadata: { proficiencies: [insight] }, choices: [expert] });
  const envoy = option(702, "background", "Envoy", { metadata: { proficiencies: [insight] } });
  const scribe = option(703, "background", "Scribe");
  const catalog = new Map([guard, acolyte, envoy, scribe].map(entry => [entry.id, entry]));

  test.each([
    { to: acolyte, owner: "class", rank: "expertise", removes: [] },
    { to: envoy, owner: "class", rank: "expertise", removes: [] },
    { to: scribe, owner: "class", rank: "none", removes: ["Insight Expertise", "Insight"] },
    // The one held already keeps its answer (C14-3-R14).
    { to: acolyte, owner: "background", rank: "expertise", removes: [] },
    { to: envoy, owner: "background", rank: "proficient", removes: ["Insight Expertise"] },
  ])("taking $to.name with a $owner claim previews and saves Insight at $rank", ({ to, owner, rank, removes }) => {
    const origin = { ...pcBuildOrigin(guard), choices: owner === "class" ? [claim] : [] };
    const build = withClasses([{ id: RG, level: 1, origin, hitDie: 12 }], {
      levels: [{ level: 1, classId: RG, spells: [] }],
      background: { ...pcBuildOrigin(acolyte), choices: owner === "background" ? [claim] : [] },
      skills: { insight: { rank: "expertise" } },
    });
    const state = { build, entity: ENTITY, play: initialPcPlayState() };
    const result = plan(state, { kind: "background", to: pcCatalogOrigin(to) }, catalog);
    const saved = acquire(to, applyPlan(state, result), {}, catalog);
    expect(saved.build.skills.insight?.rank).toBe(rank);
    expect(saved.build.classes[0].origin.choices).toEqual(origin.choices);
    expect(saved.build.background?.choices).toEqual(to === acolyte && owner === "background" ? [claim] : []);
    expect(result.build.skills.insight?.rank).toBe(rank);
    expect(labels(result.removes, "training")).toEqual(removes);
  });
});

test("remaining grants protect skills, tools and languages, and Expertise needs both a proficiency and a claim", () => {
  const skill = { kind: "skill", key: "skills", label: "Skills", count: 3, values: [] } as const;
  const kin = option(700, "species", "Kin", { choices: [
    { ...skill, values: [] }, { ...skill, kind: "expertise", key: "expert", values: [] },
    { kind: "proficiency", key: "language", label: "Languages", count: 2, values: [] },
    { kind: "proficiency", key: "tool", label: "Tools", count: 2, values: [] },
  ] });
  const guard = { ...runeguard, metadata: { startingProficiencies: [{ kind: "skill" as const, value: "insight", label: "Insight" }] },
    choices: kin.choices };
  const answer = (key: string, ...values: string[]): PcFeatureChoice => ({
    key, ...(key === "expert" ? { rank: "expertise" } : {}), selections: values.map(value => ({ key: value.toLowerCase(), label: value })),
  });
  const origin = { ...pcBuildOrigin(guard), choices: [answer("expert", "Insight", "Arcana"), answer("language", "Elvish")] };
  const build = withClasses([{ id: RG, level: 1, origin, hitDie: 12 }], {
    levels: [{ level: 1, classId: RG, spells: [] }],
    species: { ...pcBuildOrigin(kin), choices: [answer("skills", "Insight", "Arcana", "History"), answer("expert", "Religion"),
      answer("language", "Elvish", "Dwarvish"), answer("tool", "Lute", "Drum")] },
    background: { name: "Scholar", custom: { skills: ["history"], tools: ["Lute"] } },
    skills: { insight: { rank: "expertise" }, arcana: { rank: "expertise" }, religion: { rank: "expertise" }, history: { rank: "expertise" } },
    training: { ...initialPcBuild(ENTITY).training, languages: ["Elvish", "Dwarvish"], tools: ["Lute", "Drum"] },
  });
  const state = { entity: ENTITY, play: initialPcPlayState(), build };
  const result = plan(state, { kind: "species" }, new Map([[kin.id, kin], [guard.id, guard]]));
  // History's Expertise no answer gives (the species and background give only proficiency) was set by hand and stays
  // (15-R11); Religion's Expertise the species' answer gave goes back to proficient.
  expect(result.build.skills).toMatchObject({ insight: { rank: "expertise" }, arcana: { rank: "none" }, history: { rank: "expertise" }, religion: { rank: "proficient" } });
  expect(result.build.training).toMatchObject({ languages: ["Elvish"], tools: ["Lute"] });
  expect(labels(result.keeps, "training")).toEqual(expect.arrayContaining(["Insight", "Lute", "Elvish"]));
  const partial = plan(state, { kind: "species" }, new Map([[kin.id, kin]]));
  expect(partial.build.skills).toEqual(build.skills);
  expect(partial.build.training).toEqual(build.training);
});

test("a nested feature without a class link takes its acquired pool even when that pool scales with the class", () => {
  const child = option(700, "feat", "Gift");
  const parent = { ...stoneCharge, references: [gains(3, child)] };
  const state = stoneboundTamsin();
  const id = "pool-gift" as PcManualPoolId;
  state.build.features.push({ id: "feature-gift" as PcFeatureId, category: "feat", name: child.name, source: pcCatalogOrigin(child), poolIds: [id], choices: [], paragraphs: [] });
  state.build.pools.push({ ...state.build.pools[0], id, label: "Gift", source: pcCatalogOrigin(child), resourceKey: "gift" });
  const result = plan(state, { kind: "subclass", classId: RG }, new Map([...CATALOG, [parent.id, parent], [child.id, child]]));
  expect(labels(result.removes, "feature")).toContain("Gift");
  expect(labels(result.removes, "pool")).toContain("Gift");
});

test("removing an unlinked gift leaves the class copy and its scaled uses intact", () => {
  const gift = option(701, "feat", "Gift");
  const state = stoneboundTamsin();
  const id = "pool-gift" as PcManualPoolId;
  const free: PcFeature = { id: "feature-free" as PcFeatureId, category: "feat", name: gift.name, source: pcCatalogOrigin(gift),
    from: { ref: "background", choice: "gift" }, choices: [], paragraphs: [] };
  const held = { ...free, id: "feature-held" as PcFeatureId, from: undefined, classId: RG, poolIds: [id] };
  state.build.background = { name: "Wanderer" };
  state.build.features.push(free, held);
  state.build.pools.push({ ...state.build.pools[0], id, label: "Gift", source: pcCatalogOrigin(gift), resourceKey: "gift" });
  const result = plan(state, { kind: "background" }, new Map([...CATALOG, [gift.id, gift]]));
  expect(result.build.features).not.toContainEqual(free);
  expect(result.build.features).toContainEqual(held);
  expect(result.build.pools).toEqual(state.build.pools);
});

test("an increase whose mark the option no longer names is kept, not subtracted", () => {
  const dwarf = option(450, "species", "Hill Dwarf", { metadata: { abilityIncreases: [{ ability: "con", amount: 2 }] } });
  const state: State = {
    build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], { species: { ...pcBuildOrigin(dwarf), applied: ["fixed.con"] } }),
    entity: { ...ENTITY, abilityScores: { ...ENTITY.abilityScores, con: 16 } }, play: initialPcPlayState(),
  };
  const changed = { ...dwarf, revision: 2, metadata: { abilityIncreases: [{ ability: "wis", amount: 1 }] } };
  const result = plan(state, { kind: "species" }, new Map([[dwarf.id, changed]]));
  expect(result.entity.abilityScores.con).toBe(16);
  expect(result.keeps).toEqual([{ what: "abilityIncrease", id: "fixed.con", label: "Hill Dwarf: CON increase" }]);
  expect(result.removes).toEqual([]);

  const current = plan(state, { kind: "species" }, new Map([[dwarf.id, dwarf]]));
  expect(current.entity.abilityScores.con).toBe(14);
});

// ─── Levels ───────────────────────────────────────────────────────────────────

describe("removing levels", () => {
  const martialArts = feature(511, "Martial Arts", 1);
  const focus = feature(512, "Focus", 2);
  const evasion = feature(513, "Evasion", 3);
  const extraAttack = feature(515, "Extra Attack", 5);
  const empowered = feature(516, "Empowered Strikes", 6);
  const monk = option(501, "class", "Monk", {
    metadata: { hitDie: { count: 1, faces: 8 } },
    references: [gains(1, martialArts), gains(2, focus), gains(3, evasion), gains(5, extraAttack), gains(6, empowered)],
  });
  const catalog = new Map([monk, martialArts, focus, evasion, extraAttack, empowered].map(entry => [entry.id, entry]));
  const MONK = "monk" as PcClassId;

  /** A Monk who acquired the first four levels together, then took 5 and 6 one at a time. */
  function monkSix(levels: PcLevelRecord[]): State {
    let state: State = { build: withClasses([{ id: MONK, origin: pcBuildOrigin(monk), level: 4, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    state = acquire(monk, state, { classId: MONK }, catalog);
    for (const level of [5, 6]) {
      state = { ...state, build: { ...state.build, classes: [{ ...state.build.classes[0], level }] } };
      state = acquire(monk, state, { classId: MONK }, catalog);
    }
    return { ...state, build: { ...state.build, levels: classRecords(...state.build.classes).map(row => levels.find(record => record.level === row.level) ?? row) } };
  }

  test("undo after a move keeps nested maneuvers still earned through the Battle Master progression", () => {
    const fighter = option(740, "class", "Fighter", { metadata: { subclassEntryLevel: 3 } });
    const maneuvers = feature(741, "Maneuver Options", 3, "subclassFeature");
    const heading = option(742, "subclassFeature", "Battle Master", { level: 3, references: [{ relation: "feature", option: identity(maneuvers) }] });
    const master = option(743, "subclass", heading.name, { references: [gains(3, heading)] });
    const catalog = new Map([fighter, master, heading, maneuvers].map(row => [row.id, row]));
    const classId = "fighter" as PcClassId;
    const other = "wizard" as PcClassId;
    const build = withClasses([
      { id: classId, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(master), level: 3, hitDie: 10 },
      { id: other, origin: { name: "Wizard" }, level: 1, hitDie: 6 },
    ], { levels: [classId, other, classId, classId].map((id, i) => ({ level: i + 1, classId: id, spells: [] })) });
    const start = acquire(master, { build, entity: ENTITY, play: initialPcPlayState() }, { classId }, catalog);
    const before = acquire(heading, start, { classId }, catalog);
    before.build.features[1].choices = [{ key: "maneuvers", selections: [{ key: "parry", label: "Parry" }] }];
    expect(before.build.features[1]).toMatchObject({ classId, acquiredAtLevel: 4 });
    const move = plan(before, { kind: "class", level: 2, toClassId: classId }, catalog);
    const undo = plan(applyPlan(before, move), { kind: "removeLevels", fromLevel: 4 }, catalog);
    expect(undo.build.features).toEqual(before.build.features);
  });

  test("moving Wizard 1 to Fighter before Fighter 2 then undoing Fighter 3 keeps the level-two class and subclass grants", () => {
    const surge = feature(711, "Action Surge", 2);
    const guard = feature(712, "Champion's Guard", 2, "subclassFeature");
    const critical = feature(713, "Improved Critical", 3, "subclassFeature");
    const fighter = option(714, "class", "Fighter", { metadata: { subclassEntryLevel: 2 }, references: [gains(2, surge)] });
    const champion = option(715, "subclass", "Champion", { parent: identity(fighter), references: [gains(2, guard), gains(3, critical)] });
    const wizard = option(716, "class", "Wizard");
    const options = new Map([fighter, champion, wizard, surge, guard, critical].map(detail => [detail.id, detail]));
    const classId = "fighter" as PcClassId;
    const other = "wizard" as PcClassId;
    const build = withClasses([
      { id: classId, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(champion), level: 2, hitDie: 10 },
      { id: other, origin: pcBuildOrigin(wizard), level: 1, hitDie: 6 },
    ], { levels: [classId, other, classId].map((id, i) => ({ level: i + 1, classId: id, spells: [] })) });
    const start = acquire(fighter, { build, entity: ENTITY, play: initialPcPlayState() }, { classId }, options);
    const before = acquire(champion, start, { classId }, options);
    const move = plan(before, { kind: "class", level: 2, toClassId: classId }, options);
    const moved = acquire(champion, applyPlan(before, move), { classId, characterLevel: 2 }, options);
    expect(moved.build.features.map(row => [row.name, row.acquiredAtLevel])).toEqual([
      ["Action Surge", 3], ["Champion's Guard", 3], ["Improved Critical", 2],
    ]);

    const undo = plan(moved, { kind: "removeLevels", fromLevel: 3 }, options);
    expect(labels(undo.removes, "feature")).toEqual(["Improved Critical"]);
    expect(undo.build.features).toEqual(before.build.features);
    expect(validatePcBuild(undo.build)).toEqual([]);
  });

  test.each(["class", "subclass"] as const)("undo after a move keeps the level-two %s pick and answer and removes the other owner's level-three pair", kept => {
    const style = (level: number) => ({ kind: "feat" as const, key: "style", label: "Style", level, count: 1, filter: { families: [] } });
    const fighter = option(721, "class", "Fighter", { metadata: { subclassEntryLevel: 2 }, choices: [style(kept === "class" ? 2 : 3)] });
    const champion = option(722, "subclass", "Champion", { parent: identity(fighter), choices: [style(kept === "subclass" ? 2 : 3)] });
    const wizard = option(723, "class", "Wizard");
    const defense = option(724, "feat", "Defense");
    const dueling = option(725, "feat", "Dueling");
    const options = new Map([fighter, champion, wizard, defense, dueling].map(detail => [detail.id, detail]));
    const classId = "fighter" as PcClassId;
    const other = "wizard" as PcClassId;
    const build = withClasses([
      { id: classId, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(champion), level: 2, hitDie: 10 },
      { id: other, origin: pcBuildOrigin(wizard), level: 1, hitDie: 6 },
    ], { levels: [classId, other, classId].map((id, i) => ({ level: i + 1, classId: id, spells: [] })) });
    function pick(state: State, owner: "class" | "subclass", feat: PcCatalogOptionDetail, characterLevel: number) {
      const selections = [{ key: "style", selections: [{ key: feat.name.toLowerCase(), label: feat.name, catalogId: feat.id }] }];
      const taken = acquire(owner === "class" ? fighter : champion, state, { classId, characterLevel, selections }, options);
      return { ...taken, build: pcWithOriginAnswers(taken.build, `${owner}:${classId}`, selections) };
    }
    const before = pick({ build, entity: ENTITY, play: initialPcPlayState() }, kept, defense, 3);
    const move = plan(before, { kind: "class", level: 2, toClassId: classId }, options);
    const lost = kept === "class" ? "subclass" : "class";
    const moved = pick(applyPlan(before, move), lost, dueling, 2);
    expect(moved.build.classes[0].origin.choices).toHaveLength(1);
    expect(moved.build.classes[0].subclass?.choices).toHaveLength(1);
    expect(moved.build.features).toMatchObject([
      { name: "Defense", acquiredAtLevel: 3, from: { ref: `${kept}:${classId}`, choice: "style" } },
      { name: "Dueling", acquiredAtLevel: 2, from: { ref: `${lost}:${classId}`, choice: "style" } },
    ]);

    const undo = plan(moved, { kind: "removeLevels", fromLevel: 3 }, options);
    expect(labels(undo.removes, "feature")).toEqual(["Dueling"]);
    expect(undo.build.features).toEqual(before.build.features);
    expect(undo.build.classes[0].origin.choices).toEqual(before.build.classes[0].origin.choices);
    expect(undo.build.classes[0].subclass?.choices).toEqual(before.build.classes[0].subclass?.choices);
    expect(validatePcBuild(undo.build)).toEqual([]);
  });

  test("undo removes the level feat, class picks and notes, preserving an unrelated boon and earlier answers", () => {
    const state = monkSix([]);
    const gift = option(701, "feat", "Gift");
    const detail = { ...monk, choices: [1, 6].map(level => ({ kind: "feat" as const, level, key: `gift-${level}`, label: "Gift", count: 1, filter: { families: [] } })) };
    const choices = detail.choices.map(({ key }) => ({ key, selections: [{ key: "gift", label: "Gift", catalogId: gift.id }] }));
    state.build.classes[0].origin = { ...pcBuildOrigin(detail), choices, applied: ["choice.gift-6.Typed"] };
    const boon: PcFeature = { id: "feature-boon" as PcFeatureId, category: "feat", name: "Boon", source: pcCatalogOrigin(gift),
      acquiredAtLevel: 6, choices: [], paragraphs: [] };
    state.build.features.push(boon, { ...boon, id: "feature-feat-at-level-6" as PcFeatureId },
      { ...boon, id: "feature-follows" as PcFeatureId, classId: MONK, level: 1 },
      { ...boon, id: "feature-unresolved" as PcFeatureId, from: { ref: `class:${MONK}`, choice: "missing" } },
      { ...boon, id: "feature-linked" as PcFeatureId, acquiredAtLevel: undefined, from: { ref: `class:${MONK}`, choice: "gift-6" } },
      { ...boon, id: "feature-background" as PcFeatureId, from: { ref: "background", choice: "gift" } });
    state.build.customNotes = [5, 6].map(level => ({ decision: `level:${level}:line:gift`, kind: "ruleAside", label: "Gift" }));
    const result = plan(state, { kind: "removeLevels", fromLevel: 6 }, new Map([...catalog, [detail.id, detail], [gift.id, gift]]));
    expect(result.build.features.filter(feature => feature.source.catalogId === gift.id).map(feature => feature.id)).toEqual([boon.id, "feature-background"]);
    expect(result.keeps).toContainEqual(expect.objectContaining({ id: boon.id, kept: "unattributed" }));
    expect(result.build.classes[0].origin).toEqual({ ...pcBuildOrigin(detail), choices: [choices[0]] });
    expect(result.build.customNotes).toEqual([state.build.customNotes[0]]);
    expect(result.entity.abilityScores).toEqual(ENTITY.abilityScores);
  });

  test("levels 5–6 of a Monk 6 go with their records, their features and the hit points they recorded", () => {
    const monk6 = monkSix([
      { level: 4, classId: MONK, hp: { method: "average", value: 5 }, spells: [] },
      { level: 5, classId: MONK, hp: { method: "roll", value: 7 }, spells: [] },
      { level: 6, classId: MONK, spells: [] },
    ]);
    expect(monk6.build.features.map(entry => [entry.name, entry.acquiredAtLevel])).toEqual([
      ["Martial Arts", undefined], ["Focus", undefined], ["Evasion", undefined], ["Extra Attack", 5], ["Empowered Strikes", 6],
    ]);
    const result = plan(monk6, { kind: "removeLevels", fromLevel: 5 }, catalog);
    expect(result.build.classes).toEqual([{ ...monk6.build.classes[0], level: 4 }]);
    expect(result.build.levels).toEqual(monk6.build.levels?.slice(0, 4));
    // Level 5 recorded 7 before Constitution (+2); level 6 recorded nothing, so it takes nothing away.
    expect(result.entity.hp).toBe(ENTITY.hp - 9);
    expect(featureNames(result.build)).toEqual(["Martial Arts", "Focus", "Evasion"]);
    expect(labels(result.removes)).toEqual(["Extra Attack", "Empowered Strikes", "Level 5", "Level 6"]);
    expect(result.touchedLevels).toEqual([5, 6]);
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("undoing the level the subclass arrived at takes the subclass, its uses and its spell with it", () => {
    const tamsin = stoneboundTamsin();
    const state = { ...tamsin, build: { ...tamsin.build, levels: [...tamsin.build.levels!.slice(0, 2), { level: 3, classId: RG, hp: { method: "average" as const, value: 7 }, spells: [] }] } };
    const result = plan(state, { kind: "removeLevels", fromLevel: 3 });
    expect(result.build.classes).toEqual([{ ...withoutKey(tamsin.build.classes[0], "subclass"), level: 2 }]);
    expect(featureNames(result.build)).toEqual(["Rune Sight"]);
    expect(labels(result.removes)).toEqual(["Rune Ward", "Stone Charge", "Stone Charges", "Shield", "Level 3", "Stonebound"]);
    expect(result.build.pools.map(pool => pool.label)).toEqual(["Rune Charges"]);
    expect(result.entity.hp).toBe(ENTITY.hp - 9);
    expect(result.touchedLevels).toEqual([3]);
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("an increase the class gave at a removed level is subtracted and its mark cleared", () => {
    const levelled = { ...runeguard, choices: [{ key: "asi-3", label: "Increase", kind: "ability" as const, count: 1, amount: 2, level: 3,
      values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] }] };
    const state: State = {
      build: withClasses([{ id: RG, origin: { ...pcBuildOrigin(levelled), applied: ["choice.asi-3.str"] }, level: 3, hitDie: 12 }]),
      entity: { ...ENTITY, abilityScores: { ...ENTITY.abilityScores, str: 12 } }, play: initialPcPlayState(),
    };
    const result = plan(state, { kind: "removeLevels", fromLevel: 3 }, new Map([[levelled.id, levelled]]));
    expect(result.entity.abilityScores.str).toBe(10);
    expect(result.build.classes[0].origin).toEqual(pcBuildOrigin(levelled));
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Runeguard: STR +2"]);
  });

  test("a class whose last level goes leaves the build; the player's uses keep their number and nothing points at it", () => {
    const fighter = option(601, "class", "Fighter", { metadata: {
      hitDie: { count: 1, faces: 10 },
      resources: [{ key: "surge", label: "Action Surge", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "short", kind: "all" }] }],
    } });
    const FIGHTER = "fighter" as PcClassId;
    const monk6 = monkSix([]);
    const multiclass: State = { ...monk6, build: { ...monk6.build, classes: [...monk6.build.classes, { id: FIGHTER, origin: pcBuildOrigin(fighter), level: 1, hitDie: 10 }] } };
    const fighting = acquire(fighter, multiclass, { classId: FIGHTER }, new Map([[fighter.id, fighter]]));
    const own: PcPoolDefinition = { id: "pool-own" as PcManualPoolId, label: "Second Wind", capacity: 0, source: { name: "House rule" }, recovery: [],
      scaling: { kind: "formula", by: "classLevel", factor: 2, classId: FIGHTER } };
    const typed: PcFeature = { id: "feature-typed" as PcFeatureId, name: "Shield Wall", source: { name: "Fighter" }, category: "class", classId: FIGHTER, choices: [], paragraphs: [] };
    const state = { ...fighting, build: { ...fighting.build, pools: [...fighting.build.pools, own], features: [...fighting.build.features, typed],
      levels: [...monk6.build.levels!, { level: 7, classId: FIGHTER, hp: { method: "max" as const, value: 10 }, spells: [] }] } };
    expect(state.build.pools.map(pool => pool.label)).toEqual(["Action Surge", "Second Wind"]);

    const result = plan(state, { kind: "removeLevels", fromLevel: 7 }, new Map([...catalog, [fighter.id, fighter]]));
    expect(result.build.classes.map(entry => entry.id)).toEqual([MONK]);
    expect(result.build.pools).toEqual([{ id: own.id, label: "Second Wind", capacity: 2, source: own.source, recovery: [] }]);
    expect(result.build.features.at(-1)).toEqual(withoutKey(typed, "classId"));
    expect(result.keeps).toEqual([{ what: "feature", id: typed.id, label: "Shield Wall", kept: "custom" }]);
    expect(result.build.levels).toEqual(monk6.build.levels);
    expect(result.entity.hp).toBe(ENTITY.hp - 12);
    expect(validatePcBuild(result.build)).toEqual([]);
  });
});

describe("a feature two classes hold, such as Ability Score Improvement", () => {
  const improvement = option(620, "classFeature", "Ability Score Improvement", {
    choices: [{ key: "asi", label: "Increase", kind: "ability", count: 1, amount: 2, values: [{ value: "str", label: "Strength" }, { value: "int", label: "Intelligence" }] }],
  });
  const fighter = option(601, "class", "Fighter", { references: [gains(4, improvement)] });
  const wizard = option(602, "class", "Wizard", { references: [gains(4, improvement)] });
  const catalog = new Map([improvement, fighter, wizard].map(entry => [entry.id, entry]));
  const FIGHTER = "fighter" as PcClassId;
  const WIZARD = "wizard" as PcClassId;
  const copy = (id: string, classId: PcClassId, acquiredAtLevel: number | undefined, ability: PcAbility): PcFeature => ({
    id: id as PcFeatureId, name: improvement.name, source: { ...pcCatalogOrigin(improvement), applied: [`choice.asi.${ability}`] }, category: "class", level: 4, classId,
    ...(acquiredAtLevel ? { acquiredAtLevel } : {}), choices: [{ key: "asi", selections: [{ key: ability, label: ability }] }], paragraphs: [],
  });
  /** Fighter 4 (levels 1–4, STR +2 at 4) then Wizard 4 (levels 5–8, INT +2 at 8), with HP recorded for 5–8. */
  const fighterWizard = (tracked = true): State => ({
    build: withClasses([
      { id: FIGHTER, origin: pcBuildOrigin(fighter), level: 4, hitDie: 10 },
      { id: WIZARD, origin: pcBuildOrigin(wizard), level: 4, hitDie: 6 },
    ], {
      features: [copy("feature-f-asi", FIGHTER, tracked ? 4 : undefined, "str"), copy("feature-w-asi", WIZARD, tracked ? 8 : undefined, "int")],
      levels: [...classRecords({ id: FIGHTER, level: 4 }), ...[5, 6, 7, 8].map(level => ({ level, classId: WIZARD, hp: { method: "average" as const, value: 4 }, spells: [] }))],
    }),
    entity: { ...ENTITY, abilityScores: { ...ENTITY.abilityScores, str: 12, int: 12 } }, play: initialPcPlayState(),
  });

  test.each([["with", true], ["without", false]])("removing the Wizard's 4th level takes only the Wizard's copy and its increase (%s the level it was taken at)", (_, tracked) => {
    const result = plan(fighterWizard(tracked), { kind: "removeLevels", fromLevel: 8 }, catalog);
    expect(result.build.features.map(entry => entry.id)).toEqual(["feature-f-asi"]);
    expect(result.entity.abilityScores).toMatchObject({ str: 12, int: 10 });
    expect(labels(result.removes)).toEqual(["Ability Score Improvement", "Ability Score Improvement: INT +2", "Level 8"]);
  });

  test("a shared improvement still earned by the Wizard's progression keeps its increase despite a different stored level", () => {
    const state = fighterWizard();
    const earlier = { ...wizard, references: [gains(3, improvement)] };
    const undo = plan(state, { kind: "removeLevels", fromLevel: 8 }, new Map([...catalog, [wizard.id, earlier]]));
    expect(labels(undo.removes, "feature")).toEqual([]);
    expect(undo.build.features).toEqual(state.build.features);
    expect(undo.entity.abilityScores).toEqual(state.entity.abilityScores);
  });

  test("moving level 8 to the Fighter takes the Wizard's 4th level, keeps the record without its hit points, and flags the level", () => {
    const result = plan(fighterWizard(), { kind: "class", level: 8, toClassId: FIGHTER }, catalog);
    expect(result.build.classes.map(entry => [entry.id, entry.level])).toEqual([[FIGHTER, 5], [WIZARD, 3]]);
    expect(result.build.levels?.at(-1)).toEqual({ level: 8, classId: FIGHTER, spells: [], rollOwed: true });
    expect(result.entity.hp).toBe(ENTITY.hp - 6);
    expect(result.build.features.map(entry => entry.id)).toEqual(["feature-f-asi"]);
    expect(result.touchedLevels).toEqual([8]);
    expect(validatePcBuild(result.build)).toEqual([]);
  });

  test("moving the last Wizard level removes only its recorded spells and leaves at least one hit point", () => {
    const state = fighterWizard();
    state.entity.hp = 2;
    const learned = { id: "spell-light" as PcSpellId, spellId: 7, name: "Light", level: 0, availability: "learned" as const };
    const manual = { ...learned, id: "spell-fire" as PcSpellId, spellId: 8, name: "Fire Bolt" };
    state.build.classes[1].level = 1;
    state.build.levels = [1, 2, 3, 4, 5].map(level => ({ level, classId: level === 5 ? WIZARD : FIGHTER, spells: level === 5 ? [7] : [], hp: { method: "average", value: 4 } }));
    state.build.features[1] = { ...state.build.features[1], level: undefined };
    state.build.spellSources = [
      { id: "wizard" as PcSpellSourceId, classId: WIZARD, origin: pcCatalogOrigin(wizard), spells: [learned, manual] },
      { id: "fighter" as PcSpellSourceId, classId: FIGHTER, origin: pcCatalogOrigin(fighter), spells: [{ ...learned, id: "other" as PcSpellId }] },
    ];
    const result = plan(state, { kind: "class", level: 5, toClassId: FIGHTER }, catalog);
    expect(result.entity.hp).toBe(1);
    expect(result.build.features.map(entry => entry.id)).toEqual(["feature-f-asi"]);
    expect(result.build.spellSources[0]).not.toHaveProperty("classId");
    expect(result.build.spellSources.map(source => source.spells.map(spell => spell.id))).toEqual([[manual.id], ["other"]]);
    expect(result.removes.filter(row => row.what === "spell").map(row => row.id)).toEqual([learned.id]);
    expect(labels(result.keeps, "spell")).toEqual(["Fire Bolt"]);
  });

  test("lowering a class keeps an unrelated expertise on its earlier proficiency", () => {
    const state = fighterWizard();
    const detail = { ...wizard, choices: [{ kind: "skill" as const, key: "study", label: "Study", level: 1, count: 1,
      values: [{ value: "arcana", label: "Arcana" }] }] };
    state.build.classes[1].origin.choices = [{ key: "study", selections: [{ key: "arcana", label: "Arcana" }] }];
    state.build.skills.arcana = { rank: "expertise" };
    const result = plan(state, { kind: "removeLevels", fromLevel: 8 }, new Map([...catalog, [detail.id, detail]]));
    expect(result.build.skills.arcana).toEqual({ rank: "expertise" });
    expect(labels(result.removes)).not.toContain("Arcana Expertise");
  });

  test("a missing class copy cannot take an independent grant in its place", () => {
    const state = fighterWizard();
    const own = withoutKey(copy("feature-own", WIZARD, 8, "dex"), "classId");
    state.build.features = [state.build.features[0], own];
    const result = plan(state, { kind: "removeLevels", fromLevel: 5 }, catalog);
    expect(result.build.features).toContainEqual(own);
    expect(result.keeps).toContainEqual(expect.objectContaining({ id: own.id, kept: "unattributed" }));
    expect(result.entity.abilityScores).toEqual(state.entity.abilityScores);
  });

  test("a class leaving the build takes its linked copy only once, sparing the same option taken independently", () => {
    const state = fighterWizard();
    const own = withoutKey(copy("feature-own", WIZARD, 2, "dex"), "classId");
    state.build.features.push(own);
    const result = plan(state, { kind: "removeLevels", fromLevel: 5 }, catalog);
    expect(result.build.features).toContainEqual(own);
  });

  test("a class the build does not hold is refused with the reason and nothing changed", () => {
    const state = fighterWizard();
    const result = plan(state, { kind: "class", level: 8, toClassId: "rogue" as PcClassId }, catalog);
    expect(result).toMatchObject({ build: state.build, removes: [], touchedLevels: [] });
    expect(result.keeps).toEqual([{ what: "level", label: expect.any(String) }]);
  });
});

test("an attack drawn with a removed feature or spell stays, without the link", () => {
  const tamsin = stoneboundTamsin();
  const stone = tamsin.build.features.find(entry => entry.name === "Stone Charge")!;
  const source = tamsin.build.spellSources[0];
  const shield = source.spells.find(spell => spell.name === "Shield")!;
  const attacks: PcAttack[] = [
    { id: "attack-stone" as PcAttackId, name: "Stone Slam", timing: "action", roll: { kind: "attack", ability: "str", proficient: true }, damage: [], featureId: stone.id },
    { id: "attack-shield" as PcAttackId, name: "Shield Bash", timing: "action", roll: { kind: "spell", sourceId: source.id, spellId: shield.id as PcSpellId, roll: "attack" }, damage: [] },
  ];
  const result = plan({ ...tamsin, build: { ...tamsin.build, attacks } }, { kind: "subclass", classId: RG, to: pcCatalogOrigin(skyward) });
  expect(result.build.attacks.map(attack => attack.name)).toEqual(["Stone Slam", "Shield Bash"]);
  expect(result.build.attacks[0]).not.toHaveProperty("featureId");
  expect(labels(result.keeps, "attack")).toEqual(["Stone Slam", "Shield Bash"]);
  expect(validatePcBuild(result.build)).toEqual([]);
});

// ─── One answer per optional-feature progression (05) ─────────────────────────

// The shapes the import gives since step 05, written out by hand: the subclass asks Maneuvers 3, 2, 2, 2 at 3, 7, 10 and
// 15 from family MV:B, and Maneuver Options names the maneuvers as mentions and asks nothing.
describe("an optional-feature progression is the one answer (05)", () => {
  const classId = "fighter" as PcClassId;
  const pick = (target: PcCatalogOptionDetail) => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id });
  const asks = (key: string, level: number, count: number, families: string[], label: string) =>
    ({ kind: "optionalFeature" as const, key, label, count, filter: { families }, level });
  const fighter = option(760, "class", "Fighter", { metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 10 } } });
  const [ambush, parry, rally, riposte, trip] = ["Ambush", "Parry", "Rally", "Riposte", "Trip Attack"]
    .map((name, index) => option(761 + index, "optionalFeature", name, { families: ["MV:B"] }));
  const listed = option(766, "subclassFeature", "Maneuver Options", { level: 3,
    references: [ambush, parry, rally, riposte, trip].map(target => ({ relation: "mention" as const, option: identity(target) })) });
  const combat = feature(767, "Combat Superiority", 3, "subclassFeature");
  const heading = option(768, "subclassFeature", "Battle Master", { level: 3,
    references: [combat, listed].map(child => ({ relation: "feature" as const, option: identity(child) })) });
  const critical = feature(769, "Improved Critical", 3, "subclassFeature");
  const champion = option(770, "subclass", "Champion", { parent: identity(fighter), references: [gains(3, critical)] });
  const master = option(771, "subclass", "Battle Master", {
    parent: identity(fighter), references: [gains(3, heading)],
    choices: [[3, 3], [7, 2], [10, 2], [15, 2]].map(([level, count]) => asks(`optionalfeatureProgression-1-${level}`, level, count, ["MV:B"], "Maneuvers")),
  });
  const catalog = new Map([fighter, ambush, parry, rally, riposte, trip, listed, combat, heading, critical, champion, master].map(row => [row.id, row]));
  const atLevel = (state: State, level: number): State => {
    const classes = state.build.classes.map(entry => ({ ...entry, level }));
    return { ...state, build: { ...state.build, classes, levels: classRecords(...classes) } };
  };
  const threePicks = [{ key: "optionalfeatureProgression-1-3", selections: [ambush, parry, rally].map(pick) }];
  const held = (build: PcBuild) => build.features.filter(entry => [ambush, parry, rally, riposte, trip].some(target => target.id === entry.source.catalogId)).map(entry => entry.name);
  const open = (target: PcCatalogOptionDetail, state: State, selections: PcFeatureChoice[] = []) => resolveAcquirePlan(target, {
    build: state.build, entity: state.entity, classId, characterLevel: pcTotalLevel(state.build), selections,
  }).lines.filter(line => line.unticked === "choice").map(line => line.label);

  /** Fighter 3 Champion, then Battle Master with Ambush, Parry and Rally, as the Level 3 stop saves it. */
  function battleMaster(): State {
    const start: State = { build: withClasses([{ id: classId, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(champion), level: 3, hitDie: 10 }]), entity: ENTITY, play: initialPcPlayState() };
    const asChampion = acquire(champion, start, { classId }, catalog);
    const switched = applyPlan(asChampion, plan(asChampion, { kind: "subclass", classId, to: pcCatalogOrigin(master) }, catalog));
    const withMaster = acquire(master, switched, { classId, selections: threePicks }, catalog);
    return acquire(listed, acquire(heading, withMaster, { classId }, catalog), { classId }, catalog);
  }

  test("Champion to Battle Master with three picks: three maneuvers held once, and nothing at Fighter 3 asks again", () => {
    const state = battleMaster();
    expect(featureNames(state.build)).toEqual(["Battle Master", "Ambush", "Parry", "Rally", "Combat Superiority", "Maneuver Options"]);
    expect(state.build.features.slice(1, 4).map(entry => entry.from?.choice)).toEqual(Array(3).fill("optionalfeatureProgression-1-3"));
    // The level-3 answer is complete, and Maneuver Options grants and asks nothing of its own.
    expect(open(master, state, threePicks)).toEqual([]);
    expect(resolveAcquirePlan(listed, { build: state.build, entity: state.entity, classId, characterLevel: 3 }).lines.map(line => line.label)).toEqual(["Maneuver Options"]);
    expect(validatePcBuild(state.build)).toEqual([]);
  });

  test("Fighter 7 asks Maneuvers once for two; Undo 7 keeps the first three; switching back to Champion takes them all", () => {
    const at7 = atLevel(battleMaster(), 7);
    expect(open(master, at7, threePicks)).toEqual(["Maneuvers"]);
    const answered = [...threePicks, { key: "optionalfeatureProgression-1-7", selections: [riposte, trip].map(pick) }];
    const seven = acquire(master, at7, { classId, selections: answered }, catalog);
    expect(held(seven.build)).toEqual(["Ambush", "Parry", "Rally", "Riposte", "Trip Attack"]);
    expect(open(master, seven, answered)).toEqual([]);

    const undo = plan(seven, { kind: "removeLevels", fromLevel: 7 }, catalog);
    expect(labels(undo.removes, "feature")).toEqual(["Riposte", "Trip Attack"]);
    const six = applyPlan(seven, undo);
    expect(held(six.build)).toEqual(["Ambush", "Parry", "Rally"]);

    const back = plan(six, { kind: "subclass", classId, to: pcCatalogOrigin(champion) }, catalog);
    expect(labels(back.removes, "feature")).toEqual(["Battle Master", "Ambush", "Parry", "Rally", "Combat Superiority", "Maneuver Options"]);
    const asChampion = acquire(champion, applyPlan(six, back), { classId }, catalog);
    expect(held(asChampion.build)).toEqual([]);
    expect(featureNames(asChampion.build)).toEqual(["Improved Critical"]);
  });

  test("Undo 7 releases only the later copy of a maneuver also chosen at 3, even when hidden", () => {
    const start = atLevel(battleMaster(), 7);
    const later = { key: "optionalfeatureProgression-1-7", selections: [ambush, trip].map(pick) };
    const seven = acquire(master, start, { classId, selections: [later] }, catalog);
    const copies = (build: PcBuild) => build.features.filter(entry => entry.source.catalogId === ambush.id);
    expect(copies(seven.build).map(entry => entry.from?.choice)).toEqual([threePicks[0].key, later.key]);
    const undo = plan(seven, { kind: "removeLevels", fromLevel: 7 }, catalog);
    expect(copies(undo.build)).toEqual(copies(start.build));
    const hidden = { ...undo.build, features: seven.build.features };
    const settled = pcWithoutLostAwards(seven.build, hidden, new Set(copies(seven.build).map(entry => entry.id)), catalog);
    expect(copies(settled)).toEqual(copies(start.build));
  });

  test("a feat sharing the family is a separate decision: Martial Adept still asks its two while Battle Master is complete", () => {
    const adept = option(772, "feat", "Martial Adept", { choices: [{ kind: "optionalFeature", key: "optionalfeatureProgression-1-*", label: "Maneuvers", count: 2, filter: { families: ["MV:B"] } }] });
    const state = battleMaster();
    expect(open(master, state, threePicks)).toEqual([]);
    expect(resolveAcquirePlan(adept, { build: state.build, entity: state.entity, characterLevel: 3 }).lines.filter(line => line.unticked === "choice").map(line => line.label)).toEqual(["Maneuvers"]);
  });

  test("Way of the Four Elements: Elemental Attunement once with one free pick at 3, a pick of its own at 6, Undo back to 3, a replay, and gone with the subclass", () => {
    const monkId = "monk" as PcClassId;
    const [attunement, fangs, whip, fist] = ["Elemental Attunement", "Fangs of the Fire Snake", "Water Whip", "Fist of Unbroken Air"]
      .map((name, index) => option(781 + index, "optionalFeature", name, { families: ["ED"] }));
    // 05-R6: another of the Monk's own choices over the same family, which a progression pick must not be credited with.
    const monk = option(780, "class", "Monk", { metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 8 } },
      choices: [asks("other", 1, 1, ["ED"], "Other discipline")] });
    const disciplines = option(785, "subclassFeature", "Elemental Disciplines", { level: 3,
      references: [attunement, fangs, whip, fist].map(target => ({ relation: "mention" as const, option: identity(target) })) });
    // As imported since 05-R5: Attunement is a level-3 grant, and each free pick is the live ED family.
    const tradition = option(786, "subclass", "Way of the Four Elements", {
      parent: identity(monk),
      references: [gains(3, disciplines), { relation: "grant", option: { ...identity(attunement), families: ["ED"] }, level: 3 }],
      choices: [3, 6, 11, 17].map(level => asks(`optionalfeatureProgression-1-${level}`, level, 1, ["ED"], "Elemental Disciplines")),
    });
    const monkCatalog = new Map([monk, attunement, fangs, whip, fist, disciplines, tradition].map(row => [row.id, row]));
    const start: State = { build: withClasses([{ id: monkId, origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(tradition), level: 3, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    const at3 = [{ key: "optionalfeatureProgression-1-3", selections: [pick(fangs)] }];
    const openAt = (state: State, selections: PcFeatureChoice[] = []) => resolveAcquirePlan(tradition, {
      build: state.build, entity: ENTITY, classId: monkId, characterLevel: pcTotalLevel(state.build), selections,
    }).lines.filter(line => line.unticked === "choice").map(line => line.label);
    const disciplinesOf = (build: PcBuild) => build.features.filter(entry => [attunement, fangs, whip, fist].some(target => target.id === entry.source.catalogId))
      .map(entry => [entry.name, entry.from ? `${entry.from.ref} ${entry.from.choice}` : "granted"]);

    expect(openAt(start)).toEqual(["Elemental Disciplines"]);
    const taken = acquire(tradition, start, { classId: monkId, selections: at3 }, monkCatalog);
    const own = [["Elemental Attunement", "granted"], ["Fangs of the Fire Snake", "subclass:monk optionalfeatureProgression-1-3"]];
    expect(disciplinesOf(taken.build)).toEqual(own);
    // Attunement is given, not picked: one pick completes level 3.
    expect(openAt(taken, at3)).toEqual([]);
    const replayed = acquire(tradition, taken, { classId: monkId, selections: at3 }, monkCatalog);
    expect(disciplinesOf(replayed.build)).toEqual(own);
    // Water Whip from the Monk's other choice is held, but it is not the tradition's answer.
    const other = [{ key: "other", selections: [pick(whip)] }];
    const foreign = acquire(monk, replayed, { classId: monkId, selections: other }, monkCatalog);
    const withForeign = [...own, ["Water Whip", "class:monk other"]];
    expect(disciplinesOf(foreign.build)).toEqual(withForeign);
    expect(validatePcBuild(foreign.build)).toEqual([]);

    // Monk 6 asks one more of its own; neither the level-3 pick nor the foreign Water Whip answers it.
    const six = atLevel(foreign, 6);
    expect(openAt(six, at3)).toEqual(["Elemental Disciplines"]);
    const at6 = [...at3, { key: "optionalfeatureProgression-1-6", selections: [pick(fist)] }];
    const withSix = acquire(tradition, six, { classId: monkId, selections: at6 }, monkCatalog);
    expect(disciplinesOf(withSix.build)).toEqual([...withForeign, ["Fist of Unbroken Air", "subclass:monk optionalfeatureProgression-1-6"]]);
    expect(openAt(withSix, at6)).toEqual([]);

    // Undo back to 3 takes only the level-6 pick; Attunement, the level-3 pick and the foreign Water Whip stay.
    const undo = plan(withSix, { kind: "removeLevels", fromLevel: 4 }, monkCatalog);
    expect(labels(undo.removes, "feature")).toEqual(["Fist of Unbroken Air"]);
    const three = applyPlan(withSix, undo);
    expect(disciplinesOf(three.build)).toEqual(withForeign);

    // Without the tradition only the Monk's own Water Whip is left.
    const cleared = applyPlan(three, plan(three, { kind: "subclass", classId: monkId }, monkCatalog));
    expect(disciplinesOf(cleared.build)).toEqual([["Water Whip", "class:monk other"]]);
    expect(validatePcBuild(cleared.build)).toEqual([]);
  });
});

// 02 (06-F003, case I): removing an answer takes only what it gave. Training the character held before the answer came
// stays (`prior.`), a second source keeps the value, and saves and tool Expertise go with their last source.
describe("removing training an answer gave (02)", () => {
  const perception = { kind: "skill" as const, value: "perception", label: "Perception" };
  const astral = option(750, "species", "Astral Kin", { metadata: { proficiencies: [perception] } });
  const watch = option(751, "background", "Watcher", { metadata: { proficiencies: [perception] } });
  const thieves = { value: "tool:thieves-tools", label: "Thieves' Tools", category: "tool" as const };
  const burglar = option(752, "background", "Burglar", {
    metadata: { proficiencies: [{ kind: "tool", value: "thieves-tools", label: "Thieves' Tools" }] },
    choices: [{ key: "expertise-1", label: "Expertise", kind: "expertise", count: 1, values: [thieves] }],
  });
  const steadfast = option(753, "background", "Steadfast", { choices: [
    { key: "proficiency-1", label: "Choose a saving throw or a skill", kind: "proficiency", count: 1, values: [
      { value: "save:wis", label: "Wisdom", category: "save" }, { value: "skill:arcana", label: "Arcana", category: "skill", eligibility: "untrained" },
    ] },
  ] });
  // The curated 02-R10 shapes: Survivalist's fixed Expertise, Protector's weapons and armor, Blessings of Knowledge's ranked pick.
  const scout = option(754, "background", "Scout", { metadata: { proficiencies: [
    { kind: "skill", value: "nature", label: "Nature", rank: "expertise" }, { kind: "skill", value: "survival", label: "Survival", rank: "expertise" },
  ] } });
  const protector = option(755, "species", "Protector Kin", { metadata: { proficiencies: [{ kind: "weapon", value: "martial", label: "Martial" }, { kind: "armor", value: "heavy", label: "Heavy" }] } });
  const knowing = option(756, "background", "Knowing", { choices: [{ key: "skill-1", label: "Skills with Expertise", kind: "skill", count: 2,
    values: ["arcana", "history"].map(skill => ({ value: `skill:${skill}`, label: skill, category: "skill" as const, rank: "expertise" as const })) }] });
  const catalog = new Map([astral, watch, burglar, steadfast, scout, protector, knowing].map(entry => [entry.id, entry]));
  const start = (patch: Partial<PcBuild> = {}): State => ({ build: withClasses([], patch), entity: ENTITY, play: initialPcPlayState() });

  /**
   * Takes an origin as a save does (`BuildResolver.acquire`): a held value no other owner claims, and a declined line
   * (`declined`), is marked `prior.` on it (`pcUnownedLines`).
   */
  function take(detail: PcCatalogOptionDetail, state: State, selections: PcFeatureChoice[] = [], declined: readonly string[] = []): State {
    const ref = detail.kind === "species" ? "species" : "background";
    const claimed = pcTrainingClaims(state.build, catalog).identities;
    const build = { ...state.build, [ref]: { ...pcBuildOrigin(detail), choices: selections } };
    const input = { build, entity: state.entity, characterLevel: pcTotalLevel(build), selections };
    const { lines } = resolveAcquirePlan(detail, input);
    const confirmed = lines.filter(line => line.apply && !line.alreadyPresent && !declined.includes(line.label));
    const applied = applyAcquireLines(detail, input, confirmed, { options: catalog, spells: new Map(), newId: prefix => `${prefix}-${nextId += 1}` },
      pcUnownedLines(lines, new Set(confirmed.map(line => line.key)), () => true, claimed));
    return { ...state, build: applied.build, entity: { ...state.entity, ...applied.entity } };
  }

  // An older catalog's category pick, stored under an ID its label does not spell.
  test.each([
    { whose: "typed by hand", applied: ["prior.training:choice.tool-1.tool:anyartisanstool"], left: ["Any Artisans Tool"] },
    { whose: "from the answer", applied: [], left: [] },
  ])("a tool category $whose is judged by its owner's mark when the background goes (C14-3-R9)", ({ applied, left }) => {
    const merchant = option(757, "background", "Merchant", {});
    const choices = [{ key: "tool-1", selections: [{ key: "tool:anyartisanstool", label: "Any Artisans Tool" }] }];
    const state = start({ background: { ...pcBuildOrigin(merchant), choices, applied }, training: { armor: [], weapons: [], tools: ["Any Artisans Tool"], languages: [] } });
    const result = plan(state, { kind: "background" }, new Map([...catalog, [merchant.id, merchant]]));
    expect(result.build.training.tools).toEqual(left);
    expect(labels(result.removes, "training")).toHaveLength(1 - left.length);
  });

  test("Perception set by hand before the species came stays when the species goes (case I)", () => {
    const taken = take(astral, start({ skills: { perception: { rank: "proficient" } } }));
    expect(taken.build.species?.applied).toEqual(["prior.skill:perception"]);
    const result = plan(taken, { kind: "species" }, catalog);
    expect(result.build.skills.perception?.rank).toBe("proficient");
    expect(labels(result.removes, "training")).toEqual([]);
  });

  test.each([["species first", [astral, watch]], ["background first", [watch, astral]]] as const)(
    "with %s, removing either source keeps Perception, and removing the other then takes it",
    (_, order) => {
      const both = order.reduce((state, detail) => take(detail, state), start());
      const [first, second] = order.map(detail => detail.kind === "species" ? "species" as const : "background" as const);
      // The second source is a second claim: it never marked Perception as the character's own (02-R2).
      expect(both.build[second]?.applied ?? []).not.toContain("prior.skill:perception");
      const once = applyPlan(both, plan(both, { kind: first }, catalog));
      expect(once.build.skills.perception?.rank).toBe("proficient");
      const twice = plan(once, { kind: second }, catalog);
      expect(twice.build.skills.perception?.rank ?? "none").toBe("none");
      expect(labels(twice.removes, "training")).toEqual(["Perception"]);
    },
  );

  test("a background's saving throw and its untrained-only skill go with it", () => {
    const wis = take(steadfast, start(), [{ key: "proficiency-1", selections: [{ key: "save:wis", label: "Wisdom" }] }]);
    expect(wis.build.saves.wis?.rank).toBe("proficient");
    const gone = plan(wis, { kind: "background" }, catalog);
    expect(gone.build.saves.wis?.rank).toBe("none");
    expect(labels(gone.removes, "training")).toEqual(["WIS saving throws"]);
    // The skill the answer made held is still its own when the answer is read again for the removal.
    const arcana = take(steadfast, start(), [{ key: "proficiency-1", selections: [{ key: "skill:arcana", label: "Arcana" }] }]);
    expect(arcana.build.skills.arcana?.rank).toBe("proficient");
    expect(plan(arcana, { kind: "background" }, catalog).build.skills.arcana?.rank ?? "none").toBe("none");
  });

  test("a curated fixed or ranked grant goes with its owner, and what the character held by hand stays (02-R10)", () => {
    const scouted = take(scout, start({ skills: { nature: { rank: "proficient" } } }));
    expect([scouted.build.skills.nature?.rank, scouted.build.skills.survival?.rank]).toEqual(["expertise", "expertise"]);
    const unscouted = plan(scouted, { kind: "background" }, catalog).build;
    expect([unscouted.skills.nature?.rank, unscouted.skills.survival?.rank ?? "none"]).toEqual(["proficient", "none"]);

    const guarded = take(protector, start());
    expect([guarded.build.training.weapons, guarded.build.training.armor]).toEqual([["Martial"], ["Heavy"]]);
    const unguarded = plan(guarded, { kind: "species" }, catalog).build;
    expect([unguarded.training.weapons, unguarded.training.armor]).toEqual([[], []]);

    const picks = [{ key: "skill-1", selections: [{ key: "skill:arcana", label: "arcana" }, { key: "skill:history", label: "history" }] }];
    const known = take(knowing, start({ skills: { history: { rank: "proficient" } } }), picks);
    expect([known.build.skills.arcana?.rank, known.build.skills.history?.rank]).toEqual(["expertise", "expertise"]);
    const unknown = plan(known, { kind: "background" }, catalog).build;
    expect([unknown.skills.arcana?.rank ?? "none", unknown.skills.history?.rank]).toEqual(["none", "proficient"]);
  });

  test("tool Expertise goes with the tool's last source", () => {
    const taken = take(burglar, start(), [{ key: "expertise-1", rank: "expertise", selections: [{ key: thieves.value, label: thieves.label }] }]);
    expect(taken.build.toolExpertise).toEqual(["Thieves' Tools"]);
    const result = plan(taken, { kind: "background" }, catalog);
    expect(result.build.training.tools).toEqual([]);
    expect(result.build).not.toHaveProperty("toolExpertise");
    expect(labels(result.removes, "training")).toEqual(["Thieves' Tools", "Thieves' Tools Expertise"]);
  });

  test("a declined grant leaves a value added by hand later in place when its owner goes (02-R1)", () => {
    const declined = take(astral, start(), [], ["Perception"]);
    expect(declined.build.skills.perception?.rank ?? "none").toBe("none");
    expect(declined.build.species?.applied).toEqual(["prior.skill:perception"]);
    const byHand = { ...declined, build: { ...declined.build, skills: { ...declined.build.skills, perception: { rank: "proficient" as const } } } };
    const result = plan(byHand, { kind: "species" }, catalog);
    expect(result.build.skills.perception?.rank).toBe("proficient");
    expect(labels(result.removes, "training")).toEqual([]);
  });

  test("a value the other source marked as not its own is no evidence for keeping it (02-R1)", () => {
    // The background declined Perception, the species gave it: removing the species takes it, the background never claimed it.
    const both = take(astral, take(watch, start(), [], ["Perception"]));
    expect(both.build.background?.applied).toEqual(["prior.skill:perception"]);
    expect(both.build.species?.applied ?? []).toEqual([]);
    const result = plan(both, { kind: "species" }, catalog);
    expect(result.build.skills.perception?.rank ?? "none").toBe("none");
    expect(labels(result.removes, "training")).toEqual(["Perception"]);
  });

  test("a save with an unread owner is submitted unchanged, pending confirmation (02-R4)", () => {
    const wis = take(steadfast, start(), [{ key: "proficiency-1", selections: [{ key: "save:wis", label: "Wisdom" }] }]);
    const hidden = { ...wis, build: { ...wis.build, species: { ...pcBuildOrigin(option(799, "species", "Unread")), choices: [] } } };
    const result = plan(hidden, { kind: "background" }, catalog);
    expect(result.pending).toContainEqual({ what: "training", label: "WIS saving throws" });
    expect(result.build.saves.wis?.rank).toBe("proficient");
  });

  test("a starting class's own save keeps the save a background gave before it (02-R4)", () => {
    const sage = option(754, "class", "Sage", { metadata: { savingThrows: ["wis"] } });
    const withSage = new Map([...catalog, [sage.id, sage]]);
    const wis = take(steadfast, start(), [{ key: "proficiency-1", selections: [{ key: "save:wis", label: "Wisdom" }] }]);
    const classId = "sage" as PcClassId;
    const build = { ...wis.build, classes: [{ id: classId, origin: pcBuildOrigin(sage), level: 1, hitDie: 8 as const }], startingClassId: classId, levels: [{ level: 1, classId, spells: [] }] };
    expect(pcTrainingClaims(build, withSage).identities).toContain("save:wis");
    const result = plan({ ...wis, build }, { kind: "background" }, withSage);
    expect(result.build.saves.wis?.rank).toBe("proficient");
    expect(result.keeps).toContainEqual(expect.objectContaining({ what: "training", label: "WIS saving throws" }));
  });
});

// 02-R3: each award keeps its own level and ownership. A level-2 answer of a class already held by hand stays on Undo and
// on removing the class; a save a level-2 answer gave goes with that level.
describe("a later class award (02-R3)", () => {
  const lute = { value: "tool:lute", label: "Lute", category: "tool" as const };
  const minstrel = option(760, "class", "Minstrel", { choices: [
    { key: "tool-2", label: "Choose an instrument", kind: "proficiency", level: 2, count: 1, values: [lute, { value: "tool:flute", label: "Flute", category: "tool" }] },
    { key: "save-2", label: "Choose a saving throw", kind: "proficiency", level: 2, count: 1, values: [{ value: "save:cha", label: "Charisma", category: "save" }] },
  ] });
  const catalog = new Map([[minstrel.id, minstrel]]);
  const id = "minstrel" as PcClassId;
  const at = (level: number, patch: Partial<PcBuild> = {}): State => ({
    build: withClasses([{ id, origin: pcBuildOrigin(minstrel), level, hitDie: 8 }], patch), entity: ENTITY, play: initialPcPlayState(),
  });
  const answers: PcFeatureChoice[] = [
    { key: "tool-2", selections: [{ key: "tool:lute", label: "Lute" }] }, { key: "save-2", selections: [{ key: "save:cha", label: "Charisma" }] },
  ];
  /** Level 2 as a save takes it: the answers stored on the class, lines new at 2 decided, the held Lute not the class's own. */
  function levelTwo(state: State): State {
    const claimed = pcTrainingClaims(state.build, catalog).identities;
    const build = pcWithOriginAnswers(state.build, `class:${id}`, answers);
    const input = { build, entity: state.entity, classId: id, characterLevel: 2, selections: answers };
    const { lines } = resolveAcquirePlan(minstrel, input);
    const added = lines.filter(line => line.apply && !line.alreadyPresent);
    const applied = applyAcquireLines(minstrel, input, added, { options: catalog, spells: new Map(), newId: prefix => `${prefix}-${nextId += 1}` },
      pcUnownedLines(lines, new Set(added.map(line => line.key)), line => (line.level ?? 0) > 1, claimed));
    return { ...state, build: applied.build };
  }

  test("a question asked from a later level leaves below it, with what its answer asked in turn", () => {
    const later = { ...minstrel, choices: [{ kind: "skill" as const, key: "deep", label: "Deep", count: 1, values: [{ value: "arcana", label: "Arcana" }], branch: { groupId: "later", alternativeId: "b" } }],
      metadata: { groups: ["first", "later"].map(id => ({ id, label: id, alternatives: [{ id: "a", label: "A" }, { id: "b", label: "B" }], ...(id === "later" ? { level: 5, except: "first" } : {}) })) } };
    const answers = ["branch.first", "branch.later", "deep"].map(key => ({ key, selections: [{ key: "b", label: "B" }] }));
    const origin = { name: "Minstrel", catalogId: minstrel.id, choices: answers };
    expect([4, 5].map(level => answersThroughLevel(origin, later, level).choices?.map(({ key }) => key))).toEqual([["branch.first"], ["branch.first", "branch.later", "deep"]]);
  });

  // EFA p36: a Khoravar's cantrip is a choice of level 1, and the species is held without a class too.
  test("a species keeps its level 1 answer when the last class level goes", () => {
    const khoravar = { ...minstrel, id: 990, kind: "species" as const, metadata: {}, choices: [{ kind: "skill" as const, key: "first", label: "First", count: 1, level: 1, values: [{ value: "arcana", label: "Arcana" }] }] };
    const build = { ...initialPcBuild(ENTITY), species: { name: "Khoravar", catalogId: 990, choices: [{ key: "first", selections: [{ key: "arcana", label: "Arcana" }] }] } };
    expect(pcSpeciesThroughLevel(build, khoravar, 0)).toBe(build);
  });

  test("a Lute trained by hand stays on Undo and on removing the class, and its mark goes with the award", () => {
    const taken = levelTwo(at(2, { training: { armor: [], weapons: [], tools: ["Lute"], languages: [] } }));
    expect(taken.build.classes[0].origin.applied).toEqual(["prior.training:choice.tool-2.tool:lute"]);
    expect(taken.build.saves.cha?.rank).toBe("proficient");
    const undo = plan(taken, { kind: "removeLevels", fromLevel: 2 }, catalog);
    expect(undo.build.training.tools).toEqual(["Lute"]);
    // The save the level-2 answer gave has its level, so it goes with that level.
    expect(undo.build.saves.cha?.rank ?? "none").toBe("none");
    expect(undo.build.classes[0].origin).not.toHaveProperty("applied");
    expect(undo.build.classes[0].origin.choices).toEqual([]);
    expect(answersThroughLevel(taken.build.classes[0].origin, minstrel, 1).applied).toBeUndefined();
    const gone = plan(taken, { kind: "removeLevels", fromLevel: 1 }, catalog);
    expect(gone.build.training.tools).toEqual(["Lute"]);
  });

  test("a Lute the answer gave goes on Undo, and retaking it is the class's again", () => {
    const taken = levelTwo(at(2));
    expect(taken.build.training.tools).toEqual(["Lute"]);
    expect(taken.build.classes[0].origin.applied ?? []).toEqual([]);
    const undo = applyPlan(taken, plan(taken, { kind: "removeLevels", fromLevel: 2 }, catalog));
    expect(undo.build.training.tools).toEqual([]);
    const again = levelTwo({ ...undo, build: { ...undo.build, classes: undo.build.classes.map(entry => ({ ...entry, level: 2 })), levels: classRecords({ id, level: 2 }) } });
    expect(again.build.training.tools).toEqual(["Lute"]);
    expect(plan(again, { kind: "removeLevels", fromLevel: 1 }, catalog).build.training.tools).toEqual([]);
  });
});

describe("training an owner dropped outside a change plan (02-R5)", () => {
  const build = (patch: Partial<PcBuild>): PcBuild => ({ ...withClasses([]), ...patch });
  test("goes unless another owner claims it, with its Expertise", () => {
    const held = build({
      skills: { stealth: { rank: "expertise" }, arcana: { rank: "proficient" } }, saves: { wis: { rank: "proficient" } },
      training: { armor: [], weapons: [], tools: ["Lute", "Smith's Tools"], languages: [] }, toolExpertise: ["Smith's Tools"],
    });
    // The released owner gave Stealth and its Expertise (15-R11: Expertise no released grant gave was set by hand and stays).
    const released = ["skill:stealth", "expertise.skill:stealth", "skill:arcana", "save:wis", "tool:smith-s-tools", "tool:lute"];
    const next = pcWithoutReleasedTraining(held, released, new Set(["skill:arcana", "tool:lute"]));
    expect(next.skills).toEqual({ stealth: { rank: "none" }, arcana: { rank: "proficient" } });
    expect(next.saves.wis?.rank).toBe("none");
    expect(next.training.tools).toEqual(["Lute"]);
    expect(next).not.toHaveProperty("toolExpertise");
    expect(pcWithoutReleasedTraining(held, ["expertise.skill:stealth"], new Set()).skills.stealth?.rank).toBe("proficient");
    expect(pcWithoutReleasedTraining(held, ["skill:stealth"], undefined)).toBe(held);
  });

  test("15-R11: a skill's last proficiency gives back its half baseline, and Expertise set by hand above it stays", () => {
    const ranks = new Map([["skill:insight", "half" as const]]);
    const granted = build({ skills: { insight: { rank: "proficient" } } });
    expect(pcWithoutReleasedTraining(granted, ["skill:insight"], new Set(), ranks).skills.insight?.rank).toBe("half");
    expect(pcWithoutReleasedTraining(granted, ["skill:insight"], new Set()).skills.insight?.rank).toBe("none");
    // Another owner's claim keeps the proficiency, and with it the baseline for later.
    expect(pcWithoutReleasedTraining(granted, ["skill:insight"], new Set(["skill:insight"]), ranks)).toBe(granted);
    const expert = build({ skills: { insight: { rank: "expertise" } } });
    expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(), ranks)).toBe(expert);
    // A released grant that gave the Expertise as well takes both, back to the baseline.
    expect(pcWithoutReleasedTraining(expert, ["skill:insight", "expertise.skill:insight"], new Set(), ranks).skills.insight?.rank).toBe("half");
    // A separately granted Expertise that goes leaves the proficiency, never the baseline.
    expect(pcWithoutReleasedTraining(expert, ["expertise.skill:insight"], new Set(), ranks).skills.insight?.rank).toBe("proficient");
  });

  test("Q58: the last proficiency's release takes an Expertise another owner still grants, back to the baseline; Expertise set by hand stays", () => {
    const ranks = new Map([["skill:insight", "half" as const]]);
    const expert = build({ skills: { insight: { rank: "expertise" } } });
    // Keen still claims the Expertise, not the proficiency: the Expertise needs it, as in a change plan.
    expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(["expertise.skill:insight"]), ranks).skills.insight?.rank).toBe("half");
    expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(["expertise.skill:insight"])).skills.insight?.rank).toBe("none");
    // A remaining proficiency keeps both; no Expertise claim at all is Expertise set by hand.
    expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(["skill:insight", "expertise.skill:insight"]), ranks)).toBe(expert);
    expect(pcWithoutReleasedTraining(expert, ["skill:insight"], new Set(["expertise.skill:arcana"]), ranks)).toBe(expert);
  });

  test("a change plan and a direct removal of the same owner leave the same training, whatever else gives it (property)", () => {
    const proficiencies = [
      { kind: "skill", value: "insight", label: "Insight" }, { kind: "skill", value: "insight", label: "Insight", rank: "expertise" },
      { kind: "save", value: "wis", label: "Wisdom" }, { kind: "tool", value: "lute", label: "Lute" }, { kind: "tool", value: "lute", label: "Lute", rank: "expertise" },
    ] as const;
    const owner = fc.record({ gives: fc.subarray([...proficiencies]), claims: fc.subarray(["claim.skill:insight", "claim.expertise.skill:insight", "claim.save:wis"]) });
    const rank = fc.constantFrom("none", "half", "proficient", "expertise");
    fc.assert(fc.property(
      fc.record({
        leaves: owner, stays: owner, baselines: fc.subarray(["rank.skill:insight=half", "rank.save:wis=half"]), upgraded: fc.boolean(),
        insight: rank, wis: rank, tools: fc.constantFrom<string[]>([], ["Lute"]), toolExpertise: fc.boolean(),
      }),
      ({ leaves, stays, baselines, upgraded, insight, wis, tools, toolExpertise }) => {
        const sage = option(780, "background", "Sage", { metadata: { proficiencies: [...leaves.gives] } });
        const keen = option(781, "feat", "Keen Mind", {
          metadata: { proficiencies: [...stays.gives] },
          choices: [{ kind: "skill", key: "lore", label: "Lore", count: 1, upgrade: true, values: [{ value: "insight", label: "Insight" }] }],
        });
        const options = new Map([sage, keen].map(entry => [entry.id, entry]));
        const held = build({
          background: { ...pcBuildOrigin(sage), applied: [...leaves.claims, ...baselines] },
          features: [{
            id: "keen" as PcFeatureId, name: "Keen Mind", category: "feat", paragraphs: [], source: { ...pcCatalogOrigin(keen), applied: stays.claims },
            choices: upgraded ? [{ key: "lore", rank: "expertise", selections: [{ key: "insight", label: "Insight" }] }] : [],
          }],
          skills: { insight: { rank: insight } }, saves: { wis: { rank: wis } }, training: { armor: [], weapons: [], tools, languages: [] },
          ...(toolExpertise && tools.length > 0 ? { toolExpertise: tools } : {}),
        });
        // As a save settles an owner it no longer holds (`BuildResolver.released`).
        const rest = withoutKey(held, "background");
        const was = pcTrainingClaims(held, options, ({ ref }) => ref === "background");
        const claims = pcTrainingClaims(rest, options);
        const direct = pcWithoutReleasedTraining(rest, was.certain, claims.identities, pcPriorRanks([held.background]), claims.upgraded);
        const planned = resolveChangePlan({ build: held, entity: ENTITY, play: initialPcPlayState() }, { kind: "background" }, options).build;
        const trained = ({ skills, saves, training, toolExpertise, features }: PcBuild) =>
          ({ skills, saves, training, toolExpertise, answers: features.map(entry => entry.choices) });
        expect(trained(direct)).toEqual(trained(planned));
      },
    ), { numRuns: 500 });
  });

  test("leaves the build as it was for a tool Expertise it does not hold (02-R21)", () => {
    const held = build({ training: { armor: [], weapons: [], tools: ["Drum", "Lute"], languages: [] }, toolExpertise: ["Lute"] });
    expect(pcWithoutReleasedTraining(held, ["expertise.tool:drum"], new Set())).toBe(held);
    expect(pcWithoutReleasedTraining(build({ training: { armor: [], weapons: [], tools: ["Drum"], languages: [] } }), ["expertise.tool:drum"], new Set()))
      .not.toHaveProperty("toolExpertise");
    expect(pcWithoutReleasedTraining(held, ["expertise.tool:lute"], new Set()).toolExpertise).toBeUndefined();
  });
});

describe("a proficiency an owner still claims apart from its answers (Q39, 02-R22)", () => {
  const sage = option(760, "background", "Sage", { metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute" }] } });
  const lore = option(761, "feat", "Lore", { metadata: { proficiencies: [{ kind: "skill", value: "arcana", label: "Arcana" }] } });
  const catalog = new Map([sage, lore].map(entry => [entry.id, entry]));
  const held = (features: PcFeature[] = []): State => ({
    build: withClasses([], {
      background: { ...pcBuildOrigin(sage), applied: ["claim.skill:arcana", "claim.tool:drum"] }, features,
      skills: { arcana: { rank: "proficient" } }, training: { armor: [], weapons: [], tools: ["Lute", "Drum"], languages: [] },
    }),
    entity: ENTITY, play: initialPcPlayState(),
  });

  test("goes with its owner", () => {
    const result = plan(held(), { kind: "background" }, catalog);
    expect(result.build.skills.arcana?.rank ?? "none").toBe("none");
    expect(result.build.training.tools).toEqual([]);
    expect(labels(result.removes, "training")).toEqual(expect.arrayContaining(["Arcana", "Drum", "Lute"]));
  });

  test("stays while another owner claims it", () => {
    const feat: PcFeature = { id: "feature-lore" as PcFeatureId, name: "Lore", category: "feat", source: { name: "Lore", catalogId: lore.id }, choices: [], paragraphs: [] };
    const result = plan(held([feat]), { kind: "background" }, catalog);
    expect(result.build.skills.arcana?.rank).toBe("proficient");
    expect(result.build.training.tools).toEqual([]);
  });
});

describe("Undo of one linked increase", () => {
  const award = option(990, "class", "Warden", { choices: [
    { key: "gift", kind: "ability", label: "Gift", level: 2, linkedSave: "untrained", count: 1, ceiling: 20, values: [{ value: "wis", label: "Wisdom" }] },
  ] });
  const undo = (prior: boolean) => {
    const origin = { ...pcBuildOrigin(award), applied: ["choice.gift.wis", ...(prior ? ["prior.save:choice.gift.wis"] : [])],
      choices: [{ key: "gift", selections: [{ key: "wis", label: "Wisdom" }] }] };
    const build = withClasses([{ id: RG, origin, level: 2, hitDie: 8 }], {
      saves: { wis: { rank: "proficient" }, dex: { rank: "proficient" } },
    });
    return plan({ build, entity: { ...ENTITY, abilityScores: { ...ENTITY.abilityScores, wis: 20 } }, play: initialPcPlayState() },
      { kind: "removeLevels", fromLevel: 2 }, new Map([[award.id, award]]));
  };

  test("losing the award level releases its matching save even when the score is now capped", () => {
    const result = undo(false);
    expect(result.entity.abilityScores.wis).toBe(19);
    expect(result.build.saves.wis?.rank).toBe("none");
    expect(result.build.saves.dex?.rank).toBe("proficient");
    expect(result.build.classes[0].origin).toEqual(pcBuildOrigin(award));
  });

  test("the same increase beside a prior manual save releases only its point", () => {
    const result = undo(true);
    expect(result.entity.abilityScores.wis).toBe(19);
    expect(result.build.saves.wis?.rank).toBe("proficient");
    expect(result.build.classes[0].origin).toEqual(pcBuildOrigin(award));
  });
});

// 14b: a species whose lineage replaced a grant, and a background's exclusive feat package.
describe("replaced species grants and exclusive packages (14b)", () => {
  const draconblood = option(470, "lineage", "Draconblood", { metadata: { abilityIncreases: [{ ability: "int", amount: 2 }], replacesParentGrants: ["ability-str"] } });
  const dragonborn = option(471, "species", "Dragonborn", {
    metadata: { abilityIncreases: [{ ability: "str", amount: 2, grantId: "ability-str" }, { ability: "cha", amount: 1 }] },
    choices: [{ kind: "lineage", key: "lineage", label: "Lineage", count: 1, options: [identity(draconblood)] }],
  });
  const lucky = option(472, "feat", "Lucky");
  const rewarded = option(473, "background", "Rewarded", {
    metadata: { groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }] }, { id: "other", label: "Other", alternatives: [] }] },
    choices: [{ kind: "catalog", key: "feats-1", label: "Feat", count: 1, options: [identity(lucky)], branch: { groupId: "feats", alternativeId: "feats-1" } }],
  });
  const catalog = new Map([draconblood, dragonborn, lucky, rewarded].map(entry => [entry.id, entry]));
  const BASE = { str: 15, dex: 14, con: 13, int: 10, wis: 12, cha: 8 };

  test("changing a Dragonborn of Draconblood takes back CHA +1 and INT +2, never the STR +2 the lineage gave back", () => {
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], {
        species: { ...pcBuildOrigin(dragonborn), applied: ["fixed.cha", "replaced.ability-str=2"] }, originScores: { method: "manual", base: BASE },
        features: [{ id: "draconblood" as PcFeatureId, name: "Draconblood", category: "species", paragraphs: [], source: { ...pcCatalogOrigin(draconblood), applied: ["fixed.int"] }, choices: [],
          from: { ref: "species", choice: "lineage" } }],
      }),
      entity: { ...ENTITY, abilityScores: { ...BASE, int: BASE.int + 2, cha: BASE.cha + 1 } }, play: initialPcPlayState(),
    };
    const result = plan(state, { kind: "species" }, catalog);
    expect(result.entity.abilityScores).toEqual(BASE);
    expect(labels(result.removes, "abilityIncrease").sort()).toEqual(["Draconblood: INT +2", "Dragonborn: CHA +1"]);
    expect(result.build.features).toEqual([]);
  });

  test("changing Rewarded drops the feat its package gave", () => {
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 3, hitDie: 12 }], {
        background: { ...pcBuildOrigin(rewarded), choices: [{ key: "branch.feats", selections: [{ key: "feats-1", label: "Lucky" }] }] },
        features: [{ id: "lucky" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: pcCatalogOrigin(lucky), choices: [], from: { ref: "background", choice: "feats-1" } }],
      }),
      entity: ENTITY, play: initialPcPlayState(),
    };
    const result = plan(state, { kind: "background" }, catalog);
    expect(result.build.features).toEqual([]);
    expect(result.build).not.toHaveProperty("background");
  });
});

describe("the remaining sources of defenses and senses", () => {
  const night = option(9001, "background", "Night watch", { metadata: { senses: { darkvision: 60 }, defenses: [{ category: "resistances", value: "poison" }] } });
  const dwarf = option(9002, "species", "Dwarf", { metadata: { senses: { darkvision: 120 }, defenses: [{ category: "resistances", value: "poison" }] } });
  const keen = option(9003, "feat", "Keenness", { metadata: { senseEffects: [{ mode: "add", sense: "darkvision", distance: 60 }] } });
  const catalog = new Map([night, dwarf, keen].map(entry => [entry.id, entry]));
  const start = (entity = ENTITY): State => ({
    build: withClasses([], { background: pcBuildOrigin(night), species: pcBuildOrigin(dwarf) }), entity, play: initialPcPlayState(),
  });

  test("03-R2: a hidden owner leaves only uncertain losses pending. Visible grants still prove a keep", () => {
    const first = acquire(night, start(), {}, catalog);
    const id = "unread" as PcFeatureId;
    const redacted = (state: State) => plan({
      ...state, build: { ...state.build, features: [{
        id, name: "Gift", source: { name: "Gift" }, category: "feat" as const, choices: [], paragraphs: [],
      }] },
      catalogStates: { [`feature:${id}`]: "current" as const },
    }, { kind: "background" }, catalog);
    const unknown = redacted(first);
    expect(labels(unknown.pending).sort()).toEqual(["Darkvision 60 ft.", "Gift", "Poison resistance"]);
    expect([...unknown.keeps, ...unknown.removes]).toEqual([]);
    expect(unknown.entity.senses).toEqual(first.entity.senses);
    const both = redacted(acquire(dwarf, first, {}, catalog));
    expect(labels(both.keeps).sort()).toEqual(["Darkvision 120 ft.", "Poison resistance"]);
    expect(labels(both.pending)).toEqual(["Gift"]);
  });

  test.each([false, true])("03-R1: retaking Scout changes nothing, and with custom parts keeps its traits (shared Perception and released Stealth: %s)", partial => {
    const perception = { kind: "skill" as const, value: "perception", label: "Perception" };
    const kin = option(9004, "species", "Watch Kin", { metadata: { proficiencies: [perception] } });
    const scout = option(9005, "background", "Scout", {
      metadata: { senses: { darkvision: 60 }, defenses: [{ category: "resistances", value: "fire" }], proficiencies: partial ? [perception] : [] },
      choices: partial ? [{ kind: "skill", key: "training", label: "Training", count: 1, values: [
        { value: "skill:stealth", label: "Stealth", category: "skill" }, { value: "skill:arcana", label: "Arcana", category: "skill" },
      ] }] : [],
    });
    const options = new Map([[scout.id, scout], [kin.id, kin]]);
    const selections = partial ? [{ key: "training", selections: [{ key: "skill:stealth", label: "Stealth" }] }] : [];
    const build = withClasses([], { background: { ...pcBuildOrigin(scout), choices: selections }, ...(partial && { species: pcBuildOrigin(kin) }) });
    const taken = acquire(scout, { build, entity: ENTITY, play: initialPcPlayState() }, { selections }, options);
    const held = partial ? acquire(kin, taken, {}, options) : taken;
    const again = plan(held, { kind: "background", to: pcCatalogOrigin(scout) }, options);
    expect([again.build, again.removes, again.keeps]).toEqual([{ ...held.build, levels: undefined }, [], []]);
    const custom = { ...held, build: { ...held.build, background: { ...held.build.background!, custom: { tools: ["Lute"] } }, training: { ...held.build.training, tools: ["Lute"] } } };
    const retake = plan(custom, { kind: "background", to: pcCatalogOrigin(scout) }, options);
    expect(retake.build.background).toMatchObject({ applied: [], choices: [] });
    expect(retake.build.training.tools).toEqual([]);
    expect(held.build.skills.stealth?.rank ?? "none").toBe(partial ? "proficient" : "none");
    expect(retake.build.skills.stealth?.rank ?? "none").toBe("none");
    expect(retake.build.skills.perception?.rank ?? "none").toBe(partial ? "proficient" : "none");
    expect(retake.entity).toMatchObject({ senses: ["darkvision 60 ft."], resistances: [{ damageType: "fire" }] });
    expect(labels(retake.removes, "sense")).toEqual([]);
    expect(labels(retake.removes, "defense")).toEqual([]);
  });

  test.each([false, true])("06-F004: clearing Dwarf restores the background range and keeps its resistance (species first %s)", reverse => {
    const first = acquire(reverse ? dwarf : night, start(), {}, catalog);
    expect(first.entity.senses).toEqual([reverse ? "darkvision 120 ft." : "darkvision 60 ft."]);
    const both = acquire(reverse ? night : dwarf, first, {}, catalog);
    expect(both.entity.senses).toEqual(["darkvision 120 ft."]);
    expect(both.entity.resistances).toEqual([{ damageType: "poison" }]);
    const clear = plan(both, { kind: "species" }, catalog);
    expect(clear.entity.senses).toEqual(["darkvision 60 ft."]);
    expect(labels(clear.removes)).toContain("Darkvision 120 ft.");
    expect(labels(clear.keeps)).toEqual(expect.arrayContaining(["Poison resistance", "Darkvision 60 ft."]));
    const last = plan(applyPlan(both, clear), { kind: "background" }, catalog);
    expect(last.entity.senses).toEqual([]);
    expect(last.entity.resistances).toEqual([]);
    expect(labels(last.removes)).toContain("Poison resistance");
    const calculated = calculatePcSheet({ ...ENTITY, ...last.entity }, last.build, both.play, [
      { rowId: "ring", name: "Ring", quantity: 1, equipped: true, rules: { effects: [{ kind: "defense", mode: "resist", value: "poison" }] } },
    ]);
    expect(calculated.defenses.resist).toEqual([{ value: "poison", item: "Ring", rowId: "ring" }]);
  });

  test("an equal manual defense and an annotated range survive both owners while an additive source stays", () => {
    const manual = { ...ENTITY, senses: ["Darkvision 60 ft. (underwater)"], resistances: [{ damageType: "poison" }] };
    const both = acquire(dwarf, acquire(night, start(manual), {}, catalog), {}, catalog);
    const all = acquire(keen, both, {}, catalog);
    expect(all.entity.senses).toEqual(["Darkvision 180 ft. (underwater)"]);
    const first = applyPlan(all, plan(all, { kind: "background" }, catalog));
    const last = plan(first, { kind: "species" }, catalog);
    expect(last.entity.senses).toEqual(["Darkvision 120 ft. (underwater)"]);
    expect(last.entity.resistances).toEqual(manual.resistances);
  });

  test("a matching range on a catalog option never proves an unaccepted sense was granted", () => {
    const manual = start({ ...ENTITY, senses: ["darkvision 120 ft."] });
    expect(plan(manual, { kind: "species" }, catalog).entity.senses).toEqual(manual.entity.senses);
  });

  test("Undo releases only the level-four feature's defenses and restores the previous range", () => {
    const surge: PcCatalogOptionDetail = { ...runicSurge, metadata: { senses: { darkvision: 120 }, defenses: [
      { category: "immunities", value: "cold" }, { category: "vulnerabilities", value: "fire" },
      { category: "conditionImmunities", value: "poisoned" },
    ] } };
    const options = new Map([...CATALOG, [surge.id, surge] as const]);
    const state: State = {
      build: withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 4, hitDie: 8 }]),
      entity: { ...ENTITY, senses: ["darkvision 30 ft."], immunities: [{ damageType: "cold" }] }, play: initialPcPlayState(),
    };
    const granted = acquire(runeguard, state, { classId: RG }, options);
    const featureId = granted.build.features.find(feature => feature.source.catalogId === surge.id)!.id;
    const acquired = acquire(surge, granted, { classId: RG, featureId }, options);
    expect(acquired.entity).toMatchObject({
      senses: ["darkvision 120 ft."], immunities: [{ damageType: "cold" }], vulnerabilities: [{ damageType: "fire" }],
      conditionImmunities: [{ conditionName: "poisoned" }],
    });
    const undo = plan(acquired, { kind: "removeLevels", fromLevel: 4 }, options);
    expect(undo.entity).toMatchObject({ senses: state.entity.senses, immunities: state.entity.immunities, vulnerabilities: [], conditionImmunities: [] });
  });
});

describe("keyed feature benefits leave with their owner (15)", () => {
  // The shapes `featureBenefits.ts` writes, on Warden subclasses at 3 and a class feature at 4.
  const smith = { kind: "tool" as const, value: "smith's tools", label: "Smith's Tools", source: "XPHB", grantId: "tool-smith-s-tools" };
  const tinker = { category: "tool" as const, value: "tool:tinker-s-tools", label: "Tinker's Tools", eligibility: "untrained" as const };
  const intelligence = { category: "save" as const, value: "save:int", label: "Intelligence", eligibility: "untrained" as const };
  const psychic = { category: "resistances" as const, value: "psychic", grantId: "resistances-psychic" };
  const tools = option(1601, "subclassFeature", "Tools of the Trade", { level: 3, metadata: { proficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }, smith] },
    choices: [{ kind: "proficiency", key: "tool-instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools", values: [tinker] }] });
  const ironMind = option(1602, "subclassFeature", "Iron Mind", { level: 3, metadata: { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom", grantId: "save-wis" }] },
    choices: [{ kind: "proficiency", key: "save-instead", label: "Instead of Wisdom", count: 1, substituteFor: "save-wis", values: [intelligence] }] });
  const guarded = option(1603, "subclassFeature", "Guarded Mind", { level: 3, metadata: { defenses: [psychic] } });
  // A parent class of no saves that Iron Mind gives, so the class does not keep Wisdom itself.
  const warden = option(1616, "class", "Warden", { metadata: { hitDie: { count: 1, faces: 8 }, savingThrows: ["str", "con"], subclassEntryLevel: 3 } });
  const armorer = option(1610, "subclass", "Armorer", { parent: identity(warden), references: [gains(3, tools)] });
  const gloom = option(1611, "subclass", "Gloom Stalker", { parent: identity(warden), references: [gains(3, ironMind)] });
  const psi = option(1612, "subclass", "Psi Warrior", { parent: identity(warden), references: [gains(3, guarded)] });
  const ward = option(1613, "feat", "Mind Ward", { metadata: { defenses: [psychic] } });
  const adept = feature(1614, "Magic Item Adept", 4);
  adept.metadata = { attunementLimit: 4 };
  const artificer = option(1615, "class", "Tinker", { references: [gains(4, adept)] });
  const survivor = feature(1617, "Disciplined Survivor", 14);
  survivor.metadata = { proficiencies: (["str", "dex", "con", "int", "wis", "cha"] as const).map(ability => ({ kind: "save" as const, value: ability, label: ability, grantId: `save-${ability}` })) };
  const monk = option(1618, "class", "Ascetic", { metadata: { hitDie: { count: 1, faces: 8 }, savingThrows: ["str", "dex"] }, references: [gains(14, survivor)] });
  const catalog = new Map([...CATALOG, ...[tools, ironMind, guarded, armorer, gloom, psi, ward, adept, artificer, warden, survivor, monk].map(entry => [entry.id, entry] as const)]);

  /**
   * One save's acquisition (`BuildResolver.acquire`): a held value no owner of the stored build (`before`) claims is
   * marked `prior.` on its owner.
   */
  function take(detail: PcCatalogOptionDetail, state: State, context: Partial<PcAcquireContext> = {}, before: PcBuild = state.build): State {
    const input = { build: state.build, entity: state.entity, characterLevel: pcTotalLevel(state.build), ...context };
    const { lines } = resolveAcquirePlan(detail, input);
    const confirmed = lines.filter(line => line.apply && !line.alreadyPresent);
    const claimed = pcTrainingClaims(before, catalog).identities;
    const applied = applyAcquireLines(detail, input, confirmed, { options: catalog, spells: new Map(), newId: prefix => `${prefix}-${nextId += 1}` },
      pcUnownedLines(lines, new Set(confirmed.map(line => line.key)), () => true, claimed));
    return { ...state, build: applied.build, entity: { ...state.entity, ...applied.entity } };
  }
  /** Warden 3 taking a subclass and its level-3 feature with these answers stored on it, in one save. */
  function withSubclass(subclass: PcCatalogOptionDetail, granted: PcCatalogOptionDetail, patch: Partial<PcBuild> = {}, selections: PcFeatureChoice[] = []): State {
    const build = withClasses([{ id: RG, origin: pcBuildOrigin(warden), subclass: pcBuildOrigin(subclass), level: 3, hitDie: 8 }], patch);
    const held = take(subclass, { build, entity: ENTITY, play: initialPcPlayState() }, { classId: RG });
    const featureId = held.build.features.find(entry => entry.source.catalogId === granted.id)!.id;
    const answered = { ...held, build: { ...held.build, features: held.build.features.map(entry => entry.id === featureId ? { ...entry, choices: selections } : entry) } };
    return take(granted, answered, { classId: RG, featureId, selections }, build);
  }
  const answer = (key: string, value: { value: string; label: string }): PcFeatureChoice[] => [{ key, selections: [{ key: value.value, label: value.label }] }];
  const clear = (state: State) => plan(state, { kind: "subclass", classId: RG }, catalog);

  test("case A: leaving Armorer keeps Smith's Tools held before and removes heavy armor and the substitute", () => {
    const state = withSubclass(armorer, tools, { training: { armor: [], weapons: [], tools: ["Smith's Tools"], languages: [] } }, answer("tool-instead", tinker));
    expect([state.build.training.armor, state.build.training.tools]).toEqual([["Heavy"], ["Smith's Tools", "Tinker's Tools"]]);
    const result = clear(state);
    expect([result.build.training.armor, result.build.training.tools]).toEqual([[], ["Smith's Tools"]]);
    expect(labels(result.removes, "training")).toEqual(expect.arrayContaining(["Heavy", "Tinker's Tools"]));
  });

  test("case A: without prior training, leaving Armorer removes the Smith's Tools it gave", () => {
    const result = clear(withSubclass(armorer, tools));
    expect([result.build.training.armor, result.build.training.tools]).toEqual([[], []]);
  });

  test("Iron Mind with Wisdom held before: leaving Gloom Stalker takes Intelligence and keeps Wisdom", () => {
    const state = withSubclass(gloom, ironMind, { saves: { wis: { rank: "proficient" } } }, answer("save-instead", intelligence));
    expect(state.build.saves).toEqual({ wis: { rank: "proficient" }, int: { rank: "proficient" } });
    expect(clear(state).build.saves).toEqual({ wis: { rank: "proficient" }, int: { rank: "none" } });
    expect(clear(withSubclass(gloom, ironMind)).build.saves.wis?.rank).toBe("none");
  });

  test("case D: psychic resistance with every Psionic Energy die spent, kept by a second source, then gone with it", () => {
    const psionic = withSubclass(psi, guarded);
    const both = take(ward, { ...psionic, build: { ...psionic.build, features: [...psionic.build.features, {
      id: "ward" as PcFeatureId, name: ward.name, source: pcCatalogOrigin(ward), category: "feat", choices: [], paragraphs: [],
    }] } }, { featureId: "ward" as PcFeatureId });
    const dice = { id: "dice" as PcManualPoolId, label: "Psionic Energy", capacity: 4, source: { name: "Psi Warrior" }, recovery: [] } satisfies PcPoolDefinition;
    const spent = { ...initialPcPlayState(), spent: { [dice.id]: 4 } as PcPlayState["spent"] };
    const zero = calculatePcSheet(both.entity, { ...both.build, pools: [dice] }, spent);
    expect([zero.pools.find(pool => pool.id === dice.id)?.current, zero.defenses.resist]).toEqual([0, [{ value: "psychic" }]]);
    expect(both.entity.conditionImmunities ?? []).toEqual([]);
    const first = clear(both);
    expect(first.entity.resistances).toEqual([{ damageType: "psychic" }]);
    expect(labels(first.keeps, "defense")).toEqual(["Psychic resistance"]);
    // The feat then leaves in a build save, which settles traits as the server does (`pcReconcileTraits`).
    const removed = applyPlan(both, first);
    const featless = { ...removed.build, features: removed.build.features.filter(entry => entry.id !== "ward") };
    expect(pcReconcileTraits(removed.build, { build: featless, entity: removed.entity }).entity.resistances ?? []).toEqual([]);
  });

  test("Disciplined Survivor: Undo of level 14 keeps the class's own saves and takes the rest", () => {
    const build = withClasses([{ id: RG, origin: pcBuildOrigin(monk), level: 14, hitDie: 8 }]);
    const started = take(monk, { build, entity: ENTITY, play: initialPcPlayState() }, { classId: RG });
    const featureId = started.build.features.find(entry => entry.source.catalogId === survivor.id)!.id;
    const state = take(survivor, started, { classId: RG, featureId }, build);
    const ranks = (saves: PcBuild["saves"]) => (["str", "dex", "con", "int", "wis", "cha"] as const).map(ability => saves[ability]?.rank ?? "none");
    expect(ranks(state.build.saves)).toEqual(Array(6).fill("proficient"));
    expect(ranks(plan(state, { kind: "removeLevels", fromLevel: 14 }, catalog).build.saves)).toEqual(["proficient", "proficient", "none", "none", "none", "none"]);
  });

  test("09-R7: one award shared by class and subclass stays until the last owner goes", () => {
    const other = option(1630, "subclass", "Artisan", { references: [gains(3, adept)] });
    const options = new Map([...catalog, [other.id, other]]);
    const build = withClasses([{ id: RG, origin: pcBuildOrigin(artificer), level: 4, hitDie: 8, subclass: pcBuildOrigin(other) }]);
    const context = { build, entity: ENTITY, classId: RG, characterLevel: 4 };
    const { lines } = resolveAcquirePlan(artificer, context);
    const { build: held } = applyAcquireLines(artificer, context, lines, {
      options, spells: new Map(), newId: () => "adept", recordAwards: true,
    });
    const hidden = new Set([held.features[0].id]);
    const three = pcWithoutLostAwards(held, { ...held, classes: [{ ...build.classes[0], level: 3 }] }, hidden, options);
    expect(three.features).toEqual(held.features);
    const last = pcWithoutLostAwards(three, { ...three, classes: [withoutKey(three.classes[0], "subclass")] }, hidden, options);
    expect(last.features).toEqual([]);
  });

  test("case J: Undo of the level that gave Magic Item Adept returns the limit to three; attuned items are not touched", () => {
    const build = withClasses([{ id: RG, origin: pcBuildOrigin(artificer), level: 4, hitDie: 8 }]);
    const held = take(artificer, { build, entity: ENTITY, play: initialPcPlayState() }, { classId: RG });
    const featureId = held.build.features.find(entry => entry.source.catalogId === adept.id)!.id;
    const state = take(adept, held, { classId: RG, featureId });
    const items = [1, 2, 3, 4].map(n => ({ rowId: `r${n}`, name: `Ring ${n}`, quantity: 1, copy: { attuned: true as const } }));
    expect(calculatePcSheet(state.entity, state.build, state.play, items).attunement).toEqual({ limit: 4, used: 4, available: 0 });
    const undo = plan(state, { kind: "removeLevels", fromLevel: 4 }, catalog);
    expect(labels(undo.removes, "feature")).toEqual(["Magic Item Adept"]);
    expect(calculatePcSheet(state.entity, undo.build, state.play, items).attunement).toEqual({ limit: 3, used: 4, available: 0 });
  });

  test("15-R9: leaving Iron Mind gives back a half Wisdom save its grant raised, and keeps Expertise set by hand", () => {
    const state = withSubclass(gloom, ironMind, { saves: { wis: { rank: "half" } } });
    expect(state.build.saves.wis?.rank).toBe("proficient");
    expect(clear(state).build.saves.wis?.rank).toBe("half");
    const expert = { ...state, build: { ...state.build, saves: { wis: { rank: "expertise" as const } } } };
    const kept = clear(expert);
    expect(kept.build.saves.wis?.rank).toBe("expertise");
    expect(labels(kept.keeps, "training")).toContain("WIS saving throws");
    expect(clear(withSubclass(gloom, ironMind)).build.saves.wis?.rank).toBe("none");
  });

  test("15-R11: leaving Implements of Mercy gives Insight back at half, keeps Expertise set by hand, and a declined Insight stays", () => {
    const named = (label: string) => ({ kind: "skill" as const, value: label.toLowerCase(), label, grantId: `skill-${label.toLowerCase()}` });
    const kit = option(1620, "subclassFeature", "Implements of Mercy", { level: 3, metadata: { proficiencies: [named("Insight"), named("Medicine")] } });
    const mercy = option(1621, "subclass", "Mercy", { parent: identity(warden), references: [gains(3, kit)] });
    const local = new Map([...catalog, [kit.id, kit], [mercy.id, mercy]]);
    const leave = (state: State) => plan(state, { kind: "subclass", classId: RG }, local);
    const take = (patch: Partial<PcBuild>) => {
      const build = withClasses([{ id: RG, origin: pcBuildOrigin(warden), subclass: pcBuildOrigin(mercy), level: 3, hitDie: 8 }], patch);
      const input = { build, entity: ENTITY, characterLevel: 3, classId: RG };
      const lines = resolveAcquirePlan(mercy, input).lines.filter(line => line.apply && !line.alreadyPresent);
      const held = applyAcquireLines(mercy, input, lines, { options: local, spells: new Map(), newId: prefix => `${prefix}-${nextId += 1}` }).build;
      const featureId = held.features.find(entry => entry.source.catalogId === kit.id)!.id;
      const next = { ...input, build: held, featureId };
      const own = resolveAcquirePlan(kit, next).lines.filter(line => line.apply && !line.alreadyPresent && line.kind === "skill");
      return { build: applyAcquireLines(kit, next, own, { options: local, spells: new Map(), newId: prefix => `${prefix}-${nextId += 1}` }).build, entity: ENTITY, play: initialPcPlayState() };
    };
    const half = take({ skills: { insight: { rank: "half" } } });
    expect([half.build.skills.insight?.rank, half.build.features[0].source.applied]).toEqual(["proficient", ["grant.skill-insight=skill:insight", "grant.skill-medicine=skill:medicine", "rank.skill:insight=half"]]);
    const left = leave(half);
    expect([left.build.skills.insight?.rank, left.build.skills.medicine?.rank]).toEqual(["half", "none"]);
    const expert = leave({ ...half, build: { ...half.build, skills: { ...half.build.skills, insight: { rank: "expertise" } } } });
    expect(expert.build.skills.insight?.rank).toBe("expertise");
    expect(labels(expert.keeps, "training")).toContain("Insight");
    // Another visible owner still gives Insight proficiency: Expertise set by hand stays all the same, and without it Insight stays proficient (15-R11).
    const sage = { name: "Sage", custom: { skills: ["insight" as const] } };
    const shared = leave({ ...half, build: { ...half.build, background: sage, skills: { ...half.build.skills, insight: { rank: "expertise" } } } });
    expect([shared.build.skills.insight?.rank, shared.build.skills.medicine?.rank]).toEqual(["expertise", "none"]);
    expect(labels(shared.removes, "training")).not.toContain("Insight Expertise");
    expect(leave({ ...half, build: { ...half.build, background: sage } }).build.skills.insight?.rank).toBe("proficient");
    expect(leave(take({})).build.skills.insight?.rank).toBe("none");
    // Insight held before (declined as the character's own): the grant raised nothing, so the leaving takes nothing.
    const own = take({ skills: { insight: { rank: "proficient" } } });
    const mark = own.build.features[0].source.applied ?? [];
    expect(mark.filter(entry => entry.startsWith("rank."))).toEqual([]);
  });

  test("15-R8: a hidden fixed or picked save is uncertain, but a typed feature is independent", () => {
    const state = withSubclass(gloom, ironMind);
    const hidden = (choices: PcFeatureChoice[]): State => ({ ...state, build: { ...state.build, features: [...state.build.features, {
      // A subclass award always carries its class (09a-R2).
      id: "steady" as PcFeatureId, name: "Steady", source: { name: "Steady", book: "homebrew" }, category: "feat", classId: RG, choices, paragraphs: [],
    }] } });
    const redacted = clear(hidden(answer("save-1", { value: "save:wis", label: "Wisdom" })));
    expect(redacted.build.saves.wis?.rank).toBe("proficient");
    expect(labels(redacted.pending)).toContain("WIS saving throws");
    const typed = hidden([]);
    expect(labels(clear(typed).removes)).toContain("WIS saving throws");
    const fixed = { ...typed, catalogStates: { "feature:steady": "current" as const } };
    const uncertain = clear(fixed);
    expect(labels(uncertain.pending)).toContain("WIS saving throws");
    expect(labels([...uncertain.keeps, ...uncertain.removes])).not.toContain("WIS saving throws");
    const known = clear({ ...fixed, build: { ...fixed.build, saves: { wis: { rank: "expertise" } } } });
    expect(labels(known.keeps)).toContain("WIS saving throws");
    expect(labels(known.pending)).toEqual(["Steady"]);
  });
});

// catalog-effects-gaps 04 (expectations Brakka, Nyx): the Fighter's base features are granted once and their pools scale with
// the class level, so Undo changes capacities and removes a pool only below its first level; feature dice follow Undo too.
describe("Undo with the Fighter pools and feature dice (catalog-effects-gaps 04)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const ROGUE = "rogue" as PcClassId;
  const table = (key: string, label: string, entries: number[], short: boolean) => ({ resources: [{ key, label, capacity: { kind: "table" as const, by: "classLevel" as const, table: entries },
    recovery: short ? [{ on: "short" as const, kind: "all" as const }, { on: "long" as const, kind: "all" as const }] : [{ on: "long" as const, kind: "all" as const }] }] });
  const surge = option(941, "classFeature", "Action Surge", { level: 2, metadata: table("action-surge", "Action Surge", [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2], true) });
  const indomitable = option(942, "classFeature", "Indomitable", { level: 9, metadata: table("indomitable", "Indomitable", [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3], false) });
  const superiority = option(943, "subclassFeature", "Combat Superiority", { level: 3, metadata: {
    ...table("superiority-dice", "Superiority Dice", [0, 0, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6], true),
    featureDice: Array.from({ length: 18 }, (_, i) => ({ count: i >= 14 ? 6 : i >= 6 ? 5 : 4, faces: (i >= 17 ? 12 : i >= 9 ? 10 : 8) as 8 | 10 | 12 })),
  } });
  const heading = option(944, "subclassFeature", "Battle Master", { level: 3, references: [{ relation: "feature", option: identity(superiority) }] });
  const fighter = option(945, "class", "Fighter", { metadata: { subclassEntryLevel: 3 }, references: [gains(2, surge), gains(9, indomitable)] });
  const master = option(946, "subclass", "Battle Master", { parent: identity(fighter), references: [gains(3, heading)] });
  const sneak = option(947, "classFeature", "Sneak Attack", { level: 1, metadata: {
    featureDice: Array.from({ length: 20 }, (_, i) => ({ count: Math.ceil((i + 1) / 2), faces: 6 as const })),
  } });
  const rogue = option(948, "class", "Rogue", { references: [gains(1, sneak)] });
  const catalog = new Map([surge, indomitable, superiority, heading, fighter, master, sneak, rogue].map(row => [row.id, row]));
  const featureOf = (state: State, name: string) => state.build.features.find(row => row.name === name)!;
  const child = (state: State, detail: PcCatalogOptionDetail, classId: PcClassId) =>
    acquire(detail, state, { classId, featureId: featureOf(state, detail.name).id }, catalog);

  /** Brakka, Fighter 13 of the Battle Master, every pool confirmed and one use of each spent. */
  function brakka(): State {
    const start: State = { build: withClasses([{ id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(master), level: 13, hitDie: 10 }]), entity: ENTITY, play: initialPcPlayState() };
    let state = acquire(master, acquire(fighter, start, { classId: FIGHTER }, catalog), { classId: FIGHTER }, catalog);
    state = acquire(heading, state, { classId: FIGHTER, featureId: featureOf(state, "Battle Master").id }, catalog);
    for (const detail of [surge, indomitable, superiority]) state = child(state, detail, FIGHTER);
    state.play.spent = Object.fromEntries(state.build.pools.map(pool => [pool.id, 1]));
    return state;
  }
  const capacities = (state: State) => calculatePcSheet(state.entity, state.build, state.play).pools
    .filter(pool => pool.kind === "manual").map(pool => [pool.label, pool.capacity]);

  test("Brakka holds one entry per base feature; Undo 13 lowers Indomitable only, Undo 9 takes its pool and use, Undo 3 the dice", () => {
    const state = brakka();
    expect(featureNames(state.build)).toEqual(["Action Surge", "Indomitable", "Battle Master", "Combat Superiority"]);
    expect(capacities(state)).toEqual([["Action Surge", 1], ["Indomitable", 2], ["Superiority Dice", 5]]);
    const dice = (next: State) => pcFeatureDice(featureOf(next, "Combat Superiority"), next.build.classes);
    expect(dice(state)).toEqual({ count: 5, faces: 10 });

    const twelve = plan(state, { kind: "removeLevels", fromLevel: 13 }, catalog);
    expect([...labels(twelve.removes, "feature"), ...labels(twelve.removes, "pool")]).toEqual([]);
    expect(twelve.drops.spentPoolIds).toEqual([]);
    const after12 = applyPlan(state, twelve);
    expect(capacities(after12)).toEqual([["Action Surge", 1], ["Indomitable", 1], ["Superiority Dice", 5]]);
    expect(dice(after12)).toEqual({ count: 5, faces: 10 });

    const eight = plan(state, { kind: "removeLevels", fromLevel: 9 }, catalog);
    const indomitablePool = state.build.pools.find(pool => pool.resourceKey === "indomitable")!;
    expect(labels(eight.removes, "feature")).toEqual(["Indomitable"]);
    expect(labels(eight.removes, "pool")).toEqual(["Indomitable"]);
    expect(eight.drops.spentPoolIds).toEqual([indomitablePool.id]);
    const after8 = applyPlan(state, eight);
    expect(capacities(after8)).toEqual([["Action Surge", 1], ["Superiority Dice", 5]]);
    expect(dice(after8)).toEqual({ count: 5, faces: 8 });

    const two = plan(state, { kind: "removeLevels", fromLevel: 3 }, catalog);
    expect(featureNames(two.build)).toEqual(["Action Surge"]);
    expect(two.build.pools.map(pool => pool.resourceKey)).toEqual(["action-surge"]);
  });

  // catalog-resource-costs 02 (design §3): confirmed maneuvers borrow the Combat Superiority pool on the Fighter. Level
  // changes keep the same pool ID and spend; Undo of the granting level retires the pool, its spend and every link.
  test("Brakka's maneuvers borrow the dice through Undo: 7 to 6 keeps the pool and spend at 4, Undo 3 retires pool, picks and links", () => {
    const maneuver = (id: number, name: string) => option(id, "optionalFeature", name, { families: ["MV:B"], metadata: { consumes: [{ resourceKey: "superiority-dice", amount: 1 }] } });
    const [ambush, trip] = [maneuver(951, "Ambush"), maneuver(952, "Trip Attack")];
    const key = "optionalfeatureProgression-1-3";
    const picking = { ...master, choices: [{ kind: "optionalFeature" as const, key, label: "Maneuvers", count: 3, filter: { families: ["MV:B"] }, level: 3 }] };
    const withPicks = new Map([...catalog, [picking.id, picking], [ambush.id, ambush], [trip.id, trip]]);
    let state: State = { build: withClasses([{ id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(picking), level: 7, hitDie: 10 }]), entity: ENTITY, play: initialPcPlayState() };
    state = acquire(fighter, state, { classId: FIGHTER }, withPicks);
    state = acquire(picking, state, { classId: FIGHTER, selections: [{ key, selections: [ambush, trip].map(row => ({ key: `new-${row.id}`, label: row.name, catalogId: row.id })) }] }, withPicks);
    state = acquire(heading, state, { classId: FIGHTER, featureId: featureOf(state, "Battle Master").id }, withPicks);
    state = acquire(superiority, state, { classId: FIGHTER, featureId: featureOf(state, "Combat Superiority").id }, withPicks);
    const pool = state.build.pools.find(row => row.resourceKey === "superiority-dice")!;
    expect(["Combat Superiority", "Ambush", "Trip Attack"].map(name => featureOf(state, name).poolIds)).toEqual([[pool.id], [pool.id], [pool.id]]);
    state = { ...state, play: { ...state.play, spent: { [pool.id]: 1 } } };
    const dice = (next: State) => calculatePcSheet(next.entity, next.build, next.play).pools.find(row => row.id === pool.id);
    expect(dice(state)).toMatchObject({ capacity: 5, current: 4 });

    const six = plan(state, { kind: "removeLevels", fromLevel: 7 }, withPicks);
    expect(six.drops.spentPoolIds).toEqual([]);
    const after6 = { ...applyPlan(state, six), play: state.play };
    expect(after6.build.pools.find(row => row.resourceKey === "superiority-dice")?.id).toBe(pool.id);
    expect(["Ambush", "Trip Attack"].map(name => featureOf(after6, name).poolIds)).toEqual([[pool.id], [pool.id]]);
    expect(dice(after6)).toMatchObject({ capacity: 4, current: 3 });

    const two = plan(state, { kind: "removeLevels", fromLevel: 3 }, withPicks);
    expect(labels(two.removes, "pool")).toEqual(["Superiority Dice"]);
    expect(two.drops.spentPoolIds).toEqual([pool.id]);
    expect(two.build.pools).toEqual([]);
    expect(two.build.features.filter(row => ["Ambush", "Trip Attack", "Combat Superiority"].includes(row.name))).toEqual([]);
    expect(two.build.features.flatMap(row => row.poolIds ?? []).filter(id => id === pool.id)).toEqual([]);
    expect(validatePcBuild(two.build)).toEqual([]);
  });

  test("Nyx: Undo Rogue 5 to 4 reads 2d6 again; Undo a Fighter level above Rogue 6 keeps 3d6", () => {
    const start: State = { build: withClasses([{ id: ROGUE, origin: pcBuildOrigin(rogue), level: 5, hitDie: 8 }]), entity: ENTITY, play: initialPcPlayState() };
    const state = acquire(rogue, start, { classId: ROGUE }, catalog);
    const read = (next: State) => pcFeatureDice(featureOf(next, "Sneak Attack"), next.build.classes);
    expect(featureOf(state, "Sneak Attack").classId).toBe(ROGUE);
    expect(read(state)).toEqual({ count: 3, faces: 6 });
    expect(read(applyPlan(state, plan(state, { kind: "removeLevels", fromLevel: 5 }, catalog)))).toEqual({ count: 2, faces: 6 });

    const classes = [{ id: ROGUE, origin: pcBuildOrigin(rogue), level: 6, hitDie: 8 as const }, { id: FIGHTER, origin: { name: "Fighter" }, level: 1, hitDie: 10 as const }];
    const multi = acquire(rogue, { ...start, build: withClasses(classes) }, { classId: ROGUE }, catalog);
    expect(read(multi)).toEqual({ count: 3, faces: 6 });
    const undone = applyPlan(multi, plan(multi, { kind: "removeLevels", fromLevel: 7 }, catalog));
    expect(undone.build.classes.map(entry => entry.level)).toEqual([6]);
    expect(read(undone)).toEqual({ count: 3, faces: 6 });
  });
});

test("Undo across character level five removes Large Form and its spent ID from the plan, keeping Giant Ancestry", () => {
  const goliath = option(910, "species", "Goliath", { metadata: { resources: [
    { key: "ancestry", label: "Giant Ancestry", capacity: { kind: "formula", by: "proficiency", factor: 1 }, recovery: [] },
    { key: "large", label: "Large Form", capacity: { kind: "table", by: "characterLevel", table: [0, 0, 0, 0, 1] }, recovery: [] },
  ] } });
  const catalog = new Map([[goliath.id, goliath]]);
  const classes = [{ id: RG, origin: { name: "Wizard" }, level: 3, hitDie: 6 }, { id: "two" as PcClassId, origin: { name: "Monk" }, level: 2, hitDie: 8 }] satisfies PcBuild["classes"];
  const state = acquire(goliath, { build: withClasses(classes, { species: pcBuildOrigin(goliath) }), play: initialPcPlayState(), entity: ENTITY }, {}, catalog);
  const [ancestry, form] = state.build.pools;
  state.play.spent = { [ancestry.id]: 1, [form.id]: 1 };
  const undo = plan(state, { kind: "removeLevels", fromLevel: 5 }, catalog);
  expect(labels(undo.removes, "pool")).toEqual(["Large Form"]);
  expect(undo.drops.spentPoolIds).toEqual([form.id]);
  expect(undo.build.pools).toEqual([ancestry]);
  expect(resolveAcquirePlan(goliath, { build: undo.build, characterLevel: 4 }).lines.filter(line => line.kind === "pool")).toMatchObject([
    { label: "Giant Ancestry", alreadyPresent: true },
  ]);
  const cleared = plan(applyPlan(state, undo), { kind: "species" }, catalog);
  expect(cleared.build.pools).toEqual([]);
});

describe("initiative, Jack of All Trades and movement after a change (08)", () => {
  const table = [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30];
  const monk = option(950, "class", "Monk", { metadata: { hitDie: { count: 1, faces: 8 }, unarmoredMovementByLevel: table } });
  const harengon = option(951, "species", "Harengon", { metadata: { speeds: { walk: 30 }, changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } });
  const owlin = option(952, "species", "Owlin", { metadata: { speeds: { walk: 30 }, walkingSpeeds: [{ mode: "fly", restriction: "noMediumOrHeavyArmor" }] } });
  const alert = option(953, "feat", "Alert", { metadata: { changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } });
  const catalog = new Map([monk, harengon, owlin, alert].map(entry => [entry.id, entry]));
  const sheet = (state: State) => calculatePcSheet(state.entity, state.build, state.play);
  const MONK = "monk" as PcClassId;
  const FIGHTER = "fighter" as PcClassId;
  const slow = { ...ENTITY, speeds: { walk: 25 } };

  test("Undo across a Monk threshold rebuilds the bonus from the Monk's own level, and moving the level away does too", () => {
    const classes = [
      { id: MONK, origin: pcBuildOrigin(monk), level: 6, hitDie: 8 },
      { id: FIGHTER, origin: { name: "Fighter" }, level: 2, hitDie: 10 },
    ] satisfies PcBuild["classes"];
    // Monk levels 1–6 are the character's first six; Fighter takes 7 and 8.
    const build = { ...withClasses(classes), levels: classRecords(classes[0], classes[1]) };
    const state = acquire(monk, { build, entity: ENTITY, play: initialPcPlayState() }, { classId: MONK }, catalog);
    expect(state.build.classes[0].rules?.unarmoredMovementByLevel).toEqual(table);
    // Character level 8, Monk 6: +15.
    expect(sheet(state).speeds.walk).toBe(45);
    // Undoing the Fighter levels keeps the bonus; the character level never counts.
    const fighterGone = plan(state, { kind: "removeLevels", fromLevel: 7 }, catalog);
    expect(sheet(applyPlan(state, fighterGone)).speeds.walk).toBe(45);
    const monkFive = plan(state, { kind: "removeLevels", fromLevel: 6 }, catalog);
    expect(applyPlan(state, monkFive).build.classes.map(entry => entry.level)).toEqual([5]);
    expect(sheet(applyPlan(state, monkFive)).speeds.walk).toBe(40);
    // Level 6 moved to the Fighter: Monk 5 again.
    const moved = plan(state, { kind: "class", level: 6, toClassId: FIGHTER }, catalog);
    expect(sheet(applyPlan(state, moved)).speeds.walk).toBe(40);
    // The stat block's own walking speed never holds the bonus.
    expect([monkFive.entity.speeds, moved.entity.speeds]).toEqual([{ walk: 30 }, { walk: 30 }]);
  });

  test("clearing Harengon keeps Alert's initiative proficiency, and clearing both leaves the player's own value", () => {
    const start = withClasses([{ id: RG, origin: { name: "Fighter" }, level: 1, hitDie: 10 }], { species: pcBuildOrigin(harengon), initiative: { adjustment: 1 } });
    const species = acquire(harengon, { build: start, entity: slow, play: initialPcPlayState() }, {}, catalog);
    const both = acquire(alert, species, {}, catalog);
    // DEX 14, proficiency +2, adjustment +1.
    expect(sheet(both).initiative.total).toBe(5);
    const cleared = plan(both, { kind: "species" }, catalog);
    expect(sheet(applyPlan(both, cleared)).initiative).toMatchObject({ rank: "proficient", adjustment: 1, total: 5 });
    const withoutFeat = { ...both, build: { ...both.build, features: [] } };
    expect(sheet(applyPlan(withoutFeat, plan(withoutFeat, { kind: "species" }, catalog))).initiative).toMatchObject({ rank: "none", adjustment: 1, total: 3 });
  });

  test("clearing Owlin lists its flight with the walking speed it follows; a manual flying speed stays the player's", () => {
    const start = withClasses([{ id: RG, origin: { name: "Fighter" }, level: 1, hitDie: 10 }], { species: pcBuildOrigin(owlin) });
    const taken = acquire(owlin, { build: start, entity: slow, play: initialPcPlayState() }, {}, catalog);
    expect(sheet(taken).speeds).toEqual({ walk: 30, fly: 30 });
    const cleared = plan(taken, { kind: "species" }, catalog);
    expect(labels(cleared.removes, "speed")).toEqual(["Fly speed equal to walking speed"]);
    expect(sheet(applyPlan(taken, cleared)).speeds).toEqual({ walk: 30 });
    // Another owner of the same speed keeps it: listed as kept.
    const wings: PcFeature = { id: "feature-wings" as PcFeatureId, name: "Wings", source: { name: "Wings", catalogId: 960, applied: ["effect.walking=fly"] }, category: "feat", choices: [], paragraphs: [] };
    // Also when the owner that goes gave it by an answer to a question.
    const answered = { ...taken.build.species!, applied: ["effect.walking=fly|form:wings"], choices: [{ key: "branch.form", selections: [{ key: "wings", label: "Wings" }] }] };
    for (const species of [taken.build.species, answered]) {
      const shared = { ...taken, build: { ...taken.build, species, features: [wings] } };
      const kept = plan(shared, { kind: "species" }, catalog);
      // The walking speed itself is always kept on a species change.
      expect([labels(kept.removes, "speed"), labels(kept.keeps, "speed")]).toEqual([[], ["Walk speed 30 ft.", "Fly speed equal to walking speed"]]);
      expect(sheet(applyPlan(shared, kept)).speeds).toEqual({ walk: 30, fly: 30 });
    }
    const typed = { ...taken, entity: { ...taken.entity, speeds: { walk: 30, fly: 20 } } };
    const manual = plan(typed, { kind: "species" }, catalog);
    expect(labels(manual.removes, "speed")).toEqual([]);
    expect(sheet(applyPlan(typed, manual)).speeds).toEqual({ walk: 30, fly: 20 });
  });
});

describe("catalog vitals leave with their owner (catalog-vitals 02)", () => {
  const tough = option(970, "feat", "Tough", { metadata: { hitPointBonus: { by: "level", amount: 2 } } });
  const dwarf = option(971, "species", "Dwarf", { metadata: { hitPointBonus: { by: "level", amount: 1 } } });
  const human = option(972, "species", "Human");
  const verdan = option(973, "species", "Verdan", { metadata: { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] } });
  const resilience = feature(974, "Draconic Resilience", 3, "subclassFeature");
  resilience.metadata = { hitPointBonus: { by: "class", amount: 1 }, armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] };
  const sorcerer = option(975, "class", "Sorcerer", { metadata: { hitDie: { count: 1, faces: 6 } } });
  const draconic = option(976, "subclass", "Draconic Sorcery", { parent: identity(sorcerer), references: [gains(3, resilience)] });
  const wild = option(977, "subclass", "Wild Magic", { parent: identity(sorcerer) });
  const defense = feature(978, "Unarmored Defense", 1);
  defense.metadata = { armorFormulas: [PC_ARMOR_FORMULAS.barbarian] };
  const barbarian = option(979, "class", "Barbarian", { metadata: { hitDie: { count: 1, faces: 12 } }, references: [gains(1, defense)] });
  const catalog = new Map([tough, dwarf, human, verdan, resilience, sorcerer, draconic, wild, defense, barbarian].map(entry => [entry.id, entry]));
  const SORC = "sorcerer" as PcClassId;
  const FIGHTER = "fighter" as PcClassId;
  const BARB = "barbarian" as PcClassId;
  const fighter = (level: number): PcClass => ({ id: FIGHTER, origin: { name: "Fighter" }, level, hitDie: 10 });
  const start = (build: PcBuild): State => ({ build, entity: ENTITY, play: initialPcPlayState() });
  const marks = (build: PcBuild) => [build.species, ...build.classes.flatMap(entry => [entry.origin, entry.subclass]), ...build.features.map(entry => entry.source)]
    .flatMap(origin => (origin?.applied ?? []).filter(mark => mark.startsWith("effect.")));

  /** S-Dwarf (Fighter 3) after Tough: two owners, two marks. */
  const dwarfWithTough = () => {
    const species = acquire(dwarf, start(withClasses([fighter(3)], { species: pcBuildOrigin(dwarf) })), {}, catalog);
    return acquire(tough, species, {}, catalog);
  };

  test("replacing or clearing the species leaves Tough's mark; the Dwarf's goes (H4)", () => {
    const state = dwarfWithTough();
    expect(marks(state.build)).toEqual(["effect.hp=level:1", "effect.hp=level:2"]);
    expect(pcHitPointBonus(state.build)).toBe(9);
    for (const change of [{ kind: "species" }, { kind: "species", to: pcCatalogOrigin(human) }] as const) {
      const after = applyPlan(state, plan(state, change, catalog)).build;
      expect(marks(after)).toEqual(["effect.hp=level:2"]);
      expect(pcHitPointBonus(after)).toBe(6);
      expect(validatePcBuild(after)).toEqual([]);
    }
  });

  /** Sorcerer 5 of the Draconic Sorcery and Fighter 2, the Fighter levels last, with Draconic Resilience selected. */
  const draconicSorcerer = (order: "sorcererFirst" | "fighterFirst") => {
    const classes: PcClass[] = [{ id: SORC, origin: pcBuildOrigin(sorcerer), level: 5, hitDie: 6, subclass: pcBuildOrigin(draconic) }, fighter(2)];
    const levels = order === "sorcererFirst" ? classRecords(classes[0], classes[1]) : classRecords(classes[1], classes[0]);
    const state = acquire(draconic, start(withClasses(classes, { levels })), { classId: SORC }, catalog);
    return { ...state, build: { ...state.build, armor: { options: [], selectedId: PC_ARMOR_FORMULAS.draconic2024.id, manual: null } } };
  };

  test("Undo of a Fighter level keeps Draconic Resilience at the Sorcerer's +5; Undo of a Sorcerer level takes 1 (H10)", () => {
    const state = draconicSorcerer("sorcererFirst");
    expect(state.build.features.map(entry => [entry.name, entry.classId, entry.source.applied])).toEqual([
      ["Draconic Resilience", SORC, ["effect.hp=class:1", "effect.armor=formula:draconic-2024"]],
    ]);
    expect(pcHitPointBonus(state.build)).toBe(5);
    expect(validatePcBuild(state.build)).toEqual([]);
    const fighterUndone = applyPlan(state, plan(state, { kind: "removeLevels", fromLevel: 7 }, catalog)).build;
    expect(fighterUndone.classes.map(entry => entry.level)).toEqual([5, 1]);
    expect(pcHitPointBonus(fighterUndone)).toBe(5);
    const late = draconicSorcerer("fighterFirst");
    const sorcererUndone = applyPlan(late, plan(late, { kind: "removeLevels", fromLevel: 7 }, catalog)).build;
    expect(sorcererUndone.classes.map(entry => entry.level)).toEqual([4, 2]);
    expect(pcHitPointBonus(sorcererUndone)).toBe(4);
    expect(sorcererUndone.armor.selectedId).toBe(PC_ARMOR_FORMULAS.draconic2024.id);
  });

  test("a subclass swap drops Draconic Resilience, its marks and the selection it granted, in one valid build", () => {
    const state = draconicSorcerer("sorcererFirst");
    const result = plan(state, { kind: "subclass", classId: SORC, to: pcCatalogOrigin(wild) }, catalog);
    expect(labels(result.removes, "feature")).toEqual(["Draconic Resilience"]);
    expect(marks(result.build)).toEqual([]);
    expect(pcHitPointBonus(result.build)).toBe(0);
    expect(result.build.armor).toEqual({ options: [], manual: null });
    expect(validatePcBuild(result.build)).toEqual([]);
    // A level loss below the feature's level also takes the formula and the selection.
    const lowered = plan(state, { kind: "removeLevels", fromLevel: 3 }, catalog).build;
    expect([marks(lowered), lowered.armor.selectedId]).toEqual([[], undefined]);
    expect(validatePcBuild(lowered)).toEqual([]);
  });

  test("Undo of the level that brought the Barbarian clears its selected formula (A8)", () => {
    const classes: PcClass[] = [fighter(1), { id: BARB, origin: pcBuildOrigin(barbarian), level: 1, hitDie: 12 }];
    const state = acquire(barbarian, start(withClasses(classes)), { classId: BARB }, catalog);
    const selected = { ...state, build: { ...state.build, armor: { options: [], selectedId: PC_ARMOR_FORMULAS.barbarian.id, manual: null } } };
    expect(pcVitalEffects(selected.build).armor?.map(entry => [entry.id, entry.classGranted])).toEqual([[PC_ARMOR_FORMULAS.barbarian.id, true]]);
    const undone = plan(selected, { kind: "removeLevels", fromLevel: 2 }, catalog).build;
    expect(undone.classes.map(entry => entry.id)).toEqual([FIGHTER]);
    expect([marks(undone), undone.armor]).toEqual([[], { options: [], manual: null }]);
    expect(validatePcBuild(undone)).toEqual([]);
  });

  test("replacing Verdan drops the size schedule and leaves the stat block's size alone (Z3)", () => {
    const state = acquire(verdan, start(withClasses([fighter(5)], { species: pcBuildOrigin(verdan) })), {}, catalog);
    expect(marks(state.build)).toEqual(["effect.size=small@1,medium@5"]);
    expect(pcDerivedSize(state.build, 5)).toBe("medium");
    const result = plan(state, { kind: "species", to: pcCatalogOrigin(human) }, catalog);
    expect(marks(result.build)).toEqual([]);
    expect(pcDerivedSize(result.build, 5)).toBeUndefined();
    expect(result.entity).not.toHaveProperty("size");
  });
});

test("removing a subclass leaves an independently written copy of its spell on the same class source", () => {
  const state = stoneboundTamsin();
  const source = state.build.spellSources[0];
  const manual = { ...source.spells[0], id: "independent-shield" as PcSpellId, note: "Copied independently" };
  const withCopy = { ...state, build: { ...state.build, spellSources: [{ ...source, spells: [...source.spells, manual] }] } };
  const result = plan(withCopy, { kind: "subclass", classId: RG });
  expect(result.build.spellSources[0].spells).toEqual([manual]);
  expect(result.removes.filter(row => row.what === "spell").map(row => row.id)).toEqual([source.spells[0].id]);
});

describe("Q69: Undo that lowers a class's preparation limit", () => {
  const WZ = "wizard" as PcClassId;
  const wizard = option(740, "class", "Wizard", { metadata: { spellcasting: {
    ability: "int", progression: "full", preparation: "prepared", countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true,
  } } });
  const catalog = new Map([[wizard.id, wizard]]);
  const spell = (n: number, patch: Partial<PcSpellSource["spells"][number]> = {}): PcSpellSource["spells"][number] =>
    ({ id: `book-${n}` as PcSpellId, spellId: n, name: `Book ${n}`, level: 1, availability: "preparable", inSpellbook: true, ...patch });
  const book = (n: number) => `book-${n}` as PcSpellId;
  const always = spell(20, { id: "ward" as PcSpellId, name: "Ward", availability: "alwaysPrepared", inSpellbook: undefined });
  const featSpell = spell(30, { id: "gift" as PcSpellId, name: "Gift", inSpellbook: undefined });

  /** Wizard 2: six book spells at 1, two at 2, an independent copy (9) and an always-prepared spell on the book, a feat-source spell. */
  function wizardTwo(prepared: PcSpellId[]): State {
    const build = withClasses([{ id: WZ, origin: pcBuildOrigin(wizard), level: 2, hitDie: 6, rules: { spellcasting: wizard.metadata.spellcasting } }], {
      levels: [{ level: 1, classId: WZ, spells: [1, 2, 3, 4, 5, 6] }, { level: 2, classId: WZ, spells: [7, 8] }],
      spellSources: [
        { id: "book" as PcSpellSourceId, classId: WZ, origin: pcCatalogOrigin(wizard), ritualFromSpellbook: true,
          spells: [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => spell(n)), always] },
        { id: "feat" as PcSpellSourceId, origin: { name: "Gift" }, spells: [featSpell] },
      ],
    });
    return { build, entity: ENTITY, play: { ...initialPcPlayState(), preparedSpellIds: prepared } };
  }
  const bookCount = (state: State, result: PcChangePlan) => {
    const play = { ...state.play, preparedSpellIds: state.play.preparedSpellIds.filter(id => !result.drops.preparedSpellIds.includes(id)) };
    return calculatePcSheet({ ...state.entity, ...result.entity }, result.build, play).spellPreparation.find(row => row.sourceId === "book");
  };

  test("the newest class preparation goes; the book, the copy, the feat source and the always-prepared spell stay", () => {
    // Prepared at 1 in the order 4, 1, 5, 3; the feat's spell; then 2 at level 2. Stored order, not book order, names the newest.
    const state = wizardTwo([book(4), book(1), book(5), book(3), featSpell.id, book(2)]);
    const before = calculatePcSheet(state.entity, state.build, state.play).spellPreparation.find(row => row.sourceId === "book");
    expect(before).toMatchObject({ limit: 5, count: 5 });
    const result = plan(state, { kind: "removeLevels", fromLevel: 2 }, catalog);
    expect(result.drops.preparedSpellIds).toEqual([book(2)]);
    expect(labels(result.removes, "spell")).toEqual(["Book 7", "Book 8", "Book 2 (no longer prepared)"]);
    expect(result.build.spellSources.map(source => source.spells.map(entry => entry.id)))
      .toEqual([[1, 2, 3, 4, 5, 6, 9].map(book).concat(always.id), [featSpell.id]]);
    expect(bookCount(state, result)).toMatchObject({ limit: 4, count: 4 });
  });

  test("a preparation learned at the removed level goes with its spell, and no other is unprepared", () => {
    const state = wizardTwo([book(1), book(2), book(3), book(4), featSpell.id, book(7)]);
    const result = plan(state, { kind: "removeLevels", fromLevel: 2 }, catalog);
    expect(result.drops.preparedSpellIds).toEqual([book(7)]);
    expect(labels(result.removes, "spell")).toEqual(["Book 7", "Book 8"]);
    expect(bookCount(state, result)).toMatchObject({ limit: 4, count: 4 });
  });

  test.each([["at", [1, 2, 3, 4]], ["under", [1, 2]]])("preparations %s the new limit change nothing", (_, prepared) => {
    const state = wizardTwo([...prepared.map(book), featSpell.id]);
    const result = plan(state, { kind: "removeLevels", fromLevel: 2 }, catalog);
    expect(result.drops.preparedSpellIds).toEqual([]);
    expect(labels(result.removes, "spell")).toEqual(["Book 7", "Book 8"]);
  });

  test("two over the lowered limit give back the two newest", () => {
    const state = wizardTwo([book(4), book(1), book(5), book(3), book(9), featSpell.id, book(2)]);
    const result = plan(state, { kind: "removeLevels", fromLevel: 2 }, catalog);
    expect(result.drops.preparedSpellIds).toEqual([book(9), book(2)]);
    expect(bookCount(state, result)).toMatchObject({ limit: 4, count: 4 });
  });

  test("a lower limit without a lost class level (a score change) leaves the excess alone", () => {
    const formula = { ...wizard.metadata.spellcasting!, countByLevel: undefined, countFormula: { ability: "int" as const, levelFactor: 1 } };
    const state = wizardTwo([1, 2, 3, 4, 5].map(book));
    const build = { ...state.build, classes: state.build.classes.map(entry => ({ ...entry, rules: { spellcasting: formula } })) };
    const sheet = (int: number) => calculatePcSheet({ ...ENTITY, abilityScores: { ...ENTITY.abilityScores, int } }, build, state.play);
    expect(sheet(14).spellPreparation[0]).toMatchObject({ limit: 4, count: 5 });
    expect(pcExcessPreparations({ build, calculated: () => sheet(18) }, { build, calculated: sheet(14) }, state.play.preparedSpellIds)).toEqual([]);
    const lowered = { ...build, classes: build.classes.map(entry => ({ ...entry, level: 1 })) };
    const after = calculatePcSheet({ ...ENTITY, abilityScores: { ...ENTITY.abilityScores, int: 14 } }, lowered, state.play);
    expect(pcExcessPreparations({ build, calculated: () => sheet(14) }, { build: lowered, calculated: after }, state.play.preparedSpellIds))
      .toEqual([book(4), book(5)]);
  });

  const limitOf = (state: State) => calculatePcSheet(state.entity, state.build, state.play).spellPreparation.find(row => row.sourceId === "book");

  // ─── Fix round 1 ────────────────────────────────────────────────────────────
  /** A Wizard whose limit is its INT modifier plus its level, as in the 2014 rules. */
  const formula = option(741, "class", "Wizard (2014)", { metadata: { spellcasting: {
    ...wizard.metadata.spellcasting!, countByLevel: undefined, countFormula: { ability: "int", levelFactor: 1 },
  } } });
  const withScores = (state: State, scores: Partial<DnD5eEntityDetails["abilityScores"]>, caster = formula): State => ({
    ...state, entity: { ...state.entity, abilityScores: { ...state.entity.abilityScores, ...scores } },
    build: { ...state.build, classes: state.build.classes.map(entry => entry.id === WZ
      ? { ...entry, origin: pcBuildOrigin(caster), rules: { spellcasting: caster.metadata.spellcasting } } : entry) },
  });

  test("19-R1: an item's score counts in both limits, so the preview names what the save will unprepare", () => {
    // INT 16 set to 19 by a worn headband: the limit falls from 4 + 2 to 4 + 1; without it, from 3 + 2 to 3 + 1.
    const headband: PcInventoryRow = { rowId: "headband", name: "Headband", quantity: 1, equipped: true,
      rules: { effects: [{ kind: "abilityScore", ability: "int", mode: "set", value: 19 }] } };
    const state = { ...withScores(wizardTwo([1, 2, 3, 4, 5, 6].map(book)), { int: 16 }), inventory: { items: [headband] } };
    const catalog2014 = new Map([[formula.id, formula]]);
    const result = plan(state, { kind: "removeLevels", fromLevel: 2 }, catalog2014);
    expect(result.drops.preparedSpellIds).toEqual([book(6)]);
    const saved = calculatePcSheet({ ...state.entity, ...result.entity }, result.build,
      { ...state.play, preparedSpellIds: state.play.preparedSpellIds.filter(id => !result.drops.preparedSpellIds.includes(id)) }, [headband]);
    expect(saved.spellPreparation.find(row => row.sourceId === "book")).toMatchObject({ limit: 5, count: 5 });
    // The same plan without the carried items counts INT 16 and would name two.
    expect(plan({ ...state, inventory: undefined }, { kind: "removeLevels", fromLevel: 2 }, catalog2014).drops.preparedSpellIds).toEqual([book(5), book(6)]);
  });

  describe("19-R2: another class's lost level lowers the Wizard's limit through its ability increase", () => {
    const FT = "fighter" as PcClassId;
    const improvement = option(742, "classFeature", "Ability Score Improvement", {
      choices: [{ key: "asi", label: "Increase", kind: "ability", count: 1, amount: 2, values: [{ value: "str", label: "Strength" }, { value: "int", label: "Intelligence" }] }],
    });
    const fighter = option(743, "class", "Fighter", { references: [gains(4, improvement)] });
    const multiclass = new Map([formula, improvement, fighter].map(entry => [entry.id, entry]));
    /** Wizard 2 (levels 1–2) then Fighter 4 (3–6), whose increase at level 6 went to `ability`; INT 16 with it when INT. */
    function wizardFighter(ability: PcAbility, prepared: PcSpellId[]): State {
      const base = withScores(wizardTwo(prepared), { int: ability === "int" ? 16 : 14, str: ability === "str" ? 12 : 10 });
      const build: PcBuild = {
        ...base.build,
        classes: [...base.build.classes, { id: FT, origin: pcBuildOrigin(fighter), level: 4, hitDie: 10 }],
        levels: [...base.build.levels!, ...[3, 4, 5, 6].map(level => ({ level, classId: FT, hp: { method: "average" as const, value: 6 }, spells: [] }))],
        features: [{
          id: "feature-f-asi" as PcFeatureId, name: improvement.name, source: { ...pcCatalogOrigin(improvement), applied: [`choice.asi.${ability}`] },
          category: "class", level: 4, classId: FT, acquiredAtLevel: 6, choices: [{ key: "asi", selections: [{ key: ability, label: ability }] }], paragraphs: [],
        }],
      };
      return { ...base, build };
    }
    const limit = (state: State) => calculatePcSheet(state.entity, state.build, state.play).spellPreparation.find(row => row.sourceId === "book");

    test("Undo of the Fighter's 4th level takes INT 16 to 14 and the Wizard's newest preparation above the new limit", () => {
      const state = wizardFighter("int", [book(3), book(1), book(5), book(2), featSpell.id, book(4)]);
      expect(limit(state)).toMatchObject({ limit: 5, count: 5 });
      const result = plan(state, { kind: "removeLevels", fromLevel: 6 }, multiclass);
      expect(result.entity.abilityScores?.int).toBe(14);
      expect(result.drops.preparedSpellIds).toEqual([book(4)]);
      expect(labels(result.removes, "spell")).toEqual(["Book 4 (no longer prepared)"]);
      expect(result.build.spellSources).toEqual(state.build.spellSources);
      expect(bookCount(state, result)).toMatchObject({ limit: 4, count: 4 });
    });

    test("an increase that did not raise INT leaves the Wizard's limit and preparations alone", () => {
      const state = wizardFighter("str", [1, 2, 3, 4].map(book).concat(featSpell.id));
      expect(limit(state)).toMatchObject({ limit: 4, count: 4 });
      const result = plan(state, { kind: "removeLevels", fromLevel: 6 }, multiclass);
      expect(result.entity.abilityScores?.str).toBe(10);
      expect(result.drops.preparedSpellIds).toEqual([]);
      expect(labels(result.removes, "spell")).toEqual([]);
    });
  });

  // ─── Fix round 2 ────────────────────────────────────────────────────────────
  describe("19-R3: a moved level's trim is worked out on the build its acquisitions leave", () => {
    const FT = "fighter" as PcClassId;
    const surge = option(745, "classFeature", "Action Surge");
    const fighter = option(746, "class", "Fighter", { references: [gains(2, surge)] });
    const options = new Map([formula, surge, fighter].map(entry => [entry.id, entry]));
    /** Wizard 1 / Fighter 1 / Wizard 2 in character-level order, INT 16, with book 1–5 and the feat's spell prepared. */
    function wizardFighterWizard(): State {
      const base = withScores(wizardTwo([1, 2, 3, 4, 5].map(book).concat(featSpell.id)), { int: 16 });
      const build: PcBuild = {
        ...base.build,
        classes: [...base.build.classes, { id: FT, origin: pcBuildOrigin(fighter), level: 1, hitDie: 10 }],
        levels: [{ level: 1, classId: WZ, spells: [1, 2, 3, 4, 5, 6] }, { level: 2, classId: FT, spells: [], hp: { method: "average", value: 6 } },
          { level: 3, classId: WZ, spells: [7, 8], hp: { method: "average", value: 4 } }],
      };
      return { ...base, build };
    }
    const move: PcChange = { kind: "class", level: 3, toClassId: FT };
    /** What the acquisition preview leaves: the plan's build with Fighter 2's Action Surge, and `int` if a line raised it. */
    const acquired = (result: PcChangePlan, int?: number) => ({
      build: { ...result.build, features: [...result.build.features, { id: "feature-surge" as PcFeatureId, name: surge.name, source: pcCatalogOrigin(surge),
        category: "class" as const, level: 2, classId: FT, choices: [], paragraphs: [] }] },
      entity: { ...ENTITY, ...result.entity, ...(int ? { abilityScores: { ...ENTITY.abilityScores, ...result.entity.abilityScores, int } } : {}) },
    });

    test("an acquisition that leaves the limit alone keeps the plan's trim, rows and drops", () => {
      const state = wizardFighterWizard();
      expect(limitOf(state)).toMatchObject({ limit: 5, count: 5 });
      const result = plan(state, move, options);
      expect(pcPlanUnprepared(result)).toEqual([book(5)]);
      expect(pcAcquiredTrim(state, result, acquired(result))).toBe(result);
    });

    test("an acquisition that raises the limit takes the trim back from the rows, drops and confirmed list", () => {
      const state = wizardFighterWizard();
      const result = plan(state, move, options);
      expect(labels(result.removes, "spell")).toEqual(["Book 7", "Book 8", "Book 5 (no longer prepared)"]);
      // INT 18 from the new level's line: 4 + 1 at Wizard 1, so the five stay prepared.
      const settled = pcAcquiredTrim(state, result, acquired(result, 18));
      expect(pcPlanUnprepared(settled)).toEqual([]);
      expect(labels(settled.removes, "spell")).toEqual(["Book 7", "Book 8"]);
      expect(labels(settled.removes)).toEqual(labels(result.removes).filter(label => label !== "Book 5 (no longer prepared)"));
      expect(settled.drops).toEqual({ ...result.drops, preparedSpellIds: [] });
      expect(settled.build).toBe(result.build);
    });

    test("an acquisition that lowers the limit further names the next newest too, in the plan's place", () => {
      const state = wizardFighterWizard();
      const result = plan(state, move, options);
      // INT 14 after the line: 2 + 1, so two of the five go, the newest first in stored order.
      const settled = pcAcquiredTrim(state, result, acquired(result, 14));
      expect(pcPlanUnprepared(settled)).toEqual([book(4), book(5)]);
      expect(labels(settled.removes, "spell")).toEqual(["Book 7", "Book 8", "Book 4 (no longer prepared)", "Book 5 (no longer prepared)"]);
    });
  });
});

describe("weapon mastery answers through Undo and a lost feat (catalog-effects-gaps 06)", () => {
  const kind = (label: string) => ({ label, value: `weapon:${pcTrainingKey(label)}` });
  const kinds = ["Battleaxe", "Glaive", "Greataxe", "Greatsword", "Handaxe", "Javelin", "Longbow", "Longsword", "Maul"].map(kind);
  const awards = (totals: Record<number, number>) => {
    let previous = 0;
    return Object.entries(totals).map(([level, total]) => {
      const count = total - previous;
      previous = total;
      return { kind: "proficiency" as const, mastery: true as const, label: "Weapon Mastery", key: `weapon-mastery-${level}`, level: Number(level), count, values: kinds };
    });
  };
  const fighterClass = option(950, "class", "Fighter", { choices: awards({ 1: 3, 4: 4, 10: 5, 16: 6 }) });
  const paladinClass = option(951, "class", "Paladin", { choices: awards({ 1: 2 }) });
  const weaponMaster = option(952, "feat", "Weapon Master", { choices: [
    { kind: "ability", key: "ability-1", label: "Ability increase", count: 1, amount: 1, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
    { kind: "proficiency", mastery: true, label: "Weapon Mastery", key: "weapon-mastery", count: 1, values: kinds },
  ] });
  const catalog = new Map([fighterClass, paladinClass, weaponMaster].map(entry => [entry.id, entry]));
  const answer = (key: string, ...labels: string[]): PcFeatureChoice => ({ key, selections: labels.map(label => ({ key: kind(label).value, label })) });
  const FIGHTER = "fighter" as PcClassId;
  const PALADIN = "paladin" as PcClassId;
  // Longsword is held as weapon training by hand: no mastery pick may give it or take it away.
  const trained = (classes: PcClass[], features: PcFeature[] = []): State => ({
    entity: ENTITY, play: initialPcPlayState(),
    build: withClasses(classes, { features, training: { ...initialPcBuild(ENTITY).training, weapons: ["Longsword"] } }),
  });

  test("Undo Fighter 16 loses only Handaxe; Undo to 9 loses the fifth pick; neither touches training", () => {
    const answers = [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword"), answer("weapon-mastery-4", "Longbow"), answer("weapon-mastery-10", "Maul"), answer("weapon-mastery-16", "Handaxe")];
    const brakka = trained([{ id: FIGHTER, origin: { ...pcBuildOrigin(fighterClass), choices: answers }, level: 16, hitDie: 10 }]);
    const undo16 = plan(brakka, { kind: "removeLevels", fromLevel: 16 }, catalog);
    expect(undo16.build.classes[0].origin.choices).toEqual(answers.slice(0, 3));
    expect(undo16.build.training).toEqual(brakka.build.training);
    expect(labels(undo16.removes, "mastery")).toEqual(["Handaxe mastery"]);
    const undo10 = plan(brakka, { kind: "removeLevels", fromLevel: 10 }, catalog);
    expect(undo10.build.classes[0].origin.choices).toEqual(answers.slice(0, 2));
    expect(undo10.build.training).toEqual(brakka.build.training);
    expect(labels(undo10.removes, "mastery")).toEqual(["Maul mastery", "Handaxe mastery"]);
  });

  test("a Paladin 4 losing the Weapon Master feat taken at 4 loses Glaive and STR +1, keeps Longsword and Javelin and the training", () => {
    const paladin: PcClass = { id: PALADIN, origin: { ...pcBuildOrigin(paladinClass), choices: [answer("weapon-mastery-1", "Longsword", "Javelin")] }, level: 4, hitDie: 10 };
    const start = trained([paladin]);
    const featAnswers = [{ key: "ability-1", selections: [{ key: "str", label: "Strength" }] }, answer("weapon-mastery", "Glaive")];
    const taken = acquire(weaponMaster, start, { selections: featAnswers }, catalog);
    const held = taken.build.features.find(entry => entry.source.catalogId === weaponMaster.id)!;
    expect(held.choices).toEqual(featAnswers);
    expect(taken.entity.abilityScores.str).toBe(ENTITY.abilityScores.str + 1);
    expect(taken.build.training).toEqual(start.build.training);
    const atFour = { ...taken, build: { ...taken.build, features: [{ ...held, id: "feature-feat-at-level-4" as PcFeatureId, acquiredAtLevel: 4 }] } };
    const result = plan(atFour, { kind: "removeLevels", fromLevel: 4 }, catalog);
    expect(result.build.features).toEqual([]);
    expect(labels(result.removes, "feature")).toEqual(["Weapon Master"]);
    expect(labels(result.removes, "mastery")).toEqual(["Glaive mastery"]);
    expect(result.entity.abilityScores.str).toBe(ENTITY.abilityScores.str);
    expect(result.build.classes[0].origin.choices).toEqual(paladin.origin.choices);
    expect(result.build.training).toEqual(start.build.training);
    expect(labels(result.removes, "training")).toEqual([]);
  });

  test("Undo to 4 keeps an editor-authored feat taken at 4 and its earlier pick, and loses only Maul from its award at 5 (06-R6)", () => {
    // As the option editor stores a feat's later award: a mastery choice from character level 5.
    const drillMaster = option(953, "feat", "Drill Master", { choices: [
      { kind: "proficiency", mastery: true, label: "Weapon mastery", key: "mastery-1", count: 1, values: kinds },
      { kind: "proficiency", mastery: true, label: "Weapon mastery", key: "mastery-2", level: 5, count: 1, values: kinds },
    ] });
    const options = new Map(catalog).set(drillMaster.id, drillMaster);
    const fighter: PcClass = { id: FIGHTER, origin: { ...pcBuildOrigin(fighterClass), choices: [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword")] }, level: 5, hitDie: 10 };
    const feat: PcFeature = {
      id: "feature-drill" as PcFeatureId, name: drillMaster.name, category: "feat", acquiredAtLevel: 4, paragraphs: [],
      source: { ...pcBuildOrigin(drillMaster), applied: ["mastery.mastery-1", "mastery.mastery-2"] }, choices: [answer("mastery-1", "Glaive"), answer("mastery-2", "Maul")],
    };
    const five = trained([fighter], [feat]);
    const result = plan(five, { kind: "removeLevels", fromLevel: 5 }, options);
    expect(result.build.features).toEqual([{ ...feat, source: { ...feat.source, applied: ["mastery.mastery-1"] }, choices: [answer("mastery-1", "Glaive")] }]);
    expect(labels(result.removes, "mastery")).toEqual(["Maul mastery"]);
    expect(labels(result.removes, "feature")).toEqual([]);
    expect(result.build.classes[0].origin.choices).toEqual(fighter.origin.choices);
    expect(result.build.training).toEqual(five.build.training);
    // A class lowered below an award loses its answer's mastery mark with it.
    const marked = { ...fighter.origin, choices: [...fighter.origin.choices ?? [], answer("weapon-mastery-4", "Longbow")], applied: ["mastery.weapon-mastery-1", "mastery.weapon-mastery-4"] };
    expect(answersThroughLevel(marked, fighterClass, 3).applied).toEqual(["mastery.weapon-mastery-1"]);
  });
});

// ─── Constitution on the levels that stay ─────────────────────────────────────

/** The maximum the save of a plan without acquisitions leaves, before catalog bonuses. */
const settledMaximum = (input: PcChangeInput, { build, entity }: PcChangePlan) =>
  pcConstitutionHitPoints(entity.hp, input.build, build, input.entity.abilityScores.con, entity.abilityScores.con, []);

describe("a lowered Constitution modifier on the levels that stay", () => {
  const FIGHTING = "fighter" as PcClassId;
  const WIZARDRY = "wizard" as PcClassId;
  const hardy = (amount: number) => option(940 + amount, "feat", `Hardy Improvement ${amount}`, { metadata: { abilityIncreases: [{ ability: "con", amount }] } });
  const catalog = new Map([1, 2].map(hardy).map(row => [row.id, row]));
  /** An improvement taken at `level`, its increase already in the scores. */
  const improvement = (level: number, amount: number): PcFeature => ({
    id: asiFeatId(level) as PcFeatureId, name: hardy(amount).name, category: "feat", choices: [], paragraphs: [], acquiredAtLevel: level,
    source: { name: hardy(amount).name, catalogId: hardy(amount).id, applied: ["fixed.con"] },
  });

  interface Case {
    name: string;
    /** The maximum and Constitution held, with the increases in them. */
    hp: number; con: number;
    /** Each level's recorded die, from level 1. `null` is a level without a record of hit points. */
    dice: (number | null)[];
    /** `level: amount` of each held improvement. */
    increases: Record<number, number>;
    from: number;
    expected: { hp: number; con: number };
  }
  const cases: Case[] = [
    // Cleric 4 with a Dwarf's 4 in the 39: the save then releases 1 of them, leaving 27.
    { name: "one level and its +1", hp: 39, con: 16, dice: [8, 5, 5, 5], increases: { 4: 1 }, from: 4, expected: { hp: 28, con: 15 } },
    { name: "fifteen levels stay", hp: 148, con: 16, dice: [10, ...Array<number>(15).fill(6)], increases: { 16: 2 }, from: 16, expected: { hp: 124, con: 14 } },
    // Fighter 8 with a Dwarf's 8 and Tough's 16 in the 100: the save then releases 3 of them, leaving 81.
    { name: "a +2 that moves the modifier by one", hp: 100, con: 17, dice: [10, ...Array<number>(7).fill(6)], increases: { 8: 2 }, from: 8, expected: { hp: 84, con: 15 } },
    { name: "the modifier stays", hp: 31, con: 15, dice: [8, 5, 5, 5], increases: { 4: 1 }, from: 4, expected: { hp: 24, con: 14 } },
    // +0 to -1: the 6 gives 1 less; the 1 already gave the minimum of 1 and still does.
    { name: "a negative modifier keeps each level's minimum of 1", hp: 11, con: 10, dice: [6, 1, 4], increases: { 3: 2 }, from: 3, expected: { hp: 6, con: 8 } },
    { name: "several levels go", hp: 50, con: 16, dice: [10, 6, 6, 6, 6], increases: { 4: 2 }, from: 3, expected: { hp: 21, con: 14 } },
    { name: "an earlier increase stays", hp: 40, con: 16, dice: [10, 6, 6, 6], increases: { 2: 2, 4: 2 }, from: 4, expected: { hp: 28, con: 14 } },
    { name: "a deeper penalty takes a point from each level above the minimum", hp: 16, con: 8, dice: [8, 3, 9], increases: { 3: 2 }, from: 3, expected: { hp: 6, con: 6 } },
    // 9 typed above the 39 the records give stays above the result.
    { name: "a maximum typed above the records", hp: 48, con: 16, dice: [8, 5, 5, 5], increases: { 4: 1 }, from: 4, expected: { hp: 37, con: 15 } },
    // Levels 1 to 3 stay, each 1 lower: level 2 has no record of its die, and level 4 none to take back.
    { name: "a level without a record gives the difference back where it stays, and nothing where it goes", hp: 40, con: 16, dice: [10, null, 6, null], increases: { 4: 2 }, from: 4, expected: { hp: 37, con: 14 } },
  ];

  test.each(cases)("$name", ({ hp, con, dice, increases, from, expected }) => {
    const build = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: dice.length, hitDie: 10 }], {
      levels: dice.map((value, index) => ({ level: index + 1, classId: FIGHTING, spells: [], ...(value === null ? {} : { hp: { method: "roll" as const, value } }) })),
      features: Object.entries(increases).map(([level, amount]) => improvement(Number(level), amount)),
    });
    const entity = { ...ENTITY, hp, abilityScores: { ...ENTITY.abilityScores, con } };
    const input = { build, entity, play: initialPcPlayState() };
    const undo = plan(input, { kind: "removeLevels", fromLevel: from }, catalog);
    expect({ hp: settledMaximum(input, undo), con: undo.entity.abilityScores.con }).toEqual(expected);
  });

  // 15 to 16 and 16 to 15 cross a modifier boundary; 16 to 17 and 17 to 16 do not.
  test.each([
    { from: 15, to: 16, hp: 34 }, { from: 16, to: 15, hp: 26 }, { from: 16, to: 17, hp: 30 }, { from: 17, to: 16, hp: 30 }, { from: 14, to: 18, hp: 38 },
  ])("Constitution $from to $to moves four levels, two without a record", ({ from, to, hp }) => {
    const levels = [8, null, 5, null].map((value, index) =>
      ({ level: index + 1, classId: FIGHTING, spells: [], ...(value === null ? {} : { hp: { method: "roll" as const, value } }) }));
    const build = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 4, hitDie: 10 }], { levels });
    expect(pcConstitutionHitPoints(30, build, build, from, to, [])).toBe(hp);
  });

  // A die of 1 gives the minimum of 1 at -1, and at -2; the level without a record gives the whole point back and forth.
  test.each([{ from: 8, to: 6, hp: 9 }, { from: 6, to: 8, hp: 11 }])("Constitution $from to $to keeps the minimum of a recorded level", ({ from, to, hp }) => {
    const build = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 2, hitDie: 10 }], {
      levels: [{ level: 1, classId: FIGHTING, spells: [], hp: { method: "roll", value: 1 } }, { level: 2, classId: FIGHTING, spells: [] }],
    });
    expect(pcConstitutionHitPoints(10, build, build, from, to, [])).toBe(hp);
  });

  // CON 9: 8 / 1 / 5 give 7 + 1 + 4 = 12. A fourth 5 is a base of 16, and CON 10 then gives 19: the 1 gave 1 already.
  test("a level taken with an increase follows each die, the new one included, and Undo returns the start", () => {
    const fighter = (dice: number[]) => withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: dice.length, hitDie: 10 }], {
      levels: dice.map((value, index) => ({ level: index + 1, classId: FIGHTING, spells: [], hp: { method: "roll" as const, value } })),
    });
    const [three, four] = [fighter([8, 1, 5]), fighter([8, 1, 5, 5])];
    expect(pcConstitutionHitPoints(16, three, four, 9, 10, [])).toBe(19);
    expect(pcConstitutionHitPoints(12, three, three, 9, 10, [])).toBe(14);
    expect(pcConstitutionHitPoints(19 - 5, four, three, 10, 9, [])).toBe(12);
  });

  test("a level that arrives without hit points, or whose roll is asked again, moves nothing", () => {
    const levels = [8, 5, null].map((value, index) => ({ level: index + 1, classId: FIGHTING, spells: [], ...(value === null ? {} : { hp: { method: "roll" as const, value } }) }));
    const three = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 3, hitDie: 10 }], { levels });
    const two = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 2, hitDie: 10 }], { levels: levels.slice(0, 2) });
    const rolled = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 3, hitDie: 10 }],
      { levels: [...levels.slice(0, 2), { ...levels[2], hp: { method: "roll", value: 6 } }] });
    expect(pcConstitutionHitPoints(20, two, three, 15, 16, [])).toBe(22);
    expect(pcConstitutionHitPoints(20, rolled, three, 15, 16, [])).toBe(22);
  });

  // Dice 8 / 9 / 8 at +2 are 31. The fourth level's 7 is not in that until it is recorded.
  test("a level that owes its roll moves nothing until the roll is recorded; one without the mark moves with the modifier", () => {
    const four = (last: Partial<PcLevelRecord>) => withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 4, hitDie: 10 }], {
      levels: [...[8, 9, 8].map((value, index) => ({ level: index + 1, classId: FIGHTING, spells: [], hp: { method: "roll" as const, value } })),
        { level: 4, classId: FIGHTING, spells: [], ...last }],
    });
    const [owed, unmarked, rolled] = [four({ rollOwed: true }), four({}), four({ hp: { method: "roll", value: 7 } })];
    expect(pcConstitutionHitPoints(31, owed, owed, 15, 16, [])).toBe(34);
    expect(pcConstitutionHitPoints(34, owed, owed, 16, 15, [])).toBe(31);
    expect(pcConstitutionHitPoints(31, unmarked, unmarked, 15, 16, [])).toBe(35);
    // The roll and the increase in one save: 31 + 7 + 2, then 1 on each of the four.
    expect(pcConstitutionHitPoints(40, owed, rolled, 15, 16, [])).toBe(44);
  });

  // Fighter at CON 15 whose three levels rolled 8 / 9 / 8, so 31. A level taken in an encounter owes its roll. "Type a total"
  // on a later level counts it, and the die stored there is what the total leaves over the earlier maximum and its own +2.
  describe("a roll owed below a typed total", () => {
    const dice = [8, 9, 8];
    const owed: Partial<PcLevelRecord> = { rollOwed: true };
    const covered = (by: number, modifier = 2): Partial<PcLevelRecord> => ({ rollOwed: true, covered: { by, modifier } });
    const typed = (value: number): Partial<PcLevelRecord> => ({ hp: { method: "manual", value } });
    const recorded = dice.map((value): Partial<PcLevelRecord> => ({ hp: { method: "roll", value } }));
    const fighter = (records: Partial<PcLevelRecord>[], hp: number, con: number, features: PcFeature[] = []): PcChangeInput => ({
      play: initialPcPlayState(), entity: { ...ENTITY, hp, abilityScores: { ...ENTITY.abilityScores, con } }, build: withClasses([
        { id: FIGHTING, origin: { name: "Fighter" }, level: records.length, hitDie: 10 }, { id: WIZARDRY, origin: { name: "Wizard" }, level: 0, hitDie: 6 },
      ], {
        startingClassId: FIGHTING, features, levels: records.map((entry, index) => ({ level: index + 1, classId: FIGHTING, spells: [], ...entry })),
      }),
    });
    const raise = ({ build }: PcChangeInput, hp: number, from: number, to: number) => pcConstitutionHitPoints(hp, build, build, from, to, []);
    const owedLevels = ({ build }: PcChangePlan) => build.levels?.filter(entry => entry.rollOwed).map(({ level, covered: by }) => [level, by]);
    const undo = (input: PcChangeInput, level: number) => plan(input, { kind: "removeLevels", fromLevel: level }, catalog);
    const move = (input: PcChangeInput, level: number) => plan(input, { kind: "class", level, toClassId: WIZARDRY }, catalog);

    test("a total of 41 at level 5 counts level 4: CON 16 gives all five, and Undo of level 5 leaves 34 with the roll owed again", () => {
      const input = fighter([...recorded, covered(5), typed(8)], 41, 15);
      expect(raise(input, 41, 15, 16)).toBe(46);
      expect(raise(input, 46, 16, 15)).toBe(41);
      const undone = undo(fighter([...recorded, covered(5), typed(8)], 46, 16), 5);
      expect(undone.entity.hp).toBe(34);
      expect(owedLevels(undone)).toEqual([[4, undefined]]);
      expect(undone.touchedLevels).toContain(4);
      // A lower Constitution comes back too: 41 to 36 at CON 13, and 28 without the total.
      expect(undo(fighter([...recorded, covered(5), typed(8)], 36, 13), 5).entity.hp).toBe(28);
    });

    // 28 at CON 14, three owed levels and 38 typed at level 7: a die of 8 and +2.
    test("a score typed without hit points leaves the counted levels nothing to give back: 27 at CON 16, 29 at CON 12", () => {
      const records = [...[8, 7, 7].map(value => typed(value)), covered(7), covered(7), covered(7), typed(8)];
      const rescored = (con: number) => {
        const input = fighter(records, 38, con);
        return undo({ ...input, build: pcWithRebasedCovered(input.build, 14, con, []) }, 7).entity.hp;
      };
      expect([rescored(14), rescored(16), rescored(12)]).toEqual([28, 27, 29]);
    });

    test("the increase taken with level 5 leaves with it, from the levels that stay and once", () => {
      // 31 + 3 at CON 16, + 8 for level 4, and 8 + 3.
      const input = fighter([...recorded, covered(5, 3), typed(8)], 45, 16, [improvement(5, 1)]);
      const undone = undo(input, 5);
      expect([settledMaximum(input, undone), undone.entity.abilityScores.con]).toEqual([31, 15]);
    });

    // A die typed under Roll is stored as `manual` too. It is no total, so level 3 stays out of 26.
    test("a die typed under Roll counts no other level: 26 at CON 15 gives 29", () => {
      expect(raise(fighter([recorded[0], { hp: { method: "roll", value: 6 } }, owed, typed(6)], 26, 15), 26, 15, 16)).toBe(29);
    });

    test("a level moved to another class below a total gives up its own roll and is not counted: 21 gives 23", () => {
      const moved = move(fighter([recorded[0], recorded[1], typed(8), typed(8)], 41, 15), 2);
      expect(moved.entity.hp).toBe(30);
      expect(owedLevels(moved)).toEqual([[2, undefined]]);
      const three = fighter([recorded[0], owed, typed(9)], 21, 15);
      expect(raise(three, 21, 15, 16)).toBe(23);
    });

    test("a counted level that moves stays counted; the total's own level moved gives its roll and the counted gain back", () => {
      const input = fighter([...recorded, covered(5), typed(8)], 46, 16);
      const moved = move(input, 4);
      expect(moved.entity.hp).toBe(46);
      expect(moved.build.levels?.[3]).toEqual({ level: 4, classId: WIZARDRY, spells: [], ...covered(5) });
      const total = move(input, 5);
      expect(total.entity.hp).toBe(34);
      expect(owedLevels(total)).toEqual([[4, undefined], [5, undefined]]);
    });

    test("under a second total each level stays with its own: Undo of the second frees only the level it counted", () => {
      // 41 as above, level 6 owed, and 51 typed at level 7. CON 16 then gives one on each of seven levels.
      const records = [...recorded, covered(5), typed(8), covered(7), typed(8)];
      expect(raise(fighter(records, 51, 15), 51, 15, 16)).toBe(58);
      const first = undo(fighter(records, 58, 16), 7);
      expect(first.entity.hp).toBe(46);
      expect(owedLevels(first)).toEqual([[4, { by: 5, modifier: 2 }], [6, undefined]]);
      expect(undo(fighter(records, 58, 16), 5).entity.hp).toBe(34);
    });

    test("recorded rolls keep their minimum of 1; a counted level follows the modifier below it", () => {
      // CON 8: 7 + 1 + 1 = 9. 20 typed at level 5 is 12 over a die of 12 at -1; CON 6 leaves 7 + 1 + 1 less one, and one off each of the others.
      const input = fighter([{ hp: { method: "max", value: 8 } }, { hp: { method: "roll", value: 1 } }, { hp: { method: "roll", value: 2 } }, covered(5, -1), typed(12)], 20, 8);
      expect(raise(input, 20, 8, 6)).toBe(17);
      expect(undo({ ...input, entity: { ...input.entity, hp: 17, abilityScores: { ...input.entity.abilityScores, con: 6 } } }, 5).entity.hp).toBe(8);
    });
  });

  test("a moved level owes its roll when it gives one up, and a further move keeps the mark; an older open level gets none", () => {
    const built = (last: Partial<PcLevelRecord>) => ({ entity: { ...ENTITY, hp: 40 }, play: initialPcPlayState(), build: withClasses([
      { id: FIGHTING, origin: { name: "Fighter" }, level: 2, hitDie: 10 }, { id: WIZARDRY, origin: { name: "Wizard" }, level: 1, hitDie: 6 },
    ], { startingClassId: FIGHTING, levels: [
      { level: 1, classId: FIGHTING, spells: [], hp: { method: "max", value: 10 } }, { level: 2, classId: FIGHTING, spells: [], ...last },
      { level: 3, classId: WIZARDRY, spells: [], hp: { method: "average", value: 4 } },
    ] }) });
    const move = (input: PcChangeInput, toClassId: PcClassId) => plan(input, { kind: "class", level: 2, toClassId });
    const start = built({ hp: { method: "roll", value: 7 } });
    const moved = move(start, WIZARDRY);
    expect(moved.build.levels?.[1]).toEqual({ level: 2, classId: WIZARDRY, spells: [], rollOwed: true });
    const back = move({ ...start, build: moved.build, entity: { ...start.entity, hp: moved.entity.hp } }, FIGHTING);
    expect(back.build.levels?.[1]).toEqual({ level: 2, classId: FIGHTING, spells: [], rollOwed: true });
    expect(back.entity.hp).toBe(moved.entity.hp);
    expect(move(built({}), WIZARDRY).build.levels?.[1]).toEqual({ level: 2, classId: WIZARDRY, spells: [] });
  });

  test("another class's level going takes the modifier from the levels of both that stay", () => {
    const levels = [FIGHTING, FIGHTING, WIZARDRY, WIZARDRY].map((classId, index) =>
      ({ level: index + 1, classId, spells: [], hp: { method: "average" as const, value: classId === FIGHTING ? 6 : 4 } }));
    const build = withClasses([
      { id: FIGHTING, origin: { name: "Fighter" }, level: 2, hitDie: 10 }, { id: WIZARDRY, origin: { name: "Wizard" }, level: 2, hitDie: 6 },
    ], { levels, features: [improvement(4, 2)] });
    const entity = { ...ENTITY, hp: 32, abilityScores: { ...ENTITY.abilityScores, con: 16 } };
    const input = { build, entity, play: initialPcPlayState() };
    const undo = plan(input, { kind: "removeLevels", fromLevel: 4 }, catalog);
    // Level 4 takes 4 + 3: the base the request sends. The three that stay then each lose 1.
    expect(undo.entity.hp).toBe(25);
    expect(settledMaximum(input, undo)).toBe(22);
  });

  test("replacing a species takes its Constitution from every recorded level", () => {
    const stout = option(950, "species", "Stout", { metadata: { abilityIncreases: [{ ability: "con", amount: 2 }] } });
    const species = { ...pcBuildOrigin(stout), applied: ["fixed.con"] };
    const build = withClasses([{ id: FIGHTING, origin: { name: "Fighter" }, level: 3, hitDie: 10 }], {
      species, levels: [10, 6, 6].map((value, index) => ({ level: index + 1, classId: FIGHTING, spells: [], hp: { method: "average" as const, value } })),
    });
    const entity = { ...ENTITY, hp: 31, abilityScores: { ...ENTITY.abilityScores, con: 16 } };
    const input = { build, entity, play: initialPcPlayState() };
    const result = plan(input, { kind: "species", to: { name: "Elf" } }, new Map([[stout.id, stout]]));
    expect(result.entity).toMatchObject({ hp: 31, abilityScores: { con: 14 } });
    expect(settledMaximum(input, result)).toBe(28);
  });
});

// ─── A feat taken for an Ability Score Improvement, on a level that moves ──────

describe("a feat taken for an improvement follows its class level when a level moves", () => {
  const WIZARD = "wizard" as PcClassId;
  const BARD = "bard" as PcClassId;
  const improvement = feature(300, "Ability Score Improvement", 4);
  const boon = feature(301, "Epic Boon", 19);
  const wizard = option(302, "class", "Wizard", { references: [gains(4, improvement), gains(6, improvement), gains(19, boon)] });
  const bard = option(303, "class", "Bard", { references: [gains(4, improvement)] });
  const hardy = option(304, "feat", "Hardy", { metadata: { abilityIncreases: [{ ability: "con", amount: 2 }] } });
  const catalog = new Map([improvement, boon, wizard, bard, hardy].map(row => [row.id, row]));
  const id = (level: number) => asiFeatId(level) as PcFeatureId;
  const taken = (level: number): PcFeature => ({
    id: id(level), name: hardy.name, category: "feat", choices: [], paragraphs: [`Taken at ${level}.`], acquiredAtLevel: level,
    source: { name: hardy.name, catalogId: hardy.id, applied: ["fixed.con"] },
  });
  /** Levels in order, `w` a Wizard level and `b` a Bard level, each with a die of 4, and a feat at each of `feats`. */
  function mage(order: string, feats: number[], extra: Partial<PcBuild> = {}): State {
    const levels = [...order].map((letter, index) => ({
      level: index + 1, classId: letter === "w" ? WIZARD : BARD, spells: [], hp: { method: "roll" as const, value: 4 },
    }));
    const entry = (classId: PcClassId, detail: PcCatalogOptionDetail) =>
      ({ id: classId, origin: pcBuildOrigin(detail), level: levels.filter(row => row.classId === classId).length, hitDie: 6 as const });
    return {
      build: withClasses([entry(WIZARD, wizard), entry(BARD, bard)], { levels, features: feats.map(taken), ...extra }),
      entity: { ...ENTITY, hp: 40, abilityScores: { ...ENTITY.abilityScores, con: 16 } }, play: initialPcPlayState(),
    };
  }
  /** Where each feat stands, with the level it was taken at. */
  const held = ({ build }: { build: PcBuild }) => build.features.map(row => [row.id, row.acquiredAtLevel, row.paragraphs[0]]);
  const at = (now: number, was: number) => [asiFeatId(now), now, `Taken at ${was}.`];
  /** The stored build as the save compares it: each feat under the id it moved to, so none is new. */
  const compared = (state: State, result: { build: PcBuild }) => pcWithMovedOutsidePicks(state.build, result.build).features.map(row => [row.id, row.paragraphs[0]]);

  test("the feat of the class level that is gone goes with its Constitution, and its hit points come off once", () => {
    const state = mage("wwwbw", [5]);
    const result = plan(state, { kind: "class", level: 5, toClassId: BARD }, catalog);
    expect(held(result)).toEqual([]);
    expect(labels(result.removes, "feature")).toEqual(["Hardy"]);
    expect(labels(result.removes, "abilityIncrease")).toEqual(["Hardy: CON +2"]);
    expect(result.entity.abilityScores.con).toBe(14);
    // The plan takes the moved level's die at the Constitution held; the save moves the levels that stay once.
    expect(result.entity.hp).toBe(33);
    expect(settledMaximum(state, result)).toBe(29);
  });

  test("it goes also from a later level, when no record holds its class level any more", () => {
    const result = plan(mage("wwwbbw", [6]), { kind: "class", level: 3, toClassId: BARD }, catalog);
    expect(held(result)).toEqual([]);
    expect(labels(result.removes, "feature")).toEqual(["Hardy"]);
    expect(result.touchedLevels).toContain(6);
  });

  test("feats that shift either way keep their increases", () => {
    // Wizard 4, Bard 4 and Wizard 6 at 7, 8 and 10; level 2 to Bard puts them on 9, 5 and 11.
    const state = mage("wwbbbwwbwww", [7, 8, 10]);
    const result = plan(state, { kind: "class", level: 2, toClassId: BARD }, catalog);
    expect(held(result)).toEqual([at(9, 7), at(5, 8), at(11, 10)]);
    expect(labels(result.removes, "feature")).toEqual([]);
    expect(result.entity.abilityScores.con).toBe(16);
    expect(result.keeps.map(row => [row.id, row.label])).toEqual([9, 5, 11].map(level => [asiFeatId(level), `Hardy · Level ${level}`]));
    expect(compared(state, result)).toEqual(result.build.features.map(row => [row.id, row.paragraphs[0]]));
  });

  test("a feat that arrives on a level another leaves does not overwrite it, and each keeps what is held for it", () => {
    // Wizard 4 on level 7 goes to level 9, and Bard 4 from level 8 to level 7.
    const child = (name: string, level: number): PcFeature => ({ id: name as PcFeatureId, name, category: "feat", choices: [], paragraphs: [name], acquiredAtLevel: level,
      source: { name }, from: { ref: `feature:${id(level)}`, choice: "pick" } });
    const award: PcFeature = { id: "award" as PcFeatureId, name: "Award", category: "feat", choices: [], paragraphs: ["Award"], source: { name: "Award", applied: [`award.feature:${id(7)}`] } };
    const state = mage("bbbwwwwbw", [7, 8], {
      featurePlacements: [{ key: id(7), hidden: true }], attacks: [{ id: "ray" as PcAttackId, name: "Ray", timing: "action", roll: { kind: "manual", text: "+5" }, damage: [], featureId: id(8) }],
      customNotes: [{ decision: `level:7:line:${hardy.id}:abilityIncrease:choice.up`, kind: "ruleAside", label: "Up" }],
    });
    state.build = { ...state.build, features: [...state.build.features, child("of-seven", 7), child("of-eight", 8), award] };
    const result = plan(state, { kind: "class", level: 7, toClassId: BARD }, catalog);
    const features = result.build.features;
    expect(held({ build: { ...result.build, features: features.slice(0, 2) } })).toEqual([at(9, 7), at(7, 8)]);
    expect(features.slice(2).map(row => [row.from?.ref ?? row.source.applied, row.acquiredAtLevel]))
      .toEqual([[`feature:${id(9)}`, 9], [`feature:${id(7)}`, 7], [[`award.feature:${id(9)}`], undefined]]);
    expect(result.build.featurePlacements).toEqual([{ key: id(9), hidden: true }]);
    expect(result.build.attacks[0].featureId).toBe(id(7));
    expect(result.build.customNotes?.map(note => note.decision)).toEqual([`level:9:line:${hardy.id}:abilityIncrease:choice.up`]);
    expect(pcWithMovedOutsidePicks(state.build, result.build).features.map(row => [row.id, row.from, row.source]))
      .toEqual(features.map(row => [row.id, row.from, row.source]));
  });

  test("the feat left over stays on the moved record when its class level gives an improvement nobody holds", () => {
    const kept = plan(mage("wwwbbbw", [7]), { kind: "class", level: 7, toClassId: BARD }, catalog);
    expect(held(kept)).toEqual([at(7, 7)]);
    expect(labels(kept.removes, "feature")).toEqual([]);
    // Wizard 4 on level 7 is gone, and level 4 is Bard 4 now.
    const state = mage("bbbwwww", [7]);
    const onto = plan(state, { kind: "class", level: 4, toClassId: BARD }, catalog);
    expect(held(onto)).toEqual([at(4, 7)]);
    expect(onto.entity.abilityScores.con).toBe(16);
    expect(compared(state, onto)).toEqual([[asiFeatId(4), "Taken at 7."]]);
  });

  test.each([
    ["on a later level", "bbbwwww", 7, 4],
    ["on an earlier level", "wwwwbbb", 4, 7],
    ["on the moved level", "wwwbbbw", 7, 7],
    ["on a level between, while the other class's improvement comes later", "wwbwwbb", 5, 2],
  ])("changing a class and back returns a feat that stood %s to its level", (_name, order, feat, moved) => {
    const state = mage(order, [feat]);
    const to = order[moved - 1] === "w" ? BARD : WIZARD;
    const there = plan(state, { kind: "class", level: moved, toClassId: to }, catalog);
    const first: State = { ...state, build: there.build, entity: { ...state.entity, ...there.entity } };
    const back = plan(first, { kind: "class", level: moved, toClassId: to === BARD ? WIZARD : BARD }, catalog);
    expect(held(back)).toEqual([at(feat, feat)]);
    expect(labels(back.removes, "feature")).toEqual([]);
    expect(back.entity.abilityScores.con).toBe(16);
    expect(compared(first, back)).toEqual([[asiFeatId(feat), `Taken at ${feat}.`]]);
  });

  /** The marks a feat holds beside its own increase's. */
  const homes = ({ build }: { build: PcBuild }) => build.features.map(row => row.source.applied?.filter(mark => mark !== "fixed.con"));
  /** The build a change leaves, as the next one starts from it: the stored marks are the save's own (`pcWithMovedOutsidePicks`). */
  const change = (state: State, level: number, toClassId: PcClassId): State => {
    const result = plan(state, { kind: "class", level, toClassId }, catalog);
    const kept = pcWithMovedOutsidePicks(state.build, { ...result.build,
      features: result.build.features.map(row => ({ ...row, source: { ...row.source, applied: ["fixed.con"] } })) });
    const marks = new Map(kept.features.map(row => [row.id, row.source]));
    expect(homes(result)).toEqual(result.build.features.map(row => marks.get(row.id)?.applied?.filter(mark => mark !== "fixed.con")));
    return { ...state, build: { ...result.build, features: result.build.features.map(row => ({ ...row, source: marks.get(row.id)! })) },
      entity: { ...state.entity, ...result.entity } };
  };

  test.each([
    ["Bard 4, while Wizard 4 on the moved record is open", "wwwbwbbb", [8], 4, [4]],
    ["Bard 4, while the open Wizard 4 comes before the moved record", "wwwbbwbb", [8], 5, [5]],
    ["Bard 4 beside a feat at Wizard 4", "wwwwwbbbb", [4, 9], 6, [4, 6]],
  ])("a change there and back returns a feat to %s", (_name, order, feats, moved, away) => {
    const state = mage(order, feats);
    const there = change(state, moved, WIZARD);
    expect(held(there).map(([, level]) => level)).toEqual(away);
    expect(homes(there).at(-1)).toEqual([`improvement.4.${BARD}`]);
    const back = change(there, moved, BARD);
    expect(held(back)).toEqual(feats.map(level => at(level, level)));
    expect(homes(back)).toEqual(feats.map(() => []));
  });

  // Split by the first level's class: all orders in one case come close to the time limit on CI.
  test.each([["Bard", 0], ["Wizard", 1]])("every change there and back that loses no feat ends where it began, from a first level of %s", (_name, first) => {
    const wrong: string[] = [];
    let compared = 0;
    for (let mask = first; mask < 2 ** 7; mask += 2) {
      const order = [...Array(7).keys()].map(bit => mask >> bit & 1 ? "w" : "b").join("");
      const feats = [...order].flatMap((letter, index) => {
        const rank = [...order.slice(0, index + 1)].filter(row => row === letter).length;
        return rank === 4 || (letter === "w" && rank === 6) ? [index + 1] : [];
      });
      if (!order.includes("w") || !order.includes("b")) continue;
      for (const taken of [feats.slice(0, 1), feats.slice(1)]) for (let moved = 2; moved <= 7; moved += 1) {
        const [from, to] = order[moved - 1] === "w" ? [WIZARD, BARD] : [BARD, WIZARD];
        const state = mage(order, taken);
        if (state.build.classes.some(entry => entry.id === from && entry.level < 2)) continue;
        const there = change(state, moved, to);
        if (there.build.features.length < taken.length) continue;
        compared += 1;
        const back = change(there, moved, from);
        if (String(held(back).map(([, level]) => level)) !== String(taken) || homes(back).flat().length > 0) wrong.push(`${order} ${taken} at ${moved}`);
      }
    }
    expect(compared).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  });

  test("the level another feat was taken at since is not open to return to", () => {
    const there = change(mage("wwwbwbbb", [8]), 4, WIZARD);
    // Another Bard level gives Bard 4 again, and its improvement takes a feat of its own.
    const since = mage("wwwwwbbbb", [9]).build;
    const state = { ...there, build: { ...since, features: [...there.build.features, ...since.features] } };
    const back = plan(state, { kind: "class", level: 4, toClassId: BARD }, catalog);
    expect(held(back)).toEqual([at(5, 8), at(8, 9)]);
    expect(homes(back)).toEqual([[`improvement.4.${BARD}`], []]);
  });

  test("where another feat takes its level, the one that goes does not come back under that id", () => {
    // Wizard 4 on level 7 is gone; Bard 4 moves from level 8 to it.
    const state = mage("bbbwwwwb", [7, 8]);
    const result = plan(state, { kind: "class", level: 7, toClassId: BARD }, catalog);
    expect(held(result)).toEqual([at(7, 8)]);
    expect(labels(result.removes, "feature")).toEqual(["Hardy"]);
    expect(compared(state, result)).toEqual([[`gone-${asiFeatId(7)}`, "Taken at 7."], [asiFeatId(7), "Taken at 8."]]);
  });

  test("a feat that cannot be judged gives way to the one that arrives and is kept", () => {
    const state = mage("bbbwwwwb", [7, 8]);
    const result = plan(state, { kind: "class", level: 7, toClassId: BARD }, new Map([bard, hardy].map(row => [row.id, row])));
    expect(held(result)).toEqual([at(8, 7), at(7, 8)]);
    expect(result.keeps.filter(row => row.what === "feature").map(row => [row.id, row.kept])).toEqual([[asiFeatId(8), "unattributed"], [asiFeatId(7), undefined]]);
    expect(compared(state, result)).toEqual([[asiFeatId(8), "Taken at 7."], [asiFeatId(7), "Taken at 8."]]);
  });

  test("a feat the player gave a class goes by its level too", () => {
    const state = mage("wwwwwb", [4]);
    state.build = { ...state.build, features: [{ ...taken(4), classId: BARD, level: 4 }] };
    expect(held(plan(state, { kind: "class", level: 6, toClassId: WIZARD }, catalog))).toEqual([at(4, 4)]);
  });

  test.each([
    ["the class's details cannot be read", new Map([bard, hardy].map(row => [row.id, row]))],
    ["the records name no improvement", new Map([option(302, "class", "Wizard"), bard, hardy].map(row => [row.id, row]))],
  ])("the feat left over is kept and listed when %s", (_name, partial) => {
    const result = plan(mage("wwwwb", [4]), { kind: "class", level: 2, toClassId: BARD }, partial);
    expect(held(result)).toEqual([at(4, 4)]);
    expect(labels(result.keeps, "feature")).toEqual(["Hardy"]);
  });
});

test("P8B-R2: Undo of level 11 after adopting a Mystic Arcanum leaves a hand-added copy of the same spell alone", () => {
  const WL = "warlock" as PcClassId;
  const warlock = option(950, "class", "Warlock", {
    metadata: {
      hitDie: { count: 1, faces: 8 },
      spellcasting: { ability: "cha", progression: "pact", preparation: "known" },
      spellGroups: [{ id: "mystic-arcanum", label: "Mystic Arcanum" }],
    },
    choices: [{
      kind: "spell", key: "mystic-arcanum-6", label: "Mystic Arcanum · Level 6 spell", count: 1, level: 11, mode: "innate",
      spellGrant: {
        groupId: "mystic-arcanum", levelBasis: "classLevel", withSlot: false,
        terms: { kind: "limited", per: "group", bucketId: "mystic-arcanum-6", recovery: "long", capacity: { kind: "fixed", uses: 1 } },
      },
      filter: { levels: [6] },
    }],
  });
  const adopted = {
    id: "adopted-gate" as PcSpellId, name: "Arcane Gate", spellId: 601, level: 6, availability: "alwaysPrepared" as const, withSlot: false,
    binding: { kind: "limited" as const, per: "group" as const, bucketId: "mystic-arcanum-6", recovery: "long" as const, capacity: { kind: "fixed" as const, uses: 1 }, poolId: "pool-ma-6" as PcPoolId, withSlot: false },
  };
  const manual = { id: "manual-gate" as PcSpellId, name: "Arcane Gate", spellId: 601, level: 6, availability: "learned" as const };
  const origin = {
    ...pcBuildOrigin(warlock),
    choices: [{ key: "mystic-arcanum-6", selections: [{ key: "pick-1", label: "Arcane Gate", spellId: 601 }] }],
    // Only a choice mark (no fixed or level mark) on the class origin, as after Update adopted the pre-import level-11 arcanum.
    applied: [pcSpellMark(adopted.id, "pact", 11, "classLevel", "mystic-arcanum-6")],
  };
  const levels: PcLevelRecord[] = Array.from({ length: 12 }, (_, index) => ({
    level: index + 1, classId: WL, hp: { method: "average", value: 5 }, spells: index + 1 === 11 ? [601] : [],
  }));
  const build = withClasses([{ id: WL, origin, level: 12, hitDie: 8 }], {
    levels,
    spellSources: [{ id: "pact" as PcSpellSourceId, classId: WL, origin: pcCatalogOrigin(warlock), spells: [adopted, manual] }],
  });
  const undo = plan({ build, entity: ENTITY, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel: 11 }, new Map([[warlock.id, warlock]]));
  expect(undo.build.spellSources[0].spells).toEqual([manual]);
  expect(undo.removes.filter(row => row.what === "spell")).toMatchObject([{ id: adopted.id }]);
});

test("P8B-R5: Undo of an older Bard's level 11 still drops its level spell when level 10 holds unrelated class choice marks", () => {
  const BD = "bard" as PcClassId;
  const bard = option(951, "class", "Bard", {
    source: "PHB",
    metadata: {
      hitDie: { count: 1, faces: 8 },
      spellcasting: { ability: "cha", progression: "full", preparation: "known" },
    },
    choices: [
      { kind: "spell", key: "magical-secrets-10-1", label: "Magical Secrets 1", count: 1, level: 10, mode: "known", filter: { levels: [1, 2, 3, 4, 5] } },
      { kind: "spell", key: "magical-secrets-10-2", label: "Magical Secrets 2", count: 1, level: 10, mode: "known", filter: { levels: [1, 2, 3, 4, 5] } },
    ],
  });
  const fireball = { id: "bard-fireball" as PcSpellId, name: "Fireball", spellId: 301, level: 3, availability: "learned" as const };
  const bless = { id: "bard-bless" as PcSpellId, name: "Bless", spellId: 101, level: 1, availability: "learned" as const };
  const trueSeeing = { id: "bard-true-seeing" as PcSpellId, name: "True Seeing", spellId: 601, level: 6, availability: "learned" as const };
  const origin = {
    ...pcBuildOrigin(bard),
    choices: [
      { key: "magical-secrets-10-1", selections: [{ key: "pick-1", label: "Fireball", spellId: 301 }] },
      { key: "magical-secrets-10-2", selections: [{ key: "pick-2", label: "Bless", spellId: 101 }] },
    ],
    // Only the two level-10 class choice marks; no fixed or level mark on the class origin.
    applied: [
      pcSpellMark(fireball.id, "bard", 10, "classLevel", "magical-secrets-10-1"),
      pcSpellMark(bless.id, "bard", 10, "classLevel", "magical-secrets-10-2"),
    ],
  };
  const levels: PcLevelRecord[] = Array.from({ length: 11 }, (_, index) => ({
    level: index + 1, classId: BD, hp: { method: "average", value: 5 }, spells: index + 1 === 11 ? [601] : [],
  }));
  const build = withClasses([{ id: BD, origin, level: 11, hitDie: 8 }], {
    levels,
    spellSources: [{ id: "bard-src" as PcSpellSourceId, classId: BD, origin: pcCatalogOrigin(bard), spells: [fireball, bless, trueSeeing] }],
  });
  const undo = plan({ build, entity: ENTITY, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel: 11 }, new Map([[bard.id, bard]]));
  expect(undo.build.spellSources[0].spells).toEqual([fireball, bless]);
});

test("SL-W3: Undo keeps a table counter that ran out at a higher level and still drops one not yet earned", () => {
  const lunar = option(961, "subclassFeature", "Lunar Embodiment", { level: 1, source: "DSotDQ" });
  const endedId = "pool-lunar-embodiment" as PcManualPoolId;
  const charEndedId = "pool-char-ended" as PcManualPoolId;
  const delayedId = "pool-delayed" as PcManualPoolId;
  const featureId = "feat-lunar" as PcFeatureId;
  const pools: PcPoolDefinition[] = [
    {
      id: endedId, label: "Lunar Embodiment", resourceKey: "lunar-embodiment", capacity: 0,
      source: pcCatalogOrigin(lunar), recovery: [{ on: "long", kind: "all" }],
      scaling: { kind: "table", by: "classLevel", classId: RG, table: [1, 1, 1, 1, 1, 0] },
    },
    {
      id: charEndedId, label: "Early Boon", resourceKey: "early-boon", capacity: 0,
      source: pcCatalogOrigin(lunar), recovery: [{ on: "long", kind: "all" }],
      scaling: { kind: "table", by: "characterLevel", table: [1, 1, 1, 1, 1, 0] },
    },
    {
      id: delayedId, label: "Delayed Surge", resourceKey: "delayed-surge", capacity: 0,
      source: pcCatalogOrigin(runeguard), recovery: [{ on: "long", kind: "all" }],
      scaling: { kind: "table", by: "classLevel", classId: RG, table: [0, 0, 1] },
    },
  ];
  const build = withClasses([{ id: RG, origin: pcBuildOrigin(runeguard), level: 7, hitDie: 12 }], {
    pools,
    features: [{ id: featureId, name: "Lunar Embodiment", category: "subclass", classId: RG, source: pcCatalogOrigin(lunar), choices: [], paragraphs: [], poolIds: [endedId] }],
  });
  const catalog = new Map([...CATALOG, [lunar.id, lunar]]);
  const undo7 = plan({ build, entity: ENTITY, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel: 7 }, catalog);
  expect(undo7.build.pools.map(pool => pool.id)).toEqual([endedId, charEndedId, delayedId]);
  expect(undo7.build.features.find(entry => entry.id === featureId)?.poolIds).toEqual([endedId]);
  expect(undo7.removes.filter(row => row.what === "pool")).toEqual([]);

  const undo6 = plan({ build: undo7.build, entity: ENTITY, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel: 6 }, catalog);
  expect(undo6.build.pools.map(pool => pool.id)).toEqual([endedId, charEndedId, delayedId]);
  expect(calculatePcSheet(ENTITY, undo6.build, initialPcPlayState()).pools.find(pool => pool.id === endedId)).toMatchObject({ capacity: 1, current: 1 });

  const undo3 = plan({ build: undo6.build, entity: ENTITY, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel: 3 }, catalog);
  expect(undo3.build.pools.map(pool => pool.id)).toEqual([endedId, charEndedId]);
  expect(undo3.removes.filter(row => row.what === "pool")).toMatchObject([{ id: delayedId }]);
});
