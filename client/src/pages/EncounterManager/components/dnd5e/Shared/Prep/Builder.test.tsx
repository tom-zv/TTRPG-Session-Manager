import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { Builder } from "./Builder.js";

const board: DnD5eEncounter = {
  ...state(0), campaignId: 1, name: "Test", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "", entities: [],
};

test("a refused mixed group retains zero and the nominated later copy without naming automatic copies", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({
    campaignId: 1, templates: ["Scout", "Archer"].map((name, index) => ({
      templateId: index + 1, name, role: "creature", hp: 8, hpFormula: "2d6", dexterity: 12,
    })),
  })));
  const add = vi.fn(async () => false);
  const view = (version: number) => <Builder campaignId={1} userId={1} disabled={false}
    encounter={{ ...board, version }} add={add} close={() => {}} />;
  const { rerender } = renderWithProviders(view(7));
  await user.click(await screen.findByRole("button", { name: /Scout/ }));
  await user.type(screen.getByLabelText("Quantity"), "2");
  await user.click(screen.getByRole("button", { name: /Archer/ }));
  await user.click(screen.getAllByText("Member labels")[1]);
  await user.type(screen.getAllByLabelText("Public name").at(-1)!, "Archer 1");
  await user.selectOptions(screen.getByLabelText("Turns"), "new");
  await user.type(screen.getByLabelText("Group name"), "Patrol");
  await user.selectOptions(screen.getByLabelText("Roller"), "13 · Archer");
  await user.selectOptions(screen.getByLabelText("Initiative"), "manual");
  await user.type(screen.getByLabelText("Total"), "0");
  const submit = screen.getByRole("button", { name: "Add 13 to encounter" });
  await user.click(submit);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(add).toHaveBeenCalledWith(7, [
    expect.objectContaining({ initiative: 0, displayName: undefined, group: { kind: "new", name: "Patrol", rollerIndex: 12 } }),
    ...Array.from({ length: 11 }, () => expect.objectContaining({ templateId: 1,
      displayName: undefined, group: { kind: "same", pickIndex: 0 } })),
    expect.objectContaining({ templateId: 2, displayName: "Archer 1", group: { kind: "same", pickIndex: 0 } }),
  ]);
  expect(screen.getByLabelText("Total")).toHaveValue(0);
  rerender(view(8));
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /review current version/ }));
  await user.selectOptions(screen.getByLabelText("Turns"), "Independent");
  await user.click(submit);
  expect(add).toHaveBeenLastCalledWith(8, Array.from({ length: 13 }, () => expect.not.objectContaining({ group: expect.anything() })));
});
