import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureChoice, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcWithOriginAnswers } from "./origins.js";
import { pcBranchChoices, pcUnavailableFeat, pcSelectedBranches, pcBackgroundGrantCounts, pcChoiceReplacedByCustom, pcCustomPartIssue } from "./branches.js";
import { pcAcquireChoices } from "./choices.js";
import { resolveAcquirePlan } from "./plan.js";
import { pcWithoutDisplacedBranches, pcDisplacedFeatures } from "./replacements.js";
import { applyPcBackgroundCustom } from "./background.js";
import { applyAcquireLines } from "./apply.js";
import { initialPcBuild } from "../pcSheet.js";
import { entity, option, fresh } from "./fixtures.testSupport.js";

// 14b: the catalog details the importer and the catalog read make of the pinned records (Rewarded BMT, Haunted One RHW,
// House Agent ERLW, Dragonborn and Draconblood, Half-Elf and Fleet of Foot, Elf and High Elf).
describe("exclusive packages (14b)", () => {
  const feat = (id: number, name: string, hidden?: true) => ({ id, kind: "feat" as const, name, source: "PHB", origin: "imported" as const, ...(hidden ? { hidden } : {}) });
  const lucky = feat(201, "Lucky");
  const initiate = feat(202, "Magic Initiate");
  const skilled = feat(203, "Skilled");
  const feats = { id: "feats", label: "Choose a feat", alternatives: [1, 2, 3].map(n => ({ id: `feats-${n}`, label: `Feat ${n}` })) };
  const branch = (n: number) => ({ groupId: "feats", alternativeId: `feats-${n}` });
  const linked = (n: number, target: ReturnType<typeof feat>): PcCatalogChoice => ({ kind: "catalog", key: `feats-${n}`, label: "Feat", count: 1, options: [target], branch: branch(n) });
  // The catalog read leaves out a linked pick without a visible target, as with PHB not imported (`readPcCatalogOption`).
  const rewarded = (...targets: Array<ReturnType<typeof feat> | undefined>) => option(200, "background", "Rewarded", {
    metadata: { groups: [feats], proficiencies: [{ kind: "skill", value: "insight", label: "Insight" }] },
    choices: targets.flatMap((target, at) => target ? [linked(at + 1, target)] : []),
  });
  const start = (detail: PcCatalogOptionDetail, choices: PcFeatureChoice[] = []): PcBuild =>
    ({ ...initialPcBuild(entity), background: { name: detail.name, catalogId: detail.id, choices } });
  const pick = (key: string, value: string): PcFeatureChoice => ({ key, selections: [{ key: value, label: value }] });
  const take = (detail: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[]) => {
    const { lines } = resolveAcquirePlan(detail, { build, entity, characterLevel: 1, selections });
    return applyAcquireLines(detail, { build: pcWithOriginAnswers(build, "background", selections), entity, characterLevel: 1, selections }, lines, {
      options: new Map([lucky, initiate, skilled].map(target => [target.id, option(target.id, "feat", target.name)])), spells: new Map(), newId: prefix => `${prefix}-1`,
    });
  };

  test("Rewarded with PHB imported asks one question of three feats, and the pick grants that feat alone", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const asked = pcAcquireChoices(detail, { build: start(detail), characterLevel: 1 });
    expect(asked).toEqual([{ kind: "proficiency", key: "branch.feats", label: "Choose a feat", count: 1,
      values: [{ value: "feats-1", label: "Lucky" }, { value: "feats-2", label: "Magic Initiate" }, { value: "feats-3", label: "Skilled" }] }]);
    const open = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1 }).lines;
    expect(open.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(open).toContainEqual(expect.objectContaining({ key: "200:feature:choice.branch.feats", unticked: "choice" }));
    const taken = take(detail, start(detail), [pick("branch.feats", "feats-2")]);
    expect(taken.build.features.map(entry => [entry.name, entry.from])).toEqual([["Magic Initiate", { ref: "background", choice: "feats-2" }]]);
    expect(taken.build.background?.choices).toEqual([pick("branch.feats", "feats-2")]);
    // The question is answered: nothing more is asked of the feats.
    expect(pcAcquireChoices(detail, { build: taken.build, characterLevel: 1 })).toHaveLength(1);
    expect(fresh(detail, taken.build, { characterLevel: 1 }).filter(line => line.kind === "feature" && !line.alreadyPresent)).toEqual([]);
  });

  test("Rewarded on an XPHB default import, or with its PHB feats hidden, leaves the question open with nothing to take", () => {
    for (const detail of [rewarded(), rewarded(feat(201, "Lucky", true), feat(202, "Magic Initiate", true), feat(203, "Skilled", true))]) {
      expect(pcBranchChoices(detail)).toEqual([expect.objectContaining({ key: "branch.feats", values: [], label: expect.stringContaining("none of its options") })]);
      const lines = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1 }).lines;
      expect(lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
      expect(lines).toContainEqual(expect.objectContaining({ key: "200:feature:choice.branch.feats" }));
      // A forged answer selects nothing that grants: the plan has no feat.
      const forged = resolveAcquirePlan(detail, { build: start(detail), characterLevel: 1, selections: [pick("branch.feats", "feats-1")] }).lines;
      expect(forged.filter(line => line.apply?.kind === "feature")).toEqual([]);
    }
    // One hidden feat is not offered; the others are.
    expect(pcBranchChoices(rewarded(lucky, feat(202, "Magic Initiate", true), skilled))[0]).toMatchObject({ values: [{ value: "feats-1" }, { value: "feats-3" }] });
  });

  test("a granted feat players cannot take is said with the same sentence, not while it is held or Another feat stands in for it", () => {
    const spacer = { ...rewarded(), metadata: {}, choices: [], unavailableFeat: true as const };
    const notice = pcUnavailableFeat(spacer);
    expect(notice).toBe(pcBranchChoices(rewarded())[0].label);
    expect([pcUnavailableFeat(spacer, { held: true }), pcUnavailableFeat(spacer, { custom: { feat: "own" as PcFeatureId } }), pcUnavailableFeat(rewarded()), pcUnavailableFeat(undefined)])
      .toEqual([undefined, undefined, undefined, undefined]);
    expect(pcUnavailableFeat(spacer, { custom: { skills: ["arcana"] } })).toBe(notice);
    expect(pcAcquireChoices(spacer, { build: start(spacer), characterLevel: 1 })).toEqual([]);
  });

  test("a selected package gets its own feat even when a different origin has the same choice key and target", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const answer = pick("branch.feats", "feats-1");
    const build = start(detail, [answer]);
    const other: PcFeature = {
      id: "species-feat" as PcFeatureId, name: lucky.name, category: "feat", choices: [], paragraphs: [],
      source: { name: lucky.name, catalogId: lucky.id }, from: { ref: "species", choice: "feats-1" },
    };
    const taken = take(detail, { ...build, features: [other] }, [answer]);
    expect(taken.build.features).toMatchObject([other, { from: { ref: "background", choice: "feats-1" } }]);
  });

  test("Haunted One asks Survivor or a Dark Gift; the Dark Gift branch asks its feat and never grants Survivor", () => {
    const survivor = { ...feat(210, "Survivor"), source: "RHW" };
    const haunted = option(209, "background", "Haunted One", {
      metadata: { groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }, { id: "feats-2", label: "Dark Gift of your choice" }] }] },
      choices: [linked(1, survivor), { kind: "feat", key: "feats-2", label: "Choose feats", count: 1, filter: { families: ["DG"] }, branch: branch(2) }],
      references: [{ relation: "grant", option: survivor }],
    });
    expect(pcAcquireChoices(haunted, { build: start(haunted), characterLevel: 1 }).map(choice => choice.key)).toEqual(["branch.feats"]);
    expect(pcBranchChoices(haunted)[0]).toMatchObject({ values: [{ value: "feats-1", label: "Survivor" }, { value: "feats-2", label: "Dark Gift of your choice" }] });
    const gift = [pick("branch.feats", "feats-2")];
    expect(pcAcquireChoices(haunted, { build: start(haunted), characterLevel: 1, selections: gift }).map(choice => choice.key)).toEqual(["branch.feats", "feats-2"]);
    const lines = resolveAcquirePlan(haunted, { build: start(haunted), characterLevel: 1, selections: gift }).lines;
    expect(lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(lines).toContainEqual(expect.objectContaining({ key: "209:feature:choice.feats-2", unticked: "choice" }));
  });

  const houseAgent = option(220, "background", "House Agent", {
    metadata: {
      groups: [{ id: "house", label: "Your house", alternatives: [{ id: "cannith", label: "Cannith" }, { id: "deneith", label: "Deneith" }, { id: "orien", label: "Orien" }] }],
      proficiencies: [
        { kind: "skill", value: "investigation", label: "Investigation" },
        { kind: "tool", value: "alchemist's supplies", label: "Alchemist's Supplies", branch: { groupId: "house", alternativeId: "cannith" } },
        { kind: "tool", value: "tinker's tools", label: "Tinker's Tools", branch: { groupId: "house", alternativeId: "cannith" } },
        ...["deneith", "orien"].map(house => ({ kind: "tool" as const, value: "vehicles (land)", label: "Vehicles (Land)", branch: { groupId: "house", alternativeId: house } })),
      ],
    },
    choices: ["deneith", "orien"].map(house => ({ kind: "proficiency" as const, key: `tool-${house}-anyGamingSet`, label: "Choose tool proficiencies", count: 1,
      values: [{ value: "tool:dice-set", label: "Dice Set", category: "tool" as const }, { value: "tool:playing-cards", label: "Playing Cards", category: "tool" as const }],
      branch: { groupId: "house", alternativeId: house } })),
  });

  test("House Agent gives one house's tools: Cannith its two, Orien Deneith's package with its own gaming set pick", () => {
    const tools = (house: string, more: PcFeatureChoice[] = []) => resolveAcquirePlan(houseAgent, { build: start(houseAgent), characterLevel: 1, selections: [pick("branch.house", house), ...more] })
      .lines.flatMap(line => line.apply?.kind === "training" ? [line.apply.value] : line.apply?.kind === "skill" ? [line.apply.skill] : []);
    expect(tools("cannith")).toEqual(["investigation", "Alchemist's Supplies", "Tinker's Tools"]);
    expect(tools("orien", [pick("tool-orien-anyGamingSet", "tool:dice-set")])).toEqual(["investigation", "Vehicles (Land)", "Dice Set"]);
    // Deneith's pick sent with Orien selected is not Orien's: it makes no line.
    expect(tools("orien", [pick("tool-deneith-anyGamingSet", "tool:dice-set")])).toEqual(["investigation", "Vehicles (Land)"]);
    expect(pcAcquireChoices(houseAgent, { build: start(houseAgent), characterLevel: 1, selections: [pick("branch.house", "orien")] }).map(choice => choice.key))
      .toEqual(["branch.house", "tool-orien-anyGamingSet"]);
    expect(tools("nobody")).toEqual(["investigation"]);
  });

  test("switching house gives up the displaced house's answers and their marks, keeping unrelated answers and marks (Q39)", () => {
    const held: PcBuild = {
      ...start(houseAgent, [pick("branch.house", "deneith"), pick("tool-deneith-anyGamingSet", "tool:dice-set"), pick("notes", "kept")]),
      features: [{ id: "feature-x" as PcFeatureId, name: "Kept", category: "feat", paragraphs: [], source: { name: "Kept" }, choices: [], from: { ref: "background", choice: "notes" } }],
    };
    const marked = { ...held, background: { ...held.background!, applied: ["prior.skill:investigation", "choice.tool-deneith-anyGamingSet.dice"] } };
    const selected = pcSelectedBranches(houseAgent, [pick("branch.house", "cannith")], marked.background?.choices);
    const next = pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(marked, "background", [pick("branch.house", "cannith")]), entity }, "background", houseAgent, selected).build;
    expect(next.background?.choices).toEqual([pick("branch.house", "cannith"), pick("notes", "kept")]);
    expect(next.background?.applied).toEqual(["prior.skill:investigation"]);
    expect(next.features.map(feature => feature.id)).toEqual(["feature-x"]);
  });

  test("a package feat left behind goes, while one whose text the player changed stays theirs, no longer the pick (14b-R1, design §1)", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const copy = (id: string, target: ReturnType<typeof feat>, patch: Partial<PcFeature> = {}): PcFeature => ({ id: id as PcFeatureId, name: target.name, category: "feat",
      paragraphs: [], source: { name: target.name, catalogId: target.id }, choices: [], from: { ref: "background", choice: "feats-1" }, ...patch });
    const held = (feature: PcFeature): PcBuild => ({ ...start(detail, [pick("branch.feats", "feats-1")]), features: [feature, { ...copy("independent", lucky), from: undefined }] });
    const switchTo = (build: PcBuild) => {
      const answers = [pick("branch.feats", "feats-3")];
      return pcWithoutDisplacedBranches({ build: pcWithOriginAnswers(build, "background", answers), entity }, "background", detail,
        pcSelectedBranches(detail, answers, build.background?.choices), { answers }).build.features;
    };
    expect(switchTo(held(copy("taken", lucky))).map(feature => feature.id)).toEqual(["independent"]);
    const edited = switchTo(held(copy("taken", lucky, { paragraphs: ["My luck."], sourceParagraphs: ["Lucky rules."] })));
    expect(edited.map(feature => [feature.id, feature.from])).toEqual([["taken", undefined], ["independent", undefined]]);
  });

  test("Another feat stands in for Rewarded's whole package and counts nothing; House Agent's quotas follow the selected house (14b-R5, R6)", () => {
    const detail = rewarded(lucky, initiate, skilled);
    const question = pcBranchChoices(detail)[0];
    expect(pcChoiceReplacedByCustom(detail, question, { feat: "f" as PcFeatureId })).toBe(true);
    expect(pcChoiceReplacedByCustom(detail, question, { skills: [] })).toBe(false);
    const custom = { ...start(detail, [pick("branch.feats", "feats-1")]), background: { ...start(detail).background!, choices: [pick("branch.feats", "feats-1")], custom: { feat: "f" as PcFeatureId } } };
    expect(pcAcquireChoices(detail, { build: custom, characterLevel: 1 })).toEqual([]);
    expect(resolveAcquirePlan(detail, { build: custom, characterLevel: 1 }).lines.filter(line => line.apply?.kind === "feature")).toEqual([]);
    expect(pcBackgroundGrantCounts(houseAgent, [pick("branch.house", "cannith")])).toEqual({ skills: 1, tools: 2 });
    expect(pcBackgroundGrantCounts(houseAgent, [pick("branch.house", "orien")])).toEqual({ skills: 1, tools: 2 });
    expect(pcBackgroundGrantCounts(houseAgent)).toEqual({ skills: 1, tools: 2 });
  });

  test("a selected package's own pick whose target the full catalog read no longer names is displaced; a hidden one is not (14b-R1)", () => {
    const taken: PcFeature = { id: "taken" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: { name: "Lucky", catalogId: lucky.id }, choices: [],
      from: { ref: "background", choice: "feats-1" } };
    const build: PcBuild = { ...start(rewarded(lucky), [pick("branch.feats", "feats-1")]), features: [taken] };
    const selected = new Map([["feats", "feats-1"]]);
    const retargeted = rewarded(skilled);
    expect(pcDisplacedFeatures(build, "background", retargeted, selected, [], true).map(feature => feature.id)).toEqual(["taken"]);
    // A player's read cannot tell a hidden target from a removed one: only the server's full read judges.
    expect(pcDisplacedFeatures(build, "background", retargeted, selected)).toEqual([]);
    expect(pcDisplacedFeatures(build, "background", rewarded(feat(201, "Lucky", true)), selected, [], true)).toEqual([]);
    expect(pcWithoutDisplacedBranches({ build, entity }, "background", retargeted, selected, { full: true }).build.features).toEqual([]);
  });

  test("taking a package pick's new target replaces its other copies of that choice only, without a repeated answer (Q54)", () => {
    const from = { ref: "background" as const, choice: "feats-1" };
    const held: PcFeature = { id: "held" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: { name: "Lucky", catalogId: lucky.id }, choices: [], from };
    const own: PcFeature = { ...held, id: "own" as PcFeatureId };
    delete own.from;
    const build: PcBuild = { ...start(rewarded(lucky), [pick("branch.feats", "feats-1")]), features: [held, own] };
    const selected = new Map([["feats", "feats-1"]]);
    const detail = rewarded(lucky);
    expect(pcDisplacedFeatures(build, "background", detail, selected)).toEqual([]);
    expect(pcDisplacedFeatures(build, "background", detail, selected, [], false, new Map([["feats-1", new Set([lucky.id])]]))).toEqual([]);
    const accepted = new Map([["feats-1", new Set([skilled.id])]]);
    expect(pcDisplacedFeatures(build, "background", detail, selected, [], false, accepted).map(feature => feature.id)).toEqual(["held"]);
    expect(pcWithoutDisplacedBranches({ build, entity }, "background", detail, selected, { accepted }).build.features.map(feature => feature.id)).toEqual(["own"]);
  });

  test("a background's new target replaces the copy its saved answer names, so one slot never holds two feats", () => {
    const held: PcFeature = { id: "held" as PcFeatureId, name: "Lucky", category: "feat", paragraphs: [], source: { name: "Lucky", catalogId: lucky.id }, choices: [], from: { ref: "background", choice: "feats-1" } };
    const answer: PcFeatureChoice = { key: "feats-1", selections: [{ key: `option:${lucky.id}`, label: "Lucky", catalogId: lucky.id }] };
    const build: PcBuild = { ...start(rewarded(lucky), [pick("branch.feats", "feats-1"), answer]), features: [held] };
    const accepted = new Map([["feats-1", new Set([skilled.id])]]);
    expect(pcDisplacedFeatures(build, "background", rewarded(skilled), new Map([["feats", "feats-1"]]), [], false, accepted).map(feature => feature.id)).toEqual(["held"]);
  });

  test("a choice of two keeps the hidden pick its saved answer names when the other line is accepted (C6b1-R5)", () => {
    const from = { ref: "background" as const, choice: "feats-1" };
    const held = (id: string, target: ReturnType<typeof feat>): PcFeature => ({ id: id as PcFeatureId, name: target.name, category: "feat", paragraphs: [], source: { name: target.name, catalogId: target.id }, choices: [], from });
    const answer: PcFeatureChoice = { key: "feats-1", selections: [lucky, skilled].map(target => ({ key: `option:${target.id}`, label: target.name, catalogId: target.id })) };
    const two = option(200, "background", "Rewarded", { metadata: { groups: [feats] },
      choices: [{ kind: "catalog", key: "feats-1", label: "Feat", count: 2, options: [skilled, initiate], branch: branch(1) }] });
    const build: PcBuild = { ...start(two, [pick("branch.feats", "feats-1"), answer]), features: [held("lucky", lucky), held("skilled", skilled)] };
    const selected = new Map([["feats", "feats-1"]]);
    const gone = (accepted: number[]) => pcDisplacedFeatures(build, "background", two, selected, [], false, new Map([["feats-1", new Set(accepted)]])).map(feature => feature.id);
    expect(gone([skilled.id])).toEqual([]);
    // A third pick does not fit beside the two named: the copy it takes the place of goes.
    expect(gone([initiate.id])).toEqual(["lucky", "skilled"]);
    expect(gone([skilled.id, initiate.id])).toEqual(["lucky"]);
  });

  // A class feature and its optional replacement: the printed one needs no question while no replacement can be taken.
  test("a printed alternative is held without a question until a replacement can be taken, and keeps a later improvement the other pair shares", () => {
    const [foe, enemy, explorer, deft, both] = [1, 2, 3, 4, 5].map(n => ({ id: 900 + n, kind: "classFeature" as const, name: `Feature ${n}`, source: "PHB", origin: "imported" as const }));
    const pair = (groupId: string) => ({ id: groupId, label: groupId, printed: "printed", level: 1, alternatives: [{ id: "printed", label: "Printed" }, { id: "other", label: "Other" }] });
    const side = (groupId: string, alternativeId: string, level: number, target: typeof foe): PcCatalogChoice =>
      ({ kind: "catalog", key: `${groupId}-${alternativeId}-${level}`, label: target.name, count: 1, level, options: [target], branch: { groupId, alternativeId } });
    const ranger = (replacement: typeof foe & { hidden?: true }) => option(700, "class", "Ranger", {
      metadata: { groups: [pair("enemy"), pair("land")] },
      choices: [side("enemy", "printed", 1, enemy), side("enemy", "printed", 6, both), side("enemy", "other", 1, replacement),
        side("land", "printed", 1, explorer), side("land", "printed", 6, both), side("land", "other", 1, deft)],
    });
    const build: PcBuild = { ...initialPcBuild(entity), startingClassId: "r" as never, classes: [{ id: "r" as never, origin: { name: "Ranger", catalogId: 700, choices: [] }, level: 6, hitDie: 10 }] };
    const lines = (detail: PcCatalogOptionDetail, selections: PcFeatureChoice[] = []) => resolveAcquirePlan(detail, { build, entity, classId: "r" as never, characterLevel: 6, selections })
      .lines.flatMap(line => line.apply?.kind === "feature" && !line.alreadyPresent ? [line.apply.optionId] : []);
    const questions = (detail: PcCatalogOptionDetail) => pcAcquireChoices(detail, { build, classId: "r" as never, characterLevel: 6 }).map(choice => choice.key);

    const hidden = ranger({ ...foe, hidden: true });
    expect(questions(hidden)).toEqual(["branch.land"]);
    expect(lines(hidden)).toEqual([enemy.id, both.id]);
    expect(questions(ranger(foe))).toEqual(["branch.enemy", "branch.land"]);
    expect(lines(ranger(foe))).toEqual([]);
    expect(lines(ranger(foe), [pick("branch.enemy", "printed"), pick("branch.land", "printed")])).toEqual([enemy.id, both.id, explorer.id]);
    expect(lines(ranger(foe), [pick("branch.enemy", "other"), pick("branch.land", "other")])).toEqual([foe.id, deft.id]);
  });

  test("Other proficiencies leaves the house question asked, and the drafted house sets the quota (14b-R5)", () => {
    const lyrandar = option(221, "background", "Wide Agent", { ...houseAgent, id: 221, metadata: { ...houseAgent.metadata,
      groups: [{ id: "house", label: "Your house", alternatives: [...houseAgent.metadata.groups![0].alternatives, { id: "lyrandar", label: "Lyrandar" }] }],
      proficiencies: [...houseAgent.metadata.proficiencies!, ...["a", "b", "c"].map(value => ({ kind: "tool" as const, value, label: value, branch: { groupId: "house", alternativeId: "lyrandar" } }))] } });
    const two = { tools: ["Forgery Kit", "Lute"] };
    expect(pcChoiceReplacedByCustom(lyrandar, pcBranchChoices(lyrandar)[0], { tools: [] })).toBe(false);
    const custom: PcBuild = { ...start(lyrandar), background: { ...start(lyrandar).background!, custom: two } };
    expect(pcAcquireChoices(lyrandar, { build: custom, characterLevel: 1 }).map(choice => choice.key)).toEqual(["branch.house"]);
    expect(pcCustomPartIssue(two, undefined, lyrandar)).toMatchObject({ part: "tools" });
    expect(pcCustomPartIssue(two, undefined, lyrandar, [pick("branch.house", "cannith")])).toBeUndefined();
    expect(pcCustomPartIssue(two, undefined, lyrandar, [pick("branch.house", "cannith"), pick("branch.house", "lyrandar")])).toBeUndefined();
  });

  // SCAG p153: two from among a gaming set, a musical instrument and thieves' tools. Every pair is two tools.
  test("Other proficiencies stands in for a pair question whose every answer gives as many tools, and only while it is on", () => {
    const of = (alternativeId: string) => ({ branch: { groupId: "tools", alternativeId } });
    const picked = (alternativeId: string, name: string): PcCatalogChoice => ({ kind: "proficiency", key: `tool-${alternativeId}-${name}`, label: "Choose tool proficiencies", count: 1,
      values: [{ value: `tool:${name}`, label: name, category: "tool" }], ...of(alternativeId) });
    const hunter = option(230, "background", "Urban Bounty Hunter", {
      metadata: { groups: [{ id: "tools", label: "Your two tool proficiencies", alternatives: [{ id: "both", label: "Gaming set and instrument" }, { id: "dice", label: "Gaming set and thieves' tools" }] }],
        proficiencies: [{ kind: "tool", value: "thieves' tools", label: "Thieves' Tools", ...of("dice") }] },
      choices: [picked("both", "dice-set"), picked("both", "lute"), picked("dice", "dice-set")],
    });
    const asked = (custom?: NonNullable<PcBuild["background"]>["custom"]) => pcAcquireChoices(hunter, { characterLevel: 1,
      build: { ...start(hunter), background: { ...start(hunter).background!, ...(custom ? { custom } : {}) } } }).map(choice => choice.key);
    expect([asked(), asked({ skills: ["arcana"] }), asked({ tools: ["Lute", "Drum"] })]).toEqual([["branch.tools"], ["branch.tools"], []]);
    expect(pcCustomPartIssue({ tools: ["Lute"] }, undefined, hunter)).toMatchObject({ part: "tools" });
    expect(pcCustomPartIssue({ tools: ["Lute", "Drum"] }, undefined, hunter)).toBeUndefined();
  });

  test("Other proficiencies takes only what the house owns: a tool held before it and one learned beside an unanswered pick stay (14b-R5)", () => {
    const held = (house: string, tools: string[], applied: string[] = []): PcBuild => ({ ...start(houseAgent, [pick("branch.house", house)]),
      background: { ...start(houseAgent, [pick("branch.house", house)]).background!, applied }, training: { ...initialPcBuild(entity).training, tools } });
    const customize = (stored: PcBuild) => applyPcBackgroundCustom(stored, { ...stored, background: { ...stored.background!, custom: { tools: ["Forgery Kit", "Lute"] } } },
      entity, houseAgent).build.training.tools;
    expect(customize(held("cannith", ["Alchemist's Supplies", "Tinker's Tools"], ["prior.training:tool.tinker's tools"]))).toEqual(["Tinker's Tools", "Forgery Kit", "Lute"]);
    expect(customize(held("cannith", ["Alchemist's Supplies", "Tinker's Tools"]))).toEqual(["Forgery Kit", "Lute"]);
    // Orien's gaming set was never answered: the Dice Set the character holds is not Orien's.
    expect(customize(held("orien", ["Vehicles (Land)", "Dice Set"]))).toEqual(["Dice Set", "Forgery Kit", "Lute"]);
  });
});
