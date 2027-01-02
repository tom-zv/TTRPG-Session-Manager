import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import { possessive } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { afterDamage, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { characterRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import { resolveEncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { MY_CHARACTER_KEYS } from "src/pages/Compendium/api/query/myCharacterKeys.js";
import { boundNeris, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { turnLabel } from "src/test/turnLabel.js";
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
/** Every sheet command that actually left over HTTP. */
const posted: unknown[] = [];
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
  posted.length = 0;
  installLayoutApis();
  installMatchMedia(390, { pointer: "coarse" });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version: 41, phase: "running", runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden] })),
    http.get("/api/dnd5e/entities/mine", ({ request }) => inCampaign(request)
      ? json({ entities: [pc] }) : apiError(404, "Wrong campaign")),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", ({ request }) => inCampaign(request) ? json({ spells: [] }) : apiError(404, "Wrong campaign")),
    http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      posted.push(await request.json());
      return json(boundNeris);
    }),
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
const sheetButton = () => screen.findByRole("button", { name: /^My Sheet/ });
/** Chooses another eligible character from the open sheet's switch. */
const switchSheet = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole("button", { name: /^Switch sheet/ }));
  await user.click(within(screen.getByRole("dialog", { name: "Switch sheet" })).getByRole("button", { name: new RegExp(name) }));
};
const goblinRow = () => screen.getByRole("button", { name: /Goblin/, pressed: false });
const tab = (name: string) => screen.getByRole("tab", { name });

test("a phone player inspects the redacted row and returns focus, with no HP controls repeated on the rows", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await sheetButton();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByText(turnLabel("Current turn", "Hidden combatant"))).toBeVisible();
  expect(screen.queryByText(/Invisible foe/)).toBeNull();
  const row = goblinRow();
  expect(screen.queryByRole("button", { name: /Deal damage|^Heal/ })).toBeNull();
  await user.click(row);
  const drawer = screen.getByRole("dialog", { name: "Goblin" });
  expect(within(drawer).getByRole("group", { name: "Actions for Goblin" })).toBeVisible();
  expect(drawer).toHaveTextContent(/Only the GM/);
  expect(drawer).not.toHaveTextContent(/Armor Class|19|Healthy|Bloodied|6 \/ 7/);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(row).toHaveFocus());
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(row).toHaveFocus());
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test("the phone Board shows the acting player's HP once, on the roster row, and My Sheet keeps its live vitals", async () => {
  const user = userEvent.setup();
  const board = fight(12);
  board.currentTurn = 0;
  board.entityStates[0] = entity({ instanceId: 3, templateId: pc.templateId, maxHp: 24, currentHp: 12, tempHp: 4 });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  await sheetButton();
  const strip = screen.getByRole("banner");
  expect(within(strip).getByText(turnLabel("Your turn", pc.name))).toBeVisible();
  expect(within(strip).getByRole("button", { name: /End (My )?Turn/i })).toBeVisible();
  expect(strip).not.toHaveTextContent(/HP\s*12\/24|Temp\s*4|AC\s*\d/);
  expect(document.querySelector("[data-entity-instance-id=\"3\"]")).toHaveTextContent(/HP\s*12\s*\/\s*24.*Temp\s*4.*AC\s*12/);
  expect(document.body.textContent?.match(/HP\s*12\s*\/\s*24/g)).toHaveLength(1);
  await user.click(await sheetButton());
  expect(await screen.findByText("12 / 24")).toBeVisible();
});

test("the drawer stays on the inspected combatant through a turn advance and redacts a lost recipient until explicitly removed", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await sheetButton();
  await user.click(goblinRow());
  await user.click(within(screen.getByRole("dialog", { name: "Goblin" })).getByRole("button", { name: "Effect" }));
  const drawer = screen.getByRole("dialog", { name: "Goblin" });
  const operate = (version: number, event: object) => act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
  operate(42, { type: "nextTurn", values: {} });
  await waitFor(() => expect(screen.queryByText(turnLabel("Current turn", "Hidden combatant"))).toBeNull());
  expect(drawer).toBeInTheDocument();
  operate(43, { type: "setHidden", values: { targetId: 4, hidden: true } });
  await screen.findByText("Unavailable target");
  expect(drawer).not.toHaveTextContent(/Goblin|#4/);
  await user.click(screen.getByRole("button", { name: "Prone" }));
  expect(screen.getByRole("button", { name: /^Apply to/ })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Remove unavailable target" }));
  expect(drawer).toHaveTextContent("0 targets");
  expect(screen.getByRole("button", { name: /^Apply to/ })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Back to library" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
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
  await user.click(opener);
  expect(currentUrl()).toBe(`${route}?sheet=3`);
  expect(await screen.findByRole("tab", { name: "Play" })).toBeVisible();
  expect(screen.getByRole("region", { name: /^My Sheet/i })).toHaveFocus();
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
  expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1);
  await user.click(opener);
  expect(await screen.findByRole("tabpanel", { name: "Gear" })).toBeVisible();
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
  const sheet = screen.getByRole("region", { name: /^My Sheet/i });
  sheet.scrollTop = 120;
  act(() => socket().serverDisconnect());
  await act(async () => { await queryClient.resetQueries({ queryKey: ENCOUNTER_KEYS.state(encounter.id) }); });
  await screen.findByRole("heading", { name: "Loading Encounter..." });
  expect(screen.getByText(/Changes paused\./)).toBeVisible();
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
    expect(screen.getByText(turnLabel("Current turn", "Hidden combatant"))).toBeVisible();
    expect(screen.getByText(/Changes paused\./)).toBeVisible();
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
  await switchSheet(user, "copy 2");
  expect(currentUrl()).toBe(`${route}?sheet=6`);
  expect(screen.getByText("12 / 40")).toBeVisible();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
  await go(-1);
  expect(currentUrl()).toBe(route);
  expect(await sheetButton()).toHaveFocus();
});

test("switching characters keeps focus and both Q and My Sheet restore that character’s place", async () => {
  const user = userEvent.setup();
  const other = { ...pc, templateId: 103, name: "Talia" };
  const board = fight();
  board.currentTurn = 0;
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
  await switchSheet(user, "Talia");
  expect(currentUrl()).toBe(`${route}?sheet=6`);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Switch sheet/ })).toHaveFocus());
  await user.click(await screen.findByRole("tab", { name: "Spells" }));
  screen.getByRole("region", { name: /^My Sheet/i }).scrollTop = 140;
  for (const launcher of ["Q", "My Sheet"]) {
    await user.click(screen.getByRole("button", { name: "Board" }));
    if (launcher === "Q") await user.keyboard("q");
    else await user.click(await sheetButton());
    expect(currentUrl()).toBe(`${route}?sheet=6`);
    await screen.findByRole("tabpanel", { name: "Spells" });
    expect(screen.getByRole("region", { name: /^My Sheet/i }).scrollTop).toBe(140);
  }
});

test("an ended fight offers the summary and history but never opens a private sheet from its link", async () => {
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...fight(), phase: "ended" } }));
  renderPlayer(`${route}?sheet=3`);
  expect(await screen.findByRole("button", { name: "Stats & Log" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Past fights" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /^My Sheet/i })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Activity" }));
  await screen.findByText("No activity yet.");
  expect(screen.queryByRole("button", { name: /Undo|Redo|Rewind|End My Turn/ })).toBeNull();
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

function withSaves() {
  server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/numbers`, () => json({ members: [
    { instanceId: 3, ac: pc.ac, rolls: characterRolls(boundNeris.calculated) },
  ] })));
  const board = normalizeDnD5eEncounterState({ ...fight(), currentTurn: 0 });
  const save = { ability: "wis", dc: { kind: "fixed", value: 15 }, boundary: "start", anchor: "source",
    onSuccess: "endRecipient", onFailure: "continue" } as const;
  const applied = changeEffects(board.effects!, board, {
    type: "apply", source: 3, preset: { name: "Binding", saves: [save, save] },
    targets: [{ instanceId: 3 }, { instanceId: 5 }],
  })!;
  projectBoard(board, triggerBoundary(applied, { board, boundary: "start", slot: currentSlot(board)! }, board));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  return board;
}

test.each(["Board", "My Sheet"])("%s reviews and defers only controlled checks", async view => {
  const user = userEvent.setup();
  const board = withSaves();
  const due = pendingForTurn(board);
  expect(due).toHaveLength(4);
  renderPlayer();
  const sheet = await sheetButton();
  if (view === "My Sheet") {
    await user.click(sheet);
    await screen.findByRole("tab", { name: "Play" });
  }
  await user.click(screen.getByRole("button", { name: "2 pending saves" }));
  expect(document.body).not.toHaveTextContent(/Invisible foe|check #3|check #4/);
  expect(screen.getByRole("dialog")).toHaveTextContent("0 of 2");
  await user.keyboard("{Escape}");
  const end = screen.getByRole("button", { name: /^End .*turn/i });
  await waitFor(() => expect(end).toBeEnabled());
  await user.click(end);
  expect(screen.getByRole("dialog")).toHaveTextContent("Unanswered saves stay pending.");
  expect(screen.getByRole("button", { name: "End turn · defer 2" })).toBeEnabled();
  expect(screen.getByRole("dialog")).not.toHaveTextContent(/Invisible foe|All fail/);
  await user.click(screen.getAllByRole("button", { name: /^Pass/ })[1]);
  expect(screen.getByRole("dialog")).toHaveTextContent("1 to apply · 0 for later");
  await user.dblClick(screen.getByRole("button", { name: "Apply & end turn" }));
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{
    baseVersion: 41, requestedEvents: [{ type: "advanceTurn", values: {
      pendingIds: due.filter(p => p.instanceId === 3).map(p => String(p.id)), defer: true,
      resolutions: [{ pendingId: due[1].id, revision: 1, outcome: "success" }],
    } }],
  }]]);
  expect(end).toBeDisabled();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(view === "Board" ? 0 : 1);
});

test.each(["Board", "My Sheet"])("Back and Forward close the review opened from %s, whose answer waits for the next time", async view => {
  const user = userEvent.setup();
  withSaves();
  renderPlayer("/compendium");
  await sheetButton();
  await go(route);
  if (view === "My Sheet") {
    await user.click(await sheetButton());
    await screen.findByRole("tab", { name: "Play" });
  }
  const end = () => screen.getByRole("button", { name: /^End .*turn/i });
  await waitFor(() => expect(end()).toBeEnabled());
  await user.click(end());
  await user.click(screen.getAllByRole("button", { name: /^Pass/ })[0]);
  expect(screen.getByRole("dialog")).toHaveTextContent("1 to apply");

  const distance = view === "My Sheet" ? 2 : 1;
  await go(-distance);
  expect(currentUrl()).toBe("/compendium");
  expect(screen.queryByRole("dialog")).toBeNull();
  await go(distance);
  expect(currentUrl()).toBe(view === "My Sheet" ? `${route}?sheet=3` : route);
  if (view === "My Sheet") await screen.findByRole("tab", { name: "Play" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(end());
  expect(screen.getByRole("dialog")).toHaveTextContent("1 to apply · 0 for later");
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
});

test("a competing resolution keeps only valid choices, then losing control retires the review and private sheet", async () => {
  const user = userEvent.setup();
  const board = withSaves();
  const { queryClient } = renderPlayer();
  await user.click(await sheetButton());
  await user.click(await screen.findByRole("tab", { name: "Spells" }));
  screen.getByRole("region", { name: /^My Sheet/i }).scrollTop = 140;
  await user.click(screen.getByRole("button", { name: "Board" }));
  await user.click(await sheetButton());
  await screen.findByRole("tabpanel", { name: "Spells" });
  expect(screen.getByRole("region", { name: /^My Sheet/i }).scrollTop).toBe(140);
  await user.click(screen.getByRole("button", { name: "2 pending saves" }));
  for (const choice of screen.getAllByRole("button", { name: /^Fail/ })) await user.click(choice);
  const updated = { ...board, version: 42 };
  projectBoard(updated, resolveSaves(board.effects!, [
    { pendingId: board.effects!.pending[0].id, revision: 1, outcome: "dismiss" },
  ])!.state);
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  expect(await screen.findByText("One answer went with its save. Nothing was sent for it.")).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveTextContent("1 of 1 selected");
  expect(screen.getAllByRole("button", { name: /^Fail/, pressed: true })).toHaveLength(1);
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [
    { ...pc, controllerUserIds: [], controllerRevision: 1 }, goblin, hidden,
  ] })));
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
  await waitFor(() => expect(currentUrl()).toBe(route));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: /My Sheet|End .*turn|pending/i })).toBeNull();
  expect(document.body).not.toHaveTextContent(/Pact Magic|check #|pending/i);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Ford" })).toHaveFocus());
  await waitFor(() => expect(goblinRow()).toBeVisible());
});

test("a hit beside open answers counts one more save and leaves the answers, with nothing of a hidden creature", async () => {
  const user = userEvent.setup();
  const board = withSaves();
  const held = changeEffects(board.effects!, board, { type: "apply", source: 3, preset: { name: "Focus", concentration: true }, targets: [{ instanceId: 3 }] })!;
  projectBoard(board, changeEffects(held, board, { type: "apply", source: 5, preset: { name: "Lure", concentration: true }, targets: [{ instanceId: 5 }] })!);
  const { queryClient } = renderPlayer();
  await sheetButton();
  const show = (effects: NonNullable<typeof board.effects>, version: number) => {
    const next = { ...structuredClone(board), version };
    projectBoard(next, effects);
    act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: next }); });
  };
  // One hit on the player's own caster, and one on the hidden one, which only the GM hears of.
  const one = afterDamage(afterDamage(board.effects!, 3, 4, false), 5, 4, false);
  show(one, 42);
  await user.click(await screen.findByRole("button", { name: "3 pending saves" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(/Concentration/);
  await user.click(within(dialog).getAllByRole("button", { name: /^Pass/ })[1]);
  show(afterDamage(one, 3, 6, false), 43);
  await waitFor(() => expect(dialog).toHaveTextContent("1 of 4 selected"));
  expect(dialog).toHaveTextContent(`New save for ${pc.name}. Other answers kept.`);
  expect(within(dialog).getByRole("button", { name: "Apply selected" })).toBeEnabled();
  expect(document.body.innerHTML).not.toMatch(/Invisible foe|Lure/);
});

test("a turn the GM ended closes its review, sends nothing and keeps the answer to a save that still waits", async () => {
  const user = userEvent.setup();
  withSaves();
  renderPlayer();
  await sheetButton();
  const end = screen.getByRole("button", { name: /^End .*turn/i });
  await waitFor(() => expect(end).toBeEnabled());
  await user.click(end);
  await user.click(screen.getAllByRole("button", { name: /^Pass/ })[0]);
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, operationId: "42", version: 42, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "nextTurn", values: {} }] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: "2 pending saves" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("1 of 2 selected");
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
});

test("a refused watch returns to Board without exposing the cached sheet", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await user.click(await sheetButton());
  await screen.findByRole("tab", { name: "Play" });
  socket().autoAck("pc-sheet:watch", () => ({ success: false, unavailable: true, error: "Unavailable" }));
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(currentUrl()).toBe(route));
  expect(screen.queryByRole("region", { name: /^My Sheet/i })).toBeNull();
  const note = await screen.findByText(`${pc.name}’s sheet is unavailable.`);
  expect(note).toBeVisible();
  expect(note).toHaveAttribute("role", "status");
  await waitFor(() => expect(goblinRow()).toBeVisible());
});

test("a board update that removes control before any watch refusal still says why My Sheet closed", async () => {
  const user = userEvent.setup();
  renderPlayer();
  await user.click(await sheetButton());
  await screen.findByRole("tab", { name: "Play" });
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [
    { ...pc, controllerUserIds: [], controllerRevision: 1 }, goblin,
  ] })));
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
  await waitFor(() => expect(screen.queryByRole("region", { name: /^My Sheet/i })).toBeNull());
  expect(await screen.findByText(`${pc.name}’s sheet is unavailable.`)).toBeVisible();
});

test.each(["Board", "My Sheet"])("%s discards older activity in flight when visibility changes, and keeps the read rows without corrections while disconnected", async view => {
  const user = userEvent.setup();
  const reading = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const preview = { encounterId: 7, version: 41, runId: "live", kind: "undo", anchorOperationId: "hit",
    targets: [{ operationId: "hit", expectedLastReversalId: null }] };
  const page = { encounterId: 7, version: 41, phase: "running", runId: "live" };
  const entry = { operationId: "hit", version: 40, source: "player", round: 1, affected: [], results: [], isEffective: true,
    correction: { ok: true, preview, review: true, outcomes: [] } };
  let changed = false;
  server.use(http.get("/api/dnd5e/encounters/7/history", async ({ request }) => {
    const query = new URL(request.url).searchParams;
    if (query.has("beforeVersion") && query.get("limit") !== "1") {
      reading.resolve();
      await held.promise;
      return json({ ...page, entries: [{ ...entry, operationId: "old", summary: "Old archer" }], nextCursor: null });
    }
    return json({ ...page, entries: [{ ...entry, summary: changed ? "Public hit" : "Prior hit" }],
      nextCursor: changed ? null : { runId: "live", beforeVersion: 40 } });
  }));
  renderPlayer();
  const sheet = await sheetButton();
  if (view === "My Sheet") {
    await user.click(sheet);
    await screen.findByRole("tab", { name: "Play" });
  }
  await user.click(screen.getByRole("button", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: "Load older" }));
  await reading.promise;
  changed = true;
  act(() => socket().serverEmit("encounter:templateUpdated", { templateId: goblin.templateId }));
  await act(async () => held.resolve());
  await user.click(await screen.findByRole("button", { name: /^Review Undo · Public hit/ }));
  expect(document.body).not.toHaveTextContent(/Old archer|Prior hit|Rewind/);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Unavailable" }));
  await user.click(screen.getByRole("button", { name: "Undo action" }));
  await screen.findByText("Correction unavailable.");
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{
    requestedEvents: [{ type: "history", values: preview }],
  }]]);
  act(() => socket().serverDisconnect());
  await screen.findByText("Out of date. Reconnecting…");
  expect(screen.getByRole("dialog", { name: "Activity" })).toHaveTextContent("Public hit");
  expect(screen.queryByRole("button", { name: /^Review Undo/ })).toBeNull();
  act(() => socket().serverConnect());
  await waitFor(() => expect(screen.getByRole("button", { name: /^Review Undo/ })).toHaveAttribute("aria-disabled", "false"));
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Stats & Log" })).toBeNull();
});

test("on a phone an open review stands beside a private change of the GM, sends what it showed, and ends with a hit", async () => {
  const user = userEvent.setup();
  let version = 41;
  const shown = (id: string) => ({ encounterId: 7, version, runId: "live", kind: "undo", anchorOperationId: id, targets: [{ operationId: id, expectedLastReversalId: null }] });
  const row = (id: string, at: number, summary: string) => ({ operationId: id, version: at, summary, source: "player", round: 1, affected: [], results: [], isEffective: true,
    correction: { ok: true, preview: shown(id), review: true, outcomes: [] } });
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version, phase: "running", runId: "live", nextCursor: null,
    entries: [row("turn", 40, "Turn advanced"), row("hit", 39, "Prior hit")] })));
  const operation = (event: object) => act(() => {
    version++;
    socket().serverEmit("encounter:operation", { encounterId: 7, version, operationId: `op-${version}`, createdAt: "", appliedEvents: [event] });
  });
  renderPlayer();
  await user.click(await screen.findByRole("button", { name: "Activity" }));
  await user.click(await screen.findByRole("button", { name: /^Review Undo · Ended the turn/ }));
  const review = shown("turn");
  const dialog = screen.getByRole("dialog", { name: "Undo action?" });
  const text = dialog.textContent;
  operation({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Private", round: 4, repeat: false, count: null, side: "start" } } });
  expect(dialog.textContent).toBe(text);
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(screen.getByRole("button", { name: "Undo action" }));
  await waitFor(() => expect(socket().emitsOf("encounter:request")).toMatchObject([[{ requestedEvents: [{ type: "history", values: review }] }]]));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Undo action?" })).toBeNull());

  await user.click(await screen.findByRole("button", { name: /^Review Undo · Prior hit/ }));
  operation({ type: "damage", values: { targetId: 4, amount: 1 } });
  expect(await screen.findByText(/Activity changed/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo action" })).toBeNull();
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
});

test.each(["live", "remounted"])("returning control restores My Sheet on the %s board after the watch emptied My Characters", async mode => {
  const past = { ...encounter, id: 8, name: "Old Ford", runId: null, endedAt: null };
  const current = { ...fight(), currentTurn: 0 };
  socket().autoAck("encounter:join", payload => ({
    success: true, encounterState: (payload as { encounterId: number }).encounterId === past.id
      ? { ...fight(), id: past.id, phase: "ended" } : structuredClone(current),
  }));
  let revision = 0;
  let assigned = true;
  server.use(
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [past] })),
    http.get("/api/dnd5e/encounters/8/history", () => json({
      encounterId: past.id, version: 41, phase: "ended", runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: assigned ? [pc] : [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [
      { ...pc, controllerUserIds: assigned ? [player.id] : [], controllerRevision: revision }, goblin, hidden,
    ] })),
  );
  const signal = () => act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
  const { queryClient } = renderPlayer();
  const list = MY_CHARACTER_KEYS.list(player.id, campaign.id);
  await userEvent.click(await sheetButton());
  await screen.findByRole("tab", { name: "Play" });
  assigned = false;
  revision++;
  act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await waitFor(() => expect(currentUrl()).toBe(route));
  signal();
  await waitFor(() => expect(screen.queryByLabelText("Select Goblin")).toBeNull());
  if (mode === "remounted") {
    await go(`${route}/${past.id}?run=`);
    await screen.findByText("Past fight");
    // A roster change while away means the first composition uses the new templates.
    current.entityStates.pop();
    current.initiativeOrder.pop();
    current.version++;
  }
  expect(queryClient.getQueryState(list)).toMatchObject({ data: [], isInvalidated: false });
  assigned = true;
  revision++;
  if (mode === "remounted") await go(-1);
  else signal();
  await screen.findByRole("button", { name: /^End .*turn/i });
  expect(await sheetButton()).toBeVisible();
  expect(currentUrl()).toBe(route);
  expect(screen.queryByRole("region", { name: /^My Sheet/i })).toBeNull();
  await userEvent.click(await sheetButton());
  expect(await screen.findByRole("tab", { name: "Play" })).toBeVisible();
});

test("a fast return to another owned turn ignores the second click but accepts fresh keyboard input", async () => {
  const board = { ...fight(), currentTurn: 0 };
  board.entityStates[1] = entity({ instanceId: 4, templateId: pc.templateId, displayName: "Second" });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  renderPlayer();
  const end = await screen.findByRole("button", { name: /^End .*turn/i });
  await waitFor(() => expect(end).toBeEnabled());
  fireEvent.click(end, { detail: 1 });
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, version: 42, operationId: "turn", appliedEvents: [{ type: "nextTurn", values: {} }],
  }));
  // The keyboard goes to the turn dock when the button that was pressed goes or turns off.
  await waitFor(() => expect(screen.getByRole("region", { name: "Turn" })).toHaveFocus());
  await screen.findByText(turnLabel("Your turn", "Second"));
  await waitFor(() => expect(end).toBeEnabled());
  fireEvent.click(end, { detail: 2 });
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
  end.focus();
  await userEvent.keyboard("{Enter}");
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{ baseVersion: 41 }], [{ baseVersion: 42 }]]);
});

test("changing the concentration rule retires a failure before a phone player can submit it", async () => {
  const user = userEvent.setup();
  const board = normalizeDnD5eEncounterState({ ...fight(), currentTurn: 0 });
  const linked = changeEffects(board.effects!, board, {
    type: "apply", source: 3, preset: { name: "Focus", concentration: true }, targets: [{ instanceId: 3 }],
  })!;
  projectBoard(board, afterDamage(linked, 3, 1, false));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  const { queryClient } = renderPlayer();
  await user.click(await sheetButton());
  await screen.findByRole("tab", { name: "Play" });
  await user.click(screen.getByRole("button", { name: "1 pending save" }));
  await user.click(screen.getByRole("button", { name: /^Fail/ }));
  const updated = structuredClone(board);
  updated.version++;
  updated.settings = { ...updated.settings, automation: { ...updated.settings.automation, concentrationLoss: false } };
  act(() => { queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: updated }); });
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(dialog).toHaveTextContent("A failure does not end concentration"));
  expect(dialog).toHaveTextContent(`Concentration changed. Check ${possessive(pc.name)} result again.`);
  expect(within(dialog).getByRole("button", { name: "Apply selected" })).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: /^Fail/ }));
  await user.click(within(dialog).getByRole("button", { name: "Apply selected" }));
  expect(socket().emitsOf("encounter:request")).toMatchObject([[{
    baseVersion: 42, requestedEvents: [{ type: "effect", values: { resolutions: [{ outcome: "failure" }] } }],
  }]]);
});

function alertOperation(version: number, type: string, values: object = {}) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: String(version), version, createdAt: encounter.createdAt,
    appliedEvents: [{ type, values }],
  }));
}

test.each(["nextTurn", "restoreCombat", "snapshot", "reveal"])("a buffered turn stays silent after a superseding %s", async type => {
  const vibrate = vi.fn();
  const user = userEvent.setup();
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  try {
    server.use(http.get("/api/users/me/preferences", () => json({ preferences: { feedback: { vibration: true } } })));
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: "Alerts" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: /^Vibration/ })).toBeChecked());
    await user.keyboard("{Escape}");
    if (type === "snapshot") {
      server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
        encounterId: encounter.id, version: 43, phase: "running", runId: null, entries: [], nextCursor: null,
      })));
      alertOperation(43, "nextTurn");
      socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...fight(), version: 43, currentTurn: 0 } }));
      act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    } else if (type === "reveal") {
      alertOperation(43, "setHidden", { targetId: 3, hidden: false });
      act(() => socket().serverEmit("encounter:operation", {
        encounterId: encounter.id, operationId: "42", version: 42, createdAt: encounter.createdAt,
        appliedEvents: [
          { type: "setHidden", values: { targetId: 3, hidden: true } },
          { type: "nextTurn", values: {} },
        ],
      }));
    } else {
      alertOperation(43, type, type === "restoreCombat" ? {
        direction: "before", advanceTurn: false,
        steps: [[{ scope: "entity", instanceId: 3, before: { currentHp: 32 }, after: { currentHp: 33 } }]],
      } : {});
      alertOperation(42, "nextTurn");
    }
    if (type === "nextTurn") await screen.findByText(turnLabel("Current turn", "Goblin"));
    else await screen.findByRole("button", { name: /^End .*turn/i });
    expect(vibrate).not.toHaveBeenCalledWith(100);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(["resetEncounter", "endCombat"])("personal alerts follow the current route and control until %s", async type => {
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => Object.assign(new EventTarget(), { release }));
  const vibrate = vi.fn();
  const user = userEvent.setup();
  vi.stubGlobal("navigator", { ...navigator, wakeLock: { request }, vibrate });
  try {
    const writes: unknown[] = [];
    let feedback = {};
    server.use(http.patch("/api/users/me/preferences", async ({ request }) => {
      const patch = await request.json() as { feedback: object };
      writes.push(patch);
      feedback = { ...feedback, ...patch.feedback };
      return json({ preferences: { feedback } });
    }));
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: "Alerts" }));
    const buzz = screen.getByRole("switch", { name: /^Vibration/ });
    const wake = screen.getByRole("switch", { name: /^Keep screen awake/ });
    await waitFor(() => expect(buzz).toBeEnabled());
    expect(screen.getAllByRole("switch", { checked: false })).toHaveLength(3);
    expect(request).not.toHaveBeenCalled();
    await user.click(buzz);
    await waitFor(() => expect(buzz).toBeChecked());
    await user.click(wake);
    await waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    expect(writes).toEqual([{ feedback: { vibration: true } }, { feedback: { keepAwake: true } }]);
    await user.keyboard("{Escape}");
    alertOperation(43, "updateEncounterSettings", { patch: { automation: { expiry: false } } });
    alertOperation(42, "nextTurn");
    alertOperation(42, "nextTurn");
    await waitFor(() => expect(vibrate).toHaveBeenCalledWith(100));
    await user.click(await sheetButton());
    await user.click(screen.getByRole("button", { name: "Activity" }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Board" }));
    await go("/compendium");
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    await go(-1);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const grant = (controllerUserIds: number[], controllerRevision: number) => {
      server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [
        { ...pc, controllerUserIds, controllerRevision }, goblin, hidden,
      ] })));
      act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
    };
    grant([], 1);
    await waitFor(() => expect(release).toHaveBeenCalledTimes(2));
    grant([player.id], 2);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...fight(), version: 43, currentTurn: 0 } }));
    act(() => socket().serverDisconnect());
    await waitFor(() => expect(release).toHaveBeenCalledTimes(3));
    act(() => socket().serverConnect());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    alertOperation(44, type);
    await waitFor(() => expect(release).toHaveBeenCalledTimes(4));
    expect(vibrate.mock.calls.filter(([ms]) => ms > 0)).toEqual([[100]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

const wolf = { ...goblin, templateId: 204, name: "Wolf", controllerUserIds: [player.id] };

/**
 * A started fight on the goblin's turn, with the player's character (3) and wolf (6) and a hidden foe (5)
 * after it in the order given.
 */
function startedFight(order = [4, 3, 6, 5], roster: { pack?: boolean; secondTurn?: boolean } = {}) {
  const member = (instanceId: number, templateId: number) => entity({ instanceId, templateId, hidden: instanceId === 5,
    initiative: 20 - 5 * order.indexOf(instanceId), initiativeEntered: true });
  const board = normalizeDnD5eEncounterState(state(3, {
    id: encounter.id, phase: "setup", currentRound: 0, initiativeOrder: order, nextInstanceId: 7,
    entityStates: [member(3, pc.templateId), member(4, goblin.templateId), member(5, hidden.templateId), member(6, wolf.templateId)],
    roster: {
      version: 1, nextGroupId: 2, lastCopyNumber: {}, schedule: { actNext: [], remaining: [] },
      groups: roster.pack ? [{ id: 1, memberIds: [3, 6], name: "Pack", initiative: 15, initiativeEntered: true, rollerId: 3 }] : [],
      ...(roster.secondTurn && { extraTurns: [{ instanceId: 3, initiative: 7, initiativeEntered: true }] }),
    },
  }));
  DnD5eEventProcessor.applyEvent(board, { type: "startCombat", values: {} });
  return { ...board, version: 41 };
}

/** Opens the player's board on it with vibration on, and counts the cues it gives. */
async function watchTurns(board = startedFight()) {
  const vibrate = vi.fn();
  const user = userEvent.setup();
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: { feedback: { vibration: true } } })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, wolf] })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  renderPlayer();
  await user.click(await screen.findByRole("button", { name: "Alerts" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: /^Vibration/ })).toBeChecked());
  await user.keyboard("{Escape}");
  let version = board.version;
  return {
    user,
    cues: () => vibrate.mock.calls.filter(([ms]) => ms > 0).length,
    /** Delivers the operations in one queue drain: the gap before them closes last. */
    send(...operations: (string | [type: string, values: object])[]) {
      const first = version + 1;
      version += operations.length;
      act(() => {
        for (const [index, operation] of [...operations.entries()].reverse()) {
          const [type, values] = typeof operation === "string" ? [operation, {}] : operation;
          socket().serverEmit("encounter:operation", { encounterId: encounter.id, operationId: String(first + index),
            version: first + index, createdAt: encounter.createdAt, appliedEvents: [{ type, values }] });
        }
      });
    },
  };
}

const current = (name: string) => screen.findByText(turnLabel(/turn/, name));
const settingsEdit = ["updateEncounterSettings", { patch: { automation: { expiry: false } } }] as [string, object];
const announced = () => screen.getAllByRole("status").map(status => status.textContent).filter(text => /turn ·/.test(text));

describe("personal turn alerts", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("two of the player's turns in a row each cue, and each is said once", async () => {
    const table = await watchTurns();
    await current("Goblin");
    // The turn the board opens on is not news.
    expect(announced()).toEqual([]);
    table.send("nextTurn");
    await current(pc.name);
    await waitFor(() => expect(table.cues()).toBe(1));
    expect(announced()).toEqual([`Your turn · ${pc.name}`]);
    table.send(settingsEdit);
    table.send("nextTurn");
    await current("Wolf");
    await waitFor(() => expect(table.cues()).toBe(2));
    expect(announced()).toEqual(["Your turn · Wolf"]);
    table.send("nextTurn");
    await screen.findByText("Hidden combatant");
    expect(table.cues()).toBe(2);
    expect(announced()).toEqual(["Current turn · Hidden combatant"]);
  });

  test("a turn two of the player's creatures share cues once", async () => {
    const table = await watchTurns(startedFight([4, 3, 6, 5], { pack: true }));
    table.send("nextTurn");
    await current(`${pc.name} + 1`);
    await waitFor(() => expect(table.cues()).toBe(1));
  });

  test("a second turn of one character cues again", async () => {
    const table = await watchTurns(startedFight([4, 3, 5, 6], { secondTurn: true }));
    table.send("nextTurn");
    await waitFor(() => expect(table.cues()).toBe(1));
    table.send("nextTurn");
    await screen.findByText("Hidden combatant");
    table.send("nextTurn");
    await screen.findByText(turnLabel("Your turn · Extra turn", pc.name));
    await waitFor(() => expect(table.cues()).toBe(2));
  });

  test("of the turns that arrive together only the one still running can cue", async () => {
    const table = await watchTurns(startedFight([4, 3, 5, 6]));
    table.send("nextTurn", "nextTurn");
    await screen.findByText("Hidden combatant");
    expect(table.cues()).toBe(0);
    table.send("nextTurn");
    await waitFor(() => expect(table.cues()).toBe(1));
    table.send("nextTurn");
    await current("Goblin");
    table.send("nextTurn", "nextTurn", "nextTurn");
    await current("Wolf");
    await waitFor(() => expect(table.cues()).toBe(2));
  });

  test("a turn keeps its cue when a change of its members drains with it", async () => {
    const table = await watchTurns(startedFight([4, 3, 6, 5], { pack: true }));
    table.send("nextTurn", ["moveToGrave", { targetId: 6 }]);
    await current(pc.name);
    await waitFor(() => expect(table.cues()).toBe(1));
  });

  test.each([["moveToGrave", { targetId: 4 }], ["removeEntity", { instanceId: 4 }]] as const)(
    "a turn handed on by %s cues the player who receives it", async (type, values) => {
      const table = await watchTurns();
      table.send([type, values]);
      await current(pc.name);
      await waitFor(() => expect(table.cues()).toBe(1));
    });

  test("a reveal, a newcomer or a settings edit during the player's turn does not cue again", async () => {
    const table = await watchTurns();
    table.send("nextTurn");
    await waitFor(() => expect(table.cues()).toBe(1));
    table.send(["setHidden", { targetId: 5, hidden: false }]);
    await screen.findAllByRole("button", { name: /Invisible foe/ });
    table.send(["addEntity", { templateId: goblin.templateId, name: "Straggler", hp: 7 }]);
    table.send(settingsEdit);
    await current(pc.name);
    expect(table.cues()).toBe(1);
  });

  test("Redo of an advance stays silent, and so does the turn it restored", async () => {
    const board = startedFight();
    const later = structuredClone(board);
    DnD5eEventProcessor.applyEvent(later, { type: "nextTurn", values: {} });
    const table = await watchTurns(board);
    table.send(["restoreCombat", { direction: "after", advanceTurn: false, steps: [[{ scope: "board",
      before: { currentTurn: board.currentTurn, roster: board.roster },
      after: { currentTurn: later.currentTurn, roster: later.roster } }]] }]);
    await current(pc.name);
    table.send(settingsEdit);
    expect(table.cues()).toBe(0);
  });

  test("a turn that arrived with a snapshot or while the tab was away never cues afterwards", async () => {
    const board = startedFight();
    const later = structuredClone(board);
    DnD5eEventProcessor.applyEvent(later, { type: "nextTurn", values: {} });
    const table = await watchTurns(board);
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...later, version: 42 } }));
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    await current(pc.name);
    table.send("skippedByTheSnapshot");
    table.send(settingsEdit);
    expect(table.cues()).toBe(0);

    const away = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    table.send("nextTurn");
    away.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await current("Wolf");
    table.send(settingsEdit);
    expect(table.cues()).toBe(0);
    away.mockRestore();
  });
});

test("changing sessions during an alert save discards the old account's answer", async () => {
  const user = userEvent.setup();
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.stubGlobal("navigator", { ...navigator, vibrate: vi.fn() });
  server.use(http.patch("/api/users/me/preferences", async () => {
    started.resolve();
    await pending.promise;
    return json({ preferences: { feedback: { vibration: true } } });
  }));
  renderPlayer();
  await user.click(await screen.findByRole("button", { name: "Alerts" }));
  const buzz = screen.getByRole("switch", { name: /^Vibration/ });
  await waitFor(() => expect(buzz).toBeEnabled());
  await user.click(buzz);
  await started.promise;
  localStorage.setItem("sessionToken", "another-session");
  pending.resolve();
  await screen.findByText(/No answer when saving Vibration/);
  expect(buzz).not.toBeChecked();
  vi.unstubAllGlobals();
});

test("a selection survives a visit to My Sheet; cancelling on revoked control is covered on the desktop board", async () => {
  const user = userEvent.setup();
  renderPlayer();
  const opener = await sheetButton();
  await user.click(screen.getByRole("checkbox", { name: /Goblin/ }));
  expect(screen.getByRole("checkbox", { name: /Goblin/ })).toBeChecked();
  await user.click(opener);
  await screen.findByRole("tab", { name: "Play" });
  await user.click(screen.getByRole("button", { name: "Board" }));
  expect(screen.getByRole("checkbox", { name: /Goblin/ })).toBeChecked();
});

test.each([390, 1440])("at %ipx an open card and the Grave follow a disguise, its reveal and a new disguise", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  const mimic = { ...goblin, name: "Mimic", creatureType: "monstrosity", imageUrl: "/images/mimic.png",
    traits: [{ name: "Adhesive", description: "The Mimic adheres to anything." }] };
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, mimic, hidden] })));
  const board = fight();
  board.settings = resolveEncounterSettings({ visibility: { monsterHp: "exact" } });
  // The public name repeats the creature's own, so only the saved choice can tell them apart.
  board.entityStates[1] = entity({ instanceId: 4, templateId: mimic.templateId, maxHp: 58, currentHp: 41, tempHp: 5,
    displayName: "Mimic", displayNameSource: "explicit" });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  await screen.findByText(turnLabel("Current turn", "Hidden combatant"));
  let version = board.version;
  const send = (type: string, values: object) => act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: `op-${++version}`, version, createdAt: encounter.createdAt, appliedEvents: [{ type, values }],
  }));
  const identity = (displayName: string, disguised: boolean) => send("rosterChange", {
    type: "identity", instanceId: 4, displayName, displayNameSource: "explicit", publicIdentity: { disguised, icon: "not-in-any-catalog" },
  });
  await user.click(screen.getByRole("button", { name: /Mimic/, pressed: false }));
  const text = () => document.body.textContent;
  const secret = /Adhesive|monstrosity|Challenge|STR/i;
  await waitFor(() => expect(text()).toMatch(/Only the GM sees the details/));
  expect(text()).toMatch(/41 \/ 58 \(\+5 temp\)/);
  expect(text()).not.toMatch(secret);
  expect(screen.queryByRole("img", { name: /token/ })).toBeNull();

  identity("Mimic", false);
  // The stat block draws its entries from the first time it opens.
  await user.click(await screen.findByText("Stat block"));
  await waitFor(() => expect(text()).toMatch(/Adhesive/));
  expect(document.querySelector('img[src="/images/mimic.png"]')).not.toBeNull();
  expect(text()).not.toMatch(/Only the GM sees the details/);

  identity("Chest", true);
  await waitFor(() => expect(text()).not.toMatch(secret));
  expect(document.body.innerHTML).not.toMatch(/mimic/i);
  expect(text()).toMatch(/Only the GM sees the details/);

  send("moveToGrave", { targetId: 4 });
  const row = await screen.findByRole("button", { name: "Chest, in the grave", hidden: true });
  expect(row).not.toHaveTextContent(/creature/i);
  expect(document.body.innerHTML).not.toMatch(/mimic/i);
});

function advance(version: number) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: `turn-${version}`, version, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "nextTurn", values: {} }],
  }));
}

test.each([390, 1366])("at %i the roster follows only visible turns until scrolled, and Find me leaves inspection alone", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  renderPlayer();
  await screen.findByRole("button", { name: /Find me/ });
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  const own = rows.querySelector<HTMLElement>('[data-entity-instance-id="3"]')!;
  const other = rows.querySelector<HTMLElement>('[data-entity-instance-id="4"]')!;
  expect(own).toHaveTextContent("You");
  expect(own).toHaveAttribute("aria-pressed", "true");
  vi.spyOn(rows, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 100));
  vi.spyOn(own, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 80 - rows.scrollTop, 300, 50));
  vi.spyOn(other, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 200 - rows.scrollTop, 300, 50));
  advance(42);
  expect(rows.scrollTop).toBe(30);
  fireEvent.scroll(rows);
  advance(43);
  expect(rows.scrollTop).toBe(150);
  fireEvent.scroll(rows);
  // The browser clamps the offset after a resize or a row leaving initiative.
  rows.scrollTop = 120;
  fireEvent.scroll(rows);
  advance(44);
  expect(screen.getByText(turnLabel("Current turn", "Hidden combatant"))).toBeVisible();
  expect(rows.scrollTop).toBe(120);
  advance(45);
  expect(rows.scrollTop).toBe(80);
  fireEvent.scroll(rows);
  fireEvent.wheel(rows, { deltaY: -20 });
  rows.scrollTop = 60;
  fireEvent.scroll(rows);
  advance(46);
  expect(rows.scrollTop).toBe(60);
  await user.click(screen.getByRole("button", { name: "Follow turn" }));
  expect(rows.scrollTop).toBe(150);
  fireEvent.scroll(rows);
  await user.click(other);
  if (width === 390) await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Find me" }));
  expect(rows.scrollTop).toBe(80);
  expect(other).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Follow turn" })).toBeVisible();
});

test.each([390, 1366])("at %i inspecting a different PC stays public and one private reader remembers each tab", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  const ally = { ...goblin, role: "pc", name: "Orin" };
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, ally, hidden] })));
  renderPlayer();
  const other = await screen.findByRole("button", { name: /Orin/, pressed: false });
  await user.click(other);
  expect(await screen.findByRole("group", { name: "Actions for Orin" })).toBeVisible();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
  if (width === 390) await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: /^My sheet/i }));
  await screen.findByRole("tab", { name: "Play" });
  const sheet = screen.getByRole("region", { name: width === 390 ? "My Sheet" : "Sheet reader" });
  expect(within(sheet).getByRole("list", { name: "Saving throws" }).children).toHaveLength(6);
  sheet.scrollTop = 82;
  fireEvent.scroll(sheet);
  await user.click(tab("Features"));
  expect(sheet.scrollTop).toBe(0);
  sheet.scrollTop = 54;
  fireEvent.scroll(sheet);
  advance(42);
  expect(tab("Features")).toHaveAttribute("aria-selected", "true");
  await user.click(tab("Play"));
  expect(sheet.scrollTop).toBe(82);
  await user.click(tab("Features"));
  expect(sheet.scrollTop).toBe(54);
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Board" }));
  expect(other).toHaveAttribute("aria-pressed", "true");
  expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(1);
});

test.each([390, 1366])("at %i a status-only inspection includes initiative and no numeric vitals", async width => {
  installMatchMedia(width);
  const board = fight();
  board.settings = resolveEncounterSettings({ visibility: { monsterHp: "status" } });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  await screen.findByRole("button", { name: /Find me/ });
  await userEvent.setup().click(goblinRow());
  const panel = width === 390 ? screen.getByRole("dialog") : screen.getByRole("complementary", { name: "Stat block" });
  expect(panel).toHaveTextContent(/Initiative/);
  expect(panel).toHaveTextContent("Healthy");
  expect(panel).not.toHaveTextContent(/AC\s*19|Armor Class|6\s*\/\s*7|Stat block/);
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test.each(["sheet", "drawer", "draft"])("an advance leaves the list alone during a %s", async mode => {
  installMatchMedia(mode === "draft" ? 1366 : 390);
  const user = userEvent.setup();
  renderPlayer();
  const open = await screen.findByRole("button", { name: /^My sheet/i });
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  const own = rows.querySelector<HTMLElement>('[data-entity-instance-id="3"]')!;
  vi.spyOn(own, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200, 300, 50));
  if (mode === "sheet") {
    await user.click(open);
    await screen.findByRole("tab", { name: "Play" });
  } else {
    await user.click(goblinRow());
    if (mode === "draft") await user.click(screen.getByRole("button", { name: "Heal" }));
  }
  advance(42);
  expect(rows.scrollTop).toBe(0);
  expect(screen.getByText(turnLabel("Your turn"))).toBeInTheDocument();
});

test("desktop explains lost access and forgets the previous reading position", async () => {
  installMatchMedia(1366);
  const user = userEvent.setup();
  const { queryClient } = renderPlayer();
  const open = () => screen.findByRole("button", { name: /^My sheet/i });
  await user.click(await open());
  await screen.findByRole("tab", { name: "Play" });
  await user.click(tab("Features"));
  const list = MY_CHARACTER_KEYS.list(player.id, campaign.id);
  act(() => queryClient.setQueryData(list, []));
  await screen.findByText(/sheet is unavailable/);
  await waitFor(() => expect(currentUrl()).toBe(route));
  expect(screen.queryByRole("tab")).toBeNull();
  act(() => queryClient.setQueryData(list, [pc]));
  await user.click(await open());
  expect(await screen.findByRole("tabpanel", { name: "Play" })).toBeVisible();
  expect(screen.queryByText(/sheet is unavailable/)).toBeNull();
});

test.each([390, 1366])("at %i a grave inspection never watches the private sheet", async width => {
  installMatchMedia(width);
  const board = fight();
  board.entityStates[0].inGrave = true;
  board.initiativeOrder = [4, 5];
  board.currentTurn = 0;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  const row = await screen.findByRole("button", { name: pc.name + ", in the grave" });
  await userEvent.click(row);
  expect(screen.getByRole(width === 390 ? "dialog" : "complementary")).toHaveTextContent(pc.name);
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test("an empty initiative has no active entity, distinct from an unseen actor", async () => {
  const board = fight();
  board.initiativeOrder = [];
  board.entityStates = [];
  board.currentTurn = 0;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  renderPlayer();
  expect(await screen.findByText("No active entity")).toBeVisible();
  expect(screen.queryByText(/Hidden combatant/)).toBeNull();
});

test("jumping to a named successor pauses following without selecting it", async () => {
  renderPlayer();
  const next = await screen.findByText(turnLabel("You're next", pc.name));
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  const own = rows.querySelector<HTMLElement>('[data-entity-instance-id="3"]')!;
  vi.spyOn(own, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 200, 300, 50));
  await userEvent.click(next);
  expect(rows.scrollTop).toBe(250);
  expect(screen.getByRole("button", { name: "Follow turn" })).toBeVisible();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
});

test.each([390, 1366])("the public inspector at %i opens the permitted reader only on request", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  renderPlayer();
  const own = await screen.findByRole("heading", { level: 3, name: pc.name });
  if (width === 390) await user.click(own);
  const link = await screen.findByRole("button", { name: "Open My Sheet" });
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(0);
  await user.click(link);
  expect(await screen.findByRole("tab", { name: "Play" })).toBeVisible();
  expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(1);
});

describe("several controlled characters", () => {
  const talia = { ...pc, templateId: 103, name: "Talia" };
  const several = (overrides: { turn?: number; grave?: boolean } = {}) => {
    const board = fight();
    board.currentTurn = overrides.turn ?? 0;
    board.entityStates.push(entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14, inGrave: overrides.grave }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, talia] })),
      http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc, talia] })),
      http.get(`/api/dnd5e/entities/${talia.templateId}/pc-sheet`, () => json({ ...boundNeris, entity: talia })),
    );
  };

  test("My Sheet names where it goes: the sole acting character, then the one last opened", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    renderPlayer();
    expect(await screen.findByRole("button", { name: /^My Sheet\s*·\s*Talia$/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^My Sheet\s*·\s*Talia$/ }));
    await switchSheet(user, "Neris");
    await user.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("button", { name: /^My Sheet\s*·\s*Neris Voss$/ })).toBeVisible();
  });

  test("the switch lists initiative, each remembered tab, the open check and who is acting", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    renderPlayer();
    await user.click(await sheetButton());
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    await user.click(screen.getByRole("button", { name: /^Switch sheet/ }));
    const list = within(screen.getByRole("dialog", { name: "Switch sheet" }));
    const open = list.getByRole("button", { name: /Talia/ });
    const other = list.getByRole("button", { name: /Neris Voss/ });
    expect(open).toHaveTextContent("Talia");
    expect(open).toHaveTextContent("Initiative 14 · Spells");
    expect(open).toHaveTextContent("Acting");
    expect(open).toHaveAttribute("aria-current", "true");
    expect(other).toHaveTextContent("Neris Voss");
    expect(other).not.toHaveTextContent("Acting");
    await user.click(other);
    await user.click(await screen.findByRole("button", { name: /^Switch sheet/ }));
    expect(within(screen.getByRole("dialog", { name: "Switch sheet" })).getByRole("button", { name: /Talia/ }))
      .toHaveTextContent("Spells");
  });

  test("Find me lists every controlled combatant once, with the acting mark, and locating one pauses following", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^Find me/ }));
    const list = within(screen.getByRole("dialog", { name: "Find on board" }));
    expect(list.getAllByRole("button", { name: /Initiative/ })).toHaveLength(2);
    expect(list.getByRole("button", { name: /Talia/ })).toHaveTextContent("Acting");
    await user.click(list.getByRole("button", { name: /Neris/ }));
    expect(screen.getByRole("button", { name: /Follow turn/ })).toBeVisible();
  });

  test("a dropped connection keeps the acting character's End Turn in place, disabled", async () => {
    several({ turn: 3 });
    renderPlayer();
    await screen.findByRole("button", { name: "End Talia's turn" });
    act(() => socket().serverDisconnect());
    await screen.findByText("Reconnecting… Changes paused.");
    expect(screen.getByRole("button", { name: "End Talia's turn" })).toBeDisabled();
  });

  const bar = (name: string) => screen.queryByRole("button", { name });
  /** A turn with Reminders, then a rejoin whose run read is held, so only the check is outstanding. */
  async function rejoinWithHeldRunRead() {
    several({ turn: 3 });
    const board = fight();
    board.currentTurn = 3;
    board.entityStates.push(entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14, conditions: [{ name: "Prone", duration: null, startedOnRound: null }] }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    renderPlayer();
    await screen.findByRole("button", { name: /Reminders/ });
    await screen.findByRole("button", { name: "Alerts" });
    const read = Promise.withResolvers<void>();
    server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/history`, async () => {
      await read.promise;
      return json({ encounterId: encounter.id, version: 43, phase: "running", runId: null, entries: [], nextCursor: null });
    }));
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...board, version: 43 } }));
    return read;
  }

  test("Reminders and disabled Activity and Alerts hold their place while disconnected and while the run is read again", async () => {
    const read = await rejoinWithHeldRunRead();
    act(() => socket().serverDisconnect());
    await screen.findByText("Reconnecting… Changes paused.");
    for (const name of ["Activity", "Alerts"]) expect(bar(name)).toBeDisabled();

    act(() => socket().serverConnect());
    // The same line, in the same place, until the run is read: nothing under it moves.
    await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(2));
    expect(screen.getByText("Reconnecting… Changes paused.")).toBeVisible();
    expect(screen.queryByText("Checking the current run…")).toBeNull();
    expect(screen.getByRole("button", { name: /Reminders/ })).toBeVisible();
    for (const name of ["Activity", "Alerts", "End Talia's turn"]) expect(bar(name)).toBeDisabled();

    act(() => read.resolve());
    await waitFor(() => expect(bar("Alerts")).toBeEnabled());
    expect(bar("Activity")).toBeEnabled();
  });

  const openSheetControls = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    const panel = () => within(screen.getByRole("tabpanel", { name: "Spells" }));
    const controls = () => [
      panel().getAllByRole("button", { name: /^Cast / })[0],
      panel().getAllByRole("button", { name: /^Spend one / })[0],
      screen.getByRole("button", { name: /Inspiration/ }),
    ];
    await waitFor(() => { for (const control of controls()) expect(control).toBeEnabled(); });
    return controls;
  };

  test("an open sheet offers no command while the run is read again, and offers them again after", async () => {
    const user = userEvent.setup();
    const read = await rejoinWithHeldRunRead();
    const controls = await openSheetControls(user);
    act(() => socket().serverDisconnect());
    await screen.findByText("Reconnecting… Changes paused.");
    act(() => socket().serverConnect());
    // The watch answers again well before the run is read; the sheet stays open, on its tab, and paused.
    await waitFor(() => expect(socket().emitsOf("pc-sheet:watch")).toHaveLength(2));
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    expect(screen.getByText("Reconnecting… Changes paused.")).toBeVisible();
    expect(tab("Spells")).toHaveAttribute("aria-selected", "true");
    for (const control of controls()) expect(control).toBeDisabled();
    expect(socket().emitsOf("pc-sheet:unwatch")).toHaveLength(0);

    act(() => read.resolve());
    await waitFor(() => { for (const control of controls()) expect(control).toBeEnabled(); });

    // Ordinary play arrives as operations in order, which asks for no check.
    for (const [version, event] of [
      [44, { type: "damage", values: { targetId: 4, amount: 1 } }],
      [45, { type: "nextTurn", values: {} }],
    ] as const) {
      act(() => socket().serverEmit("encounter:operation", { encounterId: encounter.id, version, appliedEvents: [event] }));
      for (const control of controls()) expect(control).toBeEnabled();
      expect(screen.queryByText("Reconnecting… Changes paused.")).toBeNull();
    }
    expect(socket().emitsOf("encounter:join")).toHaveLength(2);
  });

  test("a press waiting through a check is never sent, and a failed run read can be retried from the open sheet", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    const board = fight();
    board.currentTurn = 3;
    board.entityStates.push(entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14 }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    renderPlayer();
    const controls = await openSheetControls(user);
    // A sheet refresh is in flight, so the press waits for it.
    const sheetRead = Promise.withResolvers<void>();
    let sheetReads = 0;
    server.use(http.get("/api/dnd5e/entities/:id/pc-sheet", async () => {
      sheetReads += 1;
      await sheetRead.promise;
      return json({ ...boundNeris, entity: talia });
    }));
    act(() => socket().serverEmit("pc-sheet:changed", { reason: "sheet" }));
    await waitFor(() => expect(sheetReads).toBe(1));
    await user.click(controls()[2]);

    // A missed operation makes the board read its state again, without a dropped connection.
    let failing = true;
    server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => failing ? apiError(500, "No history")
      : json({ encounterId: encounter.id, version: 45, phase: "running", runId: null, entries: [], nextCursor: null })));
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...board, version: 45 } }));
    act(() => socket().serverEmit("encounter:operation", {
      encounterId: encounter.id, version: 45, appliedEvents: [{ type: "damage", values: { targetId: 4, amount: 1 } }],
    }));
    const retry = await screen.findByRole("button", { name: "Retry loading turn" });
    for (const control of controls()) expect(control).toBeDisabled();
    await act(async () => { sheetRead.resolve(); await new Promise(done => setTimeout(done, 50)); });
    expect(posted).toEqual([]);

    failing = false;
    await user.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry loading turn" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Refresh sheet" })).toBeNull();
    await waitFor(() => { for (const control of controls()) expect(control).toBeEnabled(); });
    expect(posted).toEqual([]);
  });

  test("a rejoin the server refuses during the drop takes Activity and Alerts away", async () => {
    await rejoinWithHeldRunRead();
    act(() => socket().serverDisconnect());
    await screen.findByText("Reconnecting… Changes paused.");
    socket().autoAck("encounter:join", () => ({ success: false, code: EncounterErrorCode.NOT_AUTHORIZED, error: "Access withdrawn" }));
    act(() => socket().serverConnect());
    await screen.findByText(/no longer available to you/);
    expect(bar("Activity")).toBeNull();
    expect(bar("Alerts")).toBeNull();
  });

  test("a dropped connection offers no End Turn on someone else's turn", async () => {
    several({ turn: 1 });
    renderPlayer();
    await screen.findByRole("button", { name: /^My Sheet/ });
    act(() => socket().serverDisconnect());
    await screen.findByText("Reconnecting… Changes paused.");
    expect(screen.queryByRole("button", { name: /^End .*turn/i })).toBeNull();
  });

  test("End Turn names the acting character", async () => {
    several({ turn: 3 });
    renderPlayer();
    expect(await screen.findByRole("button", { name: "End Talia's turn" })).toBeVisible();
  });

  test("a Grave character opens a sheet labeled Grave with no Cast or Use", async () => {
    const user = userEvent.setup();
    several({ grave: true });
    renderPlayer();
    // In-play characters come first, so the Grave entry is chosen explicitly.
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await switchSheet(user, "Talia");
    expect(await screen.findByRole("heading", { name: /Talia · Grave/ })).toBeVisible();
    expect(screen.queryAllByRole("button", { name: /^(Cast|Use)\b/ }).map(b => b.outerHTML.slice(0, 160))).toEqual([]);
  });

  test("losing access to another character keeps the open sheet; losing the open one returns to Board and forgets it", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    const { queryClient } = renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await screen.findByRole("tab", { name: "Play" });
    const list = MY_CHARACTER_KEYS.list(player.id, campaign.id);
    // Neris is another character: the open Talia sheet stays.
    act(() => queryClient.setQueryData(list, [talia]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Switch sheet/ })).toBeNull());
    expect(screen.getByRole("tab", { name: "Play" })).toBeVisible();
    // Talia is the open one: back on Board, and the nav no longer names her.
    act(() => queryClient.setQueryData(list, [pc]));
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Play" })).toBeNull());
    // The nav no longer names her: with Neris still authorized it names Neris.
    expect(await screen.findByRole("button", { name: /^My Sheet/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^My Sheet.*Talia/ })).toBeNull();
  });

  test("R1 · burying the open character retires a Cast chooser and removes every way to pay", async () => {
    const user = userEvent.setup();
    several({ turn: 3 });
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("button", { name: /^Cast / }, { timeout: 3000 }));
    const chooser = await screen.findByRole("dialog", { name: /^Cast / });
    expect(chooser).toHaveTextContent("Charges Talia");
    act(() => socket().serverEmit("encounter:operation", {
      encounterId: encounter.id, operationId: "bury", version: 42, createdAt: encounter.createdAt,
      appliedEvents: [{ type: "moveToGrave", values: { targetId: 6 } }],
    }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Cast / })).toBeNull());
    expect(screen.queryAllByRole("button", { name: /^(Cast|Use)\b/ })).toEqual([]);
    expect(posted).toEqual([]);
  });

  test.each([390, 1366])("R2 · each character returns to its own tab, not the last one read at %ipx", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : undefined);
    const user = userEvent.setup();
    several({ turn: 3 });
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    await switchSheet(user, "Neris");
    await user.click(await screen.findByRole("tab", { name: "Features" }));
    await switchSheet(user, "Talia");
    await waitFor(() => expect(screen.getByRole("tab", { name: "Spells" })).toHaveAttribute("aria-selected", "true"));
    await switchSheet(user, "Neris");
    await waitFor(() => expect(screen.getByRole("tab", { name: "Features" })).toHaveAttribute("aria-selected", "true"));
    expect(socket().emitsOf("pc-sheet:watch").length).toBeGreaterThan(0);
  });
});

test.each([390, 1366])("R3 · a watcher sees no reaction marks while a participant keeps theirs at %ipx", async width => {
  installMatchMedia(width, width < 500 ? { pointer: "coarse" } : undefined);
  const first = renderPlayer();
  expect((await screen.findAllByRole("button", { name: /^Reaction (ready|spent)/ })).length).toBeGreaterThan(0);
  first.unmount();
  server.use(http.post("/api/dnd5e/entities/batch", () => json({
    entities: [{ ...pc, controllerUserIds: [] }, goblin, hidden],
  })));
  renderPlayer();
  await screen.findByText("Watching");
  expect(screen.queryAllByRole("img", { name: /^Reaction/ })).toEqual([]);
  expect(screen.queryAllByRole("button", { name: /^Reaction/ })).toEqual([]);
});

test("R4 · a watcher's desktop pane starts on the first public row when the turn is hidden, and keeps an inspection across a turn change", async () => {
  installMatchMedia(1366);
  server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...pc, controllerUserIds: [] }, goblin, hidden] })));
  const user = userEvent.setup();
  renderPlayer();
  await screen.findByText("Watching");
  expect(await screen.findByText("Inspecting")).toBeVisible();
  expect(screen.getByText("Inspecting").closest("aside, section, div")).toHaveTextContent(/Neris/);
  await user.click(goblinRow());
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: encounter.id, operationId: "op-42", version: 42, createdAt: encounter.createdAt, appliedEvents: [{ type: "nextTurn", values: {} }],
  }));
  await waitFor(() => expect(screen.getAllByRole("button", { name: /Goblin/, pressed: true }).length).toBeGreaterThan(0));
});

describe("P18 fix round 2 · several controlled characters through real entries", () => {
  const talia = { ...pc, templateId: 103, name: "Talia" };
  const several = (turn = 3) => {
    const board = fight();
    board.currentTurn = turn;
    board.entityStates.push(entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14 }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, talia] })),
      http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc, talia] })),
      http.get(`/api/dnd5e/entities/${talia.templateId}/pc-sheet`, () => json({ ...boundNeris, entity: talia })),
    );
  };
  const statusLines = () => screen.queryAllByText(/Connection lost|Reconnecting/);
  const bury = (version: number, ...ids: number[]) => act(() => {
    ids.forEach((targetId, index) => socket().serverEmit("encounter:operation", {
      encounterId: encounter.id, operationId: `bury-${targetId}`, version: version + index, createdAt: encounter.createdAt,
      appliedEvents: [{ type: "moveToGrave", values: { targetId } }],
    }));
  });

  test("losing the last combatant during an open Cast chooser retires the chooser, returns to Board and sends nothing", async () => {
    const user = userEvent.setup();
    several();
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("button", { name: /^Cast / }, { timeout: 3000 }));
    expect(await screen.findByRole("dialog", { name: /^Cast / })).toHaveTextContent("Charges Talia");
    bury(42, 3, 6);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Cast / })).toBeNull());
    expect(screen.queryAllByRole("button", { name: /^(Cast|Use)\b/ })).toEqual([]);
    expect(posted).toEqual([]);
  });

  test.each([390, 1366])("disconnect at %ipx keeps the last board read-only and shows one connection status with Reconnect reachable", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : undefined);
    const user = userEvent.setup();
    several();
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My sheet/i }));
    await screen.findByRole("tab", { name: "Play" });
    act(() => socket().serverDisconnect());
    await waitFor(() => expect(statusLines().length).toBeGreaterThan(0));
    expect(statusLines()).toHaveLength(1);
    // The automatic attempts end when the join is refused: the one status then carries Reconnect.
    socket().autoAck("encounter:join", () => ({ success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "Try again" }));
    act(() => socket().serverConnect());
    expect(await screen.findByRole("button", { name: "Reconnect" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Reconnect" })).toHaveLength(1);
    expect(screen.queryAllByRole("button", { name: /^(Cast|Use)\b/ }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(posted).toEqual([]);
  });

  test("access loss of the open character returns to Board, forgets the choice, and a regrant does not restore it", async () => {
    const user = userEvent.setup();
    several();
    const { queryClient } = renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await screen.findByRole("tab", { name: "Play" });
    const list = MY_CHARACTER_KEYS.list(player.id, campaign.id);
    act(() => queryClient.setQueryData(list, [pc]));
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Play" })).toBeNull());
    await waitFor(() => expect(currentUrl()).toBe(route));
    act(() => queryClient.setQueryData(list, [pc, talia]));
    expect(await screen.findByRole("button", { name: /^My Sheet/ })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Play" })).toBeNull();
    expect(currentUrl()).toBe(route);
    // The remembered choice is gone: the default comes from the turn again (Talia acts).
    expect(screen.getByRole("button", { name: /^My Sheet\s*·\s*Talia$/ })).toBeVisible();
  });

  test("access loss of another character keeps the open sheet and its open valid chooser", async () => {
    const user = userEvent.setup();
    several();
    const { queryClient } = renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("button", { name: /^Cast / }, { timeout: 3000 }));
    await screen.findByRole("dialog", { name: /^Cast / });
    act(() => queryClient.setQueryData(MY_CHARACTER_KEYS.list(player.id, campaign.id), [talia]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Switch sheet/ })).toBeNull());
    expect(screen.getByRole("dialog", { name: /^Cast / })).toHaveTextContent("Charges Talia");
  });

  test("two controlled characters with only one authorized sheet still name the destination and offer no switch", async () => {
    const user = userEvent.setup();
    several();
    server.use(http.get("/api/dnd5e/entities/mine", () => json({ entities: [talia] })));
    renderPlayer();
    expect(await screen.findByRole("button", { name: /^My Sheet\s*·\s*Talia$/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^My Sheet/ }));
    expect(await screen.findByRole("heading", { name: /^Talia/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Switch sheet/ })).toBeNull();
  });

  test("desktop entry: the acting character opens first, switching remembers the choice, and Board then My sheet returns to it", async () => {
    installMatchMedia(1366);
    const user = userEvent.setup();
    several();
    renderPlayer();
    const entry = await screen.findByRole("button", { name: /^My sheet\s*·\s*Talia$/i });
    await user.click(entry);
    expect((await screen.findAllByRole("heading", { name: /^Talia/ })).length).toBeGreaterThan(0);
    await switchSheet(user, "Neris");
    await user.click(screen.getByRole("button", { name: "Board" }));
    expect(await screen.findByRole("button", { name: /^My sheet\s*·\s*Neris Voss$/i })).toBeVisible();
  });

  test("each character returns to its own scroll position on the phone", async () => {
    const user = userEvent.setup();
    several();
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await screen.findByRole("tab", { name: "Play" });
    const sheet = () => screen.getByRole("region", { name: "My Sheet" });
    sheet().scrollTop = 120;
    await switchSheet(user, "Neris");
    await screen.findByRole("tab", { name: "Play" });
    expect(sheet().scrollTop).toBe(0);
    await switchSheet(user, "Talia");
    await waitFor(() => expect(sheet().scrollTop).toBe(120));
  });

  test("R9 · when the focused Find me row disappears, the nearest remaining row takes focus", async () => {
    const user = userEvent.setup();
    several();
    const ilsa = { ...pc, templateId: 104, name: "Ilsa" };
    const board = fight();
    board.currentTurn = 3;
    board.entityStates.push(
      entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14 }),
      entity({ instanceId: 7, templateId: ilsa.templateId, maxHp: 30, currentHp: 20, initiative: 13 }),
    );
    board.initiativeOrder.push(6, 7);
    board.nextInstanceId = 8;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, talia, ilsa] })),
      http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc, talia, ilsa] })),
    );
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^Find me/ }));
    const rowsNow = () => within(screen.getByRole("dialog", { name: "Find on board" })).getAllByRole("button", { name: /Initiative/ });
    expect(rowsNow()).toHaveLength(3);
    act(() => rowsNow()[1].focus());
    bury(42, 6);
    await waitFor(() => expect(rowsNow()).toHaveLength(2));
    await waitFor(() => expect(rowsNow()[1]).toHaveFocus());
  });

  test("two copies of one template keep independent tabs and scroll offsets", async () => {
    const user = userEvent.setup();
    const board = fight();
    board.currentTurn = 0;
    board.entityStates.push(entity({ instanceId: 6, templateId: pc.templateId, maxHp: 40, currentHp: 12, initiative: 9 }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("tab", { name: "Spells" }));
    const sheet = () => screen.getByRole("region", { name: "My Sheet" });
    sheet().scrollTop = 90;
    await user.click(screen.getByRole("button", { name: /^Switch sheet/ }));
    const copies = within(screen.getByRole("dialog", { name: "Switch sheet" })).getAllByRole("button", { name: /Initiative/ });
    await user.click(copies.find(copy => copy.getAttribute("aria-current") !== "true")!);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true"));
    expect(sheet().scrollTop).toBe(0);
    await user.click(screen.getByRole("tab", { name: "Features" }));
    await user.click(screen.getByRole("button", { name: /^Switch sheet/ }));
    const back = within(screen.getByRole("dialog", { name: "Switch sheet" })).getAllByRole("button", { name: /Initiative/ });
    await user.click(back.find(copy => copy.getAttribute("aria-current") !== "true")!);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Spells" })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(sheet().scrollTop).toBe(90));
  });

  test("P18-C4 · on a phone the drawer yields to the cancellation note, which is reachable with focus kept", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/dnd5e/encounters/:id/damage-preview", () => apiError(409, "Not needed here")));
    renderPlayer();
    await user.click((await screen.findAllByRole("button", { name: /Goblin/ }))[0]);
    await user.click(await screen.findByRole("button", { name: "Damage" }));
    await user.keyboard("5");
    server.use(
      http.get("/api/dnd5e/encounters/:id/damage-preview", () => apiError(409, "Not needed here")),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...pc, controllerUserIds: [] }, goblin, hidden] })),
    );
    act(() => socket().serverEmit("encounter:templateUpdated", { templateId: pc.templateId }));
    expect(await screen.findByText(/Your unsent action was canceled/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByText(/Your unsent action was canceled/).closest("[inert]")).toBeNull();
  });

  test("P18-C4 · a lone Cast chooser retired by burial says its unsent cast was canceled", async () => {
    const user = userEvent.setup();
    several();
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("button", { name: /^Cast / }, { timeout: 3000 }));
    await screen.findByRole("dialog", { name: /^Cast / });
    bury(42, 3, 6);
    expect(await screen.findByText(/Your unsent cast was canceled/)).toBeVisible();
    expect(posted).toEqual([]);
  });

  test("P18-C5 · a refused character is not remembered or offered again from a stale list, and a fresh read after a regrant offers it", async () => {
    const user = userEvent.setup();
    several();
    const { queryClient } = renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await switchSheet(user, "Neris");
    await screen.findByRole("tab", { name: "Play" });
    // The watch is refused and the list refresh fails: the stale list still names Neris.
    server.use(http.get("/api/dnd5e/entities/mine", () => apiError(500, "List unavailable")));
    socket().autoAck("pc-sheet:watch", () => ({ success: false, unavailable: true, error: "Unavailable" }));
    act(() => { socket().serverDisconnect(); socket().serverConnect(); });
    await waitFor(() => expect(currentUrl()).toBe(route));
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Play" })).toBeNull());
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(currentUrl()).toBe(route);
    expect(screen.queryByRole("button", { name: /^My Sheet.*Neris/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^My Sheet\s*·\s*Talia$/ })).toBeVisible();
    // A fresh read after a regrant offers Neris again.
    socket().autoAck("pc-sheet:watch", () => ({ success: true }));
    act(() => queryClient.setQueryData(MY_CHARACTER_KEYS.list(player.id, campaign.id), [pc, talia]));
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    await user.click(await screen.findByRole("button", { name: /^Switch sheet/ }));
    expect(within(screen.getByRole("dialog", { name: "Switch sheet" })).getByRole("button", { name: /Neris Voss/ })).toBeVisible();
  });

  test("P18-C6 · the player's quick reader is announced under the public label, heading and article alike", async () => {
    const user = userEvent.setup();
    several();
    const board = fight();
    board.currentTurn = 3;
    board.entityStates.push(entity({ instanceId: 6, templateId: talia.templateId, maxHp: 30, currentHp: 20, initiative: 14,
      displayName: "Wisp", displayNameSource: "explicit" }));
    board.initiativeOrder.push(6);
    board.nextInstanceId = 7;
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
    renderPlayer();
    await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
    expect(await screen.findByRole("heading", { name: /^Wisp/ })).toBeVisible();
    expect(screen.getByRole("article", { name: "Wisp character sheet" })).toBeVisible();
    expect(screen.queryByRole("article", { name: /Talia/ })).toBeNull();
  });

  test.each([390, 1366])("a watcher at %ipx has no actions, selection, reaction marks, End Turn, Saves, Find me or Alerts, and keeps an inspection", async width => {
    installMatchMedia(width, width < 500 ? { pointer: "coarse" } : undefined);
    const user = userEvent.setup();
    server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [{ ...pc, controllerUserIds: [] }, goblin, hidden] })));
    renderPlayer();
    await screen.findByText("Watching");
    await user.click(screen.getAllByRole("button", { name: /Goblin/ })[0]);
    expect(screen.queryAllByRole("button", { name: /^Reaction/ })).toEqual([]);
    expect(screen.queryAllByRole("checkbox", { name: /^Select / })).toEqual([]);
    expect(screen.queryByRole("button", { name: /^End .*turn/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Find me/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Alerts" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Damage|Heal|Effect)$/ })).toBeNull();
    expect(screen.queryByText(/saving throw|Saves/i)).toBeNull();
    // The inspection stays open: a pressed row on the desktop pane, the inspector dialog on a phone.
    const open = width > 500 ? screen.getAllByRole("button", { name: /Goblin/, pressed: true }) : [screen.getByRole("dialog", { name: /Goblin/ })];
    expect(open.length).toBeGreaterThan(0);
  });
});

describe("a press belongs to the board state it was made on", () => {
  const DROPPED = /This action was canceled before it was sent/;
  const LINE = "Reconnecting… Changes paused.";
  const wand = { rowId: "wand", itemId: 791, name: "Wand of Sparks", quantity: 1, chargeCapacity: 7, copy: { charges: { current: 6, max: 7 } } };
  const spend = () => screen.getByRole("button", { name: /^Spend one Pact Magic/ });
  const inspiration = () => screen.getByRole("button", { name: /Inspiration/ });
  const kinds = () => posted.map(body => (body as { kind?: string; command?: { kind: string } }).command?.kind ?? (body as { kind: string }).kind);

  async function openSheet(user: ReturnType<typeof userEvent.setup>, name: "Spells" | "Gear") {
    renderPlayer();
    await user.click(await sheetButton());
    await user.click(await screen.findByRole("tab", { name }));
  }

  /** Puts the board out of date and holds the run read, so it stays that way until the returned call. */
  async function pauseBoard(how: "drop" | "check") {
    const read = Promise.withResolvers<void>();
    server.use(http.get(`/api/dnd5e/encounters/${encounter.id}/history`, async () => {
      await read.promise;
      return json({ encounterId: encounter.id, version: 43, phase: "running", runId: null, entries: [], nextCursor: null });
    }));
    socket().autoAck("encounter:join", () => ({ success: true, encounterState: { ...fight(), version: 43 } }));
    if (how === "drop") {
      act(() => socket().serverDisconnect());
      await screen.findByText(LINE);
      act(() => socket().serverConnect());
    } else {
      // A missed operation: the board is read again over the same connection.
      act(() => socket().serverEmit("encounter:operation", {
        encounterId: encounter.id, version: 43, appliedEvents: [{ type: "damage", values: { targetId: 4, amount: 1 } }],
      }));
    }
    await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(2));
    await screen.findByText(LINE);
    return async () => {
      act(() => read.resolve());
      await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
    };
  }

  /** Holds the answer to the first sheet write, so the next press queues behind it. */
  function holdFirstWrite() {
    const answer = Promise.withResolvers<void>();
    server.use(http.post("/api/dnd5e/entities/:id/pc-sheet/commands", async ({ request }) => {
      posted.push(await request.json());
      if (posted.length === 1) await answer.promise;
      return json(boundNeris);
    }));
    return () => answer.resolve();
  }

  test.each([
    ["a slot step queued behind Inspiration", "check", inspiration, spend],
    ["Inspiration queued behind a slot step", "drop", spend, inspiration],
  ] as const)("%s is never sent after a whole pause", async (_name, how, first, queued) => {
    const user = userEvent.setup();
    await openSheet(user, "Spells");
    const answerFirst = holdFirstWrite();
    await waitFor(() => expect(queued()).toBeEnabled());
    await user.click(first());
    await waitFor(() => expect(posted).toHaveLength(1));
    await user.click(queued());

    const recover = await pauseBoard(how);
    await recover();
    await act(async () => { answerFirst(); await new Promise(done => setTimeout(done, 80)); });
    expect(posted).toHaveLength(1);
    // It says it was canceled, asks for no refresh, and the next press goes out.
    expect((await screen.findAllByText(DROPPED)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Refresh sheet" })).toBeNull();
    await waitFor(() => expect(queued()).toBeEnabled());
    await user.click(queued());
    await waitFor(() => expect(posted).toHaveLength(2));
  });

  test.each(["drop", "check"] as const)("an open Set charges form sends nothing during a %s, or by itself after it", async how => {
    const user = userEvent.setup();
    server.use(http.get(sheetUrl, () => json(reprojectSheet(boundNeris, { inventory: [wand] }))));
    await openSheet(user, "Gear");
    await user.click(await screen.findByRole("button", { name: "More actions for Wand of Sparks" }));
    await user.click(screen.getByRole("menuitem", { name: "Set charges" }));
    const form = () => screen.getByRole("form", { name: "Set charges for Wand of Sparks" });
    const input = () => within(form()).getByRole("spinbutton", { name: "Current charges" });
    const apply = () => within(form()).getByRole("button", { name: "Apply" });
    await user.clear(input());
    await user.type(input(), "5");
    expect(apply()).toBeEnabled();

    const recover = await pauseBoard(how);
    expect(apply()).toBeDisabled();
    await user.click(apply());
    await user.type(input(), "{Enter}");
    fireEvent.submit(form());
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    expect(posted).toEqual([]);

    await recover();
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    expect(posted).toEqual([]);
    expect(input()).toHaveValue(5);
    await waitFor(() => expect(apply()).toBeEnabled());
    await user.click(apply());
    await waitFor(() => expect(kinds()).toEqual(["setCharges"]));
  });
});

test.each([390, 1440].flatMap(width => ["2 pending saves", "End"].flatMap(opener => [false, true].map(back => ({ width, opener, back })))))(
  "saves opened by $opener close with a change of page made without a connection, and keep the answer (returned $back, $width)", async ({ width, opener, back }) => {
    installMatchMedia(width);
    const user = userEvent.setup();
    withSaves();
    renderPlayer();
    const launch = async () => user.click(await screen.findByRole("button", { name: opener === "End" ? /^End .*turn/i : opener }));
    await waitFor(() => expect(screen.getByRole("button", { name: opener === "End" ? /^End .*turn/i : opener })).toBeEnabled(), { timeout: 4000 });
    await launch();
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: /^Pass/ })[0]);
    act(() => socket().serverDisconnect());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await go("/compendium");
    if (back) await go(route);
    act(() => socket().serverConnect());
    await act(async () => { await new Promise(done => setTimeout(done, 100)); });
    expect(currentUrl()).toBe(back ? route : "/compendium");
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    if (!back) await go(route);
    await waitFor(() => expect(screen.getByRole("button", { name: opener === "End" ? /^End .*turn/i : opener })).toBeEnabled(), { timeout: 4000 });
    await launch();
    expect(within(screen.getByRole("dialog")).getAllByRole("button", { pressed: true })).toHaveLength(1);
  });

test.each([390, 1366])("the Encounter tab returns to the same board, with the marked save, the typed roll and no open dialog or sheet (%i)", async width => {
  installMatchMedia(width);
  const user = userEvent.setup();
  withSaves();
  renderPlayer();
  await user.click(await sheetButton());
  await waitFor(() => expect(currentUrl()).toBe(`${route}?sheet=3`));
  const saves = () => screen.findByRole("button", { name: "2 pending saves" });
  await user.click(await saves());
  const rows = () => within(screen.getByRole("dialog")).getAllByRole("group");
  await user.click(within(rows()[0]).getByRole("button", { name: /^Fail/ }));
  await user.click(within(rows()[1]).getByRole("button", { name: /^Roll entry/ }));
  await user.type(within(rows()[1]).getByRole("textbox"), "19");
  const joins = socket().emitsOf("encounter:join").length;
  await go("/compendium");
  // The tab's own address. It names no campaign and no sheet.
  await go("/encounter-manager");
  await waitFor(() => expect(currentUrl()).toBe(route));
  expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
  await user.click(await saves());
  expect(within(screen.getByRole("dialog")).getAllByRole("button", { pressed: true }).map(one => one.textContent)).toEqual(["Fail", "Pass"]);
  if (!within(rows()[1]).queryByRole("textbox")) await user.click(within(rows()[1]).getByRole("button", { name: /^Roll entry/ }));
  expect(within(rows()[1]).getByRole("textbox")).toHaveValue("19");
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins);
  expect(socket().emitsOf("encounter:leave")).toHaveLength(0);
});

test("ST-W2: the slotted End <name>'s turn button wraps within the 320 px sheet header with a 20-letter name", async () => {
  installMatchMedia(320, { pointer: "coarse" });
  const user = userEvent.setup();
  const longName = "Bartholomew Fairwind"; // 20 characters
  const second = { ...pc, templateId: 109, name: longName };
  const board = fight();
  board.currentTurn = 3;
  board.entityStates.push(entity({ instanceId: 6, templateId: second.templateId, maxHp: 30, currentHp: 20, initiative: 14 }));
  board.initiativeOrder.push(6);
  board.nextInstanceId = 7;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board }));
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin, hidden, second] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc, second] })),
    http.get(`/api/dnd5e/entities/${second.templateId}/pc-sheet`, () => json({ ...boundNeris, entity: second })),
  );
  renderPlayer();
  await user.click(await sheetButton());
  const button = await screen.findByRole("button", { name: `End ${longName}'s turn` });
  expect(button).toHaveAttribute("data-slotted", "true");

  // Confirm the CSS contract that keeps the slotted button inside a 320 px viewport with its 44 px touch height.
  const srcRoot = existsSync(resolve(process.cwd(), "client/src")) ? resolve(process.cwd(), "client/src") : resolve(process.cwd(), "src");
  const frameCss = readFileSync(resolve(srcRoot, "pages/Compendium/components/pcSheet/PcSheetFrame.module.css"), "utf8");
  const mobileCss = readFileSync(resolve(srcRoot, "pages/EncounterManager/components/dnd5e/LiveEncounter/MobilePlayerEncounterView.module.css"), "utf8");
  const dockCss = readFileSync(resolve(srcRoot, "pages/EncounterManager/components/dnd5e/LiveEncounter/TurnDock.module.css"), "utf8");
  const block = (css: string, selector: string) => css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)) + 1);
  expect(block(frameCss, ".playerHeader {")).toMatch(/flex-wrap:\s*wrap/);
  expect(block(mobileCss, ".endSlot {")).toMatch(/min-width:\s*0/);
  expect(block(mobileCss, ".endSlot {")).not.toMatch(/max-width:\s*46%/);
  expect(block(dockCss, ".nextTurnButton[data-slotted] {")).toMatch(/max-width:\s*100%/);
  expect(block(dockCss, ".nextTurnButton[data-slotted] {")).toMatch(/min-height:\s*var\(--control-h-lg\)/);
});
