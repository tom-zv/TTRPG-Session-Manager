import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { entity } from "shared/domain/encounters/dnd5e/pcAcquire/fixtures.testSupport.js";
import { pcBuildOrigin, pcPickIsFeature } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { initialPcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { buildPcCatalogImportPlan } from "./pc-catalog-converter.js";
import { createSourceFilter } from "./source-filter.js";

// Every feat, optional feature and lineage of the pinned 5etools records that asks for another of its kind, taken with its
// own records, so an owner the import adds or words another way fails here. It needs the importer's cache
// (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

/** The converted feats, optional features and species, as the catalog reads them back. */
function pinnedOptions(selection = { exclude: [] as string[] | undefined, includeReprinted: true }): Map<string, PcCatalogOptionDetail> {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const { rows } = buildPcCatalogImportPlan({
    classFiles: [], races: read("races.json"), backgrounds: { background: [] }, feats: read("feats.json"), optionalFeatures: read("optionalfeatures.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter(selection));
  const identity = new Map(rows.map(({ key, kind, name, source, families }, index) => [key, { id: index + 1, kind, name, source, families, origin: "imported" as const }]));
  return new Map(rows.map(({ key, content, references }) => [key, {
    ...identity.get(key)!, sections: content.sections, metadata: content.metadata, references: [],
    choices: content.choices.map(choice => "positions" in choice
      ? { ...choice, options: choice.positions.flatMap(at => identity.get(references[at].target.key) ?? []) } : choice) as PcCatalogChoice[],
  } as PcCatalogOptionDetail]));
}

/** Each owner, how many it asks for, and picks of its own list. */
const OWNERS: Record<string, string[]> = {
  "feat:magic initiate|xphb": ["feat:magic initiate; cleric|xphb"],
  "feat:strike of the giants|bgg": ["feat:strike of the giants; storm|bgg"],
  "feat:martial adept|phb": ["optionalFeature:brace|tce", "optionalFeature:ambush|tce"],
  "feat:eldritch adept|tce": ["optionalFeature:lessons of the first ones|xphb"],
  "feat:fighting initiate|tce": ["optionalFeature:superior technique|tce"],
  "feat:metamagic adept|tce": ["optionalFeature:careful spell|phb", "optionalFeature:twinned spell|phb"],
  "optionalFeature:superior technique|tce": ["optionalFeature:brace|tce"],
  "optionalFeature:lessons of the first ones|xphb": ["feat:tough|xphb"],
};

describe.skipIf(!existsSync(data))("a feat or option the pinned records pick inside another", () => {
  const options = existsSync(data) ? pinnedOptions() : new Map<string, PcCatalogOptionDetail>();
  const of = (key: string) => {
    const found = options.get(key);
    if (!found) throw new Error(`No ${key}.`);
    return found;
  };
  const nested = (option: PcCatalogOptionDetail) => option.choices.filter(choice =>
    choice.kind === "variant" || ((choice.kind === "feat" || choice.kind === "optionalFeature") && pcPickIsFeature(option.kind, choice.kind)));

  test("the owners are these", () => {
    const asking = [...options].filter(([, option]) => option.kind !== "lineage" && option.kind !== "species" && nested(option).length > 0).map(([key]) => key);
    expect(asking.sort()).toEqual(Object.keys(OWNERS).sort());
  });

  test.each(Object.entries(OWNERS))("%s holds each pick once, with its text and the choice it answers", (key, picks) => {
    const option = of(key);
    const [choice] = nested(option);
    const targets = picks.map(of);
    expect("count" in choice && choice.count).toBe(picks.length);
    const selections: PcFeatureChoice[] = [{ key: choice.key, selections: targets.map((target, at) => ({ key: `pick-${at}`, label: target.name, catalogId: target.id })) }];
    const byId = new Map([option, ...targets].map(entry => [entry.id, entry]));
    let ids = 0;
    const take = (build: PcBuild) => {
      const context = { build, entity, characterLevel: 4, selections, options: byId };
      const lines = resolveAcquirePlan(option, context).lines.filter(line => line.apply && !line.alreadyPresent);
      return applyAcquireLines(option, context, lines, { options: byId, spells: new Map(), newId: prefix => `${prefix}-${ids += 1}` }).build;
    };
    const taken = take(initialPcBuild(entity));
    const [parent, ...children] = taken.features;
    expect(parent.choices).toEqual(selections);
    expect(children.map(({ name, from }) => ({ name, from }))).toEqual(targets.map(({ name }) => ({ name, from: { ref: `feature:${parent.id}`, choice: choice.key } })));
    for (const child of children) {
      expect(child.paragraphs.length).toBeGreaterThan(0);
      expect(child).not.toHaveProperty("classId");
    }
    expect(resolveAcquirePlan(option, { build: taken, entity, characterLevel: 4, options: byId }).lines.filter(line => line.kind === "feature" && !line.alreadyPresent)).toEqual([]);
  });
});

// ─── Lineages ─────────────────────────────────────────────────────────────────

const HALF_ELF = "species:half-elf|phb";
const DRAGONBORN = "species:dragonborn|phb";
const COLORS = { black: "acid", blue: "lightning", brass: "fire", bronze: "lightning", copper: "acid", gold: "fire", green: "poison", red: "fire", silver: "cold", white: "cold" };
const descent = (name: string) => `lineage:variant; ${name}|half-elf|phb|scag`;
const colored = (name: (color: string) => string, given: (type: string) => Leaf) =>
  Object.fromEntries(Object.entries(COLORS).map(([color, type]) => [name(color), given(type)]));
/** What a leaf gives of its own, and which of the species' questions it leaves unasked. The rest of what it prints is text. */
interface Leaf { speeds?: Record<string, number>; resists?: string; unasked?: string }
const skillless: Leaf = { unasked: "skill-1" };

/** Each lineage that asks for another, with its species, whether the default selection has it, and what every leaf gives. */
const LINEAGES: Record<string, { species: string; wider?: true; leaves: Record<string, Leaf> }> = {
  [descent("aquatic elf descent")]: { species: HALF_ELF, leaves: {
    [descent("aquatic elf descent; skill versatility")]: {}, [descent("aquatic elf descent; swim speed")]: { ...skillless, speeds: { swim: 30 } } } },
  [descent("drow descent")]: { species: HALF_ELF, leaves: {
    [descent("drow descent; drow magic")]: skillless, [descent("drow descent; skill versatility")]: {} } },
  [descent("moon elf or sun elf descent")]: { species: HALF_ELF, leaves: {
    [descent("moon elf or sun elf descent; cantrip")]: skillless, [descent("moon elf or sun elf descent; elf weapon training")]: skillless,
    [descent("moon elf or sun elf descent; skill versatility")]: {} } },
  [descent("wood elf descent")]: { species: HALF_ELF, leaves: {
    [descent("wood elf descent; elf weapon training")]: skillless, [descent("wood elf descent; fleet of foot")]: { ...skillless, speeds: { walk: 35 } },
    [descent("wood elf descent; mask of the wild")]: skillless, [descent("wood elf descent; skill versatility")]: {} } },
  "lineage:dragonborn|dragonborn|phb|phb": { species: DRAGONBORN, wider: true,
    leaves: colored(color => `lineage:dragonborn (${color})|dragonborn|phb|phb`, resists => ({ resists, unasked: "resist-1" })) },
  // These two print no resistance: the lineage itself takes the species' one away.
  "lineage:draconblood|dragonborn|phb|egw": { species: DRAGONBORN,
    leaves: colored(color => `lineage:dragonborn (draconblood; ${color})|dragonborn|phb|egw`, () => ({ unasked: "resist-1" })) },
  "lineage:ravenite|dragonborn|phb|egw": { species: DRAGONBORN,
    leaves: colored(color => `lineage:dragonborn (ravenite; ${color})|dragonborn|phb|egw`, () => ({ unasked: "resist-1" })) },
};

describe.skipIf(!existsSync(data))("a lineage the pinned records pick inside a lineage", () => {
  const selections = existsSync(data) ? [pinnedOptions(), pinnedOptions({ exclude: undefined, includeReprinted: false })] : [];
  const lineagesOf = (option: PcCatalogOptionDetail) => option.choices.flatMap(choice => choice.kind === "lineage" ? choice.options : []);

  test("the lineages that ask, and what each lists, are these in both selections", () => {
    for (const [at, options] of selections.entries()) {
      const keyOf = new Map([...options].map(([key, { id }]) => [id, key]));
      const asking = [...options].flatMap(([key, option]) => option.kind === "lineage" && lineagesOf(option).length
        ? [[key, lineagesOf(option).map(({ id }) => keyOf.get(id)!).sort()]] : []).sort();
      expect(asking).toEqual(Object.entries(LINEAGES).filter(([, { wider }]) => at === 0 || !wider)
        .map(([key, { leaves }]) => [key, Object.keys(leaves).sort()]).sort());
      // Nothing else a lineage asks is a feature of its own.
      expect([...options.values()].filter(option => option.kind === "lineage"
        && option.choices.some(choice => ["variant", "catalog", "feat", "optionalFeature"].includes(choice.kind))).map(({ name }) => name)).toEqual([]);
    }
  });

  test.each(Object.entries(LINEAGES).flatMap(([middle, { species, leaves }]) => Object.entries(leaves).map(([leaf, given]) => ({ leaf, middle, species, given }))))(
    "$leaf is held once with its text and what it gives", ({ leaf, middle, species, given }) => {
      const [folk, outer, inner] = [species, middle, leaf].map(key => selections[0].get(key)!);
      const byId = new Map([folk, outer, inner].map(option => [option.id, option]));
      const picked = (target: PcCatalogOptionDetail): PcFeatureChoice[] => [{ key: "lineage", selections: [{ key: "pick-1", label: target.name, catalogId: target.id }] }];
      let ids = 0;
      let state = { build: { ...initialPcBuild(entity), species: pcBuildOrigin(folk) } as PcBuild, entity: { ...entity, speeds: { walk: 30 } } as typeof entity };
      const take = (option: PcCatalogOptionDetail, answers?: PcFeatureChoice[]) => {
        const context = { ...state, characterLevel: 1, options: byId, ...(answers ? { selections: answers } : {}) };
        const lines = resolveAcquirePlan(option, context).lines.filter(line => line.apply && !line.alreadyPresent && line.kind !== "abilityIncrease");
        const next = applyAcquireLines(option, context, lines, { options: byId, spells: new Map(), newId: prefix => `${prefix}-${ids += 1}` });
        state = { build: next.build, entity: { ...state.entity, ...next.entity } };
      };
      take(folk, picked(outer));
      // The save stores each answer on its owner before that owner's lines.
      state.build = { ...state.build, species: { ...state.build.species!, catalogId: folk.id, choices: picked(outer) },
        features: state.build.features.map(feature => ({ ...feature, choices: picked(inner) })) };
      take(outer, picked(inner));
      const before = state.entity;
      take(inner);

      const [parent, child, ...more] = state.build.features;
      expect(more).toEqual([]);
      expect(child).toMatchObject({ name: inner.name, category: "species", from: { ref: `feature:${parent.id}`, choice: "lineage" } });
      expect(child.paragraphs.length).toBeGreaterThan(0);
      expect(state.entity.speeds).toEqual({ ...before.speeds, ...given.speeds });
      expect((state.entity.resistances ?? []).slice(before.resistances?.length ?? 0)).toEqual(given.resists ? [{ damageType: given.resists }] : []);
      expect(pcAcquireChoices(folk, { build: state.build, characterLevel: 1, options: byId }).map(choice => choice.key))
        .toEqual(folk.choices.map(choice => choice.key).filter(key => key !== given.unasked));
      expect(resolveAcquirePlan(outer, { ...state, characterLevel: 1, options: byId }).lines.filter(line => line.kind === "feature" && !line.alreadyPresent)).toEqual([]);
      expect(resolveAcquirePlan(inner, { ...state, characterLevel: 1, options: byId }).lines.filter(line => !line.alreadyPresent)).toEqual([]);
    });
});
