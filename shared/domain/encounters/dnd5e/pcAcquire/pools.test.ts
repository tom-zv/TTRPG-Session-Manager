import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogMetadata, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcOriginRef, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { type PcAcquireContext, pcCatalogOrigin, pcOwningClassId } from "./origins.js";
import type { HitAmount } from "shared/domain/dnd5e/statChange.js";
import { pcWithOptionMarks } from "./marks.js";
import { linkCosts, pcCostPools, pcWithFeatureMarks } from "./pools.js";
import { resolveAcquirePlan } from "./plan.js";
import { detachRemovedClasses, refreshPcOrigin, withoutFeature } from "./refresh.js";
import { applyAcquireLines } from "./apply.js";
import { calculatePcSheet, initialPcPlayState, validatePcBuild } from "../pcSheet.js";
import { resolveChangePlan } from "../pcChangePlan.js";
import { linkedPayer } from "../pcSpellGrants.js";
import { pcFeatureDice, pcFeatureDiceMark, pcFeatureDiceTable } from "../pcFeatureDice.js";
import { entity, option, runes, rules, runeguard, ID, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

describe("counters on the feature's own class", () => {
  test("a formula counter waits for its class level both when offered and after level Undo", () => {
    const resource = { key: "runes", label: "Runes", recovery: [{ on: "long", kind: "all" }],
      capacity: { kind: "formula", by: "proficiency", factor: 1, fromClassLevel: 4 } } as const;
    const grant = { ...runeguard, metadata: { resources: [{ ...resource, recovery: [...resource.recovery] }] } };
    const low = withClass(classOf({ level: 3 }));
    expect(acquire(grant, low, { classId: ID, characterLevel: 7 }).build.pools).toEqual([]);
    const taken = acquire(grant, withClass(classOf({ level: 4 })), { classId: ID }).build;
    expect(taken.pools).toHaveLength(1);
    expect(validatePcBuild(taken)).toEqual([]);
    const lowered = { ...low, pools: taken.pools };
    expect(calculatePcSheet(entity, lowered, initialPcPlayState()).pools.some(row => row.id === taken.pools[0].id)).toBe(false);
  });

  const bonus = { key: "runes", label: "Runes", recovery: [], capacity: {
    kind: "formula" as const, by: "proficiency" as const, factor: 1, bonusByClassLevel: [0, 0, 1],
  } };
  const changed = { ...runes, revision: 2, metadata: { resources: [bonus] } };

  test("a proficiency counter with a class bonus needs an owner before it can be taken", () => {
    expect(fresh(changed, withClass()).find(line => line.kind === "pool")).toMatchObject({ unticked: "class" });
    const taken = acquire(changed, withClass(), { classId: ID }).build;
    expect(taken.pools[0].scaling).toEqual({ ...bonus.capacity, classId: ID });
    expect(calculatePcSheet(entity, taken, initialPcPlayState()).pools.find(row => row.id === taken.pools[0].id)?.capacity).toBe(3);
  });

  test("Update keeps the held formula until there is a class for the new level bonus", () => {
    const old = { kind: "formula" as const, by: "proficiency" as const, factor: 1 };
    const held = acquire({ ...runes, metadata: { resources: [{ ...bonus, capacity: old }] } }, withClass()).build;
    const ref = `pool:${held.pools[0].id}` as const;
    const updated = refreshPcOrigin(held, ref, changed)!;
    expect(updated.pools[0].scaling).toStrictEqual(old);
    expect(refreshPcOrigin(updated, ref, { ...changed, parent: runeguard })!.pools[0].scaling).toEqual({ ...bonus.capacity, classId: ID });
  });

  test("an existing Soul Fragments counter waits for Demon Hunter 3 even with levels in another class", () => {
    const hero = classOf({ level: 2, origin: { name: "Hero", catalogId: 10, choices: [], applied: ["effect.ranger=Demon Hunter"] },
      subclass: { name: "Renamed", book: "WoW", catalogId: 11, choices: [] } });
    const id = "fragments" as PcManualPoolId;
    const pool: PcPoolDefinition = { id, resourceKey: "soul-fragments", label: "Fragments", source: hero.origin, capacity: 4,
      scaling: { kind: "formula", by: "proficiency", factor: 0, ability: "wis", minimum: 1, classId: ID }, recovery: [] };
    const view = (level: number, counter = pool) => {
      const build = withClass(hero, { classes: [classOf({ id: "other" as PcClassId }), { ...hero, level }], pools: [counter] });
      return calculatePcSheet(entity, build, { ...initialPcPlayState(), spent: { [id]: 1 } }).pools.find(row => row.id === id);
    };
    expect(view(2)).toBeUndefined();
    expect(view(3)).toMatchObject({ id, capacity: 3, current: 2 });
    expect(view(2, { ...pool, scaling: undefined })).toMatchObject({ id, current: 3 });
  });

  test("a picked variant adds no second counter beside its feat's; the variant taken on its own has one", () => {
    const counter = { resources: [{ key: "strike", label: "Strike", capacity: { kind: "formula" as const, by: "proficiency" as const, factor: 1 }, recovery: [{ on: "long" as const, kind: "all" as const }] }] };
    const parent = option(860, "feat", "Strike of the Giants", { metadata: counter });
    const variant = option(861, "feat", "Fire Strike", { metadata: counter });
    const taken = acquire(parent, withClass()).build;
    const picked: PcFeature = { id: "feature-variant" as PcFeatureId, name: variant.name, category: "feat", source: pcCatalogOrigin(variant), choices: [], paragraphs: [],
      from: { ref: `feature:${taken.features[0].id}`, choice: "variant" } };
    const both = acquire(variant, { ...taken, features: [...taken.features, picked] }, { featureId: picked.id }).build;
    expect(both.pools.map(pool => pool.label)).toEqual(["Strike"]);
    expect(acquire(variant, withClass()).build.pools.map(pool => pool.label)).toEqual(["Strike"]);
  });

  test("a cost links only the unique pool of that class, including a pool accepted later, and refresh releases only that link", () => {
    const other = "second" as PcClassId;
    const classes = [classOf(), classOf({ id: other })];
    const resource = rules.resources![0];
    const consumer = option(851, "optionalFeature", "Channel", { metadata: { consumes: [{ resourceKey: resource.key, amount: 2 }] } });
    const first = acquire(runeguard, withClass(classes[0], { classes }), { classId: ID }, key => key.includes(":pool:")).build;
    const shared = option(854, "classFeature", "Shared Strike", { parent: runeguard, metadata: consumer.metadata });
    expect(acquire(shared, first).build.features[0].poolIds).toBeUndefined();
    const waiting = acquire(consumer, first, { classId: other }).build;
    expect(waiting.features[0].poolIds).toBeUndefined();
    const accepted = acquire(runeguard, waiting, { classId: other }, key => key.includes(":pool:")).build;
    const ref = `feature:${accepted.features[0].id}` as const;
    const [left, right] = accepted.pools;
    expect(accepted.features[0].poolIds).toEqual([right.id]);
    expect(refreshPcOrigin(accepted, ref, consumer)!.features[0].poolIds).toEqual([right.id]);
    const retired = refreshPcOrigin(accepted, `class:${other}`, { ...runeguard, metadata: {} })!;
    expect(retired.pools).toEqual([left]);
    expect(retired.features[0].poolIds).toEqual([]);
    const manual = { ...right, capacity: 6, scaling: undefined };
    const changed = detachRemovedClasses(accepted, { ...accepted, pools: [left, manual] }, entity);
    const customized = refreshPcOrigin(changed, `class:${other}`, { ...runeguard, metadata: {} })!;
    expect(customized.pools).toEqual([left, manual]);
    expect(customized.features[0].poolIds).toEqual([right.id]);
    const edited = { ...accepted, features: [{ ...accepted.features[0], poolIds: [left.id, right.id] }] };
    expect(refreshPcOrigin(edited, ref, { ...consumer, metadata: {} })!.features[0].poolIds).toEqual([left.id]);
    const ambiguous = { ...waiting, pools: [...accepted.pools, { ...right, id: "duplicate" as PcManualPoolId }] };
    expect(refreshPcOrigin(ambiguous, ref, consumer)!.features[0].poolIds ?? []).toEqual([]);
  });

  test("13-F001: a held class feature added with its own class follows the sole class of its parent, so its cost links that pool; an ambiguous owner stays unlinked", () => {
    const burst = option(855, "classFeature", "Rune Burst", { parent: runeguard, metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const held = (build: PcBuild, patch: Partial<PcFeature> = {}): PcBuild => ({ ...build, features: [...build.features, {
      id: "feature-burst" as PcFeatureId, name: burst.name, category: "class", source: pcWithFeatureMarks(pcCatalogOrigin(burst), burst), choices: [], paragraphs: [], ...patch,
    }] });
    const sole = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    expect(pcOwningClassId(burst, sole)).toBe(ID);
    const linked = acquire(burst, held(sole), { featureId: "feature-burst" as PcFeatureId }).build;
    expect(linked.features.at(-1)).toMatchObject({ classId: ID, poolIds: [sole.pools[0].id] });

    const classes = [classOf(), classOf({ id: "second" as PcClassId })];
    const two = acquire(runeguard, withClass(classes[0], { classes }), { classId: ID }, key => key.includes(":pool:")).build;
    expect(pcOwningClassId(burst, two)).toBeUndefined();
    const ambiguous = acquire(burst, held(two), { featureId: "feature-burst" as PcFeatureId }).build.features.at(-1);
    expect(ambiguous?.classId).toBeUndefined();
    expect(ambiguous?.poolIds ?? []).toEqual([]);
    // Nothing to link: a feature without costs or counters is not given a class.
    expect(pcOwningClassId({ ...burst, metadata: {} }, sole)).toBeUndefined();
    const changes = (amount: HitAmount) => pcOwningClassId({ ...burst, metadata: { changes: [{ row: { kind: "add", to: "save", amount } }] } }, sole);
    expect([changes({ of: "classLevel" }), changes({ by: "classLevel", steps: [[1, 1]] }), changes({ of: "cha" })]).toEqual([ID, ID, undefined]);
  });

  test("13-F001: an explicit unlink of a feature added with its own class survives level-up, a refresh and a later acquisition", () => {
    const burst = option(855, "classFeature", "Rune Burst", { parent: runeguard, metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const first = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    const feature: PcFeature = { id: "feature-burst" as PcFeatureId, name: burst.name, category: "class", source: pcWithFeatureMarks(pcCatalogOrigin(burst), burst), choices: [], paragraphs: [] };
    const linked = acquire(burst, { ...first, features: [feature] }, { featureId: feature.id }).build;
    const untracked = detachRemovedClasses(linked, { ...linked, features: [{ ...linked.features[0], poolIds: [] }] }, entity);
    expect(untracked.features[0].source.applied).toContain("unlinked.runes");
    const levelled = refreshPcOrigin({ ...untracked, classes: [{ ...untracked.classes[0], level: 4 }] }, `class:${ID}`, runeguard)!;
    expect(levelled.features[0].poolIds).toEqual([]);
    expect(refreshPcOrigin(levelled, `feature:${feature.id}`, burst)!.features[0].poolIds).toEqual([]);
    expect(acquire(burst, levelled, { featureId: feature.id }).build.features[0].poolIds).toEqual([]);
  });

  test("what a use costs is a price: it finds the class, links the counter on acquiring and on refresh, and stays unlinked by hand", () => {
    const use = (amount: number) => ({ key: "burst", name: "Burst", steps: [], cost: { pool: "runes", amount } });
    const burst = option(855, "classFeature", "Rune Burst", { parent: runeguard, metadata: { uses: [use(1), { ...use(2), key: "flare" }], consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const alone = { ...burst, metadata: { uses: burst.metadata.uses } };
    const sole = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build, [{ id }] = sole.pools;
    expect(pcOwningClassId(alone, sole)).toBe(ID);
    for (const detail of [burst, alone]) expect(pcWithFeatureMarks(pcCatalogOrigin(detail), detail).applied).toEqual(["consumes.runes"]);
    const linked = acquire(alone, sole, { classId: ID }).build;
    expect(linked.features[0].poolIds).toEqual([id]);
    const free = acquire({ ...alone, metadata: {} }, sole, { classId: ID }).build, ref = `feature:${free.features[0].id}` as const;
    expect(free.features[0].poolIds ?? []).toEqual([]);
    expect(refreshPcOrigin(free, ref, alone)!.features[0].poolIds).toEqual([id]);
    const untracked = detachRemovedClasses(linked, { ...linked, features: [{ ...linked.features[0], poolIds: [] }] }, entity);
    expect(refreshPcOrigin(untracked, `feature:${linked.features[0].id}`, alone)!.features[0].poolIds).toEqual([]);
  });

  test("a use follows the class of its feature, free or not, so that an extra and the use it goes with have one owner", () => {
    const use = { key: "deflect", name: "Deflect", steps: [] };
    const [free, extra] = [{ uses: [use] }, { uses: [{ ...use, key: "shroud", with: "deflect" }] }].map((metadata, index) => option(856 + index, "classFeature", `Ward ${index}`, { parent: runeguard, metadata }));
    const sole = withClass(), two = withClass(classOf(), { classes: [classOf(), classOf({ id: "second" as PcClassId })] });
    expect([free, extra].map(detail => pcOwningClassId(detail, sole))).toEqual([ID, ID]);
    expect([free, extra].map(detail => pcOwningClassId(detail, two))).toEqual([undefined, undefined]);
    const before = acquire({ ...free, metadata: {} }, sole).build;
    expect(before.features[0].classId).toBeUndefined();
    expect(refreshPcOrigin(before, `feature:${before.features[0].id}`, free)!.features[0].classId).toBe(ID);
  });

  test("an explicit unlink survives the class pool leaving and returning, while a new consumer can use it", () => {
    const consumer = option(851, "optionalFeature", "Channel", { metadata: { consumes: [{ resourceKey: "runes", amount: 1 }] } });
    const first = acquire(runeguard, withClass(), { classId: ID }, key => key.includes(":pool:")).build;
    const linked = acquire(consumer, first, { classId: ID }).build;
    const untracked = detachRemovedClasses(linked, { ...linked, features: [{ ...linked.features[0], poolIds: [] }] }, entity);
    const removed = refreshPcOrigin(untracked, `class:${ID}`, { ...runeguard, metadata: {} })!;
    expect(removed.pools).toEqual([]);
    const returned = acquire(runeguard, removed, { classId: ID }, key => key.includes(":pool:")).build;
    const second = acquire({ ...consumer, id: 852 }, returned, { classId: ID }).build;
    expect(second.features.map(feature => feature.poolIds)).toEqual([[], [returned.pools[0].id]]);
  });

  test("Giant Stature follows Intelligence with a minimum of one, and Portent changes at Wizard 14 even in a multiclass build", () => {
    const wizard = classOf({ level: 13 });
    const artificer = classOf({ id: "art" as PcClassId, level: 3, origin: { name: "Artificer" } });
    const counter = (id: number, name: string, capacity: NonNullable<PcCatalogMetadata["resources"]>[number]["capacity"]) =>
      option(id, "subclassFeature", name, { metadata: { resources: [{ key: "uses", label: name, capacity, recovery: [{ on: "long", kind: "all" }] }] } });
    const portent = counter(852, "Portent", { kind: "table", by: "classLevel", table: [0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3] });
    const giant = counter(853, "Giant Stature", { kind: "formula", by: "classLevel", factor: 0, ability: "int", minimum: 1 });
    const base = withClass(wizard, { classes: [wizard, artificer], levels: classRecords(wizard, artificer) });
    const before = acquire(giant, acquire(portent, base, { classId: ID }).build, { classId: artificer.id }).build;
    const [dice, stature] = before.pools;
    expect(before.features.map(feature => feature.poolIds)).toEqual([[dice.id], [stature.id]]);
    const totals = (build: PcBuild, int: number) => calculatePcSheet({ ...entity, abilityScores: { ...entity.abilityScores, int } }, build,
      { ...initialPcPlayState(), spent: { [dice.id]: 1 } }).pools.filter(pool => pool.kind === "manual").map(pool => [pool.id, pool.capacity, pool.current]);
    expect(totals(before, 6)).toEqual([[dice.id, 2, 1], [stature.id, 1, 1]]);
    const after = refreshPcOrigin({ ...before, classes: [{ ...wizard, level: 14 }, artificer] }, `feature:${before.features[0].id}`, portent)!;
    expect(totals(after, 18)).toEqual([[dice.id, 3, 2], [stature.id, 4, 4]]);
    expect(fresh(portent, after, { featureId: before.features[0].id })).toEqual([]);
  });
});

// catalog-effects-gaps 04 (design §4): a linked feature's dice by class level are a server-owned mark that comes and goes
// with the option's `featureDice`, read only with the class the feature follows and from the level it is held.
describe("feature dice and the Fighter pools (catalog-effects-gaps 04)", () => {
  const die = (count: number, faces: 6 | 8 | 10 | 12) => ({ count, faces });
  // The reviewed Combat Superiority row: filler at 1–2, then four d8, five at 7, d10 at 10, six at 15, d12 at 18.
  const superiorityDice = Array.from({ length: 18 }, (_, index) => {
    const level = index + 1;
    return die(level >= 15 ? 6 : level >= 7 ? 5 : 4, level >= 18 ? 12 : level >= 10 ? 10 : 8);
  });
  const superiority = option(861, "subclassFeature", "Combat Superiority", { level: 3, metadata: {
    resources: [{ key: "superiority-dice", label: "Superiority Dice", capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 6] },
      recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] }],
    featureDice: superiorityDice,
  } });
  const sneakDice = Array.from({ length: 20 }, (_, index) => die(Math.ceil((index + 1) / 2), 6));
  const sneak = option(862, "classFeature", "Sneak Attack", { level: 1, metadata: { featureDice: sneakDice } });
  const FIGHTER = "fighter" as PcClassId;
  const ROGUE = "rogue" as PcClassId;
  const fighter = (level: number) => classOf({ id: FIGHTER, level, origin: { name: "Fighter", catalogId: 860, choices: [] } });
  const rogue = (level: number) => classOf({ id: ROGUE, level, origin: { name: "Rogue", catalogId: 863, choices: [] } });
  const held = (detail: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: `feature-${detail.id}` as PcFeatureId, name: detail.name, category: "class", level: detail.level, classId: ROGUE,
    source: pcWithFeatureMarks(pcCatalogOrigin(detail), detail), choices: [], paragraphs: [], ...patch,
  });

  test("Brakka's Combat Superiority brings one Superiority Dice pool on its class and its dice mark: four d8 at 3, five d10 at 13, six d12 at 18", () => {
    const build = withClass(fighter(3));
    const { build: taken } = acquire(superiority, build, { classId: FIGHTER });
    expect(taken.pools).toEqual([expect.objectContaining({
      label: "Superiority Dice", resourceKey: "superiority-dice", source: expect.objectContaining({ catalogId: superiority.id }),
      scaling: expect.objectContaining({ classId: FIGHTER }), recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
    })]);
    const [feature] = taken.features;
    expect(feature).toMatchObject({ classId: FIGHTER, poolIds: [taken.pools[0].id] });
    expect(feature.source.applied).toEqual([pcFeatureDiceMark(superiorityDice)]);
    const at = (level: number) => pcFeatureDice(feature, [fighter(level)]);
    expect([3, 7, 10, 15, 13, 17, 18, 20].map(at)).toEqual([die(4, 8), die(5, 8), die(5, 10), die(6, 10), die(5, 10), die(6, 10), die(6, 12), die(6, 12)]);
    const capacity = (level: number) => calculatePcSheet(entity, { ...taken, classes: [fighter(level)] }, initialPcPlayState())
      .pools.find(pool => pool.id === taken.pools[0].id)?.capacity;
    expect([3, 7, 13, 15, 18].map(capacity)).toEqual([4, 5, 5, 6, 6]);
    // Declining the pool line keeps the feature and its dice, without a counter; a later plan offers the pool again.
    const declined = acquire(superiority, build, { classId: FIGHTER }, key => !key.includes(":pool:")).build;
    expect(declined.pools).toEqual([]);
    expect(declined.features[0].poolIds ?? []).toEqual([]);
    expect(pcFeatureDice(declined.features[0], [fighter(3)])).toEqual(die(4, 8));
    expect(resolveAcquirePlan(superiority, { build: declined, entity, characterLevel: 3, classId: FIGHTER, featureId: declined.features[0].id }).lines
      .filter(line => line.kind === "pool").map(line => [line.label, !!line.alreadyPresent])).toEqual([["Superiority Dice", false]]);
  });

  test("Nyx's Sneak Attack follows the Rogue's level only, from the level it is held, and nothing reads without a link or a sound mark", () => {
    const feature = held(sneak);
    const read = (...classes: PcClass[]) => pcFeatureDice(feature, classes);
    expect([1, 4, 5, 6, 7].map(level => read(rogue(level)))).toEqual([die(1, 6), die(2, 6), die(3, 6), die(3, 6), die(4, 6)]);
    // Rogue 6 / Fighter 1 still reads Rogue 6, and Undo to Rogue 4 reads 2d6 again.
    expect(read(rogue(6), fighter(1))).toEqual(die(3, 6));
    expect(read(rogue(4), fighter(1))).toEqual(die(2, 6));
    // No class link, a link to a class the build lacks, a feature not yet reached, or a typed namesake read nothing.
    expect(pcFeatureDice({ ...feature, classId: undefined }, [rogue(6)])).toBeUndefined();
    expect(read(fighter(6))).toBeUndefined();
    expect(pcFeatureDice({ ...feature, level: 3 }, [rogue(2)])).toBeUndefined();
    expect(pcFeatureDice({ ...feature, source: { name: "Sneak Attack" } }, [rogue(6)])).toBeUndefined();
    // A forged, malformed or doubled mark reads as none.
    for (const applied of [["effect.dice=1d7"], ["effect.dice=0d6"], ["effect.dice=21d6"], ["effect.dice="], ["effect.dice=1d6,x"],
      [`effect.dice=${Array(21).fill("1d6").join(",")}`], [pcFeatureDiceMark(sneakDice), pcFeatureDiceMark([die(9, 6)])]]) {
      expect(pcFeatureDiceTable({ applied })).toBeUndefined();
      expect(pcFeatureDice({ ...feature, source: { ...feature.source, applied } }, [rogue(6)])).toBeUndefined();
    }
  });

  test("a hand-made table of 1d6 from 1 and 2d6 from 5 reads 1d6 at Paladin 4 and keeps its last entry above its length", () => {
    const homebrew = option(864, "classFeature", "Radiant Burst", { metadata: { featureDice: [die(1, 6), die(1, 6), die(1, 6), die(1, 6), die(2, 6)] } });
    const feature = held(homebrew, { classId: ID, level: undefined });
    expect([1, 4, 5, 9, 20].map(level => pcFeatureDice(feature, [classOf({ level })]))).toEqual([die(1, 6), die(1, 6), die(2, 6), die(2, 6), die(2, 6)]);
  });

  test("refresh replaces or drops the mark and keeps the other marks; an option without dice leaves none; class loss reads nothing", () => {
    const base = withClass(rogue(5));
    const feature = { ...held(sneak), source: { ...held(sneak).source, applied: [...held(sneak).source.applied!, "unlinked.focus"] } };
    const build = { ...base, features: [feature] };
    const ref = `feature:${feature.id}` as const;
    const changed = refreshPcOrigin(build, ref, { ...sneak, revision: 2, metadata: { featureDice: [die(2, 8)] } })!;
    expect(changed.features[0].source.applied).toEqual(["unlinked.focus", pcFeatureDiceMark([die(2, 8)])]);
    expect(pcFeatureDice(changed.features[0], changed.classes)).toEqual(die(2, 8));
    const dropped = refreshPcOrigin(build, ref, { ...sneak, revision: 2, metadata: {} })!;
    expect(dropped.features[0].source.applied).toEqual(["unlinked.focus"]);
    expect(pcFeatureDice(dropped.features[0], dropped.classes)).toBeUndefined();
    expect(pcWithOptionMarks(pcCatalogOrigin(runes), runes).applied).toBeUndefined();
    // Removing the Rogue clears the feature's class link, so its dice read nothing.
    const removed = detachRemovedClasses(build, { ...build, classes: [] }, entity);
    expect(removed.features[0].classId).toBeUndefined();
    expect(pcFeatureDice(removed.features[0], removed.classes)).toBeUndefined();
  });

  test("a class losing Combat Superiority takes its pool; Undo below 3 leaves the pool nothing to count", () => {
    const { build: taken } = acquire(superiority, withClass(fighter(3)), { classId: FIGHTER });
    const removed = detachRemovedClasses(taken, { ...taken, classes: [] }, entity);
    expect(removed.pools).toEqual([]);
    expect(removed.features[0].classId).toBeUndefined();
    expect(pcFeatureDice(taken.features[0], [fighter(2)])).toBeUndefined();
  });
});

// catalog-resource-costs 02 (design §3): a one-die cost borrows the single Superiority or Psionic Energy Dice pool that a
// still-held feature grants on the same class instance. Ownership comes from the provider, never from a borrower.
// PHB p168 Martial Adept and TCE p41 Superior Technique: "one superiority die ... used to fuel your maneuvers".
describe("a maneuver learned from a feat", () => {
  const die = (id: number, key: string) => option(id, "feat", key, { metadata: {
    resources: [{ key, label: key, capacity: { kind: "fixed" as const, amount: 1 }, recovery: [{ on: "short" as const, kind: "all" as const }] }],
  } });
  const riposte = option(862, "optionalFeature", "Riposte", { families: ["MV:B"], metadata: { consumes: [{ resourceKey: "superiority-dice", amount: 1 }] } });
  const learned = (build: PcBuild): PcBuild => {
    const parent = build.features[0];
    const child: PcFeature = { id: "feature-riposte" as PcFeatureId, name: riposte.name, category: "feat", choices: [], paragraphs: [],
      source: pcWithFeatureMarks(pcCatalogOrigin(riposte), riposte), from: { ref: `feature:${parent.id}`, choice: "maneuvers" } };
    return { ...build, features: [...build.features, child] };
  };

  test.each([[860, "martial-adept-die"], [861, "superior-technique-die"]])("spends that feat's die (%i)", (id, key) => {
    const taken = learned(acquire(die(id, key), withClass()).build);
    const [pool] = taken.pools;
    expect([...pcCostPools(taken, taken.features[1])]).toEqual([[pool.id, "superiority-dice"]]);
    expect(linkCosts(null, taken).features[1].poolIds).toEqual([pool.id]);
    // Without the feat's counter there is nothing to spend, and a maneuver of no such feat takes nobody's die.
    expect([...pcCostPools({ ...taken, pools: [] }, taken.features[1])]).toEqual([]);
    expect([...pcCostPools(taken, { ...taken.features[1], from: undefined })]).toEqual([]);
  });
});

// PHB p80 Shadow Arts costs 2 ki; a 2024 Monk holds those as Focus Points.
describe("a Ki cost on a Monk with Focus Points", () => {
  test("finds the Focus Points", () => {
    // The class gives the points, as the Monk does.
    const focus = { ...runeguard, metadata: {
      resources: [{ key: "focus-points", label: "Focus Points", capacity: { kind: "fixed" as const, amount: 3 }, recovery: [{ on: "short" as const, kind: "all" as const }] }],
    } };
    const arts = option(871, "subclassFeature", "Shadow Arts", { metadata: { consumes: [{ resourceKey: "ki-points", amount: 2 }] } });
    const held = acquire(focus, withClass(), { classId: ID }).build;
    const taken = acquire(arts, held, { classId: ID }).build;
    expect(taken.features.at(-1)!.poolIds).toEqual([taken.pools[0].id]);
  });
});

describe("shared dice owned by a granting feature (catalog-resource-costs 02)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const SECOND = "fighter-2" as PcClassId;
  const ROGUE = "rogue" as PcClassId;
  const dice = (key: "superiority-dice" | "psionic-energy-dice", label: string): NonNullable<PcCatalogMetadata["resources"]>[number] =>
    ({ key, label, capacity: { kind: "table", by: "classLevel", table: [0, 0, 4, 4, 4, 4, 5] }, recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] });
  const cost = (key: string, amount = 1): PcCatalogMetadata => ({ consumes: [{ resourceKey: key, amount }] });
  const master = option(871, "subclass", "Battle Master");
  const psiWarrior = option(881, "subclass", "Psi Warrior");
  const soulknife = option(891, "subclass", "Soulknife");
  const superiority = option(872, "subclassFeature", "Combat Superiority", { level: 3, parent: master, metadata: { resources: [dice("superiority-dice", "Superiority Dice")] } });
  const ambush = option(873, "optionalFeature", "Ambush", { families: ["MV:B"], metadata: cost("superiority-dice") });
  const trip = option(874, "optionalFeature", "Trip Attack", { families: ["MV:B"], metadata: cost("superiority-dice") });
  const maneuvers = { kind: "optionalFeature" as const, key: "optionalfeatureProgression-1-3", label: "Maneuvers", count: 3, filter: { families: ["MV:B"] }, level: 3 };
  const masterWithPicks = { ...master, choices: [maneuvers] };
  const psionicPower = (id: number, parent: PcCatalogOptionDetail) =>
    option(id, "subclassFeature", "Psionic Power", { level: 3, parent, metadata: { resources: [dice("psionic-energy-dice", "Psionic Energy Dice")] } });
  const psiPower = psionicPower(882, psiWarrior);
  const knifePower = psionicPower(892, soulknife);
  const field = option(883, "subclassFeature", "Protective Field", { level: 3, parent: psiWarrior, metadata: cost("psionic-energy-dice") });
  const teleport = option(893, "subclassFeature", "Psychic Teleportation", { level: 3, parent: soulknife, metadata: cost("psionic-energy-dice") });

  const fighterOf = (id: PcClassId, subclass: PcCatalogOptionDetail = master, catalogId = 870): PcClass =>
    classOf({ id, level: 3, origin: { name: "Fighter", catalogId, choices: [] }, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } });
  const builds = (...classes: PcClass[]) => withClass(classes[0], { classes, levels: classRecords(...classes) });
  const take = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}, targets: PcCatalogOptionDetail[] = []) => {
    const input = { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context };
    let next = 0;
    return applyAcquireLines(detail, { ...input, entity }, resolveAcquirePlan(detail, input).lines, {
      options: new Map([detail, ...targets].map(entry => [entry.id, entry])), spells: new Map(),
      newId: prefix => `${prefix}-${detail.id}-${build.features.length}-${next += 1}`,
    }).build;
  };
  const named = (build: PcBuild, name: string) => build.features.filter(feature => feature.name === name);
  const poolOf = (build: PcBuild, classId: PcClassId, key = "superiority-dice") =>
    build.pools.find(pool => pool.resourceKey === key && pool.scaling?.classId === classId)!;
  const pick = (target: PcCatalogOptionDetail) => ({ key: `new-${target.id}`, label: target.name, catalogId: target.id });
  /** Battle Master's confirmed maneuver picks, applied as Build's preview and the server do. */
  const pickManeuvers = (build: PcBuild, classId: PcClassId, ...targets: PcCatalogOptionDetail[]) =>
    take(masterWithPicks, build, { classId, selections: [{ key: maneuvers.key, selections: targets.map(pick) }] }, targets);

  test("a confirmed Battle Master pick is a real held feature on its class that borrows the Combat Superiority pool, in either order", () => {
    const base = builds(fighterOf(FIGHTER));
    const providerFirst = pickManeuvers(take(superiority, base, { classId: FIGHTER }), FIGHTER, ambush, trip);
    const pool = poolOf(providerFirst, FIGHTER);
    expect(named(providerFirst, "Combat Superiority")).toEqual([expect.objectContaining({ classId: FIGHTER, poolIds: [pool.id] })]);
    for (const name of ["Ambush", "Trip Attack"]) {
      expect(named(providerFirst, name)).toEqual([expect.objectContaining({
        classId: FIGHTER, from: { ref: `subclass:${FIGHTER}`, choice: maneuvers.key }, poolIds: [pool.id],
        source: expect.objectContaining({ applied: ["consumes.superiority-dice"] }),
      })]);
    }
    // Picks confirmed before the provider link when the pool arrives.
    const picksFirst = pickManeuvers(base, FIGHTER, ambush);
    expect(named(picksFirst, "Ambush")[0].poolIds).toBeUndefined();
    const later = take(superiority, picksFirst, { classId: FIGHTER });
    expect(named(later, "Ambush")[0].poolIds).toEqual([poolOf(later, FIGHTER).id]);
    // One pool for the owner and both consumers.
    expect(later.pools).toHaveLength(1);
  });

  test("only a one-die cost of the shared dice is recorded; other keys keep their amounts; forged marks are replaced", () => {
    const marks = (detail: PcCatalogOptionDetail, applied?: string[]) => pcWithFeatureMarks({ ...pcCatalogOrigin(detail), ...applied ? { applied } : {} }, detail).applied ?? [];
    expect(marks(option(1, "optionalFeature", "Costly", { metadata: cost("superiority-dice", 2) }))).toEqual([]);
    expect(marks(option(1, "subclassFeature", "Bastion", { parent: psiWarrior, metadata: cost("psionic-energy-dice", 3) }))).toEqual([]);
    expect(marks(option(1, "optionalFeature", "Flurry", { metadata: cost("focus", 2) }))).toEqual(["consumes.focus"]);
    expect(marks(field)).toEqual(["consumes.psionic-energy-dice", `subclass.${psiWarrior.id}`]);
    expect(marks(psiPower)).toEqual([`subclass.${psiWarrior.id}`]);
    // Only Psionic Energy Dice are bound to their subclass: a maneuver, Combat Superiority (a copied Battle Master holds it
    // too) and a parented feature of another key are not.
    expect(marks(ambush)).toEqual(["consumes.superiority-dice"]);
    expect(marks(superiority)).toEqual([]);
    expect(marks(option(1, "subclassFeature", "Rune", { parent: psiWarrior, metadata: cost("runes") }))).toEqual(["consumes.runes"]);
    expect(marks(ambush, ["consumes.focus", "subclass.999", "unlinked.focus"])).toEqual(["unlinked.focus", "consumes.superiority-dice"]);
  });

  test("two identical Fighter instances, a feature on another class and one without a class never borrow across owners", () => {
    let build = builds(fighterOf(FIGHTER), fighterOf(SECOND), classOf({ id: ROGUE, origin: { name: "Rogue", catalogId: 895, choices: [] } }));
    build = take(superiority, take(superiority, build, { classId: FIGHTER }), { classId: SECOND });
    const [first, second] = [poolOf(build, FIGHTER), poolOf(build, SECOND)];
    expect(first.id).not.toBe(second.id);
    build = pickManeuvers(build, SECOND, ambush);
    expect(named(build, "Ambush")).toEqual([expect.objectContaining({ classId: SECOND, poolIds: [second.id] })]);
    // Trip Attack following the Rogue, and one added without a class (no parent to infer one from), stay manual.
    expect(pcOwningClassId(trip, build)).toBeUndefined();
    const onRogue = take(trip, build, { classId: ROGUE });
    expect(named(onRogue, "Trip Attack")[0]).toMatchObject({ classId: ROGUE });
    expect(named(onRogue, "Trip Attack")[0].poolIds ?? []).toEqual([]);
    const loose = take(trip, build);
    expect(named(loose, "Trip Attack")[0].classId).toBeUndefined();
    expect(named(loose, "Trip Attack")[0].poolIds ?? []).toEqual([]);
  });

  test("Psi consumers pay only from their own subclass's Psionic Power; a wrong parent or a misplaced provider never links", () => {
    let build = builds(fighterOf(FIGHTER, psiWarrior), classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
      subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } }));
    build = take(knifePower, take(psiPower, build, { classId: FIGHTER }), { classId: ROGUE });
    const [psi, knife] = [poolOf(build, FIGHTER, "psionic-energy-dice"), poolOf(build, ROGUE, "psionic-energy-dice")];
    expect(named(take(field, build, { classId: FIGHTER }), "Protective Field")[0].poolIds).toEqual([psi.id]);
    expect(named(take(teleport, build, { classId: ROGUE }), "Psychic Teleportation")[0].poolIds).toEqual([knife.id]);
    // Protective Field following the Soulknife Rogue has the wrong parent.
    const wrong = named(take(field, build, { classId: ROGUE }), "Protective Field")[0];
    expect(wrong).toMatchObject({ classId: ROGUE });
    expect(wrong.poolIds ?? []).toEqual([]);
    // A Psi Warrior's Psionic Power held on the Rogue provides nothing there, even to an unbound homebrew consumer.
    const misplaced = take(psiPower, builds(classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
      subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } })), { classId: ROGUE });
    const homebrew = option(899, "optionalFeature", "Mind Spark", { metadata: cost("psionic-energy-dice") });
    expect(named(take(homebrew, misplaced, { classId: ROGUE }), "Mind Spark")[0].poolIds ?? []).toEqual([]);
    // A subclass change drops the bound link.
    const changed = detachRemovedClasses(build, { ...take(field, build, { classId: FIGHTER }), classes: build.classes.map(entry => entry.id === FIGHTER
      ? { ...entry, subclass: { name: master.name, catalogId: master.id, choices: [] } } : entry) }, entity);
    expect(named(changed, "Protective Field")[0].poolIds ?? []).toEqual([]);
  });

  // C4-2-R1: the 2024 Fighter holds a copy of the TCE Psi Warrior whose features keep the 2014 record as their parent.
  describe("a copied subclass awarding the original's features", () => {
    const twin = option(886, "subclass", "Psi Warrior");
    const heading = option(887, "subclassFeature", "Psi Warrior", { level: 3 });
    const orphan = (detail: PcCatalogOptionDetail) => ({ ...detail, parent: undefined });
    const award = (build: PcBuild, name: string, owner: string): PcBuild => ({ ...build, features: build.features.map(feature => feature.name === name && !feature.source.applied?.some(mark => mark.startsWith("award."))
      ? { ...feature, source: { ...feature.source, applied: [...feature.source.applied ?? [], `award.${owner}`] } } : feature) });
    /** Subclass, heading, dice, power: each awarded by the one before it. */
    const held = (powers: PcCatalogOptionDetail, payer: PcCatalogOptionDetail, subclass = twin) => {
      const base = builds(fighterOf(FIGHTER, subclass));
      let build = award(take(heading, base, { classId: FIGHTER }), "Psi Warrior", `subclass:${FIGHTER}`);
      build = award(take(powers, { ...build, features: build.features.map(feature => ({ ...feature, classId: FIGHTER })) }, { classId: FIGHTER }), "Psionic Power", `feature:${build.features[0].id}`);
      return award(take(payer, build, { classId: FIGHTER }), "Protective Field", `feature:${named(build, "Psionic Power")[0].id}`);
    };
    const links = (build: PcBuild) => named(build, "Protective Field")[0].poolIds ?? [];

    test.each([["with its 2014 parent", psiPower, field], ["without it", orphan(psiPower), orphan(field)]])("links on the next save %s", (_, powers, payer) => {
      const stored = held(powers, payer);
      expect(links(stored)).toEqual([]);
      const saved = detachRemovedClasses(stored, stored, entity);
      expect(links(saved)).toEqual([poolOf(saved, FIGHTER, "psionic-energy-dice").id]);
      expect(detachRemovedClasses(saved, saved, entity)).toEqual(saved);
    });

    test("nothing the subclass did not award is taken for its own", () => {
      const loose = take(field, held(psiPower, option(888, "subclassFeature", "Other", { level: 3 })), { classId: FIGHTER });
      expect(links(detachRemovedClasses(loose, loose, entity))).toEqual([]);
    });

    test("another subclass on the class ends the evidence, also for a feature kept with the player's own text", () => {
      const stored = held(psiPower, field);
      const saved = detachRemovedClasses(stored, stored, entity);
      const swapped = { ...saved, classes: saved.classes.map(entry => ({ ...entry, subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } })) };
      const changed = detachRemovedClasses(saved, swapped, entity);
      const own = named(changed, "Protective Field")[0];
      expect(own.poolIds ?? []).toEqual([]);
      expect(own.source.applied).toEqual(["consumes.psionic-energy-dice", `subclass.${twin.id}`]);
      // Later saves, once the change is stored, never adopt it.
      expect(links(detachRemovedClasses(changed, changed, entity))).toEqual([]);
    });

    // C4-3-R1, R6, R7: the award names the class, so it must end with the subclass even while the power is elsewhere.
    describe.each([["no class", undefined], ["another class", ROGUE]])("a power moved to %s by hand", (_, away) => {
      const save = (before: PcBuild, after: PcBuild) => detachRemovedClasses(before, after, entity);
      const move = (build: PcBuild, classId: PcClassId | undefined): PcBuild => ({ ...build, features: build.features.map(feature => feature.name === "Protective Field" ? { ...feature, classId } : feature) });
      const swap = (build: PcBuild): PcBuild => ({ ...build, classes: build.classes.map(entry => entry.id === FIGHTER ? { ...entry, subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } } : entry) });
      const update = (build: PcBuild, detail: PcCatalogOptionDetail) => refreshPcOrigin(build, `feature:${named(build, "Protective Field")[0].id}`, detail)!;
      const stored = (powers: PcCatalogOptionDetail, payer: PcCatalogOptionDetail, direct: boolean) => {
        const build = held(powers, payer);
        const own = direct ? { ...build, features: build.features.map(feature => feature.name === "Protective Field" ? { ...feature, source: { ...feature.source,
          applied: feature.source.applied?.map(mark => mark.startsWith("award.") ? `award.subclass:${FIGHTER}` : mark) } } : feature) } : build;
        const other = { ...own, classes: [...own.classes, classOf({ id: ROGUE, level: 3 })] };
        return save(other, other);
      };
      const cases = [["with its 2014 parent", psiPower, field], ["without it", orphan(psiPower), orphan(field)]] as const;
      const each = cases.flatMap(([label, powers, payer]) => [true, false].flatMap(direct => [true, false].map(updated => (
        { label: `${label}, ${direct ? "awarded by the subclass" : "awarded through its heading"}${updated ? ", updated while away" : ""}`, powers, payer, direct, updated }))));

      test.each(each)("pays again on its class: $label", ({ powers, payer, direct, updated }) => {
        const start = stored(powers, payer, direct);
        const gone = save(start, move(start, away));
        const there = updated ? save(gone, update(gone, payer)) : gone;
        const back = save(there, move(there, FIGHTER));
        expect(links(save(back, back))).toEqual([poolOf(start, FIGHTER, "psionic-energy-dice").id]);
      });

      test.each(each)("never takes the dice of a subclass that came in between: $label", ({ powers, payer, direct, updated }) => {
        const start = stored(powers, payer, direct);
        const gone = save(start, move(start, away));
        const there = updated ? save(gone, update(gone, payer)) : gone;
        const changed = save(there, swap(there));
        const back = save(changed, move(changed, FIGHTER));
        for (const build of [back, save(back, back)]) {
          expect(links(build)).toEqual([]);
          expect(named(build, "Protective Field")[0].source.applied).not.toContain(`subclass.${soulknife.id}`);
        }
        // Moved in the same save as the change.
        const both = save(start, move(swap(start), away));
        const later = save(both, move(both, FIGHTER));
        expect(named(save(later, later), "Protective Field")[0].source.applied).not.toContain(`subclass.${soulknife.id}`);
      });
    });
  });

  test("two providers on one class suppress the automatic link until resolved; a player's own link stays", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(linked, FIGHTER);
    const own: PcFeature["poolIds"] = ["own" as PcManualPoolId];
    const withOwn = { ...linked, pools: [...linked.pools, { id: "own" as PcManualPoolId, label: "Own", capacity: 2, source: { name: "Own" }, recovery: [] }],
      features: linked.features.map(feature => feature.name === "Ambush" ? { ...feature, poolIds: [pool.id, ...own] } : feature) };
    // A second provider of the same option (a homebrew copy) on the same Fighter.
    const doubled = take({ ...superiority, id: 879, name: "Combat Superiority II" }, withOwn, { classId: FIGHTER });
    expect(doubled.pools.filter(entry => entry.resourceKey === "superiority-dice")).toHaveLength(2);
    expect(named(doubled, "Ambush")[0].poolIds).toEqual(own);
    expect(named(doubled, "Ambush")[0].source.applied).toEqual(["consumes.superiority-dice"]);
    // Resolving it (removing the copy and its pool) links the remaining provider again.
    const copy = named(doubled, "Combat Superiority II")[0];
    const resolved = detachRemovedClasses(doubled, withoutFeature(doubled, copy.id), entity);
    expect(named(resolved, "Ambush")[0].poolIds).toEqual([...own, pool.id]);
  });

  test("removing the provider retires its pool and every borrower's link, by Undo's removal and by a save; Undo of that restores a fresh link", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush, trip);
    const provider = named(linked, "Combat Superiority")[0];
    const pool = poolOf(linked, FIGHTER);
    const removed = withoutFeature(linked, provider.id);
    expect(removed.pools).toEqual([]);
    expect(removed.features.map(feature => feature.poolIds ?? [])).toEqual([[], []]);
    // A save that omits the provider but keeps its pool (the borrowers still point at it) retires both.
    const saved = detachRemovedClasses(linked, { ...linked, features: linked.features.filter(feature => feature.id !== provider.id) }, entity);
    expect(saved.pools).toEqual([]);
    expect(saved.features.map(feature => feature.poolIds ?? [])).toEqual([[], []]);
    // One save removing the provider with its borrowers, the pool kept or omitted, leaves no pool and no link.
    const consumers = new Set(["Combat Superiority", "Ambush", "Trip Attack"]);
    const bare = linked.features.filter(feature => !consumers.has(feature.name));
    for (const pools of [linked.pools, []]) expect(detachRemovedClasses(linked, { ...linked, features: bare, pools }, entity).pools).toEqual([]);
    // Removing the last borrower keeps the provider's pool; a save omitting it restores it while the provider holds.
    const lastBorrower = detachRemovedClasses(linked, { ...withoutFeature(linked, named(linked, "Ambush")[0].id), pools: [] }, entity);
    expect(lastBorrower.pools).toEqual([pool]);
    expect(named(lastBorrower, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // The provider restored with a new pool ID links both consumers again (neither was unlinked).
    const restored = take(superiority, saved, { classId: FIGHTER });
    const again = poolOf(restored, FIGHTER);
    expect(again.id).not.toBe(pool.id);
    expect(restored.features.filter(feature => feature.name !== "Combat Superiority").map(feature => feature.poolIds)).toEqual([[again.id], [again.id]]);
  });

  test("an explicit unlink survives refresh, provider replacement and save; a detached manual pool keeps its link; reacquiring starts fresh", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush, trip);
    const pool = poolOf(linked, FIGHTER);
    const ambushId = named(linked, "Ambush")[0].id;
    const untracked = detachRemovedClasses(linked, { ...linked, features: linked.features.map(feature => feature.id === ambushId ? { ...feature, poolIds: [] } : feature) }, entity);
    expect(named(untracked, "Ambush")[0].source.applied).toEqual(["consumes.superiority-dice", "unlinked.superiority-dice"]);
    // Unchanged save, refresh of the consumer and of the provider, level up.
    const kept = detachRemovedClasses(untracked, untracked, entity);
    expect(kept).toEqual(untracked);
    const refreshed = refreshPcOrigin(refreshPcOrigin(kept, `feature:${ambushId}`, ambush)!, `feature:${named(kept, "Combat Superiority")[0].id}`, superiority)!;
    expect(named(refreshed, "Ambush")[0].poolIds).toEqual([]);
    expect(named(refreshed, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // Provider removed and restored under a new pool ID: Ambush stays unlinked, Trip Attack relinks.
    const replaced = take(superiority, withoutFeature(refreshed, named(refreshed, "Combat Superiority")[0].id), { classId: FIGHTER });
    const again = poolOf(replaced, FIGHTER);
    expect(named(replaced, "Ambush")[0].poolIds).toEqual([]);
    expect(named(replaced, "Trip Attack")[0].poolIds).toEqual([again.id]);
    // Removing and reacquiring Ambush is a fresh link.
    const reacquired = pickManeuvers({ ...withoutFeature(replaced, ambushId), classes: replaced.classes.map(entry => ({ ...entry, subclass: { ...entry.subclass!, choices: [] } })) }, FIGHTER, ambush);
    expect(named(reacquired, "Ambush").map(feature => feature.poolIds)).toEqual([[again.id]]);
    // Made manual by the player, the provider's pool keeps the links it had, and no new consumer links it automatically.
    const manual = { ...again, capacity: 4, scaling: undefined };
    const detached = detachRemovedClasses(reacquired, { ...reacquired, pools: [manual] }, entity);
    expect(named(detached, "Trip Attack")[0].poolIds).toEqual([again.id]);
    expect(named(take(option(875, "optionalFeature", "Riposte", { metadata: cost("superiority-dice") }), detached, { classId: FIGHTER }), "Riposte")[0].poolIds ?? []).toEqual([]);
  });

  test("a maneuver stored before the link existed links on refresh and on a save, never as an explicit unlink", () => {
    const provider = take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER });
    const stored: PcBuild = { ...provider, features: [...provider.features, { id: "feature-old" as PcFeatureId, name: "Ambush", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(ambush), ambush), choices: [], paragraphs: [], poolIds: [] }] };
    const pool = poolOf(stored, FIGHTER);
    expect(named(refreshPcOrigin(stored, "feature:feature-old" as PcOriginRef, ambush)!, "Ambush")[0]).toMatchObject({ poolIds: [pool.id], source: { applied: ["consumes.superiority-dice"] } });
    expect(named(detachRemovedClasses(stored, stored, entity), "Ambush")[0]).toMatchObject({ poolIds: [pool.id], source: { applied: ["consumes.superiority-dice"] } });
  });

  // Fix round 1 (02-R1–R5): ownership needs positive evidence, the exact granted ID and the two reviewed keys only.
  const psiBuild = () => take(psiPower, builds(fighterOf(FIGHTER, psiWarrior), classOf({ id: ROGUE, level: 3, origin: { name: "Rogue", catalogId: 895, choices: [] },
    subclass: { name: soulknife.name, catalogId: soulknife.id, choices: [] } })), { classId: FIGHTER });

  test("02-R1: Psionic Energy Dice link only a bound consumer to its subclass's held Psionic Power, never a substitute provider", () => {
    const base = builds(fighterOf(FIGHTER, psiWarrior));
    // An unrelated optional feature granting the key on the Psi Warrior Fighter, before Psionic Power: Field stays manual.
    const unrelated = option(884, "optionalFeature", "Psychic Well", { metadata: { resources: [dice("psionic-energy-dice", "Psychic Well")] } });
    const substitute = take(unrelated, base, { classId: FIGHTER });
    expect(poolOf(substitute, FIGHTER, "psionic-energy-dice")).toBeDefined();
    const fieldOnSubstitute = take(field, substitute, { classId: FIGHTER });
    expect(named(fieldOnSubstitute, "Protective Field")[0].poolIds ?? []).toEqual([]);
    // Refresh of the consumer reads the same evidence.
    const refreshed = refreshPcOrigin(fieldOnSubstitute, `feature:${named(fieldOnSubstitute, "Protective Field")[0].id}`, field)!;
    expect(named(refreshed, "Protective Field")[0].poolIds ?? []).toEqual([]);
    // A class or subclass pool of the key is no Psionic Power either.
    for (const owner of [{ name: "Fighter", catalogId: 870 }, { name: psiWarrior.name, catalogId: psiWarrior.id }]) {
      const pooled: PcBuild = { ...base, pools: [{ id: "psi-own" as PcManualPoolId, label: "Psionic Energy Dice", capacity: 0,
        scaling: { kind: "table", by: "classLevel", table: [0, 0, 4], classId: FIGHTER }, source: owner, resourceKey: "psionic-energy-dice", recovery: [] }] };
      expect(named(take(field, pooled, { classId: FIGHTER }), "Protective Field")[0].poolIds ?? []).toEqual([]);
    }
    // An unparented consumer of the key (no subclass mark) never links, even beside the real Psionic Power.
    const real = take(psiPower, substitute, { classId: FIGHTER });
    const psi = real.pools.find(pool => pool.source.catalogId === psiPower.id)!;
    const loose = option(885, "optionalFeature", "Mind Spark", { metadata: cost("psionic-energy-dice") });
    expect(named(take(loose, real, { classId: FIGHTER }), "Mind Spark")[0].poolIds ?? []).toEqual([]);
    // Allowed: the bound consumer beside the bound Psionic Power links exactly that pool, never the substitute's.
    expect(named(take(field, real, { classId: FIGHTER }), "Protective Field")[0].poolIds).toEqual([psi.id]);
    // A Psionic Power whose subclass mark was stripped (a redacted preview) provides nothing: the preview fails closed.
    const redacted: PcBuild = { ...real, features: real.features.map(feature => feature.source.catalogId === psiPower.id
      ? { ...feature, source: { ...feature.source, applied: [] } } : feature) };
    expect(named(take(field, redacted, { classId: FIGHTER }), "Protective Field")[0].poolIds ?? []).toEqual([]);
  });

  test("02-R2: only the feature granted this exact pool owns it; an ungranted copy neither keeps nor restores it, a genuine overlap does", () => {
    const linked = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(linked, FIGHTER);
    // A second copy of Combat Superiority on the same Fighter, added directly (no grant): it holds no pool.
    const direct: PcFeature = { id: "feature-copy" as PcFeatureId, name: "Combat Superiority", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(superiority), superiority), choices: [], paragraphs: [] };
    const doubled = detachRemovedClasses(linked, { ...linked, features: [...linked.features, direct] }, entity);
    const [original, copy] = named(doubled, "Combat Superiority");
    expect(doubled.pools).toEqual([pool]);
    expect(copy.poolIds ?? []).toEqual([]);
    expect(named(doubled, "Ambush")[0].poolIds).toEqual([pool.id]);
    // The original removed, the pool still sent for Ambush (Build keeps a used pool) or omitted: retired with Ambush's link.
    for (const pools of [doubled.pools, []]) {
      const saved = detachRemovedClasses(doubled, { ...doubled, pools, features: doubled.features.filter(feature => feature.id !== original.id) }, entity);
      expect(saved.pools).toEqual([]);
      expect(named(saved, "Ambush")[0].poolIds ?? []).toEqual([]);
    }
    expect(withoutFeature(doubled, original.id).pools).toEqual([]);
    // A save that claims the ID for the copy is not a grant: the claim goes, and the pool retires with the original.
    const claimed = detachRemovedClasses(doubled, { ...doubled, features: doubled.features.filter(feature => feature.id !== original.id)
      .map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] } : feature) }, entity);
    expect(claimed.pools).toEqual([]);
    expect(named(claimed, "Combat Superiority")[0].poolIds ?? []).toEqual([]);
    // A genuine overlapping owner the locked build records (both copies hold the granted ID) keeps the pool and the link.
    const overlap: PcBuild = { ...doubled, features: doubled.features.map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] } : feature) };
    const survived = detachRemovedClasses(overlap, { ...overlap, features: overlap.features.filter(feature => feature.id !== original.id) }, entity);
    expect(survived.pools).toEqual([pool]);
    expect(named(survived, "Ambush")[0].poolIds).toEqual([pool.id]);
    expect(withoutFeature(overlap, original.id).pools).toEqual([pool]);
  });

  test("02-R2, R5 omitted definition: a claim with the shared pool left out is guarded too; manual conversion and overlap stay", () => {
    const linked = pickManeuvers(pickManeuvers(take(superiority, builds(fighterOf(FIGHTER)), { classId: FIGHTER }), FIGHTER, ambush), FIGHTER, trip);
    const pool = poolOf(linked, FIGHTER);
    const direct: PcFeature = { id: "feature-copy" as PcFeatureId, name: "Combat Superiority", category: "class", classId: FIGHTER,
      source: pcWithFeatureMarks(pcCatalogOrigin(superiority), superiority), choices: [], paragraphs: [] };
    const doubled = detachRemovedClasses(linked, { ...linked, features: [...linked.features, direct] }, entity);
    const [original, copy] = named(doubled, "Combat Superiority");
    const claim = (base: PcBuild, id: PcFeatureId) => base.features.map(feature => feature.id === id ? { ...feature, poolIds: [pool.id] } : feature);
    // R2: the original removed, the copy claims the ID and the definition is omitted: nothing restores the pool or keeps a link.
    for (const pools of [doubled.pools, []]) {
      const saved = detachRemovedClasses(doubled, { ...doubled, pools, features: claim(doubled, copy.id).filter(feature => feature.id !== original.id) }, entity);
      expect(saved.pools).toEqual([]);
      for (const name of ["Combat Superiority", "Ambush", "Trip Attack"]) expect(named(saved, name)[0].poolIds ?? []).toEqual([]);
    }
    // R5: Trip explicitly unlinked keeps no link it sends back, with the definition sent or omitted; Ambush keeps the pool.
    const tripId = named(doubled, "Trip Attack")[0].id;
    const unlinked = detachRemovedClasses(doubled, { ...doubled, features: doubled.features.map(feature => feature.id === tripId ? { ...feature, poolIds: [] } : feature) }, entity);
    expect(named(unlinked, "Trip Attack")[0].source.applied).toContain("unlinked.superiority-dice");
    for (const pools of [unlinked.pools, []]) {
      const saved = detachRemovedClasses(unlinked, { ...unlinked, pools, features: claim(unlinked, tripId) }, entity);
      expect(saved.pools).toEqual([pool]);
      expect(named(saved, "Trip Attack")[0].poolIds ?? []).toEqual([]);
      expect(named(saved, "Ambush")[0].poolIds).toEqual([pool.id]);
    }
    // A manual conversion in the same save keeps a link sent to it, also a new one.
    const manual: PcPoolDefinition = { ...pool, capacity: 4 };
    delete manual.scaling;
    const converted = detachRemovedClasses(unlinked, { ...unlinked, pools: [manual], features: claim(unlinked, tripId) }, entity);
    expect(converted.pools).toEqual([manual]);
    expect(named(converted, "Trip Attack")[0].poolIds).toEqual([pool.id]);
    // A genuine overlap the locked build records survives the original's removal with the definition omitted.
    const overlap: PcBuild = { ...doubled, features: claim(doubled, copy.id) };
    const survived = detachRemovedClasses(overlap, { ...overlap, pools: [], features: overlap.features.filter(feature => feature.id !== original.id) }, entity);
    expect(survived.pools).toEqual([pool]);
    expect(named(survived, "Ambush")[0].poolIds).toEqual([pool.id]);
    expect(named(survived, "Combat Superiority")[0].poolIds).toEqual([pool.id]);
  });

  test("02-R3: another key keeps class ownership; a sibling feature's counter neither steals nor drops a class link", () => {
    const classPool: PcPoolDefinition = { id: "runes-class" as PcManualPoolId, label: "Rune Charges", capacity: 0,
      scaling: { kind: "formula", by: "classLevel", factor: 2, classId: ID }, source: pcCatalogOrigin(runeguard), resourceKey: "runes", recovery: [] };
    const burst = option(1001, "classFeature", "Rune Burst", { level: 1, metadata: cost("runes") });
    const well = option(1002, "optionalFeature", "Rune Well", { metadata: { resources: [{ key: "runes", label: "Rune Well",
      capacity: { kind: "table", by: "classLevel", table: [2, 2, 2] }, recovery: [{ on: "long", kind: "all" }] }] } });
    const linked = take(burst, withClass(classOf(), { pools: [classPool] }), { classId: ID });
    expect(named(linked, "Rune Burst")[0].poolIds).toEqual([classPool.id]);
    const sibling = take(well, linked, { classId: ID });
    expect(sibling.pools).toHaveLength(2);
    expect(named(sibling, "Rune Burst")[0].poolIds).toEqual([classPool.id]);
    // Without the class pool the sibling's counter is no class resource: Rune Burst stays manual.
    const alone = take(burst, take(well, withClass(classOf()), { classId: ID }), { classId: ID });
    expect(named(alone, "Rune Burst")[0].poolIds ?? []).toEqual([]);
    // Removing the sibling keeps the class pool and its link.
    const gone = withoutFeature(sibling, named(sibling, "Rune Well")[0].id);
    expect(gone.pools).toEqual([classPool]);
    expect(named(detachRemovedClasses(sibling, gone, entity), "Rune Burst")[0].poolIds).toEqual([classPool.id]);
  });

  test("02-R4: a detached copy on Fighter A keeps its ID, links and spend; Fighter B gets its own grant once", () => {
    let build = pickManeuvers(take(superiority, builds(fighterOf(FIGHTER), fighterOf(SECOND)), { classId: FIGHTER }), FIGHTER, ambush);
    const pool = poolOf(build, FIGHTER);
    // Configure uses made A's dice manual: the server keeps the key and drops the scaling.
    const manual: PcPoolDefinition = { ...pool, capacity: 4 };
    delete manual.scaling;
    build = detachRemovedClasses(build, { ...build, pools: [manual] }, entity);
    expect(named(build, "Ambush")[0].poolIds).toEqual([pool.id]);
    const plan = resolveAcquirePlan(superiority, { build, entity, characterLevel: 6, classId: SECOND });
    expect(plan.lines.find(line => line.kind === "pool")?.alreadyPresent).toBeFalsy();
    build = take(superiority, build, { classId: SECOND });
    const second = poolOf(build, SECOND);
    expect(build.pools).toEqual([manual, second]);
    build = pickManeuvers(build, SECOND, trip);
    expect(named(build, "Trip Attack")[0].poolIds).toEqual([second.id]);
    expect(named(build, "Ambush")[0].poolIds).toEqual([pool.id]);
    // Replay of B's own grant adds nothing, scaled or detached; A's replay keeps its detached copy too.
    expect(take(superiority, build, { classId: SECOND }).pools).toEqual(build.pools);
    const bManual: PcPoolDefinition = { ...second, capacity: 4 };
    delete bManual.scaling;
    const bothManual = { ...build, pools: [manual, bManual] };
    expect(take(superiority, bothManual, { classId: SECOND }).pools).toEqual(bothManual.pools);
    expect(take(superiority, bothManual, { classId: FIGHTER }).pools).toEqual(bothManual.pools);
  });

  test("02-R5: a save never adds a shared-dice link itself; an unlink, a player's own counter and other keys behave as before", () => {
    let build = take(knifePower, psiBuild(), { classId: ROGUE });
    build = take(field, build, { classId: FIGHTER });
    const [psi, knife] = [poolOf(build, FIGHTER, "psionic-energy-dice"), poolOf(build, ROGUE, "psionic-energy-dice")];
    const fieldId = named(build, "Protective Field")[0].id;
    expect(named(build, "Protective Field")[0].poolIds).toEqual([psi.id]);
    const own: PcPoolDefinition = { id: "own" as PcManualPoolId, label: "Own", capacity: 2, source: { name: "Own" }, recovery: [] };
    const rune: PcPoolDefinition = { id: "rune-pool" as PcManualPoolId, label: "Runes", capacity: 0, scaling: { kind: "table", by: "classLevel", table: [1, 1, 1], classId: ROGUE },
      source: { name: "Rogue", catalogId: 895 }, resourceKey: "runes", recovery: [] };
    const sent = (base: PcBuild, poolIds: string[]): PcBuild => ({ ...base, pools: [...base.pools, own, rune],
      features: base.features.map(feature => feature.id === fieldId ? { ...feature, poolIds: poolIds as PcManualPoolId[] } : feature) });
    // The Rogue's dice added to Field's links go; its own new counter and a link to another key stay.
    const forged = detachRemovedClasses(build, sent(build, [psi.id, knife.id, own.id, rune.id]), entity);
    expect(named(forged, "Protective Field")[0].poolIds).toEqual([psi.id, own.id, rune.id]);
    // After Stop tracking, sending the link back is refused the same way; the unlink stays.
    const untracked = detachRemovedClasses(build, sent(build, []), entity);
    expect(named(untracked, "Protective Field")[0].source.applied).toContain("unlinked.psionic-energy-dice");
    const relinked = detachRemovedClasses(untracked, sent(untracked, [psi.id, knife.id]), entity);
    expect(named(relinked, "Protective Field")[0].poolIds).toEqual([]);
    // A brand-new feature sent with the dice starts with only what the reconcile links.
    const added = detachRemovedClasses(build, { ...build, features: [...build.features, { ...named(build, "Protective Field")[0], id: "feature-new" as PcFeatureId,
      poolIds: [knife.id] }] }, entity);
    expect(added.features.find(feature => feature.id === "feature-new")!.poolIds).toEqual([psi.id]);
    // An unchanged save keeps the held link.
    expect(detachRemovedClasses(build, build, entity)).toEqual(build);
  });
});

describe("one pool across classes (2014 Channel Divinity, character-rules C4-3)", () => {
  const CLERIC = "cleric" as PcClassId;
  const PALADIN = "paladin" as PcClassId;
  const channel = (table: number[], acrossClasses = true): PcCatalogMetadata => ({ resources: [{
    key: "channel-divinity", label: "Channel Divinity", recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
    capacity: { kind: "table", by: "classLevel", table, ...(acrossClasses ? { acrossClasses: true as const } : {}) },
  }] });
  const cleric = option(701, "class", "Cleric", { metadata: channel([0, 1, 1, 1, 1, 2]) });
  const paladin = option(702, "class", "Paladin", { metadata: channel([0, 0, 1]) });
  const turn = option(703, "classFeature", "Turn Undead", { metadata: { consumes: [{ resourceKey: "channel-divinity", amount: 1 }] } });
  const catalog = new Map([cleric, paladin, turn].map(entry => [entry.id, entry]));
  const of = (detail: PcCatalogOptionDetail, id: PcClassId, level: number) => classOf({ id, level, origin: { ...pcCatalogOrigin(detail), catalogId: detail.id, choices: [] } });
  const builds = (...classes: PcClass[]) => withClass(classes[0], { classes, levels: classRecords(...classes) });
  let made = 0;
  const take = (build: PcBuild, detail: PcCatalogOptionDetail, classId: PcClassId) => {
    const input = { build, entity, classId, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0) };
    return applyAcquireLines(detail, input, resolveAcquirePlan(detail, input).lines, { options: catalog, spells: new Map(), newId: prefix => `${prefix}-${made += 1}` }).build;
  };
  const levelled = (build: PcBuild, levels: Record<string, number>): PcBuild => {
    const classes = build.classes.map(entry => ({ ...entry, level: levels[entry.id] }));
    return { ...build, classes, levels: classRecords(...classes) };
  };
  const uses = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).pools.filter(pool => pool.label === "Channel Divinity").map(pool => pool.capacity);
  const both = () => take(take(take(builds(of(cleric, CLERIC, 6), of(paladin, PALADIN, 4)), cleric, CLERIC), paladin, PALADIN), turn, PALADIN);
  const plan = (build: PcBuild, fromLevel: number) => resolveChangePlan({ build, entity, play: initialPcPlayState() }, { kind: "removeLevels", fromLevel }, catalog);

  test("the second class joins, a replay adds nothing and the largest table counts", () => {
    const build = both();
    expect(build.pools).toHaveLength(1);
    expect(uses(build)).toEqual([2]);
    expect(uses(levelled(build, { cleric: 2, paladin: 4 }))).toEqual([1]);
    expect(build.features[0].poolIds).toEqual([build.pools[0].id]);
    expect(take(build, paladin, PALADIN).pools).toEqual(build.pools);
    expect(validatePcBuild(build)).toEqual([]);
    expect(validatePcBuild({ ...build, classes: build.classes.slice(0, 1), features: [] })).toContainEqual(expect.objectContaining({ field: "pools.scaling.sharers" }));
  });

  test("the shared counter pays for a feature of either class, and a second one of the same key for neither", () => {
    const build = take(both(), turn, CLERIC), [pool] = build.pools;
    const payers = (of: PcBuild) => of.features.map(feature => linkedPayer({ build: of, calculated: calculatePcSheet(entity, of, initialPcPlayState()) }, feature, "channel-divinity")?.id);
    expect(build.features.map(feature => feature.classId)).toEqual([PALADIN, CLERIC]);
    expect(payers(build)).toEqual([pool.id, pool.id]);
    const twin = { ...pool, id: "twin" as PcManualPoolId };
    expect(payers({ ...build, pools: [pool, twin], features: build.features.map(feature => ({ ...feature, poolIds: [pool.id, twin.id] })) })).toEqual([undefined, undefined]);
  });

  test("two pools saved before the classes shared one become one on Update of the second class, with the first's ID", () => {
    const old = (detail: PcCatalogOptionDetail, table: number[]) => ({ ...detail, metadata: channel(table, false) });
    const start = builds(of(cleric, CLERIC, 6), of(paladin, PALADIN, 4));
    const apart = take(take(take(start, old(cleric, [0, 1, 1, 1, 1, 2]), CLERIC), old(paladin, [0, 0, 1]), PALADIN), turn, PALADIN);
    expect(uses(apart)).toEqual([2, 1]);
    const first = refreshPcOrigin(apart, `class:${CLERIC}`, cleric)!;
    expect(uses(first)).toEqual([2, 1]);
    const second = refreshPcOrigin(first, `class:${PALADIN}`, paladin)!;
    expect(second.pools.map(pool => pool.id)).toEqual([apart.pools[0].id]);
    expect(second.features[0].poolIds).toEqual([apart.pools[0].id]);
    expect(uses(second)).toEqual([2]);
    // Update again changes nothing; an option that stops sharing takes its class out.
    expect(refreshPcOrigin(second, `class:${CLERIC}`, cleric)!.pools).toEqual(second.pools);
    const apartAgain = refreshPcOrigin(second, `class:${PALADIN}`, old(paladin, [0, 0, 1]))!;
    expect(apartAgain.pools[0].scaling).not.toHaveProperty("sharers");
    const renewed = refreshPcOrigin(second, `class:${PALADIN}`, { ...paladin, metadata: channel([0, 0, 3]) })!;
    expect(uses(renewed)).toEqual([3]);
  });

  test("Undo keeps the pool while a class still gives a use, hands it over with the class, and drops it with the last use", () => {
    const build = both();
    const [pool] = build.pools;
    expect(plan(build, 7).build.pools).toMatchObject([{ id: pool.id, scaling: { classId: CLERIC } }]);
    // The Cleric came second here, although its pool is the older one.
    const reversed = { ...build, classes: [...build.classes].reverse() };
    const swapped = { ...reversed, levels: classRecords(...reversed.classes), startingClassId: PALADIN };
    const left = plan(swapped, 5);
    expect(left.removes.filter(entry => entry.what === "pool")).toEqual([]);
    expect(left.build.pools).toMatchObject([{ id: pool.id, scaling: { classId: PALADIN } }]);
    // The save receives the stored source and settles it.
    expect(left.build.pools[0].source).toEqual(pool.source);
    const saved = detachRemovedClasses(swapped, { ...left.build, pools: [pool] }, entity);
    expect(saved.pools).toMatchObject([{ id: pool.id, source: { name: "Paladin", catalogId: paladin.id }, scaling: { classId: PALADIN } }]);
    expect(saved.features[0].poolIds).toEqual([pool.id]);
    expect(uses(saved)).toEqual([1]);
    expect(plan(swapped, 3).build.pools).toEqual([]);
  });

  // C4-3-R5: between the two halves of the move neither class gives a use.
  test("moving a level between the two classes keeps the pool the gaining class still fills", () => {
    const start = builds(of(cleric, CLERIC, 1), of(paladin, PALADIN, 3));
    // No feature pays from it: one that does would hold the pool by itself (`keepConsumedPools`).
    const build = { ...both(), classes: start.classes, levels: start.levels, features: [] };
    const move = (level: number) => resolveChangePlan({ build, entity, play: initialPcPlayState() }, { kind: "class", level, toClassId: CLERIC }, catalog);
    expect(uses(build)).toEqual([1]);
    expect(move(4).build.classes.map(entry => entry.level)).toEqual([2, 2]);
    expect(move(4).build.pools).toMatchObject([{ id: build.pools[0].id }]);
    expect(move(4).removes.filter(entry => entry.what === "pool")).toEqual([]);
  });

  // C4-3-R2: nothing would hand such a pool over when the class goes, so a later save would be refused.
  test("only a pool shared across classes can name sharers", () => {
    const build = both();
    const [pool] = build.pools;
    const scaling = { ...pool.scaling! } as Extract<NonNullable<typeof pool.scaling>, { kind: "table" }>;
    const refused = expect.objectContaining({ field: "pools.scaling.sharers" });
    expect(validatePcBuild({ ...build, pools: [{ ...pool, scaling: { ...scaling, by: "characterLevel" } }] })).toContainEqual(refused);
    delete scaling.acrossClasses;
    expect(validatePcBuild({ ...build, pools: [{ ...pool, scaling }] })).toContainEqual(refused);
  });

  test("a class whose link is replaced leaves the pool to the other", () => {
    const build = both();
    const replaced = { ...build, classes: build.classes.map(entry => entry.id === CLERIC ? { ...entry, origin: { name: "Wizard", catalogId: 799, choices: [] } } : entry) };
    expect(detachRemovedClasses(build, replaced, entity).pools).toMatchObject([{ id: build.pools[0].id, scaling: { classId: PALADIN } }]);
  });

  test("a pool made manual counts for both: the other class does not add one by itself", () => {
    const own = take(builds(of(cleric, CLERIC, 6), of(paladin, PALADIN, 4)), cleric, CLERIC);
    const manual = { ...own.pools[0], capacity: 2 };
    delete manual.scaling;
    const input = { build: { ...own, pools: [manual] }, characterLevel: 10, classId: PALADIN };
    expect(resolveAcquirePlan(paladin, input).lines.filter(line => line.kind === "pool")).toMatchObject([{ unticked: "choice" }]);
    // The 2024 option of the same key is another pool.
    const other = { ...paladin, metadata: channel([0, 0, 2], false) };
    expect(resolveAcquirePlan(other, input).lines.find(line => line.kind === "pool")).not.toHaveProperty("unticked");
    expect(uses(take(own, other, PALADIN))).toEqual([2, 2]);
  });

  test("a counter typed by hand keeps its place: neither class adds a second one by itself", () => {
    const own: PcPoolDefinition = { id: "pool-own" as PcManualPoolId, label: "Channel Divinity", capacity: 2, source: { name: "Cleric" }, recovery: [{ on: "short", kind: "all" }] };
    const build = { ...builds(of(cleric, CLERIC, 6), of(paladin, PALADIN, 4)), pools: [own] };
    for (const [detail, classId] of [[cleric, CLERIC], [paladin, PALADIN]] as const) {
      expect(resolveAcquirePlan(detail, { build, characterLevel: 10, classId }).lines.filter(line => line.kind === "pool")).toMatchObject([{ unticked: "choice" }]);
    }
  });
});
