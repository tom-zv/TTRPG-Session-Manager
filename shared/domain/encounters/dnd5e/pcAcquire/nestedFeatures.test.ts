import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { outsideFeatureId, pcFeatureAwardLevel, pcWithMovedOutsidePicks, pcWithoutLostFeaturePicks, resolveChangePlan } from "../pcChangePlan.js";
import { initialPcPlayState } from "../pcSheet.js";
import { classRecords } from "../testSupport.js";
import { applyAcquireLines } from "./apply.js";
import { classOf, entity, gains, ID, option, withClass } from "./fixtures.testSupport.js";
import { pcIsChosenTrait } from "./originPackage.js";
import { pcBuildOrigin } from "./origins.js";
import { resolveAcquirePlan } from "./plan.js";
import { withoutFeature } from "./refresh.js";
import { pcDisplacedFeatures, pcWithoutDisplacedBranches } from "./replacements.js";

// ─── A class whose features hold a pick of another class feature ──────────────

const asks = (key: string, ...options: PcCatalogOptionDetail[]) => ({ key, label: "Choose a feature", kind: "catalog" as const, count: 1, options });
const pick = (key: string, target: PcCatalogOptionDetail): PcFeatureChoice => ({ key, selections: [{ key: "pick-1", label: target.name, catalogId: target.id }] });

const bulwark = option(24, "classFeature", "Bulwark", { level: 1, metadata: { proficiencies: [{ kind: "armor", value: "shield", label: "Shields" }] } });
const protector = option(22, "classFeature", "Protector", {
  level: 1, metadata: { proficiencies: [{ kind: "weapon", value: "martial", label: "Martial" }, { kind: "armor", value: "heavy", label: "Heavy" }] },
  choices: [asks("stance", bulwark)],
});
const sage = option(23, "classFeature", "Sage", { level: 1 });
const order = option(21, "classFeature", "Divine Order", { level: 1, choices: [asks("role", protector, sage)] });
const slayer = option(32, "subclassFeature", "Colossus Slayer", { level: 3 });
const breaker = option(33, "subclassFeature", "Horde Breaker", { level: 3 });
const prey = option(31, "subclassFeature", "Hunter's Prey", { level: 3, choices: [asks("prey", slayer, breaker)] });
const again = option(34, "subclassFeature", "Second Prey", { level: 3, choices: [asks("prey", slayer, breaker)] });
const hunter = option(30, "subclass", "Hunter", { references: [gains(3, prey), gains(3, again)] });
const warden = option(10, "class", "Warden", { metadata: { subclassEntryLevel: 3 }, references: [gains(1, order)] });
const other = option(40, "class", "Fighter", { metadata: { startingProficiencies: [{ kind: "armor", value: "heavy", label: "Heavy" }] } });
const catalog = new Map([bulwark, protector, sage, order, slayer, breaker, prey, again, hunter, warden, other].map(entry => [entry.id, entry]));

const named = (build: PcBuild, name: string) => build.features.filter(feature => feature.name === name);
const names = (build: PcBuild) => build.features.map(feature => feature.name);

let ids = 0;
/** Takes everything an option gives, with its answers, as a confirmed stop does. */
function take(build: PcBuild, detail: PcCatalogOptionDetail, selections?: PcFeatureChoice[], featureId?: PcFeature["id"]): PcBuild {
  const context = { build, entity, characterLevel: 3, classId: ID, ...(featureId ? { featureId } : {}), ...(selections ? { selections } : {}) };
  const { lines } = resolveAcquirePlan(detail, context);
  return applyAcquireLines(detail, context, lines.filter(line => line.apply), { options: catalog, spells: new Map(), newId: prefix => `${prefix}-${ids += 1}` }).build;
}
/** The child's own request, as the preview sends it after its parent's. */
const benefits = (build: PcBuild, detail: PcCatalogOptionDetail, selections?: PcFeatureChoice[]) => {
  const { id } = named(build, detail.name)[0];
  const answered = selections ? { ...build, features: build.features.map(feature => feature.id === id ? { ...feature, choices: selections } : feature) } : build;
  return take(answered, detail, selections, id);
};

const start = () => withClass(classOf({ origin: pcBuildOrigin(warden), subclass: pcBuildOrigin(hunter) }));
/** Warden 3: Protector with its Bulwark, and Colossus Slayer. */
const full = () => {
  const ordered = benefits(benefits(take(start(), order, [pick("role", protector)]), protector, [pick("stance", bulwark)]), bulwark);
  return take(ordered, prey, [pick("prey", slayer)]);
};
const change = (build: PcBuild, what: PcChange) =>
  resolveChangePlan({ build, entity: { ...entity }, play: initialPcPlayState() }, what, catalog);

describe("taking a class feature inside another", () => {
  test("the pick is one feature with its own text, training and question, on the parent's class", () => {
    const taken = take(start(), order, [pick("role", protector)]);
    const [parent, child] = taken.features;
    expect(child).toMatchObject({
      name: "Protector", category: "class", level: 1, paragraphs: ["Protector rules."], choices: [], from: { ref: `feature:${parent.id}`, choice: "role" },
    });
    expect(parent.choices).toEqual([pick("role", protector)]);
    expect(resolveAcquirePlan(order, { build: taken, entity, characterLevel: 3, featureId: parent.id }).lines.filter(line => !line.alreadyPresent)).toEqual([]);

    const trained = benefits(taken, protector);
    expect(trained.training).toMatchObject({ weapons: ["Martial"], armor: ["Heavy"] });
    expect(resolveAcquirePlan(protector, { build: trained, entity, characterLevel: 3, featureId: child.id }).lines.filter(line => !line.alreadyPresent))
      .toMatchObject([{ label: "Choose a feature", unticked: "choice" }]);
  });

  test("the child takes the class instance its parent has", () => {
    const owned = take(take(start(), hunter), prey, [pick("prey", slayer)]);
    expect(named(owned, "Hunter's Prey")[0].classId).toBe(ID);
    expect(named(owned, "Colossus Slayer")).toMatchObject([{ classId: ID, category: "subclass", level: 3 }]);
  });

  test("the same target picked in two places is two children", () => {
    const twice = take(take(start(), prey, [pick("prey", slayer)]), again, [pick("prey", slayer)]);
    expect(named(twice, "Colossus Slayer").map(feature => feature.from?.ref)).toEqual(
      ["Hunter's Prey", "Second Prey"].map(name => `feature:${named(twice, name)[0].id}`));
  });

  test("a hidden, unlisted or self target, or one of another kind, makes no feature and names nothing", () => {
    const secret = { ...sage, hidden: true as const };
    const style = option(50, "optionalFeature", "Archery");
    const loop: PcCatalogOptionDetail = { ...order, choices: [asks("role", { ...order }), asks("secret", secret), asks("style", style), asks("stale", protector)] };
    const { lines } = resolveAcquirePlan(loop, { build: start(), entity, characterLevel: 3, classId: ID,
      selections: [pick("role", order), pick("secret", sage), pick("style", style), pick("stale", breaker)] });
    expect(lines.filter(line => line.apply).map(line => line.label)).toEqual(["Divine Order"]);
  });

  test("a parent left out of a save takes its picks with it", () => {
    const context = { build: start(), entity, characterLevel: 3, classId: ID, selections: [pick("role", protector)] };
    const { lines } = resolveAcquirePlan(order, context);
    const { build } = applyAcquireLines(order, context, lines.filter(line => line.label === "Protector"), { options: catalog, spells: new Map(), newId: () => "x" });
    expect(build.features).toEqual([]);
  });
});

describe("losing it", () => {
  test("a removed parent takes the child and the child's own child; edited text stays as the player's, with what it holds", () => {
    const build = full();
    const parent = named(build, "Divine Order")[0];
    expect(names(withoutFeature(build, parent.id))).toEqual(["Hunter's Prey", "Colossus Slayer"]);

    const edited: PcBuild = { ...build, features: build.features.map(feature => feature.name === "Protector" ? { ...feature, sourceParagraphs: feature.paragraphs, paragraphs: ["Mine."] } : feature) };
    const left = withoutFeature(edited, parent.id);
    expect(names(left)).toEqual(["Protector", "Bulwark", "Hunter's Prey", "Colossus Slayer"]);
    expect(named(left, "Protector")[0]).not.toHaveProperty("from");
    expect(named(left, "Bulwark")[0].from?.ref).toBe(`feature:${named(left, "Protector")[0].id}`);
  });

  test("links that form a cycle still end", () => {
    const build = full();
    const [parent, child] = [named(build, "Divine Order")[0], named(build, "Protector")[0]];
    const looped = { ...build, features: build.features.map(feature => feature === parent ? { ...feature, from: { ref: `feature:${child.id}` as const, choice: "stance" } } : feature) };
    expect(names(withoutFeature(looped, parent.id))).toEqual(["Hunter's Prey", "Colossus Slayer"]);
    expect(pcIsChosenTrait(looped, looped.features[0])).toBe(false);
  });

  test("a save that changes the answer drops the old child only; one that never had it, or keeps the answer, changes nothing", () => {
    const build = full();
    const answered = (target?: PcCatalogOptionDetail): PcBuild => ({
      ...build, features: build.features.map(feature => feature.name === "Divine Order" ? { ...feature, choices: target ? [pick("role", target)] : [] } : feature),
      featurePlacements: ["Divine Order", "Protector", "Bulwark"].map(name => ({ key: named(build, name)[0].id, hidden: true })),
    });
    const next = pcWithoutLostFeaturePicks(build, answered(sage));
    expect(names(next)).toEqual(["Divine Order", "Hunter's Prey", "Colossus Slayer"]);
    expect(next.featurePlacements).toEqual([{ key: next.features[0].id, hidden: true }]);
    expect(names(pcWithoutLostFeaturePicks(build, answered()))).toEqual(["Divine Order", "Hunter's Prey", "Colossus Slayer"]);
    expect(pcWithoutLostFeaturePicks(build, build)).toBe(build);
    // An older character that stored only the label.
    const label: PcBuild = { ...build, features: build.features.filter(feature => !feature.from) };
    expect(pcWithoutLostFeaturePicks(label, label)).toBe(label);
  });

  test("an answer given anew in an acquisition replaces the child", () => {
    const build = full();
    const parent = named(build, "Divine Order")[0];
    const answers = [pick("role", sage)];
    const merged = { ...build, features: build.features.map(feature => feature === parent ? { ...feature, choices: answers } : feature) };
    const { build: next } = pcWithoutDisplacedBranches({ build: merged, entity }, `feature:${parent.id}`, order, new Map(), { answers, options: catalog });
    expect(names(next)).toEqual(["Divine Order", "Hunter's Prey", "Colossus Slayer"]);
    expect(next.features[0].choices).toEqual(answers);
  });
});

describe("in a change plan", () => {
  const owned = () => {
    const build = full();
    return { ...build, features: build.features.map(feature => ({ ...feature, classId: ID, acquiredAtLevel: feature.level })) };
  };

  test("Undo of the level takes that level's child and no other", () => {
    expect(names(change(owned(), { kind: "removeLevels", fromLevel: 3 }).build)).toEqual(["Divine Order", "Protector", "Bulwark"]);
  });

  test("a child answered later than its parent stays while the parent is earned", () => {
    const build = owned();
    const late = { ...build, features: build.features.map(feature => feature.name === "Protector" ? { ...feature, acquiredAtLevel: 3 } : feature) };
    expect(names(change(late, { kind: "removeLevels", fromLevel: 3 }).build)).toEqual(["Divine Order", "Protector", "Bulwark"]);
    expect(pcFeatureAwardLevel(late, named(late, "Protector")[0], catalog)).toBe(1);
  });

  test("a replaced subclass takes its features' children", () => {
    const { build } = change(owned(), { kind: "subclass", classId: ID });
    expect(names(build)).toEqual(["Divine Order", "Protector", "Bulwark"]);
  });

  test("a level moved to another class takes what the first class no longer reaches, and training another owner gives stays", () => {
    const FIGHTER = "fighter" as PcClassId;
    const base = owned();
    const second = { id: FIGHTER, origin: pcBuildOrigin(other), level: 1, hitDie: 10 as const };
    const both: PcBuild = { ...base, classes: [second, ...base.classes], startingClassId: FIGHTER, levels: classRecords(second, base.classes[0]) };
    expect(names(change(both, { kind: "class", level: 4, toClassId: FIGHTER }).build)).toEqual(["Divine Order", "Protector", "Bulwark"]);

    const { build } = change(both, { kind: "removeLevels", fromLevel: 2 });
    expect(build.features).toEqual([]);
    expect(build.training).toMatchObject({ weapons: [], armor: ["Heavy"] });
  });
});

test("only a pick of the species' own chain counts as the species' trait", () => {
  const build = full();
  const lineage: PcFeature = { ...build.features[0], id: "lineage" as PcFeature["id"], from: { ref: "species", choice: "lineage" } };
  const nested: PcFeature = { ...lineage, id: "nested" as PcFeature["id"], from: { ref: "feature:lineage" as `feature:${PcFeature["id"]}`, choice: "lineage" } };
  const held = { features: [...build.features, lineage, nested] };
  expect(held.features.filter(feature => pcIsChosenTrait(held, feature)).map(feature => feature.id)).toEqual(["lineage", "nested"]);
});

test("a save's level moves are read from its stored notes: each outside pick takes its children along, also into an id another leaves", () => {
  const rogue = "rogue" as PcClassId;
  const [at2, at3] = [2, 3].map(level => `level:${level}:line:40:feature:choice.style`);
  const [first, second] = [outsideFeatureId(at2), outsideFeatureId(at3)];
  const own = "own" as PcFeature["id"];
  const outside = (id: PcFeature["id"]): PcFeature => ({ id, name: order.name, category: "class", source: { name: order.name, catalogId: order.id }, choices: [], paragraphs: [] });
  const child = (id: string, parent: PcFeature["id"]): PcFeature => ({ ...outside(id as PcFeature["id"]), source: { name: sage.name, catalogId: sage.id }, from: { ref: `feature:${parent}` as const, choice: "role" } });
  const note = (decision: string) => ({ decision, kind: "outsideList" as const, label: "Style" });
  const build = (classes: PcClassId[], features: PcFeature[], ...decisions: string[]): PcBuild =>
    ({ ...start(), features, levels: classes.map((classId, i) => ({ level: i + 1, classId, spells: [] })), customNotes: decisions.map(note) });
  const links = (of: PcBuild) => of.features.map(feature => feature.from?.ref ?? feature.id);
  const stored = build([ID, ID, ID, rogue], [outside(first), child("a", first), outside(second), child("b", second), outside(own), child("c", own)], at2, at3);
  const at4 = at2.replace("level:2", "level:4");
  const third = outsideFeatureId(at4);
  const moved = build([ID, rogue, ID, ID], [outside(second), outside(third)], at3, at4);
  expect(links(pcWithMovedOutsidePicks(stored, moved))).toEqual([second, `feature:${second}`, third, `feature:${third}`, "own", "feature:own"]);
  // The same levels, or a pick still under its own id beside another at the new one: nothing is renamed.
  expect(pcWithMovedOutsidePicks(stored, { ...stored, features: [outside(first), outside(third)], customNotes: [note(at2), note(at4)] })).toBe(stored);
  const one = build([ID, ID, ID, rogue], [outside(first)], at2);
  expect(pcWithMovedOutsidePicks(one, build([ID, rogue, ID, ID], [outside(first), outside(second)], at2, at3))).toBe(one);
});

describe("a pick a package makes by itself", () => {
  const branch = { groupId: "path", alternativeId: "martial" };
  const packed = (...options: PcCatalogOptionDetail[]): PcCatalogOptionDetail => ({
    ...order, metadata: { groups: [{ id: "path", label: "Path", alternatives: [{ id: "martial", label: "Martial" }, { id: "lore", label: "Lore" }] }] }, choices: [{ ...asks("role", ...options), branch }],
  });
  const hidden: PcCatalogOptionDetail & { hidden: true } = { ...protector, hidden: true };
  const path: PcFeatureChoice = { key: "branch.path", selections: [{ key: "martial", label: "Martial" }] };

  test("a refresh gives it up once its choice names another target or is gone, never one that is only hidden or an answer", () => {
    const build = take(start(), packed(protector), [path]);
    const owner = `feature:${named(build, "Divine Order")[0].id}` as const;
    const displaced = (now: PcCatalogOptionDetail, of = build, full = true) =>
      pcDisplacedFeatures(of, owner, now, new Map([["path", "martial"]]), [], full).map(feature => feature.name);
    expect(displaced(packed(sage))).toEqual(["Protector"]);
    expect(displaced({ ...packed(), choices: [] })).toEqual(["Protector"]);
    expect(displaced(packed(sage), build, false)).toEqual([]);
    expect(displaced(packed(hidden))).toEqual([]);
    const answered = { ...build, features: build.features.map(feature => `feature:${feature.id}` === owner ? { ...feature, choices: [path, pick("role", protector)] } : feature) };
    expect(displaced(packed(sage), answered)).toEqual([]);
  });

  test("it is not made where the player answered the slot, though that answer is hidden or no longer listed", () => {
    const offered = (now: PcCatalogOptionDetail, ...answers: PcFeatureChoice[]) =>
      resolveAcquirePlan(now, { build: start(), entity, characterLevel: 3, classId: ID, selections: [path, ...answers] }).lines.filter(line => line.apply).map(line => line.label);
    expect(offered(packed(sage))).toEqual(["Divine Order", "Sage"]);
    expect(offered(packed(sage, hidden), pick("role", protector))).toEqual(["Divine Order"]);
    expect(offered(packed(sage), pick("role", protector))).toEqual(["Divine Order"]);
  });
});
