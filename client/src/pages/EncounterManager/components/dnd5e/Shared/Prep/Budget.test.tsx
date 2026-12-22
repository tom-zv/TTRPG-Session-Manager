import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { PREP_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { apiError, json } from "src/test/msw/handlers.js";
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
  expect(await screen.findByText(/Unknown XP: Archer · Missing level: Elara/)).toBeInTheDocument();
  expect(screen.getByText(/Allies excluded.*Guide/)).toBeInTheDocument();
  const row = (name: string | RegExp) => screen.getByRole("group", { name });
  expect(row("Selected · 2")).toHaveTextContent(/50 XP knownUnrated/);
  expect(screen.getByRole("checkbox", { name: "Scout Hidden 50 XP" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Archer Reserve Unknown XP" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: /Archer/ }));
  expect(row("Selected · 1")).toHaveTextContent(/50 XPUnrated/);
  await user.click(screen.getByRole("button", { name: "Clear" }));
  expect(row("Selected · 0")).toHaveTextContent("No enemies");
  expect(row("Whole fight")).toHaveTextContent(/50 XP knownUnrated/);
  expect(row("Reserve · Archer")).toHaveTextContent(/0 XP known/);
  await user.click(screen.getByRole("button", { name: "Restore all" }));
  expect(row("Selected · 2")).toBeInTheDocument();
  expect(board).toEqual(original);
});

test("keeps its rows while the prep data is read again after a change", async () => {
  const board: DnD5eEncounter = {
    ...state(1), phase: "setup", campaignId: 1, name: "Ford", description: "", status: "planned",
    location: "", difficulty: "medium", createdAt: "", initiativeOrder: [0],
    entities: [{
      ...entity({ instanceId: 0, templateId: 10 }), affiliation: "party", name: "Elara", role: "pc",
      controllerUserIds: [], controllerRevision: 1, createdAt: "", source: "homebrew", imported: false,
      locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    }],
  };
  let level = 3;
  const second = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.get("/api/dnd5e/encounters/prep", async () => {
    if (++reads > 1) await second.promise;
    return json({ templates: [{ templateId: 10, role: "pc", pcLevel: level }] });
  }));
  const { queryClient } = renderWithProviders(<Budget encounter={board} userId={1} />);
  expect(await screen.findByText(/1 opening PC · Level 3/)).toBeInTheDocument();
  level = 4;
  act(() => { void queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  await waitFor(() => expect(reads).toBe(2));
  expect(screen.getByText(/1 opening PC · Level 3/)).toBeInTheDocument();
  expect(screen.queryByText("Loading budget…")).toBeNull();
  second.resolve();
  await waitFor(() => expect(screen.getByText(/1 opening PC · Level 4/)).toBeInTheDocument());
});

test("a failed refresh keeps the rows with a notice, and a retry recovers; an initial failure shows only the error", async () => {
  const user = userEvent.setup();
  const board: DnD5eEncounter = {
    ...state(1), phase: "setup", campaignId: 1, name: "Ford", description: "", status: "planned",
    location: "", difficulty: "medium", createdAt: "", initiativeOrder: [0],
    entities: [{
      ...entity({ instanceId: 0, templateId: 10 }), affiliation: "party", name: "Elara", role: "pc",
      controllerUserIds: [], controllerRevision: 1, createdAt: "", source: "homebrew", imported: false,
      locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    }],
  };
  let failing = false;
  server.use(http.get("/api/dnd5e/encounters/prep", () => failing ? apiError(500, "Prep down") :
    json({ templates: [{ templateId: 10, role: "pc", pcLevel: 3 }] })));
  const { queryClient } = renderWithProviders(<Budget encounter={board} userId={1} />);
  expect(await screen.findByText(/1 opening PC · Level 3/)).toBeInTheDocument();
  failing = true;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: PREP_KEYS.all }); });
  expect(await screen.findByRole("alert")).toHaveTextContent(/out of date/);
  expect(screen.getByText(/1 opening PC · Level 3/)).toBeInTheDocument();
  failing = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText(/1 opening PC · Level 3/)).toBeInTheDocument();
});

test("a budget that never loaded shows only the error", async () => {
  server.use(http.get("/api/dnd5e/encounters/prep", () => apiError(500, "Prep down")));
  renderWithProviders(<Budget encounter={{ ...state(0), campaignId: 1, entities: [] } as unknown as DnD5eEncounter} userId={1} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Budget unavailable.");
  expect(screen.queryByLabelText("Advisory XP budget")).toBeNull();
});

test("a known party rates each part of the fight, and only colliding names keep their numbers", async () => {
  const board: DnD5eEncounter = {
    ...state(4), phase: "setup", campaignId: 1, name: "Ford", description: "", status: "planned",
    location: "", difficulty: "medium", createdAt: "", initiativeOrder: [0, 1, 2],
    entities: ["Elara", "Blackthorn Scout 1", "Hound 1", "Hound 2"].map((name, instanceId) => ({
      ...entity({ instanceId, templateId: 10 + Math.min(instanceId, 2), inReserve: instanceId > 1 }),
      affiliation: instanceId === 0 ? "party" : "enemy", name, copyNumber: instanceId === 3 ? 2 : 1,
      role: instanceId === 0 ? "pc" : "creature", controllerUserIds: [], controllerRevision: 1,
      createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
      speeds: { walk: 30 }, size: "medium", alignment: "neutral",
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    })),
  };
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [
    { templateId: 10, role: "pc", pcLevel: 1 }, { templateId: 11, role: "creature", cr: "1/4" },
    { templateId: 12, role: "creature", cr: "1/2" },
  ] })));
  renderWithProviders(<Budget encounter={board} userId={1} />);
  const opening = await screen.findByRole("group", { name: "Opening" });
  expect(opening).toHaveTextContent("50 XPLow");
  expect(screen.getByRole("group", { name: "Whole fight" })).toHaveTextContent("250 XPAbove high");
  expect(screen.getByText("High ≤ 100")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Blackthorn Scout 50 XP" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Hound 1 Reserve 100 XP" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Hound 2 Reserve 100 XP" })).toBeInTheDocument();
});

test("waves of one group name and creatures of one name and number are told apart", async () => {
  const board = {
    ...state(4), phase: "setup", campaignId: 1, name: "Ford", initiativeOrder: [],
    roster: { version: 1, nextGroupId: 3, lastCopyNumber: {}, schedule: { remaining: [], actNext: [] }, groups: [[0, 1], [2, 3]].map((memberIds, index) =>
      ({ id: index + 1, memberIds, name: "Scouts", initiative: 0, initiativeEntered: false, rollerId: memberIds[0] })) },
    entities: [["Hound", "MM", 1], ["Hound", "MM", 2], ["Hound", "Homebrew", 1], ["Wolf", "MM", 1]].map(([name, source, copyNumber], instanceId) => ({
      ...entity({ instanceId, templateId: [10, 10, 11, 12][instanceId], inReserve: true }), affiliation: "enemy", role: "creature", name, source, copyNumber })),
  } as unknown as DnD5eEncounter;
  server.use(http.get("/api/dnd5e/encounters/prep", () => json({ templates: [10, 11, 12].map(templateId => ({ templateId, role: "creature", cr: "1/4" })) })));
  renderWithProviders(<Budget encounter={board} userId={1} />);
  expect(await screen.findByRole("group", { name: "Reserve · Scouts #1, #2" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Reserve · Scouts #1, #1" })).toBeInTheDocument();
  expect(screen.getAllByRole("checkbox").map(box => box.closest("label")?.textContent)).toEqual([
    expect.stringMatching(/^Hound #1 \(MM\)/), expect.stringMatching(/^Hound #2 /), expect.stringMatching(/^Hound #1 \(Homebrew\)/), expect.stringMatching(/^Wolf /)]);
});
