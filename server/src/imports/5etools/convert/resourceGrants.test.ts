import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureId, PcManualPoolId, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcWithOptionMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { pcCostPools, pcWithFeatureMarks } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { pcFighterExchange, pcRelentless } from "shared/domain/encounters/dnd5e/pcFighterResources.js";
import { pcTrade } from "shared/domain/encounters/dnd5e/pcTrade.js";
import { refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { recoverPcInitiative } from "shared/domain/encounters/dnd5e/pcInitiativeRecovery.js";
import { recoveryOffers } from "shared/domain/encounters/dnd5e/pcRecoveryOffers.js";
import { withPrintedClassPool } from "./resourceGrants.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState, projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { buildPcCatalogImportPlan, type PcCatalogImportRow } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data/class");
const scores = { str: 10, dex: 10, con: 16, int: 16, wis: 10, cha: 10 };
const entity = {
  templateId: 7, name: "Lin", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 13,
  abilityScores: scores, speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
} as const;
const classId = "fighter" as PcClassId;

const fragmentGrant = () => withPrintedClassPool("class:demon hunter|wow", undefined,
  new Set(["classFeature:demon hunter subclass|demon hunter|wow|3|wow"]), () => true, message => { throw new Error(message); })![0];

test.each([
  [16, [undefined, 3, 3, 4, 4, 5, 5]],
  [8, [undefined, 1, 1, 2, 2, 3, 3]],
] as const)("Soul Fragments at Wisdom %i add class bonuses after the minimum", (wis, expected) => {
  const grant = fragmentGrant();
  const source = { name: "Hero", catalogId: 1, choices: [], applied: ["effect.ranger=Demon Hunter"] };
  const id = "fragments" as PcManualPoolId;
  const maximum = (level: number) => {
    const build: PcBuild = { ...initialPcBuild(entity), classes: [
      { id: classId, origin: source, hitDie: 10, level, subclass: { name: "Renamed", catalogId: 2, book: "WoW", choices: [] } },
    ], pools: [{ id, resourceKey: grant.key, source, label: grant.label, capacity: 0, recovery: grant.recovery,
      scaling: { ...grant.capacity, classId } }] };
    if (level < 20) build.classes.push({ id: "other" as PcClassId, origin: { name: "Other" }, level: 1, hitDie: 8 });
    return calculatePcSheet({ ...entity, abilityScores: { ...scores, wis } }, build, initialPcPlayState()).pools.find(row => row.id === id)?.capacity;
  };
  expect([2, 3, 12, 13, 16, 17, 20].map(maximum)).toEqual(expected);
});

test("a manual Soul Fragments counter still gets one back at Initiative from 15 when empty", () => {
  const grant = fragmentGrant();
  const source = { name: "Renamed", catalogId: 7 };
  const id = "fragments" as PcManualPoolId;
  const pool: PcPoolDefinition = { id, resourceKey: grant.key, label: grant.label, capacity: 4, source, recovery: grant.recovery };
  const start = (level: number, count: number) => {
    const build: PcBuild = { ...initialPcBuild(entity), pools: [pool], classes: [
      { id: classId, level, hitDie: 10, origin: { name: "Hero", catalogId: 7, choices: [] } },
      { id: "other" as PcClassId, level: 1, hitDie: 8, origin: { name: "Other" } },
    ] };
    const play = { ...initialPcPlayState(), spent: { [id]: count } };
    const visible = calculatePcSheet(entity, build, play).pools.find(row => row.id === id)!;
    return [visible.recovery.some(rule => rule.on === "initiative"), recoverPcInitiative(build, play, scores).spent[id]];
  };
  expect(start(14, 4)).toEqual([false, 4]);
  expect(start(15, 4)).toEqual([true, 3]);
  expect(start(15, 3)).toEqual([true, 3]);
});

describe.skipIf(!existsSync(data))("resources and payments from the pinned class files", () => {
  let rows: PcCatalogImportRow[];
  beforeAll(() => {
    const plan = buildPcCatalogImportPlan({
      classFiles: ["class-fighter.json", "class-warrior.json", "class-barbarian.json", "class-shaman.json", "class-rogue.json"].map(file => ({ file, data: JSON.parse(readFileSync(join(data, file), "utf8")) as unknown })),
      races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    if (plan.invalid.length) throw new Error(JSON.stringify(plan.invalid));
    rows = plan.rows;
  });

  function option(name: string, source: string, kind: PcCatalogOptionDetail["kind"] = "subclassFeature", of = ""): PcCatalogOptionDetail {
    const row = rows.find(entry => entry.name === name && entry.source === source && entry.kind === kind && entry.key.includes(of))!;
    return { id: rows.indexOf(row) + 1, kind: row.kind, name, source, level: row.level, origin: "imported", revision: 2,
      metadata: row.content.metadata, sections: [], choices: [], references: [] };
  }

  test.each([
    ["Fighting Spirit", "XGE", 10, 3], ["Unleash Incarnation", "EGW", 18, 3],
    ["Arcane Shot", "XGE", 15, 2], ["Arcane Shot", "AU", 10, 3],
  ] as const)("%s (%s) gains its combat-start rule on Update without replacing the counter", (name, book, level, capacity) => {
    const detail = option(name, book);
    const grant = detail.metadata.resources![0];
    const pool: PcPoolDefinition = {
      id: "held" as PcManualPoolId, label: name, resourceKey: grant.key, capacity: 0, scaling: { ...grant.capacity, classId },
      source: { name, catalogId: detail.id, catalogRevision: 1 }, recovery: [{ on: "long", kind: "all" }],
    };
    const start = (at: number, left: number) => {
      const build = refreshPcOrigin({ ...initialPcBuild(entity), pools: [pool], classes: [
        { id: classId, origin: { name: "Fighter" }, level: at, hitDie: 10 },
        { id: "other" as PcClassId, origin: { name: "Bard" }, level: 1, hitDie: 8 },
      ] }, `pool:${pool.id}`, detail)!;
      const play = recoverPcInitiative(build, { ...initialPcPlayState(), spent: { [pool.id]: capacity - left } }, scores);
      return [capacity - (play.spent[pool.id] ?? 0), recoveryOffers(build, play, scores, { currentHp: 20, fullHp: 20 }).map(row => row.restores)];
    };
    expect(start(level - 1, 0)).toEqual([0, []]);
    expect(start(level, 0)).toEqual(book === "AU" ? [0, [1]] : [1, []]);
    expect(start(level, 1)).toEqual(book === "AU" ? [1, [1]] : [1, []]);
    expect(start(level, capacity)).toEqual([capacity, []]);
  });

  function held(level: number, subclass: PcCatalogOptionDetail, ...features: PcCatalogOptionDetail[]): PcBuild {
    const pools: PcPoolDefinition[] = [];
    const rows = features.map((detail): PcFeature => {
      const source = pcWithFeatureMarks({ name: detail.name, catalogId: detail.id }, { ...detail, parent: subclass });
      const poolIds = detail.metadata.resources?.map(grant => {
        const id = grant.key as PcManualPoolId;
        pools.push({ id, resourceKey: grant.key, label: grant.label, source, capacity: 0, scaling: { ...grant.capacity, classId }, recovery: grant.recovery });
        return id;
      });
      return { name: detail.name, id: detail.name as PcFeatureId, classId, category: "subclass", source, poolIds, choices: [], paragraphs: [] };
    });
    return { ...initialPcBuild(entity), features: rows, pools, classes: [{ id: classId, level, hitDie: 10, origin: { name: "Fighter" },
      subclass: pcWithOptionMarks({ name: subclass.name, catalogId: subclass.id, choices: [] }, subclass) }] };
  }

  test("a manual Arcane Shot counter finds its Fighter through the feature that holds it", () => {
    const build = held(15, option("Arcane Archer", "XGE", "subclass"), option("Arcane Shot", "XGE"));
    const [pool] = build.pools;
    delete pool.scaling;
    pool.capacity = 2;
    const start = { ...initialPcPlayState(), spent: { [pool.id]: 2 } };
    expect(recoverPcInitiative(build, start, scores).spent[pool.id]).toBe(1);
    expect(recoverPcInitiative({ ...build, features: [] }, start, scores)).toBe(start);
    const other = { ...build.classes[0], id: "other" as PcClassId, level: 1 };
    const twice = { ...build.features[0], id: "second" as PcFeatureId, classId: other.id };
    expect(recoverPcInitiative({ ...build, classes: [...build.classes, other], features: [...build.features, twice] }, start, scores)).toBe(start);
  });

  test.each(["XPHB", "WoW", "PHB"])("%s Battle Master pays for Know Your Enemy at 7 and has free maneuvers at 15 only under revised rules", book => {
    const source = book === "PHB" ? book : "XPHB";
    const master = option("Battle Master", book, "subclass");
    const at = (level: number, owner = master) => held(level, owner, option("Combat Superiority", source), option("Know Your Enemy", source), option("Relentless", source));
    const enemy = "know-your-enemy" as PcManualPoolId;
    const dice = "superiority-dice" as PcManualPoolId;
    expect(pcFighterExchange(at(6), enemy)).toBeUndefined();
    expect(pcFighterExchange(at(7), enemy)?.payerId).toBe(book === "PHB" ? undefined : dice);
    expect(pcRelentless(at(14), dice)).toBe(false);
    expect(pcRelentless(at(15), dice)).toBe(book !== "PHB");
    for (const origin of ["edited", "homebrew"] as const) {
      const copy = at(15, { ...master, origin });
      expect(pcFighterExchange(copy, enemy)).toBeUndefined();
      expect(pcRelentless(copy, dice)).toBe(false);
    }
  });

  const sheet = (build: PcBuild, spent: Record<string, number>) => projectPcSheet({
    entity, build, play: { ...initialPcPlayState(), spent },
    context: { campaignId: 1, authority: { kind: "persistent" }, capabilities: { editBuild: true, liveActions: false, commands: ["exchangePool", "cast", "spendPool"] } },
  });
  const dice = "psionic-energy-dice" as PcManualPoolId;
  const exchange = (build: PcBuild, poolId: PcManualPoolId, spent: Record<string, number>, payerId = dice) => {
    const from = sheet(build, spent);
    return applyPcSheetCommand(from, { kind: "exchangePool", poolId, payerId, expected: from.revisions });
  };

  test.each([
    ["Shaman", "WoW", "Berserker", "PHB", "Totems", "WoW", "primal-knowledge-totem", 3],
    ["Barbarian", "XPHB", "Berserker", "XPHB", "Intimidating Presence", "XPHB", "intimidating-presence", 14],
    ["Shaman", "WoW", "Berserker", "XPHB", "Intimidating Presence", "XPHB", "intimidating-presence", 14],
    ["Shaman", "WoW", "Berserker", "WoW", "Intimidating Presence", "XPHB", "intimidating-presence", 14],
    ["Barbarian", "XPHB", "Zealot", "XPHB", "Zealous Presence", "XPHB", "zealous-presence", 10],
    ["Shaman", "WoW", "Zealot", "XPHB", "Zealous Presence", "XPHB", "zealous-presence", 10],
    ["Barbarian", "XPHB", "Zealot", "XPHB", "Totems", "WoW", "primal-knowledge-totem", 0],
    ["Barbarian", "XPHB", "Zealot", "XGE", "Zealous Presence", "XGE", "zealous-presence", 0],
    ["Barbarian", "XPHB", "Zealot", "XGE", "Zealous Presence", "XPHB", "zealous-presence", 0],
    ["Barbarian", "XPHB", "Zealot", "XPHB", "Rage of the Gods", "XPHB", "rage-of-the-gods", 0],
    ["Barbarian", "XPHB", "Zealot", "XPHB", "Warrior of the Gods", "XPHB", "warrior-of-the-gods", 0],
  ] as const)("%s %s with %s (%s): one Rage restores %s (%s) only where it is printed", (name, book, path, printing, feature, from, key, level) => {
    const owner = option(name, book, "class");
    const rages = owner.metadata.resources!.find(resource => resource.key === "rages")!;
    const payer = "rages" as PcManualPoolId;
    const id = key as PcManualPoolId;
    const at = (reached: number) => {
      const build = held(reached, option(`Path of the ${path}`, printing, "subclass"), option(feature, from, feature === "Totems" ? "classFeature" : "subclassFeature"));
      build.classes[0].origin = pcWithOptionMarks({ name: owner.name, catalogId: owner.id, choices: [] }, owner);
      build.pools.push({ id: payer, label: rages.label, resourceKey: rages.key, source: { name: owner.name, catalogId: owner.id }, capacity: 0,
        scaling: { ...rages.capacity, classId }, recovery: rages.recovery });
      return build;
    };
    const paid = exchange(at(level || 20), id, { [id]: 1 }, payer);
    expect(paid.ok && paid.change.play?.spent).toEqual(level > 0 && { [payer]: 1 });
    expect(exchange(at(level ? level - 1 : 1), id, { [id]: 1 }, payer).ok).toBe(false);
  });

  test("AU Magical Ammunition at 7 accepts only its own class's Second Wind", () => {
    const fighter = option("Fighter", "XPHB", "class");
    const wind = fighter.metadata.resources!.find(resource => resource.key === "second-wind")!;
    const archer = option("Arcane Archer", "AU", "subclass");
    const ammo = option("Magical Ammunition", "AU");
    const id = "magical-ammunition" as PcManualPoolId;
    const payer = "wind" as PcManualPoolId;
    const at = (level: number) => {
      const build = held(level, archer, ammo);
      const source = { name: fighter.name, catalogId: fighter.id };
      build.classes[0].origin = { ...source, choices: [] };
      build.pools.push({ id: payer, label: wind.label, resourceKey: wind.key, source, capacity: 0,
        scaling: { ...wind.capacity, classId }, recovery: wind.recovery });
      return build;
    };
    expect(exchange(at(6), id, { [id]: 1 }, payer).ok).toBe(false);
    expect(exchange(at(7), id, {}, payer).ok).toBe(false);
    expect(exchange(at(7), id, { [id]: 1, wind: 3 }, payer).ok).toBe(false);
    const wrong = at(7);
    wrong.pools[1].source = { name: "Second Wind", catalogId: 99999 };
    expect(exchange(wrong, id, { [id]: 1 }, payer).ok).toBe(false);
    const last = exchange(at(7), id, { [id]: 1, wind: 2 }, payer);
    expect(last.ok && last.change.play?.spent).toEqual({ wind: 3 });
  });

  test("TCE Psionic Power returns a die from level 3 on the Fighter's own allowance", () => {
    const regain = "regain-psionic-die" as PcManualPoolId;
    const spend = (level: number) => {
      const build = held(level, option("Psi Warrior", "TCE", "subclass"), option("Psionic Power", "TCE"));
      const from = sheet(build, { [dice]: 1 });
      return applyPcSheetCommand(from, { kind: "spendPool", poolId: regain, amount: 1, expected: from.revisions });
    };
    const before = spend(2);
    expect(before.ok && before.change.play?.spent).not.toEqual({ [regain]: 1 });
    const after = spend(3);
    expect(after.ok && after.change.play?.spent).toEqual({ [regain]: 1 });
  });

  // The TCE die pays for the use itself, so it takes what that use does. The XPHB one only gives the use back.
  test.each([
    ["Psi Warrior", "Telekinetic Movement", "telekinetic-movement", "action"], ["Psi Warrior", "Psi-Powered Leap", "psi-powered-leap", "bonus"],
    ["Psi Warrior", "Bulwark of Force", "bulwark-of-force", "bonus"],
    ["Soulknife", "Psychic Veil", "psychic-veil", "action"], ["Soulknife", "Rend Mind", "rend-mind", null],
  ] as const)("%s: paying for %s takes of the turn what its imported use does, and giving it back takes nothing", (subclass, feature, key, takes) => {
    for (const book of ["TCE", "XPHB"]) {
      const owner = option(subclass, book, "subclass");
      const build = held(20, owner, option("Psionic Power", book, "subclassFeature", subclass.toLowerCase()), option(feature, book));
      const featureCatalog = Object.fromEntries(rows.map((row, index) => [index + 1, { kind: row.kind, origin: "imported" as const, revision: 2, uses: row.content.metadata.uses }]));
      // The sheet's own copy says nothing of the time.
      expect(build.features.map(row => row.timing)).toEqual([undefined, undefined]);
      expect(pcTrade({ build, featureCatalog }, { kind: "exchangePool", poolId: key as PcManualPoolId, payerId: dice, expected: { build: 1, play: 1 } }))
        .toEqual({ name: expect.any(String), takes: book === "TCE" ? takes : null });
    }
  });

  describe.each(["XPHB", "TCE"])("%s Psi Warrior", book => {
    const psi = () => option("Psi Warrior", book, "subclass");
    const at = (level: number, power: string) => held(level, psi(), option("Psionic Power", book), option(power, book));

    test.each([["Telekinetic Movement", 3], ["Psi-Powered Leap", 7], ["Bulwark of Force", 15]] as const)(
      "%s spends one die only after the free use, and only XPHB restores the counter", (power, level) => {
        const build = at(level, power);
        const id = build.features[1].poolIds![0] as PcManualPoolId;
        expect(exchange(at(level - 1, power), id, { [id]: 1 }).ok).toBe(false);
        expect(exchange(build, id, {}).ok).toBe(false);
        const result = exchange(build, id, { [id]: 1 });
        expect(result.ok && result.change.play?.spent).toEqual({ [dice]: 1, ...(book === "TCE" && { [id]: 1 }) });
      });

    test("Guarded Mind costs one die at level 10", () => {
      const feature = option("Guarded Mind", book);
      const subclass = psi();
      subclass.references = [{ relation: "progression", option: feature }];
      const offers = (level: number) => resolveAcquirePlan(subclass, { classId, characterLevel: 10, build: held(level, subclass) })
        .lines.some(line => line.apply?.kind === "feature" && line.apply.optionId === feature.id);
      expect([offers(9), offers(10)]).toEqual([false, true]);
      const build = at(10, "Guarded Mind");
      expect([...pcCostPools(build, build.features[1]).keys()]).toEqual([dice]);
      expect(feature.metadata.consumes).toEqual([{ resourceKey: dice, amount: 1 }]);
    });

    test("Telekinetic Master uses the subclass's actual Telekinesis grant at 18", () => {
      const context = { entity, classId, characterLevel: 18, build: at(18, "Telekinetic Master") };
      const lines = resolveAcquirePlan(psi(), context).lines.filter(line => line.apply?.kind === "spell");
      const { build } = applyAcquireLines(psi(), context, lines, {
        options: new Map(), spells: new Map(lines.map(line => [line.key, { name: "Telekinesis", level: 5 }])), newId: prefix => prefix,
      });
      const source = build.spellSources[0];
      const spell = source.spells[0];
      const poolId = spell.freeUsePoolId as PcManualPoolId;
      const cast = (level: number, spent: Record<string, number>) => {
        const from = sheet({ ...build, classes: [{ ...build.classes[0], level }] }, spent);
        return applyPcSheetCommand(from, { kind: "cast", sourceId: source.id, spellId: spell.id, payment: { kind: "resource", poolId: dice }, expected: from.revisions });
      };
      const used = { [poolId]: 1 };
      expect(cast(17, used).ok).toBe(false);
      expect(cast(18, {}).ok).toBe(false);
      expect(exchange({ ...build, classes: [{ ...build.classes[0], level: 17 }] }, poolId, used).ok).toBe(false);
      const again = cast(18, used);
      const restore = exchange(build, poolId, used);
      expect(again.ok && again.change.play?.spent).toEqual(book === "TCE" && { ...used, [dice]: 1 });
      expect(restore.ok && restore.change.play?.spent).toEqual(book === "XPHB" && { [dice]: 1 });
    });
  });
});
