import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { type PcAcquireContext, pcCatalogOrigin } from "./pcAcquire/origins.js";
import { pcAcquireChoices } from "./pcAcquire/choices.js";
import { resolveAcquirePlan, pcTrainingClaims } from "./pcAcquire/plan.js";
import { pcOtherGrants } from "./pcAcquire/background.js";
import { pcLegacyChoiceCategory, pcTrainingKey } from "./pcTraining.js";
import { pcMasteryIssue, pcMasteryMark, pcMasteryPicks, pcMasteryTaken, pcWithMasteryMarks } from "./pcMastery.js";
import { initialPcBuild } from "./pcSheet.js";
import { entity, option, acquire } from "./pcAcquire/fixtures.testSupport.js";

describe("weapon mastery is a saved answer, never training (catalog-effects-gaps 06)", () => {
  // The importer's vocabulary shape (catalogAwards `masteryKinds`): a kind's name and `weapon:` + its training key, no category.
  const kind = (label: string): PcCatalogValue => ({ label, value: `weapon:${pcTrainingKey(label)}` });
  const kinds = ["Battleaxe", "Dagger", "Glaive", "Greataxe", "Greatsword", "Handaxe", "Javelin", "Longbow", "Longsword", "Maul", "Musket", "Quarterstaff", "Shortbow", "Shortsword"].map(kind);
  // Totals converted to incremental awards at the raw levels, as `masteryAwards` does (Fighter 3/4/5/6 at 1/4/10/16).
  const awards = (totals: Record<number, number>): PcCatalogChoice[] => {
    let previous = 0;
    return Object.entries(totals).map(([level, total]) => {
      const count = total - previous;
      previous = total;
      return { kind: "proficiency", mastery: true, label: "Weapon Mastery", key: `weapon-mastery-${level}`, level: Number(level), count, values: kinds };
    });
  };
  const fighterClass = option(900, "class", "Fighter", { choices: awards({ 1: 3, 4: 4, 10: 5, 16: 6 }) });
  const barbarianClass = option(901, "class", "Barbarian", { choices: awards({ 1: 2, 4: 3, 10: 4 }) });
  const paladinClass = option(902, "class", "Paladin", { choices: awards({ 1: 2 }) });
  const monkClass = option(903, "class", "Monk");
  // The reviewed XPHB feat: one kind, no level, beside its ability increase.
  const weaponMaster = option(904, "feat", "Weapon Master", { choices: [
    { kind: "ability", key: "ability-1", label: "Ability increase", count: 1, amount: 1, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
    { kind: "proficiency", mastery: true, label: "Weapon Mastery", key: "weapon-mastery", count: 1, values: kinds },
  ] });
  // The homebrew feat a GM authors in the option editor: a typed Longsword is stored as the same value (D7).
  const fieldMaster = option(905, "feat", "Field Master", { choices: [
    { kind: "proficiency", mastery: true, label: "Weapon mastery", key: "mastery-1", count: 1, values: ["Longsword", "Javelin", "Maul"].map(kind) },
  ] });
  // A control: an ordinary typed weapon proficiency choice still trains.
  const armsTraining = option(906, "feat", "Arms Training", { choices: [
    { kind: "proficiency", label: "Choose a weapon", key: "weapon-1", count: 1, values: [{ label: "Longsword", value: "weapon:longsword", category: "weapon" }] },
  ] });
  const catalog = new Map([fighterClass, barbarianClass, paladinClass, monkClass, weaponMaster, fieldMaster, armsTraining].map(entry => [entry.id, entry]));
  const FIGHTER = "fighter" as PcClassId;
  const BARBARIAN = "barbarian" as PcClassId;
  const PALADIN = "paladin" as PcClassId;
  const classIn = (id: PcClassId, detail: PcCatalogOptionDetail, level: number, choices: PcFeatureChoice[] = []): PcClass =>
    ({ id, origin: { name: detail.name, catalogId: detail.id, choices }, level, hitDie: 10 });
  const answer = (key: string, ...labels: string[]): PcFeatureChoice => ({ key, selections: labels.map(label => ({ key: kind(label).value, label })) });
  const featHeld = (detail: PcCatalogOptionDetail, choices: PcFeatureChoice[], id = `feature-${detail.id}`): PcFeature => ({
    id: id as PcFeatureId, name: detail.name, category: "feat", source: pcCatalogOrigin(detail), choices, paragraphs: [],
  });
  const buildOf = (classes: PcClass[], features: PcFeature[] = []): PcBuild => ({ ...initialPcBuild(entity), classes, levels: classRecords(...classes), features });
  const plan = (detail: PcCatalogOptionDetail, build: PcBuild, context: Partial<PcAcquireContext>) =>
    resolveAcquirePlan(detail, { build, entity, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0), ...context }).lines;

  test("Brakka's three Fighter picks at 1 make no line and no weapon training; the award closes when it holds three distinct offered kinds", () => {
    const build = buildOf([classIn(FIGHTER, fighterClass, 1)]);
    const picks = answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword");
    const lines = plan(fighterClass, build, { classId: FIGHTER, selections: [picks] });
    expect(lines.filter(line => line.key.includes("weapon-mastery"))).toEqual([]);
    const { build: taken } = acquire(fighterClass, build, { classId: FIGHTER, selections: [picks] });
    expect(taken.training).toEqual(build.training);
    // Two of three, a repeat or an unoffered kind leave one open row with the award's stable key and level.
    for (const partial of [answer("weapon-mastery-1", "Longsword", "Javelin"), answer("weapon-mastery-1", "Longsword", "Javelin", "Javelin"),
      { key: "weapon-mastery-1", selections: [...answer("x", "Longsword", "Javelin").selections, { key: "weapon:spoon", label: "Spoon" }] }]) {
      expect(plan(fighterClass, build, { classId: FIGHTER, selections: [partial] }).filter(line => line.key.includes("weapon-mastery")))
        .toEqual([{ key: "900:training:choice.weapon-mastery-1", kind: "training", label: "Weapon Mastery", level: 1, unticked: "choice" }]);
    }
  });

  test("an award opens at its own class level: Barbarian asks at 1 and 4 and 10 and never at 16; Paladin asks once; Monk never", () => {
    const open = (detail: PcCatalogOptionDetail, level: number) => plan(detail, buildOf([classIn(BARBARIAN, detail, level)]), { classId: BARBARIAN })
      .filter(line => line.unticked === "choice").map(line => line.key.split("choice.")[1]);
    expect(open(barbarianClass, 3)).toEqual(["weapon-mastery-1"]);
    expect(open(barbarianClass, 16)).toEqual(["weapon-mastery-1", "weapon-mastery-4", "weapon-mastery-10"]);
    expect(open(paladinClass, 20)).toEqual(["weapon-mastery-1"]);
    expect(open(monkClass, 20)).toEqual([]);
    // Fighter 3 plus Barbarian 1 (character level 4) does not reach the Barbarian's level 4 award.
    const mixed = buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1)]);
    expect(pcAcquireChoices(barbarianClass, { build: mixed, classId: BARBARIAN, characterLevel: 4 }).map(choice => choice.key)).toEqual(["weapon-mastery-1"]);
  });

  test("the training a mastery answer stands for is nothing, in claims, other grants and the legacy destination; a typed weapon proficiency still trains", () => {
    const fighter = classIn(FIGHTER, fighterClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword"), answer("weapon-mastery-4", "Longbow")]);
    const build = buildOf([fighter], [featHeld(fieldMaster, [answer("mastery-1", "Maul")])]);
    expect(pcTrainingClaims(build, catalog)).toEqual({ identities: new Set(), certain: new Set(), incomplete: false, upgraded: [] });
    expect(pcOtherGrants(build, catalog)).toEqual({ skills: new Set(), tools: [], choices: [] });
    expect(pcLegacyChoiceCategory(fighterClass.choices[0])).toBeUndefined();
    const before = buildOf([classIn(FIGHTER, fighterClass, 1)]);
    const { build: trained } = acquire(armsTraining, before, { selections: [{ key: "weapon-1", selections: [{ key: "weapon:longsword", label: "Longsword" }] }] });
    expect(trained.training.weapons).toEqual(["Longsword"]);
    // Taking the GM's homebrew mastery feat beside it adds no weapon training either.
    const { build: mastered } = acquire(fieldMaster, trained, { selections: [answer("mastery-1", "Maul")] });
    expect(mastered.training).toEqual(trained.training);
    expect(mastered.features.find(feature => feature.source.catalogId === fieldMaster.id)?.choices).toEqual([answer("mastery-1", "Maul")]);
  });

  describe("pcMasteryIssue: one kind once, at a reached award", () => {
    const issue = (build: PcBuild, stored?: PcBuild) => pcMasteryIssue(build, catalog, stored);
    const fighter1 = (choices: PcFeatureChoice[] = [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword")]) => classIn(FIGHTER, fighterClass, 1, choices);

    test("Fighter 1 holding Longsword cannot pick it for Barbarian 1; a Barbarian may pick Longbow, its printed melee limit unchecked", () => {
      const stored = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1)]);
      const repeated = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(repeated, stored)).toEqual({ ref: `class:${BARBARIAN}`, key: "weapon-mastery-1", at: 0, message: expect.stringContaining("already") });
      expect(issue(buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longbow", "Greataxe")])]), stored)).toBeUndefined();
    });

    test("an imported Longsword and a GM-typed Longsword are one kind: the homebrew feat cannot repeat it, Maul saves", () => {
      const stored = buildOf([classIn(PALADIN, paladinClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin")])]);
      const withFeat = (pick: string) => buildOf(stored.classes, [featHeld(fieldMaster, [answer("mastery-1", pick)])]);
      expect(issue(withFeat("Longsword"), stored)).toMatchObject({ ref: `feature:feature-${fieldMaster.id}`, key: "mastery-1", at: 0 });
      expect(issue(withFeat("Javelin"), stored)).toMatchObject({ key: "mastery-1" });
      expect(issue(withFeat("Maul"), stored)).toBeUndefined();
    });

    test("the XPHB Weapon Master feat on a Paladin 4 with Longsword and Javelin: neither repeats, Glaive saves", () => {
      const stored = buildOf([classIn(PALADIN, paladinClass, 4, [answer("weapon-mastery-1", "Longsword", "Javelin")])]);
      const withFeat = (pick: string) => buildOf(stored.classes, [featHeld(weaponMaster, [answer("weapon-mastery", pick)])]);
      expect(issue(withFeat("Longsword"), stored)).toMatchObject({ key: "weapon-mastery" });
      expect(issue(withFeat("Javelin"), stored)).toMatchObject({ key: "weapon-mastery" });
      expect(issue(withFeat("Glaive"), stored)).toBeUndefined();
      expect(pcMasteryPicks(withFeat("Glaive"), catalog).map(pick => [pick.ref, pick.key, pick.value]))
        .toEqual([[`class:${PALADIN}`, "weapon-mastery-1", "weapon:longsword"], [`class:${PALADIN}`, "weapon-mastery-1", "weapon:javelin"], [`feature:feature-${weaponMaster.id}`, "weapon-mastery", "weapon:glaive"]]);
      expect(pcMasteryTaken(withFeat("Glaive"), catalog, `feature:feature-${weaponMaster.id}` as PcOriginRef, "weapon-mastery")).toEqual(new Set(["weapon:longsword", "weapon:javelin"]));
    });

    test("repeats within an answer and across the owner's awards are refused; an unknown kind is refused", () => {
      expect(issue(buildOf([fighter1([answer("weapon-mastery-1", "Longsword", "Longsword", "Javelin")])]))).toMatchObject({ at: 1 });
      const first = answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword");
      const fighter4 = classIn(FIGHTER, fighterClass, 4, [first]);
      const later = classIn(FIGHTER, fighterClass, 4, [first, answer("weapon-mastery-4", "Greatsword")]);
      expect(issue(buildOf([later]), buildOf([fighter4]))).toMatchObject({ key: "weapon-mastery-4", at: 0 });
      const unknown = classIn(FIGHTER, fighterClass, 4, [first, { key: "weapon-mastery-4", selections: [{ key: "weapon:spoon", label: "Spoon" }] }]);
      expect(issue(buildOf([unknown]), buildOf([fighter4]))).toMatchObject({ key: "weapon-mastery-4", message: "Not one of this choice's values." });
    });

    test("a premature award is refused by the owner's class level, also when another class makes up the character level", () => {
      expect(issue(buildOf([classIn(BARBARIAN, barbarianClass, 3, [answer("weapon-mastery-1", "Greataxe", "Handaxe"), answer("weapon-mastery-4", "Battleaxe")])])))
        .toMatchObject({ key: "weapon-mastery-4", message: "The character has not reached this award." });
      const mixed = buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-4", "Battleaxe")])]);
      expect(issue(mixed)).toMatchObject({ ref: `class:${BARBARIAN}`, key: "weapon-mastery-4" });
      expect(issue(buildOf([classIn(BARBARIAN, barbarianClass, 4, [answer("weapon-mastery-1", "Greataxe", "Handaxe"), answer("weapon-mastery-4", "Battleaxe")])]))).toBeUndefined();
    });

    test("held picks stay: an unchanged save passes even over a stored repeat, a new pick of a held kind is refused wherever it sits, and of two new ones the later goes", () => {
      const doubled = buildOf([fighter1(), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(doubled, doubled)).toBeUndefined();
      // The Fighter's new Longsword comes first in the build, the Barbarian's held one claims the kind.
      const stored = buildOf([fighter1([]), classIn(BARBARIAN, barbarianClass, 1, [answer("weapon-mastery-1", "Longsword", "Greataxe")])]);
      expect(issue(doubled, stored)).toMatchObject({ ref: `class:${FIGHTER}` });
      const fresh = buildOf([fighter1([]), classIn(BARBARIAN, barbarianClass, 1)]);
      expect(issue(doubled, fresh)).toMatchObject({ ref: `class:${BARBARIAN}` });
      // `only` judges one owner's picks; the others' new picks (an earlier request of the save) claim their kinds first,
      // whatever the build order (06-R2): judging the Fighter alone refuses its Longsword, as judging the Barbarian alone does.
      expect(pcMasteryIssue(doubled, catalog, fresh, ref => ref === `class:${FIGHTER}`)).toMatchObject({ ref: `class:${FIGHTER}`, at: 0, message: expect.stringContaining("already") });
      expect(pcMasteryIssue(doubled, catalog, fresh, ref => ref === `class:${BARBARIAN}`)).toMatchObject({ ref: `class:${BARBARIAN}`, at: 0 });
      // A feat before a class: the feat's new Longsword (acquired first) refuses the Fighter's, and the other way round.
      const featFirst = buildOf([fighter1()], [featHeld(fieldMaster, [answer("mastery-1", "Longsword")])]);
      const none = buildOf([fighter1([])]);
      expect(pcMasteryIssue(featFirst, catalog, none, ref => ref === `class:${FIGHTER}`)).toMatchObject({ ref: `class:${FIGHTER}`, at: 0 });
      expect(pcMasteryIssue(featFirst, catalog, none, ref => ref === `feature:feature-${fieldMaster.id}`)).toMatchObject({ ref: `feature:feature-${fieldMaster.id}` });
      // Partial answers are fine; an owner whose option is not read counts nothing.
      expect(issue(buildOf([fighter1([answer("weapon-mastery-1", "Longsword")])]))).toBeUndefined();
      expect(pcMasteryIssue(doubled, new Map(), fresh)).toBeUndefined();
    });

    test("a pick of an award above a level its class lost is new, not held: sent back after Fighter 4 → 3 it is refused (06-R3)", () => {
      const answers = [answer("weapon-mastery-1", "Longsword", "Javelin", "Greatsword"), answer("weapon-mastery-4", "Longbow")];
      const four = buildOf([classIn(FIGHTER, fighterClass, 4, answers)]);
      const replayed = buildOf([classIn(FIGHTER, fighterClass, 3, answers)]);
      expect(issue(replayed, four)).toEqual({ ref: `class:${FIGHTER}`, key: "weapon-mastery-4", at: 0, message: "The character has not reached this award." });
      expect(issue(four, four)).toBeUndefined();
      // An award the catalog moved above a level the class never lost stays held: the unchanged save passes.
      expect(issue(replayed, replayed)).toBeUndefined();
    });

    test("a class's award answered on a feature is refused, whatever the character level (06-R4)", () => {
      const mixed = (features: PcFeature[]) => buildOf([classIn(FIGHTER, fighterClass, 3), classIn(BARBARIAN, barbarianClass, 1)], features);
      const posed = featHeld(barbarianClass, [answer("weapon-mastery-4", "Battleaxe")]);
      expect(issue(mixed([posed]), mixed([]))).toEqual({ ref: `feature:feature-${barbarianClass.id}`, key: "weapon-mastery-4", at: 0, message: "This award is not this owner's to give." });
      // A subclass's own award is on its subclass; a class option posed as the subclass is refused too.
      const asSubclass = buildOf([{ ...classIn(BARBARIAN, barbarianClass, 4), subclass: { name: "Posed", catalogId: fighterClass.id, choices: [answer("weapon-mastery-1", "Maul")] } }]);
      expect(issue(asSubclass, buildOf([classIn(BARBARIAN, barbarianClass, 4)]))).toMatchObject({ ref: `subclass:${BARBARIAN}`, message: "This award is not this owner's to give." });
    });

    test("pcWithMasteryMarks marks each answered mastery award on its owner, keeps a mark whose choice is gone, and drops one whose answer went (06-R1)", () => {
      const build = buildOf([classIn(FIGHTER, fighterClass, 1, [answer("weapon-mastery-1", "Longsword")])], [featHeld(fieldMaster, [answer("mastery-1", "Maul")]), featHeld(armsTraining, [{ key: "weapon-1", selections: [{ key: "weapon:longsword", label: "Longsword" }] }])]);
      const marked = pcWithMasteryMarks(build, catalog);
      expect(marked.classes[0].origin.applied).toEqual([pcMasteryMark("weapon-mastery-1")]);
      expect(marked.features.map(feature => feature.source.applied)).toEqual([[pcMasteryMark("mastery-1")], undefined]);
      expect(pcWithMasteryMarks(marked, catalog)).toBe(marked);
      // The GM removed the choice: the mark is the answer's only evidence and stays.
      const removed = new Map(catalog).set(fieldMaster.id, { ...fieldMaster, choices: [] });
      expect(pcWithMasteryMarks(marked, removed).features[0].source.applied).toEqual([pcMasteryMark("mastery-1")]);
      // The answer went: so does its mark.
      const unanswered = { ...marked, features: [{ ...marked.features[0], choices: [] }, marked.features[1]] };
      expect(pcWithMasteryMarks(unanswered, catalog).features[0].source).not.toHaveProperty("applied");
    });
  });
});
