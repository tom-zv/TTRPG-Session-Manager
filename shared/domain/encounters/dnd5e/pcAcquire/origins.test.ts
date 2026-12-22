import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcWithOriginAnswers } from "./origins.js";
import { resolveAcquirePlan } from "./plan.js";
import { refreshPcOrigin } from "./refresh.js";
import { applyAcquireLines } from "./apply.js";
import { entity, option, runeguard, ID, classOf, withClass } from "./fixtures.testSupport.js";

describe("answers stored with the choice they answer (10-r7)", () => {
  const skills = { key: "starting-skill-1", selections: [{ key: "arcana", label: "Arcana" }, { key: "insight", label: "Insight" }] };
  const tough = option(70, "feat", "Tough");
  const keen = option(71, "feat", "Keen Mind");
  const wayfarer = option(72, "species", "Wayfarer", { choices: [{ key: "feat-1", label: "Choose a feat", kind: "feat", count: 1, filter: { families: [] } }] });
  const library = new Map([wayfarer, tough, keen].map(entry => [entry.id, entry]));
  /** A species' feat answered as a stop answers it: the pick's feature line, with the answer. */
  const pickFeat = (build: PcBuild, feat: PcCatalogOptionDetail) => {
    const selections = [{ key: `new-${feat.id}`, label: feat.name, catalogId: feat.id }];
    const context = { build, entity, characterLevel: 3, selections: [{ key: "feat-1", selections }] };
    const lines = resolveAcquirePlan(wayfarer, context).lines.filter(line => line.key === `${wayfarer.id}:feature:choice.feat-1.${feat.id}`);
    expect(lines).toHaveLength(1);
    return applyAcquireLines(wayfarer, context, lines, { options: library, spells: new Map(), newId: prefix => `${prefix}-${feat.id}` }).build;
  };

  test("a class's, species' or background's answers replace the stored answer to the same key and keep the others", () => {
    const tool = { key: "starting-tool-1", selections: [{ key: "manual", label: "Lute" }] };
    const build = withClass(classOf({ origin: { name: "Runeguard", catalogId: 10, choices: [skills, tool] } }), { species: { name: "Wayfarer", catalogId: 72, choices: [] } });
    const again = { key: "starting-skill-1", selections: [{ key: "history", label: "History" }, { key: "insight", label: "Insight" }] };
    const feat = { key: "feat-1", selections: [{ key: "pick-1", label: "Tough", catalogId: 70 }] };
    const answered = pcWithOriginAnswers(pcWithOriginAnswers(build, `class:${ID}`, [again]), "species", [feat]);
    expect(answered.classes[0].origin.choices).toEqual([again, tool]);
    expect(answered.species?.choices).toEqual([feat]);
    expect(pcWithOriginAnswers(answered, "species", [])).toBe(answered);
    expect(pcWithOriginAnswers(answered, "feature:any" as never, [again])).toBe(answered);
  });

  test("a feat acquired for a species' choice names the species and the choice; one added by itself names nothing", () => {
    const build = withClass(classOf(), { species: { name: "Wayfarer", catalogId: 72, choices: [] } });
    const picked = pickFeat(build, tough).features.find(feature => feature.source.catalogId === tough.id);
    expect(picked?.from).toEqual({ ref: "species", choice: "feat-1" });

    // The Features tab acquires the feat on its own: it answers no stop's choice.
    const added = applyAcquireLines(keen, { build, entity, characterLevel: 3 }, resolveAcquirePlan(keen, { build, entity, characterLevel: 3 }).lines,
      { options: library, spells: new Map(), newId: prefix => `${prefix}-keen` }).build.features.find(feature => feature.source.catalogId === keen.id);
    expect(added).toBeDefined();
    expect(added?.from).toBeUndefined();
  });

  test("refreshing an origin keeps its stored answers", () => {
    const build = withClass(classOf({ origin: { name: "Runeguard", catalogId: 10, choices: [skills] } }));
    expect(refreshPcOrigin(build, `class:${ID}`, { ...runeguard, revision: 2 })?.classes[0].origin.choices).toEqual([skills]);
  });
});
