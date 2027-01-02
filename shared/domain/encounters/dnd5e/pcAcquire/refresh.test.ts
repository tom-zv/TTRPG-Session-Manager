import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureId, PcOriginRef, PcManualPoolId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcCatalogOrigin, pcOwningClassId } from "./origins.js";
import { pcWithOptionMarks } from "./marks.js";
import { pcWithFeatureMarks } from "./pools.js";
import { pcAcquireChoices } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { detachRemovedClasses, pcUnlistedSpells, refreshPcOrigin, pcWithoutLostArmorFormula } from "./refresh.js";
import { applyAcquireLines } from "./apply.js";
import { calculatePcSheet, initialPcPlayState, validatePcBuild } from "../pcSheet.js";
import { pcSpellMatchesStartsAs, pcStartingSpell } from "../pcSpellGrants.js";
import { PC_ARMOR_FORMULAS, pcDerivedSize, pcHitPointBonus, pcVitalEffects } from "../pcVitals.js";
import { entity, option, gains, runes, rules, runeguard, ID, classOf, withClass, acquire, fresh } from "./fixtures.testSupport.js";

describe("refreshing an origin", () => {
  const changed = { ...runeguard, revision: 2, metadata: {
    ...rules, hitDie: { count: 1, faces: 10 as const }, spellcasting: { ...rules.spellcasting!, progression: "full" as const },
    resources: [{ ...rules.resources![0], capacity: { kind: "formula" as const, by: "classLevel" as const, factor: 3 } }],
  } };

  test("a class takes the new die, casting and formula, and a pool the player made manual keeps its number", () => {
    const { build } = acquire(runeguard, withClass(), { classId: ID });
    const refreshed = refreshPcOrigin(build, `class:${ID}`, changed)!;
    expect(refreshed.classes[0]).toMatchObject({ hitDie: 10, origin: { catalogRevision: 2 }, rules: { spellcasting: { progression: "full" } } });
    expect(refreshed.pools[0]).toMatchObject({ scaling: { factor: 3, classId: ID }, source: { catalogRevision: 2 } });
    expect(refreshed.spellSources[0].origin.catalogRevision).toBe(2);

    const manual = { ...build, pools: build.pools.map(pool => ({ ...pool, capacity: 5, scaling: undefined })) };
    expect(refreshPcOrigin(manual, `class:${ID}`, changed)!.pools[0]).toMatchObject({ capacity: 5, scaling: undefined, source: { catalogRevision: 2 } });
  });

  test("a feature's custom text and name stay beside the new acquired text", () => {
    const feature = acquire(runes, withClass(), { classId: ID }).build.features[0];
    const custom: PcFeature = { ...feature, name: "My Runes", paragraphs: ["Our rule."], sourceParagraphs: feature.paragraphs };
    const next = { ...runes, name: "Runes", revision: 2, sections: [{ text: "New rules." }] };
    const refresh = (entry: PcFeature) => refreshPcOrigin(withClass(classOf(), { features: [entry] }), `feature:${entry.id}`, next)!.features[0];
    expect(refresh(custom)).toMatchObject({ name: "My Runes", paragraphs: ["Our rule."], sourceParagraphs: ["New rules."] });
    expect(refresh(feature)).toMatchObject({ name: "Runes", paragraphs: ["New rules."] });
  });

  test("a custom text the option now says itself is no longer custom, links or not", () => {
    const feature = acquire(runes, withClass(), { classId: ID }).build.features[0];
    const custom: PcFeature = { ...feature, paragraphs: ["Take the Dodge action."], sourceParagraphs: feature.paragraphs };
    const next = { ...runes, revision: 2, sections: [{ text: "Take the {@rule Dodge|XPHB|action} action." }] };
    const refreshed = refreshPcOrigin(withClass(classOf(), { features: [custom] }), `feature:${custom.id}`, next)!.features[0];
    expect(refreshed.paragraphs).toEqual(["Take the {@rule Dodge|XPHB|action} action."]);
    expect(refreshed).not.toHaveProperty("sourceParagraphs");
  });

  test("refreshing Fighter keeps its subclass casting snapshot", () => {
    const fighter = option(60, "class", "Fighter", { metadata: { hitDie: { count: 1, faces: 10 } } });
    const build = withClass(classOf({ origin: { name: "Fighter", catalogId: 60, choices: [] }, subclass: { name: "Eldritch Knight" },
      rules: { subclassSpellcasting: { progression: "third", preparation: "known", ability: "int" } } }));
    const refreshed = refreshPcOrigin(build, `class:${ID}`, fighter)!;
    expect(calculatePcSheet(entity, refreshed, initialPcPlayState()).effectiveCasterLevel).toBe(1);
  });
});

test.each([["the one class that holds its parent", false], ["no class where two hold it", true], ["no class where none does", undefined]] as const)("Update links a feature that converts spell slots to %s", (_whose, second) => {
  const font = option(61, "classFeature", "Font of Magic", { level: 2, parent: runeguard, metadata: { slotConversion: { resourceKey: "runes", slot: "create", costs: [{ points: 2 }] } } });
  const origin = second === undefined ? { name: "Runeguard" } : { name: "Runeguard", catalogId: runeguard.id, choices: [] };
  const held = classOf({ origin });
  const classes = second ? [held, { ...held, id: "second" as PcClassId }] : [held];
  const feature: PcFeature = { id: "font" as PcFeatureId, name: font.name, category: "class", source: pcCatalogOrigin(font), choices: [], paragraphs: [] };
  const [updated] = refreshPcOrigin(withClass(held, { classes, features: [feature] }), `feature:${feature.id}`, font)!.features;
  expect(updated.classId).toBe(second === false ? held.id : undefined);
  expect(updated.source.applied).toEqual(["effect.slotConversion=runes:create:2"]);
});

test("removing a class removes its acquired uses, keeps the player's own at their last maximum, and leaves a valid build", () => {
  const { build: acquired } = acquire(runeguard, withClass(), { classId: ID });
  const own = { id: "own" as PcManualPoolId, label: "Own", capacity: 1, source: { name: "House rule" }, recovery: [],
    scaling: { kind: "formula" as const, by: "classLevel" as const, factor: 1, ability: "wis" as const, classId: ID } };
  const before = { ...acquired, pools: [...acquired.pools, own] };
  const after = detachRemovedClasses(before, { ...before, classes: [], levels: [] }, entity);
  expect(validatePcBuild(after)).toEqual([]);
  expect(after.pools).toEqual([{ id: "own", label: "Own", capacity: 6, source: { name: "House rule" }, recovery: [] }]);
  expect(after.spellSources).toHaveLength(1);
});

describe("a feature and a spell that use a built-in pool the change takes away", () => {
  const wizard = option(70, "class", "Wizard", { metadata: {
    hitDie: { count: 1, faces: 6 }, spellcasting: { ability: "int", progression: "full", preparation: "prepared" },
  } });
  const uses = `arcane-recovery:${ID}` as const;
  const build = withClass(classOf({ origin: { name: "Wizard", catalogId: 70, choices: [] }, rulesClass: "wizard", hitDie: 6 }), {
    features: [{ id: "recovery" as PcFeatureId, name: "Arcane Recovery", source: { name: "Wizard" }, category: "class", choices: [], paragraphs: [],
      poolIds: [uses, "slot:1", "own" as PcManualPoolId] }],
    pools: [{ id: "own" as PcManualPoolId, label: "Own", capacity: 1, source: { name: "House rule" }, recovery: [] }],
    spellSources: [{ id: "book" as PcSpellSourceId, origin: { name: "Wizard" }, classId: ID,
      spells: [{ id: "shield" as PcSpellId, name: "Shield", level: 1, availability: "preparable", freeUsePoolId: uses }] }],
  });

  test.each<[string, (before: PcBuild) => PcBuild, string[]]>([
    ["levelling up with the class's rules", before => acquire(wizard, { ...before, classes: [{ ...before.classes[0], level: 4 }], levels: classRecords({ id: ID, level: 4 }) }, { classId: ID }).build, ["slot:1", "own"]],
    ["refreshing the class", before => refreshPcOrigin(before, `class:${ID}`, wizard)!, ["slot:1", "own"]],
    ["removing the class", before => detachRemovedClasses(before, { ...before, classes: [], levels: [] }, entity), ["own"]],
  ])("%s leaves a valid build with the links that still work", (_, change, links) => {
    expect(validatePcBuild(build)).toEqual([]);
    const after = change(build);
    expect(validatePcBuild(after)).toEqual([]);
    expect(after.features[0].poolIds).toEqual(links);
    expect(after.spellSources[0].spells).toEqual([{ id: "shield", name: "Shield", level: 1, availability: "preparable" }]);
  });

  test("refresh takes the catalog capability even after a rename and removes only the lost tracker on revocation", () => {
    const renamed = { ...wizard, name: "Hedge Mage", metadata: { ...wizard.metadata, arcaneRecovery: true } };
    const learned = acquire(renamed, build, { classId: ID }).build;
    const kept = refreshPcOrigin(learned, `class:${ID}`, renamed)!;
    expect(kept.features[0].poolIds).toEqual([uses, "slot:1", "own"]);
    expect(kept.spellSources[0].spells[0].freeUsePoolId).toBe(uses);
    const lost = refreshPcOrigin(kept, `class:${ID}`, wizard)!;
    expect(lost.features[0].poolIds).toEqual(["slot:1", "own"]);
    expect(lost.spellSources[0].spells[0].freeUsePoolId).toBeUndefined();
  });

  test("a link that was already broken is left for validation to refuse", () => {
    const broken = { ...build, features: [{ ...build.features[0], poolIds: ["slot:9" as const] }] };
    expect(validatePcBuild(refreshPcOrigin(broken, `class:${ID}`, wizard)!)).toContainEqual(expect.objectContaining({ field: "features.poolIds" }));
  });
});

describe("initiative, Jack of All Trades and movement go with their accepted owner (08)", () => {
  const sheet = (build: PcBuild, of = entity) => calculatePcSheet(of, build, initialPcPlayState());
  const alert = option(801, "feat", "Alert", { source: "XPHB", metadata: { changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } });
  const alert2014 = option(802, "feat", "Alert", { source: "PHB", metadata: { changes: [{ row: { kind: "add", to: "initiative", amount: 5, rule: "alert" } }] } });
  const harengon = option(803, "species", "Harengon", { metadata: { speeds: { walk: 30 }, changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } });
  const owlin = option(804, "species", "Owlin", { metadata: { speeds: { walk: 30 }, walkingSpeeds: [{ mode: "fly", restriction: "noMediumOrHeavyArmor" }] } });
  const jack = option(805, "classFeature", "Jack of All Trades", { level: 2, metadata: { jackOfAllTrades: "skills" } });
  const table = [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30];
  const monk = option(806, "class", "Monk", { metadata: { hitDie: { count: 1, faces: 8 }, unarmoredMovementByLevel: table } });
  const withSpecies = (detail: PcCatalogOptionDetail): PcBuild => ({ ...withClass(classOf({ level: 1 })), species: { name: detail.name, catalogId: detail.id, choices: [] } });
  // A character who walks 25 before taking a 30-foot species.
  const slow = { entity: { ...entity, speeds: { walk: 25 } }, characterLevel: 1 };
  const featOf = (build: PcBuild, detail: PcCatalogOptionDetail) => build.features.find(feature => feature.source.catalogId === detail.id)!;

  test("XPHB Alert and Harengon each mark their owner; proficiency counts once and goes with the last owner", () => {
    const species = acquire(harengon, withSpecies(harengon), slow).build;
    expect(species.species?.applied).toEqual(["speed.walk.30", 'effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}']);
    const both = acquire(alert, species, { characterLevel: 1 }).build;
    expect(featOf(both, alert).source.applied).toEqual(['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}']);
    // DEX 14 and proficiency +2: one rank, never two.
    expect(sheet(both).initiative).toMatchObject({ rank: "proficient", total: 4 });
    const withoutFeat = { ...both, features: both.features.filter(feature => feature.source.catalogId !== alert.id) };
    expect(sheet(withoutFeat).initiative.total).toBe(4);
    expect(sheet({ ...withoutFeat, species: undefined }).initiative.total).toBe(2);
    // Declining the feat's line grants nothing.
    expect(acquire(alert, species, { characterLevel: 1 }, () => false).build.features).toEqual([]);
  });

  test("the 2014 Alert keeps its +5 beside the player's own adjustment, and refresh follows the catalog's rule", () => {
    const build = acquire(alert2014, { ...withClass(classOf({ level: 1 })), initiative: { adjustment: 1 } }, { characterLevel: 1 }).build;
    expect(sheet(build).initiative).toMatchObject({ card: { counts: [{ amount: 5 }] }, adjustment: 1, total: 8 });
    const ref = `feature:${featOf(build, alert2014).id}` as const;
    const reprinted = refreshPcOrigin(build, ref, { ...alert2014, revision: 2, metadata: { changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } }] } })!;
    expect(featOf(reprinted, alert2014).source.applied).toEqual(['effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}']);
    expect(sheet(reprinted).initiative).toMatchObject({ rank: "proficient", adjustment: 1, total: 5 });
    expect(featOf(refreshPcOrigin(build, ref, { ...alert2014, revision: 3, metadata: {} })!, alert2014).source.applied).toBeUndefined();
  });

  test("a Jack of All Trades granted by its class's plan carries its mark from creation", () => {
    const bard = option(807, "class", "Bard", { references: [gains(2, jack)] });
    const build = withClass(classOf({ level: 2, origin: { name: "Bard", catalogId: bard.id, choices: [] }, rules: {} }));
    const context = { build, entity, classId: ID, characterLevel: 2 };
    const lines = resolveAcquirePlan(bard, context).lines.filter(line => line.key === `${bard.id}:feature:${jack.id}`);
    const { build: next } = applyAcquireLines(bard, context, lines, { recordAwards: true, options: new Map([[jack.id, jack]]), spells: new Map(), newId: prefix => `${prefix}-1` });
    expect(featOf(next, jack).source.applied).toEqual(["effect.jack=skills", `award.class:${ID}`]);
    expect(sheet(next).skills.history).toMatchObject({ rank: "half", total: 1 });
    // A class with catalog rules has no name rule: without the feature, no Jack.
    expect(sheet(build).skills.history.rank).toBe("none");
  });

  test("Owlin's flight is a line of its own: accepted it follows the walking speed, declined it adds nothing", () => {
    const lines = fresh(owlin, withSpecies(owlin), slow).filter(line => line.kind === "speed");
    expect(lines.map(line => [line.key, line.label])).toEqual([
      [`${owlin.id}:speed:walk`, "Walk speed 30 ft."],
      [`${owlin.id}:speed:fly.walking`, "Fly speed equal to walking speed (not in medium or heavy armor)"],
    ]);
    const taken = acquire(owlin, withSpecies(owlin), slow);
    expect(taken.build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly/noMediumOrHeavyArmor"]);
    // The stat block holds no copied flying speed: the sheet derives it from the current walking speed.
    expect(taken.entity.speeds).toEqual({ walk: 30 });
    expect(sheet(taken.build, { ...entity, ...taken.entity }).speeds).toEqual({ walk: 30, fly: 30 });
    expect(sheet(taken.build, { ...entity, speeds: { walk: 35 } }).speeds).toEqual({ walk: 35, fly: 35 });
    expect(sheet(taken.build, { ...entity, speeds: { walk: 35, fly: 20 } }).speeds).toEqual({ walk: 35, fly: 20 });
    // Both are held: a later walking speed offers neither again.
    expect(fresh(owlin, taken.build, { entity: { ...entity, speeds: { walk: 35 } }, characterLevel: 1 })).toEqual([]);
    const declined = acquire(owlin, withSpecies(owlin), slow, key => !key.endsWith("fly.walking"));
    expect(declined.build.species?.applied).toEqual(["speed.walk.30"]);
    expect(sheet(declined.build).speeds).toEqual({ walk: 30 });
  });

  test("refresh keeps an unchanged walking-relative speed and drops one whose rule changed, offering it again", () => {
    const taken = acquire(owlin, withSpecies(owlin), slow).build;
    expect(refreshPcOrigin(taken, "species", { ...owlin, revision: 2 })!.species?.applied).toEqual(taken.species?.applied);
    const free = { ...owlin, revision: 3, metadata: { ...owlin.metadata, walkingSpeeds: [{ mode: "fly" as const }] } };
    const refreshed = refreshPcOrigin(taken, "species", free)!;
    expect(refreshed.species?.applied).toEqual(["speed.walk.30"]);
    expect(fresh(free, refreshed, { characterLevel: 1 }).map(line => line.label)).toEqual(["Fly speed equal to walking speed"]);
    expect(acquire(free, refreshed, { characterLevel: 1 }).build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly"]);
  });

  test("another line taken on a held owner keeps the effects it accepted; only an explicit refresh takes the catalog's (08-R5)", () => {
    const taken = acquire(owlin, withSpecies(owlin), slow).build;
    const species = { ...taken.species!, catalogRevision: 1 };
    const held = { ...taken, species };
    // Revision 2 drops the flight, grants initiative and raises the walk: the player takes only the new walk.
    const revised = { ...owlin, revision: 2, metadata: { speeds: { walk: 35 }, changes: [{ row: { kind: "add", to: "initiative", amount: { of: "proficiency" }, rank: "full" } as const }] } };
    const context = { build: held, entity: { ...entity, speeds: { walk: 30 } }, characterLevel: 1 };
    const walk = resolveAcquirePlan(revised, context).lines.filter(line => line.key === `${owlin.id}:speed:walk`);
    expect(walk).toHaveLength(1);
    const data = { options: new Map(), spells: new Map(), newId: () => "unused", stored: held };
    const next = applyAcquireLines(revised, context, walk, data);
    expect(next.entity.speeds).toEqual({ walk: 35 });
    expect(next.build.species).toMatchObject({ catalogRevision: 1, applied: ["effect.walking=fly/noMediumOrHeavyArmor", "speed.walk.35"] });
    expect(sheet(next.build, { ...entity, ...next.entity })).toMatchObject({ speeds: { walk: 35, fly: 35 }, initiative: { rank: "none" } });
    // An explicitly accepted replacement relation still replaces the held one.
    const free = { ...owlin, revision: 2, metadata: { ...owlin.metadata, walkingSpeeds: [{ mode: "fly" as const }] } };
    const relation = resolveAcquirePlan(free, context).lines.filter(line => line.key === `${owlin.id}:speed:fly.walking`);
    expect(applyAcquireLines(free, context, relation, data).build.species?.applied).toEqual(["speed.walk.30", "effect.walking=fly"]);
    // The explicit refresh reconciles the revision and the marks together, and offers nothing it dropped silently.
    const refreshed = refreshPcOrigin(next.build, "species", revised)!;
    expect(refreshed.species).toMatchObject({ catalogRevision: 2, applied: ["speed.walk.35", 'effect.change={"kind":"add","to":"initiative","amount":{"of":"proficiency"},"rank":"full"}'] });
    expect(sheet(refreshed, { ...entity, ...next.entity })).toMatchObject({ speeds: { walk: 35 }, initiative: { rank: "proficient" } });
  });

  test("a Monk's movement table is copied onto its class rules, kept through refresh and replaced with the catalog's", () => {
    const build = withClass(classOf({ level: 6, origin: { name: "Monk", catalogId: monk.id, choices: [] } }));
    const taken = acquire(monk, build, { classId: ID, characterLevel: 6 }).build;
    expect(taken.classes[0].rules).toEqual({ unarmoredMovementByLevel: table });
    expect(sheet(taken).speeds.walk).toBe(45);
    const halved = table.map(value => value / 5 * 2.5);
    const refreshed = refreshPcOrigin(taken, `class:${ID}`, { ...monk, revision: 2, metadata: { ...monk.metadata, unarmoredMovementByLevel: halved } })!;
    expect(refreshed.classes[0].rules?.unarmoredMovementByLevel).toEqual(halved);
    expect(refreshPcOrigin(taken, `class:${ID}`, { ...monk, revision: 3, metadata: { hitDie: monk.metadata.hitDie } })!.classes[0].rules).toEqual({});
    expect(validatePcBuild(taken)).toEqual([]);
  });
});

describe("catalog vitals are marks on their accepted owner (catalog-vitals 02)", () => {
  const SORC = "sorcerer" as PcClassId;
  const FIGHTER = "fighter" as PcClassId;
  const sorcerer = option(901, "class", "Sorcerer", { metadata: { hitDie: { count: 1, faces: 6 } } });
  const draconic = option(902, "subclass", "Draconic Sorcery", { parent: sorcerer });
  const resilience = option(903, "subclassFeature", "Draconic Resilience", {
    level: 3, parent: draconic, metadata: { hitPointBonus: { by: "class", amount: 1 }, armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] },
  });
  const tough = option(904, "feat", "Tough", { metadata: { hitPointBonus: { by: "level", amount: 2 } } });
  const dwarf = option(905, "species", "Dwarf", { metadata: { hitPointBonus: { by: "level", amount: 1 } } });
  const verdan = option(906, "species", "Verdan", { metadata: { sizeByLevel: [{ level: 1, size: "small" }, { level: 5, size: "medium" }] } });
  const tortle = option(907, "species", "Tortle", { metadata: { armorFormulas: [PC_ARMOR_FORMULAS.tortle] } });
  const warforged = option(908, "species", "Warforged", { metadata: { changes: [{ row: { kind: "add", to: "ac", amount: 1 } }] } });
  const barbarianDefense = option(909, "classFeature", "Unarmored Defense", { level: 1, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.barbarian] } });
  const boon = option(910, "feat", "Boon of Fortitude", { metadata: { hitPointBonus: { by: "flat", amount: 40 } } });
  const featOf = (build: PcBuild, detail: PcCatalogOptionDetail) => build.features.find(feature => feature.source.catalogId === detail.id)!;
  const fighter3 = () => withClass(classOf({ id: FIGHTER, level: 3, origin: { name: "Fighter" } }));
  /** Sorcerer 5 of the Draconic Sorcery and Fighter 2 (H10). */
  const multiclass = (): PcBuild => {
    const classes = [
      classOf({ id: SORC, level: 5, origin: { name: "Sorcerer", catalogId: sorcerer.id, choices: [] }, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } }),
      classOf({ id: FIGHTER, level: 2, origin: { name: "Fighter" } }),
    ];
    return withClass(classes[0], { classes, levels: classRecords(...classes) });
  };
  const heldResilience = (build: PcBuild, patch: Partial<PcFeature> = {}): PcBuild => ({ ...build, features: [...build.features, {
    id: "feature-resilience" as PcFeatureId, name: resilience.name, category: "subclass", source: pcCatalogOrigin(resilience), choices: [], paragraphs: [], ...patch,
  }] });

  test("Tough and a Dwarf mark their own owner; both count (H1) and each leaves with its owner", () => {
    const species = acquire(dwarf, { ...fighter3(), species: { name: dwarf.name, catalogId: dwarf.id, choices: [] } }).build;
    expect(species.species?.applied).toEqual(["effect.hp=level:1"]);
    const both = acquire(tough, species).build;
    expect(featOf(both, tough).source.applied).toEqual(["effect.hp=level:2"]);
    // Level 3: Dwarf +3 and Tough +6.
    expect(pcHitPointBonus(both)).toBe(9);
    expect(pcHitPointBonus({ ...both, features: [] })).toBe(3);
    expect(pcHitPointBonus({ ...both, species: undefined })).toBe(6);
    // Declining the feat's lines grants nothing.
    expect(acquire(tough, species, {}, () => false).build.features).toEqual([]);
    expect(validatePcBuild(both)).toEqual([]);
  });

  test("Boon of Fortitude is a flat 40 at any level", () => {
    const build = acquire(boon, fighter3()).build;
    expect(featOf(build, boon).source.applied).toEqual(["effect.hp=flat:40"]);
    expect(pcHitPointBonus(build)).toBe(40);
    expect(pcHitPointBonus({ ...build, classes: [{ ...build.classes[0], level: 19 }] })).toBe(40);
  });

  test("Draconic Resilience added on its own follows the one Sorcerer holding its subclass, even in a multiclass (H10)", () => {
    expect(pcOwningClassId(resilience, multiclass())).toBe(SORC);
    const linked = acquire(resilience, heldResilience(multiclass()), { featureId: "feature-resilience" as PcFeatureId }).build;
    expect(featOf(linked, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    // Sorcerer levels only: +5, not +7.
    expect(pcHitPointBonus(linked)).toBe(5);
    expect(pcHitPointBonus(linked, [{ id: SORC, level: 4 }, { id: FIGHTER, level: 2 }])).toBe(4);
    expect(pcHitPointBonus(linked, [{ id: SORC, level: 5 }, { id: FIGHTER, level: 1 }])).toBe(5);
    expect(pcVitalEffects(linked).armor).toEqual([{ ...PC_ARMOR_FORMULAS.draconic2024, classGranted: true }]);
    // A class-scaled benefit without its class counts for nothing; two classes holding the parent name none.
    expect(pcHitPointBonus({ ...linked, features: linked.features.map(feature => ({ ...feature, classId: undefined })) })).toBe(0);
    const twice = multiclass();
    const ambiguous = { ...twice, classes: twice.classes.map(entry => ({ ...entry, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } })) };
    expect(pcOwningClassId(resilience, ambiguous)).toBeUndefined();
  });

  test("Draconic Resilience acquired fresh on its own (no held copy) follows the one Sorcerer; an ambiguous parent names none (02-R1)", () => {
    const build = multiclass();
    const lines = resolveAcquirePlan(resilience, { build, entity, characterLevel: 7 }).lines;
    expect(lines.map(line => line.key)).toContain(`${resilience.id}:feature:${resilience.id}`);
    const created = acquire(resilience, build).build;
    expect(created.features).toHaveLength(1);
    expect(featOf(created, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(created)).toBe(5);
    expect(validatePcBuild(created)).toEqual([]);
    const ambiguous = { ...build, classes: build.classes.map(entry => ({ ...entry, subclass: { name: draconic.name, catalogId: draconic.id, choices: [] } })) };
    const unlinked = acquire(resilience, ambiguous).build;
    expect(featOf(unlinked, resilience).classId).toBeUndefined();
    expect(pcHitPointBonus(unlinked)).toBe(0);
  });

  test("Draconic Resilience granted by its subclass carries the Sorcerer's class from creation", () => {
    const subclass = { ...draconic, references: [gains(3, resilience)] };
    const build = multiclass();
    const context = { build, entity, classId: SORC, characterLevel: 7 };
    const lines = resolveAcquirePlan(subclass, context).lines.filter(line => line.key === `${subclass.id}:feature:${resilience.id}`);
    expect(lines).toHaveLength(1);
    const next = applyAcquireLines(subclass, context, lines, { options: new Map([[resilience.id, resilience]]), spells: new Map(), newId: prefix => `${prefix}-1` }).build;
    expect(featOf(next, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(next)).toBe(5);
  });

  test("a refresh that gives a held feature its per-class HP links the Sorcerer; one that drops a benefit drops its mark", () => {
    const stale = { ...resilience, revision: 1, metadata: {} };
    const held = heldResilience(multiclass(), { source: pcWithFeatureMarks(pcCatalogOrigin(stale), stale) });
    expect(featOf(held, resilience).source.applied).toBeUndefined();
    const ref = "feature:feature-resilience" as PcOriginRef;
    const refreshed = refreshPcOrigin(held, ref, { ...resilience, revision: 2 })!;
    expect(featOf(refreshed, resilience)).toMatchObject({ classId: SORC, source: { applied: ["effect.hp=class:1", "effect.armor=formula:draconic-2024"] } });
    expect(pcHitPointBonus(refreshed)).toBe(5);
    const dropped = refreshPcOrigin(refreshed, ref, { ...resilience, revision: 3, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] } })!;
    expect(featOf(dropped, resilience).source.applied).toEqual(["effect.armor=formula:draconic-2024"]);
    expect(pcHitPointBonus(dropped)).toBe(0);
  });

  test("Verdan's size schedule, a Tortle's shell and Warforged plating mark the species", () => {
    const sized = acquire(verdan, { ...fighter3(), species: { name: verdan.name, catalogId: verdan.id, choices: [] } }).build;
    expect(sized.species?.applied).toEqual(["effect.size=small@1,medium@5"]);
    expect([pcDerivedSize(sized, 4), pcDerivedSize(sized, 5)]).toEqual(["small", "medium"]);
    expect(pcDerivedSize({ ...sized, species: undefined }, 5)).toBeUndefined();
    const shell = acquire(tortle, { ...fighter3(), species: { name: tortle.name, catalogId: tortle.id, choices: [] } }).build;
    expect(shell.species?.applied).toEqual(["effect.armor=formula:tortle"]);
    // A species formula is not a class formula (D5 starts only class formulas picked).
    expect(pcVitalEffects(shell).armor).toEqual([{ ...PC_ARMOR_FORMULAS.tortle, classGranted: false }]);
    const plated = acquire(warforged, { ...fighter3(), species: { name: warforged.name, catalogId: warforged.id, choices: [] } }).build;
    expect(plated.species?.applied).toEqual(['effect.change={"kind":"add","to":"ac","amount":1}']);
    expect(pcVitalEffects(plated).changes).toEqual([{ source: warforged.name, id: `option:${warforged.id}`, rows: [{ kind: "add", to: "ac", amount: 1 }] }]);
    // Refreshing to a catalog row without the rule drops the mark; an unchanged one keeps it as it was.
    expect(refreshPcOrigin(sized, "species", { ...verdan, revision: 2, metadata: {} })!.species?.applied).toBeUndefined();
    expect(refreshPcOrigin(sized, "species", { ...verdan, revision: 2 })!.species?.applied).toEqual(sized.species?.applied);
  });

  test("the mark writer replaces stale vitals marks and keeps unrelated ones", () => {
    const origin = { name: "Tough", catalogId: tough.id, applied: ["grant.skill:athletics", "effect.hp=level:3", "effect.armor=formula:monk", 'effect.change={"kind":"add","to":"ac","amount":1,"needs":"armor"}', "effect.size=small@1"] };
    expect(pcWithOptionMarks(origin, tough).applied).toEqual(["grant.skill:athletics", "effect.hp=level:2"]);
    expect(pcWithOptionMarks(origin, { ...tough, metadata: {} }).applied).toEqual(["grant.skill:athletics"]);
  });

  describe("the selected formula leaves with its last owner", () => {
    const monkDefense = option(911, "classFeature", "Unarmored Defense", { level: 1, metadata: { armorFormulas: [PC_ARMOR_FORMULAS.monk] } });
    const owner = (id: string, detail: PcCatalogOptionDetail): PcFeature => ({
      id: id as PcFeatureId, name: detail.name, category: "class", classId: FIGHTER, source: pcWithFeatureMarks(pcCatalogOrigin(detail), detail), choices: [], paragraphs: [],
    });
    const selected = (features: PcFeature[], selectedId = PC_ARMOR_FORMULAS.barbarian.id): PcBuild =>
      ({ ...fighter3(), features, armor: { options: [], selectedId, manual: null } });

    test("removing the owner clears the selection in the same save, so the save validates (A8)", () => {
      const before = selected([owner("feature-ud", barbarianDefense)]);
      expect(validatePcBuild(before)).toEqual([]);
      const removed = { ...before, features: [] };
      expect(validatePcBuild(removed).map(issue => issue.field)).toEqual(["armor.selectedId"]);
      const saved = detachRemovedClasses(before, removed, entity);
      expect(saved.armor).toEqual({ options: [], manual: null });
      expect(validatePcBuild(saved)).toEqual([]);
    });

    test("another owner of the same formula keeps it, and a typed option or another formula is untouched", () => {
      const before = selected([owner("feature-ud", barbarianDefense), owner("feature-ud2", { ...barbarianDefense, id: 912 })]);
      const kept = pcWithoutLostArmorFormula(before, { ...before, features: before.features.slice(1) });
      expect(kept.armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
      const typed = { id: "armor-typed" as PcBuild["armor"]["options"][number]["id"], label: "Mage Armor", base: 13, ability: "dex" as const };
      const withTyped = { ...selected([], typed.id), armor: { options: [typed], selectedId: typed.id, manual: null } };
      expect(pcWithoutLostArmorFormula(withTyped, withTyped)).toBe(withTyped);
      const monk = selected([owner("feature-ud", barbarianDefense), owner("feature-monk", monkDefense)], PC_ARMOR_FORMULAS.monk.id);
      expect(pcWithoutLostArmorFormula(monk, { ...monk, features: monk.features.slice(1) }).armor.selectedId).toBe(PC_ARMOR_FORMULAS.monk.id);
    });

    test("a formula the stored build never granted is not cleared: validation refuses it", () => {
      const forged = selected([]);
      expect(detachRemovedClasses(fighter3(), forged, entity).armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
      expect(validatePcBuild(forged).map(issue => issue.field)).toEqual(["armor.selectedId"]);
    });

    test("a refresh that drops the selected formula clears the selection", () => {
      const before = selected([owner("feature-ud", barbarianDefense)]);
      const refreshed = refreshPcOrigin(before, "feature:feature-ud" as PcOriginRef, { ...barbarianDefense, revision: 2, metadata: {} })!;
      expect(refreshed.features[0].source.applied).toBeUndefined();
      expect(refreshed.armor.selectedId).toBeUndefined();
      expect(validatePcBuild(refreshed)).toEqual([]);
      expect(refreshPcOrigin(before, "feature:feature-ud" as PcOriginRef, { ...barbarianDefense, revision: 2 })!.armor.selectedId).toBe(PC_ARMOR_FORMULAS.barbarian.id);
    });
  });

  describe("older fixed subclass spells moved to starting-spell choices", () => {
    const spellGroup = { id: "spells-1", label: "Spell package 1" };
    const grant = { groupId: "spells-1", levelBasis: "classLevel" as const };
    const oldSub = option(920, "subclass", "Aberrant Mind", {
      revision: 1, parent: sorcerer, level: 3,
      metadata: {
        spellGroups: [spellGroup],
        spellSuggestions: [
          { name: "mind sliver", source: "XPHB", level: 1, mode: "known", spellGrant: grant },
          { name: "arms of Hadar", source: "PHB", level: 1, mode: "known", spellGrant: grant },
          { name: "dissonant whispers", source: "PHB", level: 1, mode: "known", spellGrant: grant },
        ],
      },
    });
    const updatedSub = option(920, "subclass", "Aberrant Mind", {
      revision: 2, parent: sorcerer, level: 3,
      metadata: {
        spellGroups: [spellGroup],
        spellSuggestions: [{ name: "mind sliver", source: "XPHB", level: 1, mode: "known", spellGrant: grant }],
      },
      choices: [
        { key: "spells-1-known-1-1", label: "Psionic Spells · Level 1 spell", kind: "spell", count: 1, level: 3, mode: "known",
          startsAs: { name: "Arms of Hadar", source: "PHB" }, spellGrant: grant,
          filter: { levels: [1], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["divination", "enchantment"] } },
        { key: "spells-1-known-1-2", label: "Psionic Spells · Level 1 spell", kind: "spell", count: 1, level: 3, mode: "known",
          startsAs: { name: "Dissonant Whispers", source: "PHB" }, spellGrant: grant,
          filter: { levels: [1], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["divination", "enchantment"] } },
        { key: "spells-1-known-5-1", label: "Psionic Spells · Level 3 spell", kind: "spell", count: 1, level: 5, mode: "known",
          startsAs: { name: "Hunger of Hadar", source: "PHB" }, spellGrant: grant,
          filter: { levels: [3], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["divination", "enchantment"] } },
      ],
    });
    const sorcWithSpells = option(921, "class", "Sorcerer", {
      metadata: { hitDie: { count: 1, faces: 6 }, spellcasting: { ability: "cha", progression: "full", preparation: "prepared", countByLevel: [2, 3, 4, 5, 6] } },
    });

    test("Update adopts existing fixed spells into their choices in place without doubling or losing them, keeping Mind Sliver fixed", () => {
      const start: PcBuild = withClass(classOf({
        id: SORC, level: 3,
        origin: { name: "Sorcerer", catalogId: sorcWithSpells.id, choices: [] },
        rules: { spellcasting: sorcWithSpells.metadata.spellcasting },
        subclass: { name: oldSub.name, catalogId: oldSub.id, catalogRevision: 1, choices: [] },
      }));
      const plan = resolveAcquirePlan(oldSub, { build: start, classId: SORC, characterLevel: 3 });
      const spellData = new Map(plan.lines.filter(line => line.apply?.kind === "spell").map((line, i) => [
        line.key,
        { name: line.label === "mind sliver" ? "Mind Sliver" : line.label === "arms of Hadar" ? "Arms of Hadar" : "Dissonant Whispers",
          level: line.label === "mind sliver" ? 0 : 1, spellId: 500 + i, source: "XPHB" },
      ]));
      const acquired = applyAcquireLines(oldSub, { build: start, entity, classId: SORC, characterLevel: 3 }, plan.lines, {
        options: new Map(), spells: spellData, newId: (() => { let n = 0; return p => `${p}-${++n}`; })(),
      }).build;
      // Preserve a player note on one fixed spell across Update.
      const before: PcBuild = {
        ...acquired,
        spellSources: acquired.spellSources.map(source => ({
          ...source, spells: source.spells.map(spell => spell.name === "Arms of Hadar" ? { ...spell, note: "Shadowy tendrils" } : spell),
        })),
      };
      const beforeIds = before.spellSources[0].spells.map(spell => [spell.id, spell.name]);

      // Between import and Update (catalogRevision 1 vs 2), choices for already-held fixed spells stay closed and none are unlisted.
      expect(pcAcquireChoices(updatedSub, { build: before, classId: SORC, characterLevel: 3 }).map(c => c.key)).toEqual([]);
      expect(pcUnlistedSpells(before, `subclass:${SORC}`, updatedSub)).toEqual([]);

      const refreshed = refreshPcOrigin(before, `subclass:${SORC}`, updatedSub)!;
      expect(refreshed.spellSources[0].spells.map(spell => [spell.id, spell.name])).toEqual(beforeIds);
      expect(refreshed.spellSources[0].spells.find(spell => spell.name === "Arms of Hadar")?.note).toBe("Shadowy tendrils");
      expect(refreshed.classes[0].subclass?.choices).toEqual([
        { key: "spells-1-known-1-1", selections: [{ key: "pick-1", label: "Arms of Hadar", spellId: 501 }] },
        { key: "spells-1-known-1-2", selections: [{ key: "pick-1", label: "Dissonant Whispers", spellId: 502 }] },
      ]);
      // After Update, the two level-3 choices are active and already answered with nothing open or missing.
      expect(pcAcquireChoices(updatedSub, { build: refreshed, classId: SORC, characterLevel: 3 }).map(c => c.key)).toEqual([
        "spells-1-known-1-1", "spells-1-known-1-2",
      ]);
      const afterPlan = resolveAcquirePlan(updatedSub, {
        build: refreshed, classId: SORC, characterLevel: 3, selections: refreshed.classes[0].subclass?.choices, answered: true,
      });
      expect(afterPlan.lines.filter(line => !line.alreadyPresent)).toEqual([]);
      expect(validatePcBuild(refreshed)).toEqual([]);

      // Psionic Sorcery moving from hardcoded suggestions to the dynamic mark flags no unlisted spells.
      const psionicUpdated = option(922, "subclassFeature", "Psionic Sorcery", { revision: 2, metadata: { psionicSorcery: true } });
      expect(pcUnlistedSpells(before, `subclass:${SORC}`, psionicUpdated)).toEqual([]);
    });

    test("pcSpellMatchesStartsAs keeps held official printings across books while rejecting homebrew and renamed imports, and pcStartingSpell skips hidden candidates", () => {
      const summonChoice = {
        kind: "spell" as const, key: "spells-1-known-7-2", label: "Psionic Spells · Level 4 spell", count: 1,
        startsAs: { name: "Summon Aberration", source: "TCE" }, filter: { levels: [4] },
      };
      expect(pcSpellMatchesStartsAs(summonChoice, { name: "Summon Aberration", source: "XPHB", level: 4, importKey: "summon aberration|xphb" }, "held")).toBe(true);
      expect(pcSpellMatchesStartsAs(summonChoice, { name: "Summon Aberration", source: "XPHB", level: 4, importKey: "summon aberration|xphb" }, "fallback")).toBe(false);
      expect(pcSpellMatchesStartsAs(summonChoice, { name: "Summon Aberration", source: "homebrew", level: 4, importKey: null }, "held")).toBe(false);
      expect(pcSpellMatchesStartsAs(summonChoice, { name: "Summon Aberration", source: "XPHB", level: 4, importKey: "fireball|xphb" }, "held")).toBe(false);
      expect(pcSpellMatchesStartsAs(summonChoice, { name: "Summon Aberration", source: "XPHB", level: 3, importKey: "summon aberration|xphb" }, "held")).toBe(false);

      const armsChoice = {
        kind: "spell" as const, key: "spells-1-known-1-1", label: "Psionic Spells · Level 1 spell", count: 1,
        startsAs: { name: "Arms of Hadar", source: "PHB" }, filter: { levels: [1] },
      };
      expect(pcStartingSpell(armsChoice, [
        { name: "Arms of Hadar", source: "PHB", level: 1, gm: { hidden: true } },
        { name: "Arms of Hadar", source: "XPHB", level: 1, gm: { hidden: false } },
      ])?.source).toBe("XPHB");
      expect(pcStartingSpell(armsChoice, [
        { name: "Arms of Hadar", source: "PHB", level: 1, hidden: true },
        { name: "Arms of Hadar", source: "XPHB", level: 1, hidden: false },
      ])?.source).toBe("XPHB");
    });

    test("Update on a pre-import Warlock adopts fixed Mystic Arcanum spells in place without opening choices before Update", () => {
      const WARLOCK = "warlock" as PcClassId;
      const oldRules = {
        ability: "cha" as const, progression: "pact" as const, preparation: "prepared" as const, countByLevel: [11],
        fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }, { level: 13, spellLevel: 7, count: 1 }],
      };
      const updatedWarlock = option(930, "class", "Warlock", {
        revision: 2,
        metadata: {
          hitDie: { count: 1, faces: 8 },
          spellcasting: { ability: "cha", progression: "pact", preparation: "prepared", countByLevel: [11] },
          spellGroups: [{ id: "mystic-arcanum", label: "Mystic Arcanum" }],
        },
        choices: [
          {
            kind: "spell", key: "mystic-arcanum-6", label: "Mystic Arcanum · Level 6 spell", count: 1, level: 11, mode: "innate",
            spellGrant: { groupId: "mystic-arcanum", levelBasis: "classLevel", withSlot: false,
              terms: { kind: "limited", per: "group", bucketId: "mystic-arcanum-6", recovery: "long", capacity: { kind: "fixed", uses: 1 } } },
            filter: { levels: [6], classes: ["Warlock"] },
          },
          {
            kind: "spell", key: "mystic-arcanum-7", label: "Mystic Arcanum · Level 7 spell", count: 1, level: 13, mode: "innate",
            spellGrant: { groupId: "mystic-arcanum", levelBasis: "classLevel", withSlot: false,
              terms: { kind: "limited", per: "group", bucketId: "mystic-arcanum-7", recovery: "long", capacity: { kind: "fixed", uses: 1 } } },
            filter: { levels: [7], classes: ["Warlock"] },
          },
        ],
      });
      const oldSpellId = "spell-arcanum-6" as PcSpellId;
      const oldPoolId = "spell-use-fixed-old6" as PcManualPoolId;
      const before: PcBuild = withClass(classOf({
        id: WARLOCK, level: 12, hitDie: 8,
        origin: {
          name: "Warlock", catalogId: updatedWarlock.id, catalogRevision: 1, choices: [],
          applied: [`effect.spell.fixed.c.11...${oldSpellId}`],
        },
        rules: { spellcasting: oldRules },
      }), {
        spellSources: [{
          id: "src-warlock" as PcSpellSourceId, classId: WARLOCK, origin: { name: "Warlock", catalogId: updatedWarlock.id },
          spells: [{
            id: oldSpellId, spellId: 601, name: "Arcane Gate", level: 6, source: "XPHB",
            availability: "alwaysPrepared", withSlot: false, freeUsePoolId: oldPoolId, note: "Portal pair",
          }],
        }],
        pools: [{
          id: oldPoolId, label: "Arcane Gate", capacity: 1,
          source: { name: "Warlock", catalogId: updatedWarlock.id }, recovery: [{ on: "long", kind: "all" }],
        }],
      });

      // Between import and Update: fixedUnlocks covers both arcanum choices so zero choices open before Update.
      expect(pcAcquireChoices(updatedWarlock, { build: before, classId: WARLOCK, characterLevel: 12 }).map(c => c.key)).toEqual([]);
      expect(pcUnlistedSpells(before, `class:${WARLOCK}`, updatedWarlock)).toEqual([]);

      // On Update: Arcane Gate is adopted in place, preserving local ID and note, bound to its new limited group pool labeled "Arcane Gate".
      const refreshed = refreshPcOrigin(before, `class:${WARLOCK}`, updatedWarlock)!;
      expect(refreshed.classes[0].rules?.spellcasting?.fixedUnlocks).toBeUndefined();
      expect(refreshed.classes[0].origin.choices).toEqual([
        { key: "mystic-arcanum-6", selections: [{ key: "pick-1", label: "Arcane Gate", spellId: 601 }] },
      ]);
      const adoptedSpell = refreshed.spellSources[0].spells[0];
      expect(adoptedSpell.id).toBe(oldSpellId);
      expect(adoptedSpell.note).toBe("Portal pair");
      expect(adoptedSpell.withSlot).toBe(false);
      expect(adoptedSpell.binding).toMatchObject({ kind: "limited", per: "group", bucketId: "mystic-arcanum-6", withSlot: false });
      expect(adoptedSpell.freeUsePoolId).toBe(adoptedSpell.binding?.kind === "limited" ? adoptedSpell.binding.poolId : undefined);
      expect(refreshed.pools).toMatchObject([{ id: adoptedSpell.freeUsePoolId, label: "Arcane Gate" }]);
      expect(refreshed.classes[0].origin.applied?.some(mark => mark.startsWith("effect.spell.fixed."))).toBe(false);
      const afterPlan = resolveAcquirePlan(updatedWarlock, {
        build: refreshed, classId: WARLOCK, characterLevel: 12, selections: refreshed.classes[0].origin.choices, answered: true,
      });
      expect(afterPlan.lines.filter(line => !line.alreadyPresent)).toEqual([]);
      expect(validatePcBuild(refreshed)).toEqual([]);
    });
  });
});
