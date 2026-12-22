import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogReference } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin, pcWithOriginAnswers } from "./origins.js";
import { pcPicksNowGranted, pcProgressionGrantIds, pcReconcileSpellGrants } from "./grants.js";
import { resolveAcquirePlan } from "./plan.js";
import { refreshPcOrigin, withoutFeature } from "./refresh.js";
import { applyAcquireLines } from "./apply.js";
import { calculatePcSheet, initialPcPlayState, reconcilePcPlayState } from "../pcSheet.js";
import { entity, option, runeguard, ID, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

// 05-R4/R5: an owner's progression picks stay its live family, less the optional features it grants outright (the 2014
// Way of the Four Elements' Elemental Attunement). Only visible grants of the pick's families count, and only for its
// progression picks.
describe("what an owner's progression picks leave out (05)", () => {
  const discipline = (id: number, name: string, families = ["ED"]) => option(id, "optionalFeature", name, { families });
  const attunement = discipline(901, "Elemental Attunement");
  const tradition = (references: PcCatalogReference[]) => option(900, "subclass", "Way of the Four Elements", { references });
  const pickAt = (level: number, families = ["ED"]) =>
    ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families }, level });
  const granted = { relation: "grant" as const, option: attunement, level: 3 };

  test.each([3, 6, 11, 17])("the level-%i pick leaves out the granted Elemental Attunement, before and after the grant's level", level => {
    expect([...pcProgressionGrantIds(tradition([granted]), pickAt(level))]).toEqual([901]);
  });

  test.each<[string, PcCatalogReference[], Parameters<typeof pcProgressionGrantIds>[1]]>([
    ["a hidden grant, which the read must not name", [{ ...granted, option: { ...attunement, hidden: true } }], pickAt(3)],
    ["a missing grant (no link)", [], pickAt(3)],
    ["a grant of another family", [{ ...granted, option: discipline(902, "Parry", ["MV:B"]) }], pickAt(3)],
    ["a discipline the owner only links or offers", [{ relation: "feature", option: attunement }, { relation: "mention", option: attunement }], pickAt(3)],
    ["a choice that is not a progression pick", [granted], { ...pickAt(3), key: "options-2" }],
    ["a feat progression", [granted], { kind: "feat", key: "featProgression-1-4", label: "Feats", count: 1, filter: { families: ["ED"] } }],
  ])("nothing is left out for %s", (_, references, choice) => {
    expect([...pcProgressionGrantIds(tradition(references), choice)]).toEqual([]);
  });
});

// 05-R4 final ruling (design §1): an explicit refresh to a version that grants a formerly picked discipline outright keeps the
// picked feature once as the grant, drops only that answer (reported), and reopens the free pick.
describe("refreshing a subclass that now grants a held pick (05-R4)", () => {
  const discipline = (id: number, name: string, families = ["ED"]) => option(id, "optionalFeature", name, { families });
  const [attunement, whip, fangs] = [discipline(901, "Elemental Attunement"), discipline(902, "Water Whip"), discipline(903, "Fangs of the Fire Snake")];
  const pickAt = (level: number) =>
    ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level });
  const tradition = (revision: number, references: PcCatalogReference[] = []) =>
    option(900, "subclass", "Way of the Four Elements", { revision, references, choices: [pickAt(3), pickAt(6)] });
  const granted = (level = 3, target = attunement): PcCatalogReference => ({ relation: "grant", option: target, level });
  const SUB = `subclass:${ID}` as const;
  const answer = (level: number, target: PcCatalogOptionDetail, key = `new-${target.id}`) =>
    ({ key: `optionalfeatureProgression-1-${level}`, selections: [{ key, label: target.name, catalogId: target.id }] });
  const picked = (id: string, target: PcCatalogOptionDetail, level: number, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: id as PcFeatureId, name: target.name, source: { name: target.name, catalogId: target.id, catalogRevision: 1 }, category: "class",
    level, classId: ID, acquiredAtLevel: level, from: { ref: SUB, choice: `optionalfeatureProgression-1-${level}` }, choices: [], paragraphs: [`${target.name}.`], ...patch,
  });
  /** Monk 6 on revision 1, with Attunement picked at 3 (renamed and annotated by the player) and Water Whip at 6. */
  const monk = (patch: Partial<PcClass> = {}, features: PcFeature[] = []): PcBuild => withClass(classOf({
    level: 6, subclass: { name: "Way of the Four Elements", catalogId: 900, catalogRevision: 1, choices: [answer(3, attunement), answer(6, whip)] }, ...patch,
  }), { features: [
    ...features, picked("f-att", attunement, 3, { name: "Wind and Wave", paragraphs: ["My own notes."], poolIds: [] }), picked("f-whip", whip, 6),
  ] });
  const plain = (build: PcBuild) => build.features.map(feature => [feature.id, feature.name, feature.level, feature.from?.choice ?? "grant"]);

  test("the picked feature stays once as the grant with its identity and edits; only its answer goes and the free pick reopens", () => {
    const before = monk();
    const next = tradition(2, [granted()]);
    expect(pcPicksNowGranted(before, SUB, next)).toEqual([{
      choiceKey: "optionalfeatureProgression-1-3", selection: answer(3, attunement).selections[0], featureId: "f-att", level: 3,
      message: "Elemental Disciplines: Way of the Four Elements now grants Elemental Attunement, which stays as that grant and no longer counts as a pick. Choose another.",
    }]);
    const after = refreshPcOrigin(before, SUB, next)!;
    expect(after.classes[0].subclass).toMatchObject({ catalogRevision: 2, choices: [answer(6, whip)] });
    expect(plain(after)).toEqual([["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"]]);
    expect(after.features[0]).toEqual({ ...before.features[0], from: undefined });
    expect(after.features[0]).not.toHaveProperty("from");

    // The plan holds the grant (no second copy) and asks the level-3 pick again, without Attunement.
    const lines = resolveAcquirePlan(next, { build: after, entity, classId: ID, characterLevel: 6, selections: after.classes[0].subclass?.choices }).lines;
    expect(lines.find(line => line.key === "900:feature:901")).toMatchObject({ alreadyPresent: true, level: 3 });
    expect(lines.filter(line => line.apply?.kind === "feature" && !line.alreadyPresent)).toEqual([]);
    expect(lines.find(line => line.key === "900:feature:choice.optionalfeatureProgression-1-3")).toMatchObject({ unticked: "choice" });
    expect(lines.find(line => line.key === "900:feature:choice.optionalfeatureProgression-1-6")).toBeUndefined();

    // A repeat refresh finds nothing more to do and adds nothing.
    expect(pcPicksNowGranted(after, SUB, next)).toEqual([]);
    expect(refreshPcOrigin(after, SUB, next)).toEqual(after);

    // A different discipline then answers level 3 as a pick of its own.
    const answered = acquireWith(next, pcWithOriginAnswers(after, SUB, [answer(3, fangs)]), [fangs, attunement, whip]);
    expect(plain(answered)).toEqual([["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"],
      [expect.any(String), "Fangs of the Fire Snake", 3, "optionalfeatureProgression-1-3"]]);
  });

  test("another answer in the same choice stays, and the class's own same-keyed pick and an independent copy are untouched", () => {
    const own = picked("f-own", attunement, 3, { from: { ref: `class:${ID}`, choice: "optionalfeatureProgression-1-3" } });
    const loose = { ...picked("f-loose", attunement, 3), from: undefined, classId: undefined };
    const before = monk({
      origin: { name: "Monk", catalogId: 10, choices: [answer(3, attunement, "own")] },
      subclass: { name: "Way of the Four Elements", catalogId: 900, catalogRevision: 1, choices: [
        { key: "optionalfeatureProgression-1-3", selections: [answer(3, fangs).selections[0], answer(3, attunement).selections[0]] }, answer(6, whip)] },
    }, [own, loose, picked("f-fangs", fangs, 3)]);
    const after = refreshPcOrigin(before, SUB, { ...tradition(2, [granted()]), choices: [{ ...pickAt(3), count: 2 }, pickAt(6)] })!;
    expect(after.classes[0].subclass?.choices).toEqual([{ key: "optionalfeatureProgression-1-3", selections: [answer(3, fangs).selections[0]] }, answer(6, whip)]);
    expect(after.classes[0].origin.choices).toEqual([answer(3, attunement, "own")]);
    // The class's own pick and the independent copy come first, so a match by catalog ID alone would take one of them.
    expect(plain(after)).toEqual([["f-own", "Elemental Attunement", 3, "optionalfeatureProgression-1-3"], ["f-loose", "Elemental Attunement", 3, "grant"],
      ["f-fangs", "Fangs of the Fire Snake", 3, "optionalfeatureProgression-1-3"],
      ["f-att", "Wind and Wave", 3, "grant"], ["f-whip", "Water Whip", 6, "optionalfeatureProgression-1-6"]]);
    expect(after.features.find(feature => feature.id === "f-loose")).toEqual(loose);
  });

  test.each<[string, PcCatalogReference[], Partial<PcClass>?]>([
    ["a hidden grant", [{ ...granted(), option: { ...attunement, hidden: true } }]],
    ["no grant (a missing target)", []],
    ["a grant the class has not reached", [granted(11)]],
    ["a grant of another family", [granted(3, discipline(901, "Elemental Attunement", ["MV:B"]))]],
    ["another option of the same name", [granted(3, discipline(950, "Elemental Attunement"))]],
    ["a feature link only", [{ relation: "feature", option: attunement, level: 3 }]],
  ])("%s keeps the pick and its answer", (_, references) => {
    const before = monk();
    expect(pcPicksNowGranted(before, SUB, tradition(2, references))).toEqual([]);
    const after = refreshPcOrigin(before, SUB, tradition(2, references))!;
    expect(after.classes[0].subclass?.choices).toEqual(before.classes[0].subclass?.choices);
    expect(after.features).toEqual(before.features);
  });

  test("a grant at an earlier level than the pick places the kept feature at the grant's level", () => {
    const after = refreshPcOrigin(monk(), SUB, tradition(2, [granted(3, whip)]))!;
    expect(after.classes[0].subclass?.choices).toEqual([answer(3, attunement)]);
    expect(plain(after)).toEqual([["f-att", "Wind and Wave", 3, "optionalfeatureProgression-1-3"], ["f-whip", "Water Whip", 3, "grant"]]);
  });

  function acquireWith(detail: PcCatalogOptionDetail, build: PcBuild, targets: PcCatalogOptionDetail[]): PcBuild {
    const input = { build, entity, classId: ID, characterLevel: 6, selections: build.classes[0].subclass?.choices };
    const { lines } = resolveAcquirePlan(detail, input);
    let next = 0;
    return applyAcquireLines(detail, input, lines, {
      options: new Map([detail, ...targets].map(entry => [entry.id, entry])), spells: new Map(), newId: prefix => `${prefix}-new-${next += 1}`,
    }).build;
  }
});

describe("spell packages and their daily allowances", () => {
  const daily = { uses: 1, per: "group", recovery: "long" } as const;
  const spellGrant = { groupId: "drow", levelBasis: "characterLevel", daily, withSlot: false } as const;
  const each = { ...spellGrant, daily: { ...daily, per: "spell" as const } };
  const lineage = option(561, "lineage", "Drow", {
    metadata: {
      spellGroups: [{ id: "drow", label: "Drow Magic", ability: "cha" }],
      spellSuggestions: [
        { name: "Faerie Fire", source: "XPHB", mode: "innate", level: 3, spellGrant },
        { name: "Darkness", source: "XPHB", mode: "innate", level: 5, spellGrant },
        { name: "Shield", source: "XPHB", mode: "innate", level: 3, spellGrant: each },
        { name: "Fog Cloud", source: "XPHB", mode: "prepared", level: 3, spellGrant },
        { name: "Jump", source: "XPHB", mode: "innate", spellGrant: { groupId: "drow" } },
      ],
    },
    choices: [
      { key: "shared", kind: "spell", count: 1, filter: {}, label: "Pick", mode: "innate", level: 3, spellGrant },
      { key: "each", kind: "spell", count: 2, filter: {}, label: "Pick", mode: "innate", level: 3, spellGrant: each },
    ],
  });
  const selections = [
    { key: "shared", selections: [{ key: "one", label: "Charm", spellId: 90 }] },
    { key: "each", selections: [{ key: "two", label: "Blur", spellId: 91 }, { key: "three", label: "Hold", spellId: 92 }] },
  ];

  const [fire, darkness] = lineage.metadata.spellSuggestions!.slice(0, 2).map(spell => ({ ...spell, spellGrant: each }));
  const drow = (spellSuggestions: PcCatalogMetadata["spellSuggestions"], revision = 2) => ({
    ...lineage, revision, choices: [], metadata: { ...lineage.metadata, spellSuggestions },
  });
  const fighter = withClass(classOf({ origin: { name: "Fighter", choices: [] }, level: 5 }));
  const held = acquire(drow([fire, darkness], 1), fighter).build;
  const ref = `feature:${held.features[0].id}` as const;
  const [light, dark] = held.spellSources[0].spells;
  const spent = { ...initialPcPlayState(), spent: { [light.freeUsePoolId!]: 1, [dark.freeUsePoolId!]: 1 } };

  test("refresh keeps Darkness and its spent use when the unlock moves from 5 to 3, even after losing two levels", () => {
    const refreshed = refreshPcOrigin(held, ref, drow([fire, { ...darkness, level: 3 }]))!;
    expect(refreshed.spellSources[0].spells).toEqual([light, dark]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual(spent.spent);
    const third = { ...fighter.classes[0], level: 3 };
    const lowered = pcReconcileSpellGrants(refreshed, { ...refreshed, classes: [third], levels: classRecords(third) });
    expect(lowered.spellSources[0].spells).toEqual([light, dark]);
  });

  test("refresh moves Darkness from its own allowance to the revised daily list and back", () => {
    const shared = { ...spellGrant, withSlot: true, daily: { ...daily, uses: 2 } };
    const revised = drow([fire, { ...darkness, spellGrant: shared }]);
    const refreshed = refreshPcOrigin(held, ref, revised)!;
    const pool = acquire(revised, fighter).build.spellSources[0].spells[1].freeUsePoolId!;
    expect(pool).not.toBe(dark.freeUsePoolId);
    expect(refreshed.spellSources[0].spells).toEqual([light, { ...dark, freeUsePoolId: pool, withSlot: true }]);
    expect(refreshed.pools).toMatchObject([{ id: light.freeUsePoolId }, { id: pool, capacity: 2 }]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual({ [light.freeUsePoolId!]: 1 });
    const separate = refreshPcOrigin(refreshed, ref, drow([fire, darkness], 3))!;
    expect(separate.spellSources[0].spells).toEqual([light, dark]);
  });

  test.each([
    ["withdrawn", [fire]],
    ["no longer reached", [fire, { ...darkness, level: 6 }]],
    ["offered from another source", [fire, { ...darkness, source: "PHB" }]],
  ] as const)("refresh releases only Darkness and its allowance when it is %s", (_, offers) => {
    const refreshed = refreshPcOrigin(held, ref, drow([...offers]))!;
    expect(refreshed.spellSources[0].spells).toEqual([light]);
    expect(refreshed.pools).toMatchObject([{ id: light.freeUsePoolId }]);
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual({ [light.freeUsePoolId!]: 1 });
  });

  test("a second grant of Darkness unlocks independently without duplicating the same offer", () => {
    const early = { ...darkness, level: 3, spellGrant };
    const repeated = drow([darkness, early, early]);
    const third = withClass({ ...fighter.classes[0], level: 3 });
    const taken = acquire(repeated, third).build;
    expect(taken.spellSources[0].spells).toHaveLength(1);
    const fifth = { ...taken, classes: fighter.classes, levels: fighter.levels };
    const lines = resolveAcquirePlan(repeated, { build: fifth, characterLevel: 5 }).lines.filter(line => line.kind === "spell");
    expect(lines.map(line => [line.level, !!line.alreadyPresent])).toEqual([[5, false], [3, true]]);
  });

  test("an unlock, mode and owner scope one list, while each selected spell has its own allowance", () => {
    const early = acquire(lineage, withClass(), { selections }).build;
    expect(early.spellSources[0].spells.map(spell => spell.name)).not.toContain("Darkness");
    const fifth = classOf({ level: 5 });
    const build = acquire(lineage, { ...early, classes: [fifth], levels: classRecords(fifth) }).build;
    const [source] = build.spellSources;
    const pool = (name: string) => source.spells.find(spell => spell.name === name)!.freeUsePoolId;
    expect(source.ability).toBe("cha");
    expect(pool("Charm")).toBe(pool("Faerie Fire"));
    expect(pool("Jump")).toBeUndefined();
    expect(source.spells.find(spell => spell.name === "Jump")?.atWill).toBeUndefined();
    const uses = ["Faerie Fire", "Darkness", "Shield", "Fog Cloud", "Blur", "Hold"].map(pool);
    expect(new Set(uses).size).toBe(6);
    expect(new Set(build.pools.map(entry => entry.id))).toEqual(new Set(uses));
    const second = { ...build.features[0], id: "second" as PcFeatureId, source: { name: lineage.name, catalogId: lineage.id } };
    const both = acquire(lineage, { ...build, features: [...build.features, second] }, { featureId: second.id, characterLevel: 5 }).build;
    expect(both.spellSources).toHaveLength(2);
    expect(both.pools).toHaveLength(12);
    const refreshed = refreshPcOrigin(both, `feature:${second.id}`, { ...lineage, revision: 2,
      metadata: { ...lineage.metadata, spellGroups: [{ id: "drow", label: "Drow Magic", ability: "wis" }] },
    })!;
    expect(refreshed.spellSources[0]).toEqual(source);
    expect(refreshed.pools.filter(row => uses.includes(row.id))).toEqual(build.pools);
    expect(refreshed.spellSources[1]).toMatchObject({ ability: "wis", origin: { catalogRevision: 2 } });
  });
});

describe("slot-level grants", () => {
  const casting = (progression: "full" | "half" | "pact") => ({ spellcasting: { ability: "int" as const, progression, preparation: "prepared" as const, countByLevel: [2, 3, 4, 5, 6, 7] } });
  const gift = option(720, "feat", "Abjuration Adept", {
    metadata: {
      spellGroups: [{ id: "abj", label: "Abjuration", ability: "int" }],
      spellSuggestions: [1, 2].map(rank => ({
        name: rank === 1 ? "Shield" : "Lesser Restoration", source: "XPHB", mode: "prepared" as const, level: rank,
        spellGrant: { groupId: "abj", levelBasis: "slotLevel" as const },
      })),
    },
  });
  const caster = (progression: "full" | "half" | "pact", level: number, patch: Partial<PcClass> = {}) =>
    classOf({ level, rules: casting(progression), ...patch });
  const feature: PcFeature = { id: "gift" as PcFeatureId, name: gift.name, category: "feat", choices: [], paragraphs: [], source: { name: gift.name, catalogId: gift.id } };
  const held = (...classes: PcClass[]) => withClass(classes[0], { classes, features: [feature] });
  const offered = (build: PcBuild) => resolveAcquirePlan(gift, {
    build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), featureId: feature.id,
  }).lines.filter(line => line.kind === "spell" && !line.alreadyPresent).map(line => line.label);
  const names = (build: PcBuild) => build.spellSources.flatMap(source => source.spells.map(spell => spell.name));
  const take = (build: PcBuild) => acquire(gift, build, { featureId: feature.id }).build;
  const other = caster("half", 1, { id: "second" as PcClassId, origin: { name: "Warden", catalogId: 99, choices: [] } });

  test.each([
    ["a full caster below the rank", [caster("full", 2)], ["Shield"]],
    ["a full caster at the rank", [caster("full", 3)], ["Shield", "Lesser Restoration"]],
    ["a half caster below the rank", [caster("half", 4)], ["Shield"]],
    ["a half caster at the rank", [caster("half", 5)], ["Shield", "Lesser Restoration"]],
    ["pact slots below the rank", [caster("pact", 2)], ["Shield"]],
    ["pact slots at the rank", [caster("pact", 3)], ["Shield", "Lesser Restoration"]],
    ["shared multiclass slots that reach the rank no single class does", [caster("full", 2), { ...other, level: 2 }], ["Shield", "Lesser Restoration"]],
    ["no slots at all", [classOf({ level: 5 })], []],
  ])("%s", (_, classes, expected) => expect(offered(held(...classes))).toEqual(expected));

  test.each(["full", "half", "pact"] as const)("lowering a %s caster below the rank removes only that copy, and regaining it offers it once", progression => {
    const [below, at] = progression === "half" ? [4, 5] : [2, 3];
    const independent: PcSpellSource = { id: "own" as PcSpellSourceId, origin: { name: "Typed" }, spells: [
      { id: "typed" as PcSpellId, name: "Lesser Restoration", level: 2, availability: "learned" },
    ] };
    const reached = take({ ...held(caster(progression, at)), spellSources: [independent] });
    const lowered = pcReconcileSpellGrants(reached, { ...reached, classes: [caster(progression, below)], levels: classRecords(caster(progression, below)) });
    expect(names(lowered).sort()).toEqual(["Lesser Restoration", "Shield"]);
    expect(lowered.spellSources.find(source => source.id === "own")).toEqual(independent);
    const refreshed = refreshPcOrigin(lowered, `feature:${feature.id}`, gift)!;
    expect(refreshed.spellSources).toEqual(lowered.spellSources);
    expect(offered(refreshed)).toEqual([]);
    const regained = { ...refreshed, classes: [caster(progression, at)], levels: classRecords(caster(progression, at)) };
    expect(offered(regained)).toEqual(["Lesser Restoration"]);
    const again = take(regained);
    expect(names(again).sort()).toEqual(["Lesser Restoration", "Lesser Restoration", "Shield"]);
    expect(offered(again)).toEqual([]);
  });

  test("lowering shared multiclass slots below the rank removes only that copy, and regaining them offers it once", () => {
    const classes = (second: number) => [caster("full", 2), { ...other, level: second }];
    const at = (build: PcBuild, second: number): PcBuild => ({ ...build, classes: classes(second), levels: classRecords(...classes(second)) });
    const reached = take(held(...classes(2)));
    const lowered = pcReconcileSpellGrants(reached, at(reached, 1));
    expect(names(lowered)).toEqual(["Shield"]);
    expect(offered(lowered)).toEqual([]);
    const regained = at(lowered, 2);
    expect(offered(regained)).toEqual(["Lesser Restoration"]);
    const again = take(regained);
    expect(names(again).sort()).toEqual(["Lesser Restoration", "Shield"]);
    expect(offered(again)).toEqual([]);
  });

  test("a slot grant's line carries no level, since its rank is not a character level", () => {
    const { lines } = resolveAcquirePlan(gift, { build: held(caster("full", 3)), entity, characterLevel: 3, featureId: feature.id });
    expect(lines.filter(line => line.kind === "spell").map(line => line.level)).toEqual([undefined, undefined]);
  });
});

describe("payments on acquired spells", () => {
  const group = { id: "spells-1", label: "Spells", ability: "wis" } as const;
  const grant = { groupId: group.id, levelBasis: "classLevel", withSlot: false } as const;
  const view = (build: PcBuild) => calculatePcSheet(entity, build, initialPcPlayState()).spells;

  test("a noncaster's subclass pays from its own acquired points and loses the spell below the unlock", () => {
    const monk = option(10, "class", "Monk", { metadata: { resources: [
      { key: "focus-points", label: "Focus Points", capacity: { kind: "formula", by: "classLevel", factor: 1 }, recovery: [{ on: "short", kind: "all" }] },
    ] } });
    const terms = { kind: "resource", resourceKey: "focus-points", amount: 1 } as const;
    const shadow = option(61, "subclass", "Shadow", { parent: monk, metadata: {
      spellGroups: [group], spellSuggestions: [{ name: "Darkness", source: "XPHB", level: 3, mode: "innate", spellGrant: { ...grant, terms } }],
    } });
    const entry = classOf({ origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(shadow) });
    const base = acquire(monk, withClass(entry), { classId: ID }).build;
    const linked = acquire(shadow, base, { classId: ID }).build;
    const [pool] = base.pools;
    expect(linked.pools).toEqual([pool]);
    expect(linked.spellSources[0].classId).toBeUndefined();
    expect(view(linked)).toMatchObject([{ eligible: true, ability: "wis", binding: { ...terms, classId: ID }, rights: { poolId: pool.id } }]);
    expect(view(linked)[0].freeUsePoolId).toBeUndefined();
    const changed = { ...linked.classes[0], origin: pcBuildOrigin(option(77, "class", "Fighter")) };
    expect(view(pcReconcileSpellGrants(linked, { ...linked, classes: [changed] }))).toEqual([]);
    const manual = { ...pool, scaling: undefined };
    expect(view({ ...linked, pools: [manual] })[0].rights?.poolId).toBeUndefined();
    const lower = { ...linked.classes[0], level: 2 };
    const undo = pcReconcileSpellGrants(linked, { ...linked, classes: [lower], levels: classRecords(lower) });
    expect(view(undo)).toEqual([]);
    expect(reconcilePcPlayState(undo, { ...initialPcPlayState(), spent: { [pool.id]: 2 } }).spent).toEqual({ [pool.id]: 2 });
    expect(fresh(shadow, undo, { classId: ID }).some(line => line.kind === "spell")).toBe(false);
  });

  test("Wild Heart grants rituals at its own levels and a separate manual copy survives removal", () => {
    const wild = option(63, "subclassFeature", "Animal Speaker", { parent: runeguard, metadata: {
      spellGroups: [group], spellSuggestions: [
        { name: "Beast Sense", level: 3 }, { name: "Commune with Nature", level: 10 },
      ].map(spell => ({ ...spell, source: "XPHB", mode: "innate", spellGrant: { ...grant, terms: { kind: "ritual" } } })),
    } });
    const linked = acquire(wild, withClass()).build;
    expect(linked.features[0].classId).toBe(ID);
    expect(view(linked)).toMatchObject([{ name: "Beast Sense", ability: "wis", eligible: true, rights: { ritual: true, atWill: false, withSlot: false } }]);
    const manual = { id: "mine" as PcSpellId, name: "Beast Sense", level: 2, availability: "preparable" as const };
    linked.spellSources[0].spells.push(manual);
    const removed = withoutFeature(linked, linked.features[0].id);
    expect(removed.spellSources[0].featureId).toBeUndefined();
    expect(removed.spellSources[0].spells).toEqual([manual]);
  });

  test("Consult the Spirits shares one use per owner through sibling withdrawal and removal", () => {
    const terms = { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "group", bucketId: "consult-the-spirits" } as const;
    const guardian = option(62, "subclass", "Spiritual Guardian", { metadata: {
      spellGroups: [group], spellSuggestions: ["Augury", "Clairvoyance"].map(name =>
        ({ name, source: "XPHB", level: 10, mode: "innate", spellGrant: { ...grant, terms } })),
    } });
    const first = classOf({ level: 10, subclass: pcBuildOrigin(guardian) });
    const second = { ...first, id: "other" as PcClassId };
    const one = acquire(guardian, withClass(first, { classes: [first, second] }), { classId: ID }).build;
    const both = acquire(guardian, one, { classId: second.id }).build;
    const [pool, other] = both.pools;
    expect(pool.id).not.toBe(other.id);
    expect(view(both).map(spell => spell.rights?.poolId)).toEqual([pool.id, pool.id, other.id, other.id]);
    const held = view(both)[1].id;
    const spent = { ...initialPcPlayState(), spent: { [pool.id]: 1, [other.id]: 1 } };
    const refreshed = refreshPcOrigin(both, `subclass:${ID}`, {
      ...guardian, revision: 2, metadata: { ...guardian.metadata, spellSuggestions: guardian.metadata.spellSuggestions!.slice(1) },
    })!;
    expect(view(refreshed).map(spell => spell.id)).toEqual([held, ...view(both).slice(2).map(spell => spell.id)]);
    expect(view(refreshed)[0]).toMatchObject({ binding: { ...terms, poolId: pool.id, withSlot: false }, rights: { ritual: false } });
    expect(reconcilePcPlayState(refreshed, spent).spent).toEqual(spent.spent);
    const removed = pcReconcileSpellGrants(refreshed, { ...refreshed, classes: refreshed.classes.slice(1) });
    expect(removed.pools).toEqual([other]);
    expect(reconcilePcPlayState(removed, spent).spent).toEqual({ [other.id]: 1 });
  });
});
