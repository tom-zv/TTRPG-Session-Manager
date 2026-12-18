import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { ENCOUNTER_KEYS } from "../../../api/dnd5e/encounters/query/keys.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const pc = { ...boundNeris.entity, controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, role: "creature", name: "Goblin", ac: 19, controllerUserIds: [] };
const hidden = { ...goblin, templateId: 203, name: "Invisible foe" };
const socket = () => fakeSocket("/encounter");
const route = "/encounter-manager/1";
const sheetUrl = `/api/dnd5e/entities/${pc.templateId}/pc-sheet`;
const inCampaign = (request: Request) => new URL(request.url).searchParams.get("campaignId") === "1";
const fight = (hp = 33) => state(3, {
  id: encounter.id, version: 41, currentTurn: 2,
  settings: resolveEncounterSettings({ visibility: { monsterHp: "hidden" } }),
  initiativeOrder: [3, 4, 5], nextInstanceId: 6,
  entityStates: [
    entity({ instanceId: 3, templateId: pc.templateId, maxHp: 40, currentHp: hp }),
    entity({ instanceId: 4, templateId: goblin.templateId, maxHp: 7, currentHp: 6 }),
    entity({ instanceId: 5, templateId: hidden.templateId, hidden: true }),
  ],
});

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(390, { pointer: "coarse" });
  server.use(
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version: 41, phase: "running", runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden] })),
    http.get("/api/dnd5e/entities/mine", ({ request }) => inCampaign(request)
      ? json({ entities: [pc] }) : apiError(404, "Wrong campaign")),
    http.get("/api/dnd5e/spells", ({ request }) => inCampaign(request) ? json({ spells: [] }) : apiError(404, "Wrong campaign")),
    http.get(sheetUrl, ({ request }) => inCampaign(request) ? json(boundNeris) : apiError(404, "Wrong campaign")),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: fight() }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});

afterEach(() => resetFakeSockets());

const renderPlayer = (url = route) => renderWithProviders(
  <KeyboardShortcutsProvider><PlayerEncounter /><RouterProbe /></KeyboardShortcutsProvider>,
  { user: player, campaigns: [campaign], route: url },
);
const sheetButton = () => screen.findByRole("button", { name: "My Sheet" });
const goblinRow = () => screen.getByRole("button", { name: /Goblin/, pressed: false });
const tab = (name: string) => screen.getByRole("tab", { name });

test("a phone player inspects the redacted row and returns focus without putting a drawer over the HP controls", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await sheetButton();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByText("Current turn: Hidden combatant")).toBeVisible();
  expect(screen.queryByText(/Invisible foe/)).toBeNull();
  const row = goblinRow();
  await user.click(within(row).getByLabelText("HP amount"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(row);
  const drawer = screen.getByRole("dialog", { name: "Goblin" });
  expect(drawer).toHaveTextContent(/Only the GM/);
  expect(drawer).not.toHaveTextContent(/Armor Class|19/);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(row).toHaveFocus());
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(row).toHaveFocus());
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test("the drawer stays on the inspected combatant through a turn advance and closes once it is hidden", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await sheetButton();
  await user.click(goblinRow());
  const drawer = screen.getByRole("dialog", { name: "Goblin" });
  const operate = (version: number, event: object) => act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
  operate(42, { type: "nextTurn", values: {} });
  await waitFor(() => expect(screen.queryByText("Current turn: Hidden combatant")).toBeNull());
  expect(drawer).toBeInTheDocument();
  operate(43, { type: "setHidden", values: { targetId: 4, hidden: true } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a failed load names the failure instead of still loading", async () => {
  socket().autoAck("encounter:join", () => ({ success: false, error: "Not found" }));
  renderPlayer();
  expect(await screen.findByRole("heading", { name: "Error Loading Encounter" })).toBeVisible();
  expect(screen.queryByText(/Connecting to encounter/)).toBeNull();
});

test("a deleted encounter is not shown as still connecting", async () => {
  const { queryClient } = renderPlayer();
  await sheetButton();
  act(() => socket().serverEmit("encounter:end", { encounterId: encounter.id }));
  await act(async () => { await queryClient.resetQueries({ queryKey: ENCOUNTER_KEYS.state(encounter.id) }); });
  expect(await screen.findByRole("heading", { name: "Encounter Deleted" })).toBeVisible();
  expect(screen.getByText("This encounter was deleted.")).toBeVisible();
  expect(screen.queryByText(/Connecting to encounter/)).toBeNull();
});

test("the combat sheet has four usable tabs, no build or inventory editing, and Back restores the board and the opener", async () => {
  const user = userEvent.setup();
  renderPlayer();
  const opener = await sheetButton();
  const amount = within(goblinRow()).getByLabelText("HP amount");
  fireEvent.change(amount, { target: { value: "9" } });
  await user.click(opener);
  expect(currentUrl()).toBe(`${route}?sheet=3`);
  expect(await screen.findByRole("tab", { name: "Play" })).toBeVisible();
  expect(screen.getByRole("region", { name: "My Sheet" })).toHaveFocus();
  expect(screen.getAllByRole("tab").map(button => button.textContent)).toEqual(["Play", "Spells", "Features", "Gear"]);
  expect(screen.getByText("33 / 40")).toBeVisible();
  expect(screen.queryByRole("button", { name: /edit build|short rest|long rest/i })).toBeNull();
  expect(screen.getByRole("link", { name: /Open in Compendium/ })).toHaveAttribute("href", `/compendium?entity=${pc.templateId}&tab=play&view=mine`);
  expect(socket().emitsOf("pc-sheet:watch")).toEqual([[expect.objectContaining({ campaignId: 1, entityId: pc.templateId })]]);
  await user.keyboard(".");
  expect(screen.getByRole("region", { name: "Spell slots" })).toBeVisible();
  await user.click(tab("Features"));
  expect(screen.getByRole("tabpanel", { name: "Features" })).toHaveTextContent(/Magical Cunning/);
  await user.click(tab("Gear"));
  expect(screen.getByRole("tabpanel", { name: "Gear" })).toHaveTextContent(/inventory/i);
  expect(screen.queryByRole("button", { name: /add item|edit item|change quantity/i })).toBeNull();
  await go(-1);
  expect(currentUrl()).toBe(route);
  expect(opener).toHaveFocus();
  expect(amount).toBeVisible();
  expect(amount).toHaveValue("9");
  expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1);
  await user.click(opener);
  await user.click(screen.getByRole("button", { name: "Board" }));
  expect(currentUrl()).toBe(route);
  expect(screen.getByRole("button", { name: "Board", pressed: true })).toHaveFocus();
});

test("on a drop and empty board, Spells stays mounted and paused until the watch refresh, then Back shows the resynced HP", async () => {
  const user = userEvent.setup();
  const { queryClient } = renderPlayer();
  await user.click(await sheetButton());
  await user.click(await screen.findByRole("tab", { name: "Spells" }));
  const spells = screen.getByRole("tabpanel", { name: "Spells" });
  const spend = () => within(spells).getByRole("button", { name: /Spend one Pact Magic/ });
  await waitFor(() => expect(spend()).toBeEnabled());
  const sheet = screen.getByRole("region", { name: "My Sheet" });
  sheet.scrollTop = 120;
  act(() => socket().serverDisconnect());
  await act(async () => { await queryClient.resetQueries({ queryKey: ENCOUNTER_KEYS.state(encounter.id) }); });
  await screen.findByRole("heading", { name: "Loading Encounter..." });
  expect(screen.getByText(/changes are paused/)).toBeVisible();
  expect(spells).toBeVisible();
  expect(spend()).toBeDisabled();
  expect(tab("Spells")).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByText(/Invisible foe/)).toBeNull();
  expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(0);

  const { promise, resolve } = Promise.withResolvers<void>();
  server.use(http.get(sheetUrl, async ({ request }) => {
    if (!inCampaign(request)) return apiError(404, "Wrong campaign");
    await promise;
    return json(boundNeris);
  }));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: fight(27) }));
  act(() => socket().serverConnect());
  try {
    expect(await screen.findByText("27 / 40")).toBeVisible();
    expect(screen.getByText("Current turn: Hidden combatant")).toBeVisible();
    expect(screen.getByText(/changes are paused/)).toBeVisible();
    expect(spend()).toBeDisabled();
    expect(spells).toBeVisible();
  } finally {
    resolve();
  }
  await waitFor(() => expect(spend()).toBeEnabled());
  expect(sheet.scrollTop).toBe(120);
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(2);
  await user.keyboard("{Escape}");
  expect(currentUrl()).toBe(route);
  expect(screen.getByText("27")).toBeVisible();
});

test("switching between copies uses their live HP and replaces the sheet history entry without a second watch", async () => {
  const user = userEvent.setup();
  const board = fight();
  board.entityStates.push(entity({ instanceId: 6, templateId: pc.templateId, maxHp: 40, currentHp: 12 }));
  board.initiativeOrder.push(6);
  board.nextInstanceId = 7;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  await user.click(await sheetButton());
  expect(await screen.findByText("33 / 40")).toBeVisible();
  const characters = screen.getByRole("combobox", { name: "Character" });
  await user.selectOptions(characters, "6");
  expect(currentUrl()).toBe(`${route}?sheet=6`);
  expect(screen.getByText("12 / 40")).toBeVisible();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
  await go(-1);
  expect(currentUrl()).toBe(route);
  expect(await sheetButton()).toHaveFocus();
});

test("changing to another character leaves focus on the Character select", async () => {
  const user = userEvent.setup();
  const other = { ...pc, templateId: 103, name: "Talia" };
  const board = fight();
  board.entityStates.push(entity({ instanceId: 6, templateId: other.templateId }));
  board.initiativeOrder.push(6);
  board.nextInstanceId = 7;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, other] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc, other] })),
    http.get(`/api/dnd5e/entities/${other.templateId}/pc-sheet`, () => json({ ...boundNeris, entity: other })),
  );
  renderPlayer();
  await user.click(await sheetButton());
  await screen.findByRole("tab", { name: "Play" });
  await user.selectOptions(screen.getByRole("combobox", { name: "Character" }), "6");
  expect(currentUrl()).toBe(`${route}?sheet=6`);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Character" })).toHaveFocus());
});

test("an ended fight offers the summary and history but never opens a private sheet from its link", async () => {
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...fight(), phase: "ended" } }));
  renderPlayer(`${route}?sheet=3`);
  expect(await screen.findByRole("button", { name: "View Combat Summary" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Past fights" })).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Encounter views" })).toBeNull();
  await waitFor(() => expect(currentUrl()).toBe(route));
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test("only player boards switch away from the split through 820px", async () => {
  renderPlayer();
  await sheetButton();
  setViewportWidth(821);
  expect(screen.getByRole("separator")).toBeInTheDocument();
  setViewportWidth(820);
  expect(screen.queryByRole("separator")).toBeNull();
  expect(await sheetButton()).toBeVisible();
  expect(socket().emitsOf("encounter:join")).toHaveLength(1);
});

test("the GM still has the desktop split and turn controls on a phone", async () => {
  const { version, phase } = fight();
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version, phase, runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/users", () => json({ users: [] })),
  );
  renderWithProviders(<LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm />, {
    user: testUser(), campaigns: [campaign], route: `${route}/7`,
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Next Turn" })).toBeEnabled());
  expect(screen.getByRole("separator")).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Encounter views" })).toBeNull();
});
