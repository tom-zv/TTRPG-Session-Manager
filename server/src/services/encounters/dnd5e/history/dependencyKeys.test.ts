import { expect, test } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { isDeathWard } from "./dependencyKeys.js";

test("a spell is a Death Ward by its marker alone, and an item's or a one-off by its name", () => {
  const board = rosterState(state(1, { entityStates: [entity({ instanceId: 1 })] }));
  const applied = (name: string, more: object = {}) => isDeathWard(changeEffects(normalizeEffects(board), board, {
    type: "apply", source: "manual", targets: [{ instanceId: 1 }], preset: { name }, ...more })!.applications[0]);
  const spell = { origin: { kind: "spell", id: 7, revision: 2 } };
  expect(applied("Death Ward", spell)).toBe(false);
  expect(applied("Last breath", { ...spell, cast: { name: "deathWard", printing: "revised" } })).toBe(true);
  expect(applied("Amulet — Death Ward", { origin: { kind: "library", id: 7, revision: 2 } })).toBe(true);
  expect(applied("Death Ward")).toBe(true);
});
