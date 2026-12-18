import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { Budget } from "./Budget.js";

test("excluding hidden and unknown enemies changes only Selected, even when no enemies remain", async () => {
  const user = userEvent.setup();
  const board: DnD5eEncounter = {
    ...state(4), phase: "setup", campaignId: 1, name: "Ford", description: "", status: "planned",
    location: "", difficulty: "medium", createdAt: "", initiativeOrder: [1, 0, 3],
    entities: ["Elara", "Scout", "Archer", "Guide"].map((name, instanceId) => ({
      ...entity({ instanceId, templateId: 10 + instanceId, inReserve: instanceId === 2, hidden: instanceId === 1 }),
      affiliation: instanceId === 0 ? "party" : instanceId === 3 ? "ally" : "enemy",
      name, role: instanceId === 0 ? "pc" : "creature", controllerUserIds: [], controllerRevision: 1,
      createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
      speeds: { walk: 30 }, size: "medium", alignment: "neutral",
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    })),
  };
  const original = structuredClone(board);
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [
    { templateId: 10, role: "pc", pcLevel: null }, { templateId: 11, role: "creature", cr: "1/4" },
    { templateId: 12, role: "creature", cr: "0" },
  ] })));
  renderWithProviders(<Budget encounter={board} userId={1} />);
  expect(await screen.findByText(/Missing levels for Elara/)).toBeInTheDocument();
  expect(screen.getByText(/Allies excluded.*Guide/)).toBeInTheDocument();
  const comparison = screen.getByText("Selected").parentElement;
  expect(comparison).toHaveTextContent(/50 XP known.*Unknown XP for Archer/);
  await user.click(screen.getByLabelText(/Archer/));
  expect(comparison).toHaveTextContent(/50 XP · unrated/);
  await user.click(screen.getByLabelText(/Scout/));
  expect(comparison).toHaveTextContent("No enemies");
  expect(screen.getByText("Whole fight").parentElement).toHaveTextContent(/50 XP known.*Unknown XP for Archer/);
  expect(board).toEqual(original);
});
