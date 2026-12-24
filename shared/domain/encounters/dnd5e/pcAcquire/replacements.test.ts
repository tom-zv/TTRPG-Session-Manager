import { pcOpenSubstitutes } from "./choices.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureChoice, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcWithOriginAnswers, type PcAcquireContext, pcCatalogOrigin } from "./origins.js";
import { pcLineageChain, pcSpeciesLineageIds } from "./lineage.js";
import { pcAcquireChoices } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { pcWithLineageReplacement, pcWithoutDisplacedBranches } from "./replacements.js";
import { applyAcquireLines } from "./apply.js";
import { initialPcBuild, initialPcPlayState, reconcilePcPlayState } from "../pcSheet.js";
import { resolveChangePlan } from "../pcChangePlan.js";
import { acquire, entity, option, fresh } from "./fixtures.testSupport.js";

describe("lineage replacement (14b)", () => {
  const lineageChoice = (targets: PcCatalogOptionDetail[]): PcCatalogChoice => ({ kind: "lineage", key: "lineage", label: "Lineage", count: 1,
    options: targets.map(target => ({ id: target.id, kind: target.kind, name: target.name, source: target.source, origin: target.origin })) });
  const draconblood = option(231, "lineage", "Draconblood", { metadata: { abilityIncreases: [{ ability: "int", amount: 2 }], replacesParentGrants: ["ability-str"] } });
  const dragonborn = option(230, "species", "Dragonborn", {
    metadata: { abilityIncreases: [{ ability: "str", amount: 2, grantId: "ability-str" }, { ability: "cha", amount: 1 }] }, choices: [lineageChoice([draconblood])],
  });
  // As imported: Fleet of Foot is a lineage of SCAG's Wood Elf Descent, itself the Half-Elf's lineage.
  const fleet = option(241, "lineage", "Variant – Wood Elf Descent – Fleet of Foot", { metadata: { speeds: { walk: 35 }, replacesParentGrants: ["skill-1"] } });
  const descent = option(242, "lineage", "Variant – Wood Elf Descent", { choices: [lineageChoice([fleet])] });
  const skills = [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }, { value: "stealth", label: "Stealth" }];
  const halfElf = option(240, "species", "Half-Elf", { choices: [{ kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 2, values: skills }, lineageChoice([descent])] });
  const highElf = option(251, "lineage", "High", { metadata: { abilityIncreases: [{ ability: "int", amount: 1 }] } });
  const elf = option(250, "species", "Elf", { metadata: { abilityIncreases: [{ ability: "dex", amount: 2 }], proficiencies: [{ kind: "skill", value: "perception", label: "Perception" }] },
    choices: [lineageChoice([highElf])] });
  const options = new Map([draconblood, fleet, descent, highElf].map(entry => [entry.id, entry]));
  const species = (detail: PcCatalogOptionDetail, patch: Partial<PcBuild["species"] & object> = {}): PcBuild =>
    ({ ...initialPcBuild(entity), originScores: { method: "manual", base: { str: 10, dex: 14, con: 12, int: 10, wis: 16, cha: 10 } }, species: { name: detail.name, catalogId: detail.id, choices: [], ...patch } });
  const lineageOf = (target: PcCatalogOptionDetail): PcFeatureChoice => ({ key: "lineage", selections: [{ key: "lineage", label: target.name, catalogId: target.id }] });

  test("Custom Lineage keeps one linked feat across variants and lists the same unlinked feat as kept on removal", () => {
    const dark = option(261, "lineage", "Darkvision");
    const skill = option(262, "lineage", "Skill Proficiency");
    const feat = option(263, "feat", "Magic Initiate", { metadata: { repeatable: true } });
    const key = "custom-lineage-feat";
    const custom = option(260, "species", "Custom Lineage", { choices: [
      { kind: "feat", key, label: "Choose a feat", count: 1, filter: { families: [] } }, lineageChoice([dark, skill]),
    ] });
    const catalog = new Map([custom, dark, skill, feat].map(entry => [entry.id, entry]));
    const manual: PcFeature = { id: "old" as PcFeatureId, name: feat.name, category: "feat", source: pcCatalogOrigin(feat), paragraphs: [], choices: [] };
    const start = { ...species(custom, { applied: ["choice.feats-1-any.Magic Initiate"] }), features: [manual] };
    expect(fresh(custom, start).map(line => line.key)).toContain(`260:feature:choice.${key}`);
    let id = 0;
    const take = (before: PcBuild, selections: PcFeatureChoice[]) => {
      const context = { build: before, entity, characterLevel: 1, selections, options: catalog };
      const plan = resolveAcquirePlan(custom, context);
      const state = pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(before, "species", selections), entity },
        "species", custom, new Map(), { answers: selections, options: catalog });
      return applyAcquireLines(custom, { ...context, ...state }, plan.lines, {
        options: catalog, spells: new Map(), newId: prefix => `${prefix}-${++id}`,
      }).build;
    };
    const answer = { key, selections: [{ key: "pick-1", label: feat.name, catalogId: feat.id }] };
    const first = take(start, [answer, lineageOf(dark)]);
    const linked = first.features.find(feature => feature.from?.choice === key);
    expect(linked).toMatchObject({ from: { ref: "species", choice: key }, source: { catalogId: feat.id } });
    const ids = pcSpeciesLineageIds(custom, first, [lineageOf(skill)]);
    expect(pcLineageChain(custom, ids, catalog).details).toEqual([skill]);
    expect(pcLineageChain(custom, [...ids, dark.id], catalog).details).toEqual([skill]);
    const switched = take(first, [lineageOf(skill)]);
    expect(switched.species?.choices).toEqual([answer, lineageOf(skill)]);
    expect(switched.features).toEqual([manual, linked, expect.objectContaining({ name: skill.name })]);
    const cleared = resolveChangePlan({ build: switched, entity, play: initialPcPlayState() }, { kind: "species" }, catalog);
    expect(cleared.build.features).toEqual([manual]);
    expect(cleared.keeps).toContainEqual({ what: "feature", id: manual.id, label: feat.name, kept: "unattributed" });
  });
  const increases = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext> = {}) =>
    resolveAcquirePlan(detail, { build, entity, characterLevel: 1, ...context }).lines.flatMap(line => line.apply?.kind === "abilityIncrease" ? [line.label] : []);

  test("a lineage that replaces a species' skill takes its substitute with it, though the skill is held from elsewhere (C14-6)", () => {
    const finding = option(281, "lineage", "Mark of Finding", { metadata: { replacesParentGrants: ["skill-intimidation"] } });
    const orc = option(280, "species", "Half-Orc", {
      metadata: { proficiencies: [{ kind: "skill", value: "intimidation", label: "Intimidation", grantId: "skill-intimidation" }] },
      choices: [lineageChoice([finding]), { kind: "proficiency", key: "skill-intimidation-instead", label: "Instead", count: 1, substituteFor: "skill-intimidation",
        values: [{ category: "skill", value: "skill:arcana", label: "Arcana", eligibility: "untrained" }] }],
    });
    const build: PcBuild = { ...species(orc), skills: { intimidation: { rank: "proficient" } } };
    const asked = (selections: PcFeatureChoice[]) => pcOpenSubstitutes(orc, { build, characterLevel: 1, selections, taking: true, options: new Map([[finding.id, finding]]) });
    expect(asked([])).toEqual(["skill-intimidation-instead"]);
    expect(asked([lineageOf(finding)])).toEqual([]);
  });

  test("Dragonborn with Draconblood offers CHA +1 and not STR +2; High Elf leaves Elf's grants whole", () => {
    expect(increases(dragonborn, species(dragonborn))).toEqual(["STR +2", "CHA +1"]);
    expect(increases(dragonborn, species(dragonborn), { selections: [lineageOf(draconblood)], options })).toEqual(["CHA +1"]);
    const withHigh = resolveAcquirePlan(elf, { build: species(elf), entity, characterLevel: 1, selections: [lineageOf(highElf)], options }).lines;
    expect(withHigh.map(line => line.label)).toEqual(expect.arrayContaining(["Perception", "DEX +2", "High"]));
  });

  test("a held Dragonborn given Draconblood gives back STR +2, keeps CHA +1, and takes it again when the lineage goes", () => {
    const held = species(dragonborn, { applied: ["fixed.str", "fixed.cha"] });
    const scores = { ...entity.abilityScores, str: 12, cha: 11 };
    const replaced = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: scores } }, dragonborn, [draconblood]);
    expect(replaced.entity.abilityScores).toMatchObject({ str: 10, cha: 11 });
    expect(replaced.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=2"]);
    // Without the lineage's detail, the marks keep STR out of the plan, its claims and its change plans.
    expect(increases(dragonborn, { ...replaced.build, features: [{ id: "f" as PcFeatureId, name: "Draconblood", category: "species", paragraphs: [], source: { name: "Draconblood", catalogId: draconblood.id }, choices: [], from: { ref: "species", choice: "lineage" } }] }))
      .toEqual(["CHA +1"]);
    expect(pcWithLineageReplacement(replaced, dragonborn, [draconblood])).toBe(replaced);
    const restored = pcWithLineageReplacement(replaced, dragonborn, []);
    expect(restored.entity.abilityScores).toMatchObject({ str: 12, cha: 11 });
    expect(restored.build.species?.applied).toEqual(["fixed.cha", "fixed.str"]);
    // A score already lowered by hand is not taken below it, nor below the base.
    const low = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: { ...scores, str: 9 } } }, dragonborn, [draconblood]);
    expect(low.entity.abilityScores.str).toBe(9);
  });

  test("C2b-R1: a replaced increase a maximum cut short gives back what it gave, and takes the same again", () => {
    const held = species(dragonborn, { applied: ["fixed.str", "capped.str=1", "fixed.cha"] });
    const scores = { ...entity.abilityScores, str: 20, cha: 11 };
    const replaced = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: scores } }, dragonborn, [draconblood]);
    expect(replaced.entity.abilityScores.str).toBe(19);
    expect(replaced.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=1"]);
    const restored = pcWithLineageReplacement(replaced, dragonborn, []);
    expect(restored.entity.abilityScores.str).toBe(20);
    expect([...restored.build.species?.applied ?? []].sort()).toEqual(["capped.str=1", "fixed.cha", "fixed.str"]);
  });

  test("C2b-R1: another increase of the same ability keeps its own part of a capped total", () => {
    const twice = option(232, "species", "Titan", { metadata: { abilityIncreases: [{ ability: "str", amount: 2, grantId: "ability-str" }, { ability: "str", amount: 1, grantId: "ability-str-2" }] }, choices: [lineageChoice([draconblood])] });
    const held = species(twice, { applied: ["fixed.str", "capped.str=2"] });
    const replaced = pcWithLineageReplacement({ build: held, entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 20 } } }, twice, [draconblood]);
    expect([replaced.entity.abilityScores.str, replaced.build.species?.applied]).toEqual([19, ["fixed.str", "replaced.ability-str=1"]]);
  });

  test("Fleet of Foot under Wood Elf Descent replaces Skill Versatility: the answer goes and the choice is not asked; without it it is asked again", () => {
    const answered = species(halfElf, { choices: [{ key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "stealth", label: "Stealth" }] }] });
    expect(pcAcquireChoices(halfElf, { build: answered, characterLevel: 1 }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
    // The Descent alone replaces nothing; with Fleet of Foot answered on its feature, the species' skill choice is not asked.
    const withDescent = (choices: PcFeatureChoice[]): PcBuild => ({ ...answered, features: [{ id: "descent" as PcFeatureId, name: descent.name, category: "species", paragraphs: [],
      source: { name: descent.name, catalogId: descent.id }, choices, from: { ref: "species", choice: "lineage" } }] });
    expect(pcAcquireChoices(halfElf, { build: withDescent([]), characterLevel: 1, options }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
    expect(pcAcquireChoices(halfElf, { build: withDescent([lineageOf(fleet)]), characterLevel: 1, options }).map(choice => choice.key)).toEqual(["lineage"]);
    // Without the details, the species' marks say the same once recorded.
    const replaced = pcWithLineageReplacement({ build: withDescent([lineageOf(fleet)]), entity }, halfElf, [descent, fleet]);
    expect(pcAcquireChoices(halfElf, { build: replaced.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(["lineage"]);
    expect(replaced.build.species?.choices).toEqual([]);
    expect(replaced.build.species?.applied).toEqual(["replaced.skill-1"]);
    const restored = pcWithLineageReplacement(replaced, halfElf, []);
    expect(restored.build.species?.applied).toBeUndefined();
    expect(pcAcquireChoices(halfElf, { build: restored.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(["skill-1", "lineage"]);
  });

  test("a held Dragonborn whose STR was lowered to its base, or declined, records zero and gets none back (14b-R7)", () => {
    const lowered = pcWithLineageReplacement({ build: species(dragonborn, { applied: ["fixed.str", "fixed.cha"] }), entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 10, cha: 11 } } },
      dragonborn, [draconblood]);
    expect(lowered.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=0"]);
    const declined = pcWithLineageReplacement({ build: species(dragonborn, { applied: ["fixed.cha"] }), entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 10, cha: 11 } } },
      dragonborn, [draconblood]);
    expect(declined.build.species?.applied).toEqual(["fixed.cha", "replaced.ability-str=0"]);
    for (const replaced of [lowered, declined]) expect(pcWithLineageReplacement(replaced, dragonborn, []).entity.abilityScores.str).toBe(10);
  });

  test("a lineage the species' choice does not offer ends the chain: it replaces nothing of that species (14b-R8)", () => {
    expect(pcLineageChain(halfElf, [descent.id, fleet.id], options).details.map(detail => detail.id)).toEqual([descent.id, fleet.id]);
    expect(pcLineageChain(halfElf, [fleet.id], options)).toEqual({ details: [], known: true });
    expect(pcLineageChain(dragonborn, [descent.id], options)).toEqual({ details: [], known: true });
    expect(pcLineageChain(halfElf, [999], options).known).toBe(false);
  });

  test("a held Dragonborn that declined its increases records zero when Draconblood comes with CHA +1; an unchanged chain replays nothing (14b-R7, R9)", () => {
    const stored = species(dragonborn);
    const selections = [lineageOf(draconblood)];
    const { lines } = resolveAcquirePlan(dragonborn, { build: stored, entity, characterLevel: 1, selections, options });
    expect(lines.filter(line => line.kind === "abilityIncrease").map(line => line.label)).toEqual(["CHA +1"]);
    const apply = (build: PcBuild, chosen: typeof lines, known: ReadonlyMap<number, PcCatalogOptionDetail>, from?: PcBuild | null) =>
      applyAcquireLines(dragonborn, { build, entity, characterLevel: 1, selections, options: known }, chosen, { options: known, spells: new Map(), newId: prefix => `${prefix}-1`, stored: from });
    const taken = apply(stored, lines, options, stored);
    expect(taken.build.species?.applied).toEqual(expect.arrayContaining(["fixed.cha", "replaced.ability-str=0"]));
    // Without the stored build (a preview with none), the species counts as new: its STR was never offered.
    expect(apply(stored, lines, options).build.species?.applied).toContain("replaced.ability-str");
    // The catalog stops replacing STR: replaying the held answer changes nothing until an explicit refresh.
    const edited = new Map([...options, [draconblood.id, { ...draconblood, metadata: { ...draconblood.metadata, replacesParentGrants: [] } }]]);
    const replayed = apply(taken.build, [], edited, taken.build);
    expect(replayed.build.species?.applied).toEqual(taken.build.species?.applied);
    expect(apply(taken.build, [], edited).build.species?.applied).not.toContain("replaced.ability-str=0");
  });

  test("a species taken with Draconblood records the replacement and applies CHA alone", () => {
    const build = species(dragonborn);
    const selections = [lineageOf(draconblood)];
    const { lines } = resolveAcquirePlan(dragonborn, { build, entity, characterLevel: 1, selections, options });
    const taken = applyAcquireLines(dragonborn, { build, entity, characterLevel: 1, selections, options }, lines, { options, spells: new Map(), newId: prefix => `${prefix}-1` });
    expect(taken.entity.abilityScores).toMatchObject({ str: 10, cha: 11 });
    expect(taken.build.species?.applied).toEqual(expect.arrayContaining(["fixed.cha", "replaced.ability-str"]));
    expect(taken.build.features.map(feature => feature.name)).toEqual(["Draconblood"]);
  });

  test("a replaced counter leaves with its links and comes back as the same one, its spent uses kept", () => {
    const mark = option(271, "lineage", "Mark of Finding", { metadata: { replacesParentGrants: ["resource-relentless"] } });
    const orc = option(270, "species", "Half-Orc", { choices: [lineageChoice([mark])], metadata: {
      resources: [{ key: "relentless", label: "Relentless Endurance", capacity: { kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }] }] } });
    const taken = acquire(orc, species(orc));
    const [pool] = taken.build.pools;
    const linked = { ...taken.build, features: [{ id: "own" as PcFeatureId, name: "Second Wind", category: "species" as const, source: { name: "Own" }, choices: [], paragraphs: [], poolIds: [pool.id] }] };
    const play = { ...initialPcPlayState(), spent: { [pool.id]: 1 } };

    const without = pcWithLineageReplacement({ build: linked, entity }, orc, [mark]);
    expect([without.build.pools, without.build.features[0].poolIds ?? []]).toEqual([[], []]);
    expect(reconcilePcPlayState(without.build, play).spent).toEqual({ [pool.id]: 1 });
    expect(fresh(orc, without.build, { lineages: [mark.id], options: new Map([[mark.id, mark]]) }).filter(line => line.kind === "pool")).toEqual([]);
    const back = acquire(orc, without.build, { options: new Map(), lineages: [] });
    expect(back.build.pools).toEqual([pool]);
    expect(pcWithLineageReplacement(back, orc, []).build.species?.applied).toBeUndefined();

    // One the player made their own is no longer the species'.
    const manual = { ...pool };
    delete manual.scaling;
    expect(pcWithLineageReplacement({ build: { ...taken.build, pools: [{ ...manual, capacity: 2 }] }, entity }, orc, [mark]).build.pools).toHaveLength(1);
  });
});
