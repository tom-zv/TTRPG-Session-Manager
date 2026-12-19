import { act, screen, waitFor } from "@testing-library/react";
import { PREP_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { apiError, json } from "src/test/msw/handlers.js";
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

test("keeps the form and what was typed while the templates are read again", async () => {
  const user = userEvent.setup();
  const second = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.get("/api/dnd5e/encounters/prep", async () => {
    if (++reads > 1) await second.promise;
    return json({ campaignId: 1, templates: [{ templateId: 1, name: "Scout", role: "creature", hp: 8, hpFormula: "2d6", dexterity: 12 }] });
  }));
  const { queryClient } = renderWithProviders(<Builder campaignId={1} userId={1} disabled={false}
    encounter={board} add={async () => true} close={() => {}} />);
  await user.click(await screen.findByRole("button", { name: /Scout/ }));
  await user.type(screen.getByLabelText("Quantity"), "2");
  act(() => { void queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(reads).toBe(2));
  expect(screen.queryByText("Loading templates…")).toBeNull();
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
  second.resolve();
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
});

test("a selected line follows its refreshed template and keeps what was entered", async () => {
  const user = userEvent.setup();
  let hp = 8;
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({
    campaignId: 1, templates: [{ templateId: 1, name: "Scout", role: "creature", hp, hpFormula: "2d6", dexterity: 12 }],
  })));
  const { queryClient } = renderWithProviders(<Builder campaignId={1} userId={1} disabled={false}
    encounter={board} add={async () => true} close={() => {}} />);
  await user.click(await screen.findByRole("button", { name: /Scout/ }));
  await user.type(screen.getByLabelText("Quantity"), "2");
  expect(screen.getByRole("option", { name: "Average (8)" })).toBeInTheDocument();
  hp = 12;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect(await screen.findByRole("option", { name: "Average (12)" })).toBeInTheDocument();
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
});

test("a failed refresh keeps the form, its search and quantity, and a retry recovers", async () => {
  const user = userEvent.setup();
  let failing = false;
  server.use(http.get("/api/dnd5e/encounters/prep", () => failing ? apiError(500, "Prep down") : json({
    campaignId: 1, templates: [{ templateId: 1, name: "Scout", role: "creature", hp: 8, hpFormula: "2d6", dexterity: 12 }],
  })));
  const { queryClient } = renderWithProviders(<Builder campaignId={1} userId={1} disabled={false}
    encounter={board} add={async () => true} close={() => {}} />);
  await user.click(await screen.findByRole("button", { name: /Scout/ }));
  await user.type(screen.getByLabelText("Quantity"), "2");
  await user.type(screen.getByLabelText("Search entities"), "sco");
  failing = true;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect(await screen.findByRole("alert")).toHaveTextContent(/Prep down/);
  expect(screen.getByLabelText("Quantity")).toHaveValue(12);
  expect(screen.getByLabelText("Search entities")).toHaveValue("sco");
  failing = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByLabelText("Search entities")).toHaveValue("sco");
});

test("an initial failure with no data shows only the error", async () => {
  server.use(http.get("/api/dnd5e/encounters/prep", () => apiError(500, "Prep down")));
  renderWithProviders(<Builder campaignId={1} userId={1} disabled={false}
    encounter={board} add={async () => true} close={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/Prep down/);
  expect(screen.queryByRole("form")).toBeNull();
  expect(screen.queryByText("Loading templates…")).toBeNull();
});

test("Add stays off while a chosen HP roll has lost its formula, until Average or Fixed is chosen", async () => {
  const user = userEvent.setup();
  let hpFormula: string | null = "2d6";
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({
    campaignId: 1, templates: [{ templateId: 1, name: "Scout", role: "creature", hp: 8, hpFormula, dexterity: 12 }],
  })));
  const add = vi.fn(async () => true);
  const { queryClient } = renderWithProviders(<Builder campaignId={1} userId={1} disabled={false}
    encounter={board} add={add} close={() => {}} />);
  await user.click(await screen.findByRole("button", { name: /Scout/ }));
  await user.selectOptions(screen.getByLabelText("HP"), "roll");
  expect(screen.getByRole("button", { name: "Add 1 to encounter" })).toBeEnabled();
  hpFormula = null;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 to encounter" })).toBeDisabled());
  await user.selectOptions(screen.getByLabelText("HP"), "average");
  expect(screen.getByRole("button", { name: "Add 1 to encounter" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Add 1 to encounter" }));
  expect(add).toHaveBeenCalledWith(board.version, [expect.objectContaining({ hp: "average" })]);
});

test.each([[true, /^No answer\. It may have applied\. Check the board before repeating it\.$/], [false, /Could not add members/]] as const)(
  "an add without an answer (%s) is not worded as a refusal", async (unanswered, message) => {
    const user = userEvent.setup();
    server.use(http.get("/api/dnd5e/encounters/prep", () => json({
      campaignId: 1, templates: [{ templateId: 1, name: "Scout", role: "creature", hp: 8, hpFormula: "2d6", dexterity: 12 }],
    })));
    renderWithProviders(<Builder campaignId={1} userId={1} disabled={false} encounter={board}
      add={async () => false} unanswered={() => unanswered} close={() => {}} />);
    await user.click(await screen.findByRole("button", { name: /Scout/ }));
    await user.click(screen.getByRole("button", { name: "Add 1 to encounter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });
