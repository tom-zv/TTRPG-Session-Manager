import { describe, expect, test } from "vitest";
import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { resolveChangePlan } from "../pcChangePlan.js";
import { initialPcPlayState } from "../pcSheet.js";
import { applyPcBackgroundCustom } from "./background.js";
import { resolveAcquirePlan } from "./plan.js";
import { pcWithoutPickedFeatures } from "./replacements.js";
import { classOf, entity, option, withClass } from "./fixtures.testSupport.js";

describe("a feat the species and the background both give", () => {
  const crafter = option(60, "feat", "Crafter", { families: ["O"] });
  const initiate = option(61, "feat", "Magic Initiate", { families: ["O"], metadata: { repeatable: true } });
  const human = option(62, "species", "Human", { choices: [{ kind: "feat", key: "feat", label: "Origin feat", count: 1, filter: { families: ["O"] } }] });
  const printing = (feat: typeof crafter) => option(63, "background", "Artisan", { references: [{ relation: "grant", option: feat }] });
  const answers = [{ key: "tools", selections: [{ key: "smith", label: "Smith's Tools" }] }];
  const copy = (feat: typeof crafter, owner: "species" | "background", id = "feature-shared"): PcFeature => ({
    id: id as PcFeatureId, name: feat.name, category: "feat", choices: answers, paragraphs: ["My wording."], sourceParagraphs: ["Printed."],
    source: { name: feat.name, catalogId: feat.id, catalogRevision: 1, ...(owner === "background" ? { applied: ["effects.1", "award.background"] } : { applied: ["effects.1"] }) },
    ...(owner === "species" ? { from: { ref: "species", choice: "feat" } } : {}),
  });
  /** The same copy with the printed wording. */
  const printed = (feature: PcFeature): PcFeature => {
    const next = { ...feature };
    delete next.sourceParagraphs;
    return next;
  };
  const held = (feat: typeof crafter, features: PcFeature[]): PcBuild => withClass(classOf(), {
    species: { name: "Human", catalogId: 62, choices: [{ key: "feat", selections: [{ key: "pick", label: feat.name, catalogId: feat.id }] }] },
    background: { name: "Artisan", catalogId: 63, choices: [] }, features,
  });
  const change = (feat: typeof crafter, features: PcFeature[], kind: "species" | "background") => resolveChangePlan(
    { build: held(feat, features), entity: { ...entity, hp: 20 }, play: initialPcPlayState() }, { kind }, new Map([crafter, initiate, human, printing(feat)].map(entry => [entry.id, entry])));

  test("the copy goes to the species' pick with its ID, answers and own wording, and is named under Keeps", () => {
    const plan = change(crafter, [copy(crafter, "background")], "background");
    expect(plan.build.features).toEqual([{ ...copy(crafter, "species") }]);
    expect([plan.removes.filter(row => row.what === "feature"), plan.keeps]).toEqual([[], [{ what: "feature", id: "feature-shared", label: "Crafter", kept: undefined }]]);
  });

  test("the copy goes to the background that prints it when the species goes", () => {
    expect(change(crafter, [copy(crafter, "species")], "species").build.features).toEqual([copy(crafter, "background")]);
  });

  test("two copies stored before each go with their own origin", () => {
    const both = [copy(crafter, "species"), copy(crafter, "background", "feature-other")].map(printed);
    expect(change(crafter, both, "background").build.features).toEqual([both[0]]);
    expect(change(crafter, both, "species").build.features).toEqual([both[1]]);
  });

  test("a feat that can repeat is never handed over: the lost copy goes, and Another feat takes only the background's", () => {
    const own = printed(copy(initiate, "background"));
    expect(change(initiate, [own], "background").build.features).toEqual([]);
    const stored = held(initiate, [own]);
    const alert: PcFeature = { id: "feature-alert" as PcFeatureId, name: "Alert", source: { name: "Alert" }, category: "feat", choices: [], paragraphs: [] };
    const next = { ...stored, background: { ...stored.background!, custom: { feat: alert.id } }, features: [own, alert] };
    const repeating = printing({ ...initiate, repeatable: true } as typeof initiate);
    expect(applyPcBackgroundCustom(stored, next, entity, repeating).build.features).toEqual([alert]);
    const once = held(crafter, [copy(crafter, "background")]);
    const swapped = { ...once, background: { ...once.background!, custom: { feat: alert.id } }, features: [...once.features, alert] };
    expect(applyPcBackgroundCustom(once, swapped, entity, printing(crafter)).build.features).toEqual([copy(crafter, "species"), alert]);
  });

  const brave = option(64, "feat", "Brave");
  const lessons = option(65, "optionalFeature", "Lessons", { choices: [{ kind: "feat", key: "lesson", label: "Origin feat", count: 1, filter: { families: ["O"] } }] });
  const lesson: PcFeature = { id: "feature-lessons" as PcFeatureId, name: "Lessons", category: "class", source: { name: "Lessons", catalogId: 65 }, paragraphs: [],
    choices: [{ key: "lesson", selections: [{ key: "pick", label: "Crafter", catalogId: 60 }] }] };
  const lessonRef = `feature:${lesson.id}` as const;
  const read = new Map([crafter, initiate, human, brave, lessons, printing(crafter)].map(entry => [entry.id, entry]));

  test("a pick counts the copy another owner holds, and one taken for an ability improvement is not shared", () => {
    const lines = (features: PcFeature[]) => resolveAcquirePlan(human, { build: held(crafter, features), characterLevel: 4, options: read,
      selections: [{ key: "feat", selections: [{ key: "pick", label: "Crafter", catalogId: 60 }] }] }).lines.map(line => [line.label, line.alreadyPresent === true]);
    const byLessons: PcFeature = { ...printed(copy(crafter, "species")), from: { ref: lessonRef, choice: "lesson" } };
    expect(lines([lesson, byLessons])).toEqual([["Crafter", true]]);
    const improvement = { ...printed(copy(crafter, "species", "feature-feat-at-level-4")), acquiredAtLevel: 4 };
    delete (improvement as Partial<PcFeature>).from;
    expect(lines([improvement])).toEqual([["Crafter", false]]);
  });

  test("the feat chosen as Another feat goes to the pick that names it once the background gives it up", () => {
    const own = printed(copy(crafter, "species"));
    delete (own as Partial<PcFeature>).from;
    const stored = { ...held(crafter, [own, lesson]), species: undefined };
    stored.background = { ...stored.background!, custom: { feat: own.id } };
    const next = { ...stored, background: { ...stored.background, custom: {} } };
    expect(applyPcBackgroundCustom(stored, next, entity, printing(brave), undefined, read).build.features)
      .toEqual([{ ...own, from: { ref: lessonRef, choice: "lesson" } }, lesson]);
  });

  test("Another feat that a pick holds is that copy, and one the player added by hand stays beside it", () => {
    const own = printed(copy(crafter, "species"));
    const byHand = { ...own };
    delete (byHand as Partial<PcFeature>).from;
    const another = { ...byHand, id: "feature-another" as PcFeatureId, choices: [] };
    const taken = (first: PcFeature) => {
      const stored = held(crafter, [first]);
      const next = { ...stored, background: { ...stored.background!, custom: { feat: another.id } }, features: [first, another] };
      const { build } = applyPcBackgroundCustom(stored, next, entity, printing(brave), undefined, read);
      return [build.features.map(feature => feature.id), build.background?.custom?.feat];
    };
    expect(taken(own)).toEqual([[own.id], own.id]);
    expect(taken(byHand)).toEqual([[own.id, another.id], another.id]);
  });

  test("no owner takes a copy over while another one stays, whichever owner that one has", () => {
    // Stored as two copies: the species' own, and the one of Lessons, which goes. The background prints the feat too.
    const own = printed(copy(crafter, "species"));
    const byLessons: PcFeature = { ...printed(copy(crafter, "species", "feature-other")), from: { ref: lessonRef, choice: "lesson" } };
    const stored = held(crafter, [lesson, own, byLessons]);
    const released = pcWithoutPickedFeatures({ build: stored, entity }, [lesson], read);
    expect(released.build.features).toEqual([own]);
  });
});
