import { describe, expect, test } from "vitest";
import type { PcCatalogEdition, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { resolveChangePlan } from "../pcChangePlan.js";
import { initialPcPlayState } from "../pcSheet.js";
import { acquire, classOf, entity, fresh, option, withClass } from "./fixtures.testSupport.js";
import { pcOriginPackage } from "./originPackage.js";
import { pcAcquireChoices } from "./choices.js";
import { pcBuildOrigin, pcCatalogOrigin } from "./origins.js";
import { pcLostIncreaseIds, pcReleaseSavedIncreases } from "./savedIncreases.js";

const values = ["str", "dex", "con", "int", "wis", "cha"].map(value => ({ value, label: value }));
const orc = option(1, "species", "Orc", { metadata: { abilityIncreases: [{ ability: "str", amount: 2 }, { ability: "con", amount: 1 }] } });
const aarakocra = option(2, "species", "Aarakocra");
const soldier = option(3, "background", "Soldier", { edition: "2024", choices: [
  { kind: "weightedAbility", key: "ability-1", label: "Increases", values, distributions: [[2, 1], [1, 1, 1]], ceiling: 20 },
] });
const acolyte = option(4, "background", "Acolyte", { edition: "2014", metadata: { owes: ["abilities", "feat"] } });
const wildspacer = option(5, "background", "Wildspacer", { metadata: { owes: ["abilities"] } });
const homebrew = option(6, "background", "Lamplighter");
const fighter = (edition?: PcCatalogEdition) => option(10, "class", "Fighter", edition ? { edition } : {});
const highland = option(7, "lineage", "Highland", { metadata: { abilityIncreases: [{ ability: "wis", amount: 1 }] } });
const plain = option(8, "lineage", "Lowland");
const folk = option(9, "species", "Folk", { choices: [
  { kind: "lineage", key: "lineage", label: "Lineage", count: 1, options: [highland, plain] },
] });

type Given = { species?: PcCatalogOptionDetail; background?: PcCatalogOptionDetail; edition?: PcCatalogEdition; build?: Partial<PcBuild>; unread?: PcCatalogOptionDetail[] };
function judge({ species, background, edition, build = {}, unread = [] }: Given, classed = true) {
  const read = [species, background, fighter(edition), highland, plain].filter(entry => entry !== undefined && !unread.includes(entry)) as PcCatalogOptionDetail[];
  return pcOriginPackage(withClass(classOf(), {
    ...(classed ? {} : { classes: [], levels: [] }),
    ...(species ? { species: pcBuildOrigin(species) } : {}), ...(background ? { background: pcBuildOrigin(background) } : {}), ...build,
  }), new Map(read.map(entry => [entry.id, entry])));
}
const custom = (background: PcCatalogOptionDetail): Partial<PcBuild> =>
  ({ background: { ...pcBuildOrigin(background), custom: { abilities: [{ ability: "con", amount: 2 }, { ability: "wis", amount: 1 }] } } });

describe("one origin gives the ability increases", () => {
  test("a background that prints them is the one, whatever the species, the class or their editions", () => {
    for (const species of [orc, aarakocra, undefined]) for (const edition of ["2014", "2024", undefined] as const) {
      expect(judge({ species, background: soldier, edition })).toEqual({ increases: "background", asks: { abilities: false, feat: false } });
    }
  });

  test("an older background and a species without increases ask for them, whatever the edition", () => {
    for (const edition of ["2014", "2024", undefined] as const) expect(judge({ species: aarakocra, background: acolyte, edition }).increases).toBe("question");
  });

  test("an older species keeps its increases beside an older background, except under the 2024 rules", () => {
    expect(judge({ species: orc, background: acolyte, edition: "2014" })).toEqual({ increases: "species", asks: { abilities: false, feat: false } });
    expect(judge({ species: orc, background: acolyte })).toMatchObject({ increases: "species" });
    expect(judge({ species: orc, background: acolyte, edition: "2024" })).toEqual({ increases: "question", asks: { abilities: true, feat: true } });
  });

  test("without a class the species' edition decides, and a typed class has none", () => {
    expect(judge({ species: { ...aarakocra, edition: "2024" }, background: acolyte }, false).asks).toEqual({ abilities: true, feat: true });
    expect(judge({ species: orc, background: acolyte }, false)).toEqual({ increases: "species", asks: { abilities: false, feat: false } });
    const typed = { classes: [classOf({ origin: { name: "Runeguard" } })] };
    expect(judge({ species: orc, background: acolyte, build: typed })).toMatchObject({ increases: "species" });
    // The starting class decides, not the first one listed.
    const later = { startingClassId: classOf().id, classes: [classOf({ id: "other" as never, origin: { name: "Older", catalogId: 99, choices: [] } }), classOf()] };
    expect(judge({ species: orc, background: acolyte, edition: "2024", build: later })).toMatchObject({ increases: "question" });
  });

  test("the answer is the background's: it counts as given and stays asked", () => {
    expect(judge({ species: aarakocra, background: acolyte, edition: "2024", build: custom(acolyte) })).toEqual({ increases: "background", asks: { abilities: true, feat: true } });
    // Any ability chosen under the 2014 rules is the background's too, and no question.
    expect(judge({ species: orc, background: acolyte, edition: "2014", build: custom(acolyte) })).toEqual({ increases: "background", asks: { abilities: false, feat: false } });
  });

  test("a feat its book prints is not asked, though this catalog leaves it out", () => {
    expect(judge({ species: aarakocra, background: wildspacer, edition: "2024" }).asks).toEqual({ abilities: true, feat: false });
  });

  test("a lineage's increases are the species'; before one is picked, only the 2024 rules decide", () => {
    const picked = (id: number) => ({ species: { ...pcBuildOrigin(folk), choices: [{ key: "lineage", selections: [{ key: "a", label: "a", catalogId: id }] }] } });
    expect(judge({ species: folk, background: acolyte, edition: "2014" })).toMatchObject({ increases: "unknown" });
    expect(judge({ species: folk, background: acolyte, edition: "2014", build: picked(7) })).toMatchObject({ increases: "species" });
    expect(judge({ species: folk, background: acolyte, edition: "2014", build: picked(8) })).toMatchObject({ increases: "question" });
    expect(judge({ species: folk, background: acolyte, edition: "2014", build: picked(8), unread: [plain] })).toMatchObject({ increases: "unknown" });
    expect(judge({ species: folk, background: acolyte, edition: "2024" })).toMatchObject({ increases: "question" });
  });

  test("increases the species or its lineage applied already count as the package, so nothing is asked beside them", () => {
    const applied = { species: { ...pcBuildOrigin(orc), applied: ["fixed.str", "fixed.con"] } };
    expect(judge({ species: orc, background: acolyte, edition: "2024", build: applied })).toEqual({ increases: "species", asks: { abilities: false, feat: true } });
    const feature = { id: "feature-1" as PcFeatureId, name: "Highland", source: { ...pcCatalogOrigin(highland), applied: ["fixed.wis"] }, category: "species" as const, choices: [], paragraphs: [] };
    expect(judge({ species: folk, background: acolyte, edition: "2024", build: { features: [feature] } })).toMatchObject({ increases: "species" });
    // The option says what a feature is, whatever category it is filed under; one that cannot be read leaves it open.
    const chosen = { ...feature, category: "feat" as const, from: { ref: "species" as const, choice: "lineage" } };
    expect(judge({ species: folk, background: acolyte, edition: "2024", build: { features: [chosen] } })).toMatchObject({ increases: "species" });
    expect(judge({ species: folk, background: acolyte, edition: "2024", build: { features: [chosen] }, unread: [highland] })).toMatchObject({ increases: "unknown" });
    const feat = { ...feature, source: { ...feature.source, catalogId: 30 } };
    expect(judge({ species: folk, background: acolyte, edition: "2024", build: { features: [feat] } })).toMatchObject({ increases: "question" });
    // A mark of another kind is no increase.
    const other = { species: { ...pcBuildOrigin(orc), applied: ["choice.tools-1.lute", "speed.walk.30"] } };
    expect(judge({ species: orc, background: acolyte, edition: "2024", build: other })).toMatchObject({ increases: "question" });
  });

  test("an entry without the marker, a typed origin or one that cannot be read asks nothing", () => {
    const nothing = { increases: "unknown", asks: { abilities: false, feat: false } };
    expect(judge({ species: aarakocra, background: homebrew, edition: "2024" })).toEqual(nothing);
    expect(judge({ species: orc, edition: "2024" })).toEqual(nothing);
    expect(judge({ species: orc, background: acolyte, edition: "2024", unread: [acolyte] })).toEqual(nothing);
    expect(judge({ species: orc, background: acolyte, edition: "2014", unread: [orc] })).toEqual(nothing);
    expect(judge({ background: acolyte, edition: "2014", build: { species: { name: "Marsh Folk" } } })).toEqual(nothing);
    const unreadClass = withClass(classOf(), { species: pcBuildOrigin(orc), background: pcBuildOrigin(acolyte) });
    expect(pcOriginPackage(unreadClass, new Map([[1, orc], [4, acolyte]]))).toEqual(nothing);
  });
});

describe("the species' increases give way in its plan and in the save", () => {
  const giant = option(20, "species", "Giantkin", { metadata: { abilityIncreases: [{ ability: "str", amount: 2 }], proficiencies: [{ kind: "skill", value: "athletics", label: "Athletics" }] }, choices: [
    { kind: "ability", key: "ability-any", label: "Increase", count: 1, amount: 1, values },
    { kind: "lineage", key: "lineage", label: "Lineage", count: 1, options: [option(21, "lineage", "Stone"), highland] },
  ] });
  const stone = option(21, "lineage", "Stone", { choices: [{ kind: "ability", key: "ability-stone", label: "Increase", count: 1, amount: 1, values }] });
  const options = new Map([giant, stone, highland, soldier, acolyte, fighter()].map(entry => [entry.id, entry]));
  const pick = (key: string, ability: string) => ({ key, selections: [{ key: ability, label: ability }] });
  const lineage = (applied?: string[]) => ({
    id: "stone" as PcFeatureId, name: "Stone", category: "species" as const, source: { ...pcCatalogOrigin(stone), ...(applied ? { applied } : {}) },
    from: { ref: "species" as const, choice: "lineage" }, choices: applied ? [pick("ability-stone", "wis")] : [], paragraphs: [],
  });
  const held = (background: PcCatalogOptionDetail): PcBuild => withClass(classOf(), {
    background: pcBuildOrigin(background), features: [lineage(["choice.ability-stone.wis"])],
    species: { ...pcBuildOrigin(giant), applied: ["fixed.str", "choice.ability-any.con", "replaced.ability-dex=1"], choices: [pick("ability-any", "con")] },
  });

  test("beside a background that gives them, neither the species nor its lineage offers or asks one, and its other traits stay", () => {
    const build = withClass(classOf(), { background: pcBuildOrigin(soldier), species: pcBuildOrigin(giant), features: [lineage()] });
    expect(fresh(giant, build, { options }).map(line => line.label)).toEqual(["Athletics", "Lineage"]);
    expect(pcAcquireChoices(giant, { build, options, characterLevel: 3 }).map(choice => choice.key)).toEqual(["lineage"]);
    expect(pcAcquireChoices(stone, { build, options, characterLevel: 3 })).toEqual([]);
    // Beside an older one, or where the background cannot be read, they are offered as printed.
    for (const given of [{ build: { ...build, background: pcBuildOrigin(acolyte) }, options }, { build, options: undefined }]) {
      expect(fresh(giant, given.build, given).filter(line => line.kind === "abilityIncrease").map(line => line.label)).toEqual(["STR +2", "Increase"]);
    }
  });

  test("increases applied before stay the plan's own, so nothing about them changes on an unchanged save", () => {
    const build = held(soldier);
    expect(acquire(giant, build, { options }).entity.abilityScores).toEqual(entity.abilityScores);
    expect(pcAcquireChoices(giant, { build, options, characterLevel: 3 }).map(choice => choice.key)).toContain("ability-any");
    expect(pcLostIncreaseIds(build, build)).toEqual([]);
    expect(pcReleaseSavedIncreases(build, { build, entity }, options)).toEqual({ build, entity });
  });

  test("a new background releases the species' and its lineage's once, with their answers, and names them in its preview", () => {
    const before = held(acolyte);
    const after = { ...before, background: pcBuildOrigin(soldier) };
    expect(pcLostIncreaseIds(before, after)).toEqual(expect.arrayContaining([soldier.id, giant.id, stone.id]));
    const once = pcReleaseSavedIncreases(before, { build: after, entity }, options);
    expect(once.entity.abilityScores).toEqual({ ...entity.abilityScores, str: 8, con: 11, wis: 15 });
    // What the lineage had replaced does not come back with it either.
    expect(once.build.species).toEqual({ ...pcBuildOrigin(giant), applied: ["replaced.ability-dex"], choices: [] });
    expect(once.build.features[0]).toMatchObject({ choices: [] });
    expect(once.build.features[0].source.applied).toBeUndefined();
    const plan = resolveChangePlan({ build: before, entity, play: initialPcPlayState() }, { kind: "background", to: pcBuildOrigin(soldier) }, options);
    expect(plan.removes.filter(row => row.what === "abilityIncrease").map(row => row.label)).toEqual(["Giantkin: CON +1", "Giantkin: STR +2", "Stone: WIS +1"]);
  });

  test("a background that cannot be read releases nothing", () => {
    const before = held(acolyte);
    const after = { ...before, background: pcBuildOrigin(soldier) };
    const unread = new Map([...options].filter(([id]) => id !== soldier.id));
    expect(pcReleaseSavedIncreases(before, { build: after, entity }, unread)).toEqual({ build: after, entity });
  });
});
