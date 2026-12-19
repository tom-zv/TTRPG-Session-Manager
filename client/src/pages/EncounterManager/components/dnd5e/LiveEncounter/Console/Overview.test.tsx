import { screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { renderWithProviders } from "src/test/render.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { Overview } from "./Overview.js";

function overview(buried: boolean) {
  const snapshot = normalizeDnD5eEncounterState(state(9, {
    id: 7, entityStates: [entity({ instanceId: 0, displayName: "Seren" }), entity({ instanceId: 4, displayName: "Goblin" })],
  }));
  projectBoard(snapshot, changeEffects(snapshot.effects!, snapshot, {
    type: "apply", source: 4, targets: [{ instanceId: 0 }], preset: { name: "Poisoned" },
  })!);
  snapshot.entityStates[1].inGrave = buried;
  const controller = {
    isGm: true, board: { effects: snapshot.effects }, saves: { rows: [] }, visibleEntities: snapshot.entityStates,
    handleSelectEntity: () => undefined, targets: undefined,
  } as unknown as LiveEncounterController;
  renderWithProviders(<Overview controller={controller} />);
}

describe("the GM's Overview names where an effect came from", () => {
  test("a buried source reads as dead", () => {
    overview(true);
    expect(screen.getByText(/From Goblin \(dead\)/)).toBeInTheDocument();
  });
  test("a living source does not", () => {
    overview(false);
    expect(screen.getByText(/From Goblin/)).not.toHaveTextContent("(dead)");
  });
});
