import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { renderWithProviders } from "src/test/render.js";
import { Reserves } from "./Reserves.js";

const board: DnD5eEncounter = {
  ...state(4), version: 7, campaignId: 1, name: "Ford", description: "", status: "active",
  location: "", difficulty: "medium", createdAt: "", initiativeOrder: [0], turnGeneration: 4,
  roster: { version: 1, nextGroupId: 2, lastCopyNumber: { 100: 4 }, schedule: { remaining: [], actNext: [] },
    groups: [{ id: 1, memberIds: [1, 2, 3], name: "Archers", initiative: 0, initiativeEntered: true, rollerId: 1 }] },
  entities: [0, 1, 2, 3].map(instanceId => ({
    ...entity({ instanceId, inReserve: instanceId !== 0, initiativeEntered: true, initiative: 0 }),
    name: "Scout " + instanceId, role: "creature", controllerUserIds: [], controllerRevision: 1,
    createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
    speeds: { walk: 30 }, size: "medium", alignment: "neutral",
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  })),
};

test("partial placements use the displayed version and retain the selected copies on refusal", async () => {
  const user = userEvent.setup();
  const apply = vi.fn(async () => false);
  renderWithProviders(<Reserves encounter={board} apply={apply} />);
  await user.click(screen.getByLabelText(/Scout 2/));
  await user.click(screen.getByRole("button", { name: "Deploy 2" }));
  expect(apply).toHaveBeenCalledWith(7, { type: "deploy", memberIds: [1, 3], hidden: false, timing: "normal" });
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  await user.click(screen.getByLabelText(/Scout 1/));
  await user.click(screen.getByLabelText("Deploy hidden"));
  await user.click(screen.getByRole("button", { name: "Act next" }));
  expect(apply).toHaveBeenLastCalledWith(7, { type: "deploy", memberIds: [3], hidden: true, timing: "actNext" });
  await user.click(screen.getByText("Return active members to reserve"));
  await user.click(screen.getByRole("button", { name: "Return 1 to reserve" }));
  expect(apply).toHaveBeenLastCalledWith(7, { type: "park", memberIds: [0] });
});

test("neither setup nor an empty running roster can queue an insert", () => {
  const view = (encounter: DnD5eEncounter) => <Reserves encounter={encounter} apply={async () => true} />;
  const { rerender } = renderWithProviders(view({ ...board, phase: "setup" }));
  expect(screen.queryByText("Act next")).toBeNull();
  rerender(view({ ...board, initiativeOrder: [], entities: board.entities.slice(1) }));
  expect(screen.queryByText("Act next")).toBeNull();
  expect(screen.getByText("Deploy 3")).toBeEnabled();
});

test.each([[true, /^No answer\. It may have applied\. Check the board before repeating it\.$/], [false, /^Placement refused/]] as const)(
  "a placement without an answer (%s) is worded as unknown, a refusal as a refusal", async (unanswered, message) => {
    const user = userEvent.setup();
    renderWithProviders(<Reserves encounter={board} apply={async () => false} unanswered={() => unanswered} />);
    await user.click(screen.getByRole("button", { name: "Deploy 3" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
