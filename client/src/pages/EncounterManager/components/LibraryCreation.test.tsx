import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { add, entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { prepReads } from "src/test/msw/prepReads.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import "src/test/preloadPrepSections.js";
import { useLocation, useNavigate } from "react-router-dom";
import { AppRoutes } from "src/app/router.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => null }));

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const template = (templateId: number, name: string, role: string) => ({ templateId, name, role, controllerUserIds: [], createdAt: "",
  source: "homebrew", imported: false, locallyEdited: false, ac: 14, hp: 7, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, partyMember: role === "pc", dexterity: 10, hpFormula: null,
  cr: null, pcLevel: null, creatureType: null, featuredNpc: false });
const aria = template(101, "Aria", "pc");
const goblin = template(103, "Goblin", "creature");
const gate = { id: 42, revision: 3, name: "West Gate", kind: "template", campaignId: 11, changed: false,
  members: [{ key: "a", templateId: 103, templateName: "Goblin", role: "creature" }] };
const north = { id: 301, campaignId: 11, name: "North Gate", system: "dnd5e", description: "", status: "planned", location: "", difficulty: "medium",
  createdAt: "2026-11-01T00:00:00.000Z", entityCount: 0 };

const socket = () => fakeSocket("/encounter");
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const sent = () => socket().emitsOf("encounter:request").map(([request]) =>
  (request as { requestedEvents: { type: string; values: { command?: { type: string } } }[] }).requestedEvents[0]).map(({ type, values }) => values.command?.type ?? type);
/** What the server holds, which a join or a reread shows. */
let held: DnD5eEncounterState;
let posts: unknown[];
const placed = () => state(1, { id: 301, phase: "setup", version: 1, entityStates: [entity({ instanceId: 0, templateId: 103 })] });
const operation = (version: number, templateId: number, name: string) => ({ encounterId: 301, operationId: "op" + version, version, createdAt: "",
  appliedEvents: [add({ templateId, name, hp: 7 })] });
const lost = { success: false, unconfirmed: true, error: "No answer" };

beforeEach(() => {
  sessionStorage.clear();
  held = state(0, { id: 301, phase: "setup", version: 0 });
  posts = [];
  server.use(...prepReads);
  installLayoutApis();
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [{ id: 11, name: "Ashes", description: "", driveUrl: null, archived: false }] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [{ entityId: 101, name: "Aria", controllers: [] }] })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
    http.get("/api/campaigns/:id/members", () => json({ members: [] })),
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: null })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: posts.length ? [north] : [] })),
    http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: north })),
    http.get("/api/dnd5e/encounters/library", () => json([gate])),
    http.get("/api/dnd5e/encounters/prep", () => json({ campaignId: 11, templates: [aria, goblin] })),
    http.get("/api/dnd5e/effects", () => json([])),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [aria, goblin] })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/users", () => json({ users: [] })),
    http.post("/api/dnd5e/encounters", async ({ request }) => { posts.push(await request.json()); return json({ insertId: 301 }, 201); }),
  );
  socket().autoAck("campaign:watch", () => ({ success: true }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: held }));
});
afterEach(() => resetFakeSockets());

async function name(beside?: React.ReactNode) {
  const user = userEvent.setup();
  const view = renderWithProviders(<><AppRoutes />{beside}</>, { route: "/encounter-manager/11", user: gm });
  await user.click(await button("Encounter library"));
  const create = await button("Create & prepare");
  expect(create).toBeDisabled();
  await user.type(screen.getByLabelText(/^New encounter name/), "North Gate");
  await waitFor(() => expect(create).toBeEnabled());
  return { user, create, view };
}
async function applied() {
  held = placed();
  await act(async () => {
    socket().serverEmit("encounter:operation", operation(1, 103, "Goblin"));
    socket().ack("encounter:request", { success: true });
  });
}

test("one press creates, joins and adds the setup, and the party comes only when the GM asks, once", async () => {
  const { create } = await name();
  expect(fireEvent.keyDown(screen.getByLabelText(/^New encounter name/), { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(create, { detail: 1 });
  fireEvent.click(create, { detail: 2 });
  await screen.findByText("Adding the setup…");
  expect(posts).toEqual([expect.objectContaining({ data: expect.objectContaining({ name: "North Gate" }) })]);
  await waitFor(() => expect(sent()).toEqual(["applyComposition"]));
  await applied();
  await screen.findByText("Created · 1 opening");
  expect(sessionStorage.getItem("pendingComposition.1.11")).toBeNull();
  const party = await button("Add missing party (1)");
  await waitFor(() => expect(party).toHaveFocus());
  expect(screen.getByText(/Missing party members · Aria/)).toBeVisible();
  expect(fireEvent.keyDown(party, { key: "Enter", repeat: true })).toBe(false);
  // The second half of the double click that created it cannot add the party.
  fireEvent.click(party, { detail: 2 });
  expect(sent()).toEqual(["applyComposition"]);
  fireEvent.click(party, { detail: 1 });
  fireEvent.click(party, { detail: 2 });
  expect(sent()).toEqual(["applyComposition", "addParty"]);
  await act(async () => {
    socket().serverEmit("encounter:operation", operation(2, 101, "Aria"));
    socket().ack("encounter:request", { success: true });
  });
  await screen.findByText("Created · 2 opening");
  expect(screen.queryByRole("button", { name: /Add missing party/ })).toBeNull();
  expect(sent()).toEqual(["applyComposition", "addParty"]);
  fireEvent.click(await button("Continue in preparation"), { detail: 1 });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.body).not.toHaveFocus());
});

test("a refused creation keeps the entry and the name and leaves no receipt", async () => {
  server.use(http.post("/api/dnd5e/encounters", () => apiError(400, "Name refused")));
  const { user, create } = await name();
  await user.click(create);
  await screen.findByText(/No encounter was created. Name refused/);
  expect(screen.getByLabelText(/^New encounter name/)).toHaveValue("North Gate");
  expect(sessionStorage.getItem("pendingComposition.1.11")).toBeNull();
  await waitFor(() => expect(create).toBeEnabled());
});

test("a lost creation offers the refreshed list, and the chosen encounter receives its setup only on a press", async () => {
  server.use(http.post("/api/dnd5e/encounters", async ({ request }) => { posts.push(await request.json()); return HttpResponse.error(); }));
  const { user, create } = await name();
  await user.click(create);
  await user.click(await button(/Check #301/));
  await screen.findByText(/The board is empty/);
  expect(sent()).toEqual([]);
  await waitFor(async () => expect(await button("Add the setup")).toHaveFocus());
  await user.click(await button("Add the setup"));
  expect(sent()).toEqual(["applyComposition"]);
  await applied();
  await screen.findByText("Created · 1 opening");
  expect(posts).toHaveLength(1);
});

test("a failed join is retried on the same encounter, which receives one setup", async () => {
  let joins = 0;
  socket().autoAck("encounter:join", () => ++joins === 1 ? { success: false, error: "Join failed" } : { success: true, encounterState: held });
  const { user, create } = await name();
  await user.click(create);
  const retry = await button(/Retry joining encounter #301/);
  expect(sent()).toEqual([]);
  await user.click(retry);
  await waitFor(() => expect(sent()).toEqual(["applyComposition"]));
  await applied();
  await screen.findByText("Created · 1 opening");
  expect(posts).toHaveLength(1);
  expect(sent()).toHaveLength(1);
});

test("a setup whose answer was lost is found on the board and never added again", async () => {
  const { user, create } = await name();
  await user.click(create);
  await waitFor(() => expect(sent()).toEqual(["applyComposition"]));
  held = placed();
  await act(async () => socket().ack("encounter:request", lost));
  await screen.findByText(/now has 1 combatant.*Nothing will be applied again/);
  expect(screen.queryByRole("button", { name: "Add the setup" })).toBeNull();
  await user.click(await button("Keep current board"));
  expect(sessionStorage.getItem("pendingComposition.1.11")).toBeNull();
  expect(sent()).toHaveLength(1);
  expect(posts).toHaveLength(1);
});

test("a setup that never arrived waits for the GM on the empty board", async () => {
  const { user, create } = await name();
  await user.click(create);
  await waitFor(() => expect(sent()).toEqual(["applyComposition"]));
  await act(async () => socket().ack("encounter:request", lost));
  await screen.findByText(/the board is still empty/);
  expect(sent()).toHaveLength(1);
  await user.click(await button("Add the setup"));
  await waitFor(() => expect(sent()).toHaveLength(2));
  await applied();
  await screen.findByText("Created · 1 opening");
  expect(posts).toHaveLength(1);
});

test("a party addition without an answer reads the board again and offers only who is still missing", async () => {
  const { user, create } = await name();
  await user.click(create);
  await waitFor(() => expect(sent()).toHaveLength(1));
  await applied();
  await user.click(await button("Add missing party (1)"));
  // Aria did arrive. Only the answer was lost.
  held = { ...placed(), version: 2, nextInstanceId: 2, initiativeOrder: [0, 1],
    entityStates: [entity({ instanceId: 0, templateId: 103 }), entity({ instanceId: 1, templateId: 101 })] };
  await act(async () => socket().ack("encounter:request", lost));
  await screen.findByText("Created · 2 opening");
  expect(screen.queryByRole("button", { name: /Add missing party/ })).toBeNull();
  expect(sent()).toEqual(["applyComposition", "addParty"]);
});

test("a party that cannot be read keeps the setup and waits for the GM", async () => {
  let fails = true;
  server.use(http.get("/api/campaigns/:id/party", () => fails ? apiError(500, "No party") : json({ party: [{ entityId: 101, name: "Aria", controllers: [] }] })));
  const { user, create } = await name();
  await user.click(create);
  await waitFor(() => expect(sent()).toHaveLength(1));
  await applied();
  const again = await button("Read the party again");
  fails = false;
  await user.click(again);
  expect(await button("Add missing party (1)")).toBeEnabled();
  expect(sent()).toEqual(["applyComposition"]);
});

test("a reload between creation and setup sends nothing by itself, also with a receipt from before names were kept", async () => {
  sessionStorage.setItem("pendingComposition.1.11", JSON.stringify({ id: 42, revision: 3, encounterId: 301 }));
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm });
  await screen.findByText(/The board is empty/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Add the setup" })).toBeEnabled());
  expect(sent()).toEqual([]);
});

test("an empty board that changed since its creation is not called filled", async () => {
  sessionStorage.setItem("pendingComposition.1.11", JSON.stringify({ id: 42, revision: 3, encounterId: 301 }));
  held = state(0, { id: 301, phase: "setup", version: 1 });
  renderWithProviders(<AppRoutes />, { route: "/encounter-manager/11/301", user: gm });
  await screen.findByText(/The board changed and is still empty/);
  expect(screen.queryByRole("button", { name: "Add the setup" })).toBeNull();
  expect(sent()).toEqual([]);
});

test("a creation answered after the GM left for another campaign opens nothing and keeps its receipt where it belongs", async () => {
  const answer = Promise.withResolvers<void>();
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [11, 12].map(id => ({ id, name: "Ashes " + id, description: "", driveUrl: null, archived: false })) })),
    http.post("/api/dnd5e/encounters", async ({ request }) => { posts.push(await request.json()); await answer.promise; return json({ insertId: 301 }, 201); }),
  );
  function Leave() {
    const go = useNavigate();
    return <><output>{useLocation().pathname}</output><button type="button" onClick={() => void go("/encounter-manager/12")}>Leave</button></>;
  }
  const { create } = await name(<Leave />);
  fireEvent.click(create);
  await waitFor(() => expect(posts).toHaveLength(1));
  fireEvent.click(screen.getByText("Leave"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await act(async () => answer.resolve());
  await waitFor(() => expect(JSON.parse(sessionStorage.getItem("pendingComposition.1.11")!)).toEqual({ id: 42, revision: 3, name: "North Gate", encounterId: 301 }));
  expect(screen.getByText("/encounter-manager/12")).toBeInTheDocument();
  expect(sessionStorage.getItem("pendingComposition.1.12")).toBeNull();
  expect(await button("Encounter library")).toBeVisible();
  expect(sent()).toEqual([]);
});
