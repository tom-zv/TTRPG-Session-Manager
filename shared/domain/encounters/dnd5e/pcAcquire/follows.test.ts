import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { initialPcBuild } from "../pcSheet.js";
import { pcAcquireChoices } from "./choices.js";
import { entity, option } from "./fixtures.testSupport.js";
import { pcFollowedPicks, pcFollowers } from "./follows.js";
import { pcPickedSpeedMark } from "./marks.js";
import { pcCatalogOrigin } from "./origins.js";
import { pcWithoutPickedFeatures } from "./replacements.js";

const at = (id: number, name: string, level: number, patch: Partial<PcCatalogOptionDetail> = {}) => option(id, "subclassFeature", name, { level, ...patch });
const list = (targets: PcCatalogOptionDetail[]) => [{ kind: "catalog" as const, key: "storm", label: "Choose", count: 1, options: targets }];
const [desert3, sea3, desert6, sea6] = [at(1, "Desert", 3), at(2, "Sea", 3), at(3, "Desert", 6), at(4, "Sea", 6, { metadata: { speeds: { swim: 30 } } })];
const bareAura = at(10, "Aura", 3, { choices: list([desert3, sea3]) });
const soul = at(11, "Soul", 6, { choices: list([desert6, sea6]), references: [{ relation: "mention", option: bareAura }] });
const aura = { ...bareAura, references: [{ relation: "mention" as const, option: soul }] };

const held = (detail: PcCatalogOptionDetail, picked?: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature => ({
  id: `f${detail.id}` as PcFeatureId, name: detail.name, category: "subclass", source: pcCatalogOrigin(detail), paragraphs: [],
  choices: picked ? [{ key: "storm", selections: [{ key: "1", label: picked.name, catalogId: picked.id }] }] : [], ...patch,
} as PcFeature);
const withFeatures = (...features: PcFeature[]): PcBuild => ({ ...initialPcBuild(entity), features });
const offers = (detail: PcCatalogOptionDetail, build: PcBuild) =>
  pcAcquireChoices(detail, { build, entity, characterLevel: 6 }).flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []);

describe("a pick that follows another feature's answer", () => {
  test("is the target of the same name, whichever way the two are linked", () => {
    const build = withFeatures(held(aura, sea3), held(soul));
    expect([...pcFollowedPicks(soul, build)].map(([key, target]) => [key, target.id])).toEqual([["storm", sea6.id]]);
    expect(offers(soul, build)).toEqual([sea6.id]);
    // The earlier feature follows nothing: its own question stays open to every environment.
    expect(offers(aura, withFeatures(held(aura), held(soul, desert6)))).toEqual([desert3.id, sea3.id]);
    expect([pcFollowers(aura, build).map(feature => feature.name), pcFollowers(soul, build)]).toEqual([["Soul"], []]);
  });

  test("asks as before while that answer is open, unheld, or names nothing the list shows", () => {
    for (const build of [withFeatures(held(aura)), withFeatures(), withFeatures(held(aura, at(5, "Volcano", 3)))]) expect(offers(soul, build)).toEqual([desert6.id, sea6.id]);
    const hiddenSea = { ...soul, choices: list([desert6, { ...sea6, hidden: true } as PcCatalogOptionDetail]) };
    expect(pcFollowedPicks(hiddenSea, withFeatures(held(aura, sea3))).size).toBe(0);
  });

  test("stays within one class when two hold the same features", () => {
    const of = (classId: string, suffix: string) => ({ classId: classId as PcClassId, id: suffix as PcFeatureId });
    const [first, second] = ["one", "two"] as PcClassId[];
    const build = withFeatures(held(aura, sea3, of("one", "a1")), held(soul, undefined, of("one", "s1")), held(aura, desert3, of("two", "a2")), held(soul, undefined, of("two", "s2")));
    expect([first, second].map(classId => pcFollowedPicks(soul, build, classId).get("storm")?.id)).toEqual([sea6.id, desert6.id]);
    expect([first, second].map(classId => pcFollowers(aura, build, classId).map(feature => feature.id))).toEqual([["s1"], ["s2"]]);
    const choices = (featureId: string) => pcAcquireChoices(soul, { build, entity, characterLevel: 6, featureId: featureId as PcFeatureId }).flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []);
    expect([choices("s1"), choices("s2")]).toEqual([[sea6.id], [desert6.id]]);
  });

  test("keeps offering the answer it holds from before", () => {
    expect(offers(soul, withFeatures(held(aura, sea3), held(soul, desert6)))).toEqual([desert6.id, sea6.id]);
  });
});

describe("a speed a picked feature gave", () => {
  const picked = held(sea6, undefined, { from: { ref: `feature:${"f11" as PcFeatureId}`, choice: "storm" }, source: { ...pcCatalogOrigin(sea6), applied: [pcPickedSpeedMark("swim", 30)] } });
  const swim = (feature: PcFeature, speed: number, others: PcFeature[] = [], options = [sea6, aura]) => pcWithoutPickedFeatures(
    { build: withFeatures(held(aura), ...others, feature), entity: { ...entity, speeds: { walk: 30, swim: speed } } }, [feature], new Map(options.map(entry => [entry.id, entry])),
  ).entity.speeds.swim;

  test("goes with it only while nothing else can explain it", () => {
    const swimmer = at(20, "Swimmer", 1, { metadata: { speeds: { swim: 30 } } });
    expect(swim(picked, 30)).toBeUndefined();
    expect(swim(picked, 40)).toBe(40);
    // Held before the pick, so the pick left no mark.
    expect(swim({ ...picked, source: pcCatalogOrigin(sea6) }, 30)).toBe(30);
    expect(swim(picked, 30, [held(swimmer)], [sea6, aura, swimmer])).toBe(30);
    // An owner that cannot be read could give it too.
    expect(swim(picked, 30, [held(swimmer)])).toBe(30);
  });
});
