import { expect, test } from "vitest";
import type { PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { pcCastingFixture } from "../pcCastingFixtures.testSupport.js";
import { mageFeats, WARCRAFT_MARK } from "./identity.js";

test("a Warcraft feat counts from character level 4 on its own printing, whatever the class", () => {
  const { build } = pcCastingFixture("shadow");
  build.features.push({ id: "frost" as PcFeatureId, name: "Fingers of Frost", category: "feat", choices: [], paragraphs: [],
    source: { name: "Fingers of Frost", applied: [WARCRAFT_MARK + "frost"] } });
  expect(mageFeats(build)).toEqual({ clearcasting: false, frost: true, streak: false });
  const early = structuredClone(build);
  early.classes[0].level = 3;
  expect(mageFeats(early).frost).toBe(false);
  build.features.at(-1)!.source = { name: "Fingers of Frost" };
  expect(mageFeats(build).frost).toBe(false);
});
