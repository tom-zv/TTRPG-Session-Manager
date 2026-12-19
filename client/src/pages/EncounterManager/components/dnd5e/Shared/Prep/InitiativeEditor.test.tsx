import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { renderWithProviders } from "src/test/render.js";
import { InitiativeEditor } from "./InitiativeEditor.js";

const board: DnD5eEncounter = {
  ...state(3), phase: "setup", campaignId: 1, name: "Ford", description: "", status: "active",
  location: "", difficulty: "medium", createdAt: "", initiativeOrder: [0],
  entities: [{
    ...entity({ instanceId: 0, initiativeEntered: true, initiative: 10 }),
    name: "Scout", role: "creature", controllerUserIds: [], controllerRevision: 1,
    createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
    speeds: { walk: 30 }, size: "medium", alignment: "neutral",
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  }],
};

test.each([[true, /^No answer\. It may have applied\. Check the board before repeating it\.$/], [false, /^Change refused/]] as const)(
  "an initiative change without an answer (%s) is worded as unknown, a refusal as a refusal", async (unanswered, message) => {
    const user = userEvent.setup();
    const actions = { roster: { apply: vi.fn(async () => false) }, prep: {}, global: {} } as unknown as DnD5eEncounterActions;
    renderWithProviders(<InitiativeEditor encounter={board} actions={actions} disabled={false} unanswered={() => unanswered} />);
    await user.click(screen.getByRole("button", { name: /^Initiative/ }));
    const input = screen.getByLabelText(/^Initiative for/);
    await user.clear(input);
    await user.type(input, "12");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
