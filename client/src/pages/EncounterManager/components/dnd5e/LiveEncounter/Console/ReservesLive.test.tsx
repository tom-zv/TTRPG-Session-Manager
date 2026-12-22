import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PlacementRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { withExtraTurn } from "shared/domain/encounters/dnd5e/testSupport.js";
import { resolvePlacement } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { advance, east1, east2, east3, east4, hawk, hound1, hound2, reserveFacts, reserveFight, settle } from "shared/domain/encounters/dnd5e/combat/testing/reserveBoard.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const templates: DnD5eEntityDetails[] = [...reserveFacts].map(([templateId, { name, role, dexterity }]) => ({
  templateId, name, role, controllerUserIds: [], controllerRevision: 1, createdAt: "2026-01-01", source: "MM", imported: false,
  locallyEdited: false, ac: 15, hp: 10, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: dexterity!, con: 10, int: 10, wis: 10, cha: 10 },
}));
const socket = () => fakeSocket("/encounter");

/** The whole GM board over the fake socket. What it reads next is set before the connection or the answer is lost. */
async function open(start = reserveFight({ riders: true }), entry = /^East gate scouts/) {
  const saved = (board: DnD5eEncounterState, version: number) => normalizeDnD5eEncounterState({ ...structuredClone(board), id: 7, version });
  let shown = saved(start, 0);
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: templates })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: [], nextCursor: null })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  renderWithProviders(<KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^Reserves/ }));
  await user.click(screen.getByRole("button", { name: entry }));
  // The run has been read, so a return to the same version is known to be the same fight.
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
  return { user, start, next: (board: DnD5eEncounterState) => { shown = saved(board, 1); } };
}
const pick = (name: RegExp) => within(screen.getByRole("group", { name: "Choose which members arrive" })).getByRole("button", { name });

const command: PlacementRequest = { type: "deploy", memberIds: [east1, east3], timing: "actNext", initiative: 18 };
async function sendTwo(user: ReturnType<typeof userEvent.setup>) {
  await user.click(pick(/#2/));
  await user.click(pick(/#4/));
  await user.click(screen.getByLabelText("Act after Watch riders"));
  await user.click(screen.getByRole("button", { name: "Deploy 2" }));
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
}

test("a lost answer is no success when the board shows the same scouts in play some other way", async () => {
  const { user, start, next } = await open();
  next(settle(start, { type: "deploy", memberIds: [east1, east2, east3, east4], timing: "normal" }));
  await sendTwo(user);
  const alert = await screen.findByText(/the board differs from what you sent/);
  expect(alert).toHaveTextContent("East gate scouts: No answer came, and the board differs from what you sent. On the board now: 2 in play · 1 visible · 1 hidden · Initiative 18 · First turn in round 4.");
  expect(document.body).not.toHaveTextContent(/still in reserve|scouts #1, #3 deployed/);
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
});

test("a lost answer is a success when the board shows exactly what was sent, and the count left behind is the board’s", async () => {
  const { user, start, next } = await open();
  const result = resolvePlacement(start, command, reserveFacts);
  next((result as Extract<typeof result, { board: unknown }>).board);
  await sendTwo(user);
  expect(await screen.findByText(/2 still in reserve/)).toHaveTextContent("1 visible · 1 hidden · Initiative 18 · Acts after Watch riders · 2 still in reserve");
  expect(document.body).not.toHaveTextContent(/No answer/);
});

/** The board after the request was saved with this number on the die. */
function saved(start: RosterState, request: PlacementRequest, die = 14): RosterState {
  const result = resolvePlacement(start, request, reserveFacts, () => die);
  if ("refusal" in result) throw new Error(result.refusal);
  return result.board;
}
const score = (board: RosterState, instanceId: number, initiative: number) => settle(board, { type: "initiative", instanceId, initiative });
const houndRoll: PlacementRequest = { type: "deploy", memberIds: [hound1, hound2], timing: "normal", initiative: "roll" };
const hawkRoll: PlacementRequest = { type: "deploy", memberIds: [hawk], timing: "normal", initiative: "roll" };

// Hounds have Dexterity 15 and Hawk 14, so both roll with +2.
test.each<[string, string, RegExp, (start: RosterState) => RosterState, RegExp]>([
  ["is confirmed by a total the die can give", "blank hounds", /^Bridge hounds/, start => saved(start, houndRoll, 13), /· Initiative 15 ·/],
  ["is not confirmed by a deployment without a score", "blank hounds", /^Bridge hounds/, start => saved(start, { ...houndRoll, initiative: null }), /differs from what you sent/],
  ["is confirmed by a new total of its own", "Hawk", /^Scout/, start => saved(start, hawkRoll, 20), /· Initiative 22 ·/],
  ["is not confirmed by a total no die gives", "Hawk", /^Scout/, start => saved(start, { ...hawkRoll, initiative: 30 }), /differs from what you sent/],
])("a lost roll %s: %s", async (_, _who, name, after, text) => {
  const { user, start, next } = await open(reserveFight(), name);
  await user.selectOptions(screen.getByLabelText("Initiative"), "roll");
  next(after(start));
  await user.click(screen.getByRole("button", { name: /^Roll & deploy/ }));
  expect(await screen.findByText(text)).toBeVisible();
  // A refusal to confirm lists the total as well, so only one of the two is said.
  expect(document.body.textContent.includes("deployed")).toBe(!text.source.includes("differs"));
  // Nobody here saw the die.
  expect(document.body).not.toHaveTextContent(/Rolled \d/);
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
});

test("a lost roll of the missing score is not confirmed when the entered one changed as well", async () => {
  const start = withExtraTurn(reserveFight(), hawk, 3);
  start.roster.extraTurns![0].initiativeEntered = false;
  const { user, next } = await open(start, /^Scout/);
  await user.selectOptions(screen.getByLabelText("Initiative"), "roll");
  next(score(saved(start, hawkRoll), hawk, 9));
  await user.click(screen.getByRole("button", { name: /^Roll & deploy/ }));
  expect(await screen.findByText(/differs from what you sent/)).toBeVisible();
});

test("a lost insert is not confirmed by the same members queued behind another turn", async () => {
  const start = reserveFight();
  const { user, next } = await open(start);
  await user.click(pick(/#2/));
  await user.click(pick(/#4/));
  await user.click(screen.getByLabelText("Act next"));
  next(saved(advance(start), command));
  await user.click(screen.getByRole("button", { name: "Deploy 2" }));
  expect(await screen.findByText(/differs from what you sent/)).toBeVisible();
});

test("a lost answer that saved nothing starts over with the chosen members and says so", async () => {
  const { user } = await open();
  await sendTwo(user);
  expect(await screen.findByText(/On the board now: 2 in reserve\. Check it and choose again\./)).toBeVisible();
  expect(pick(/#1/)).toHaveAttribute("aria-pressed", "true");
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByLabelText("Act after Watch riders")).not.toBeChecked();
});

test.each([[false, "true"], [true, "false"]] as const)("a dropped connection keeps the draft on screen, read-only, and a board changed meanwhile (%s) starts it over", async (changed, priority) => {
  const { user, start, next } = await open();
  await user.click(pick(/#2/));
  await user.click(screen.getByLabelText("Act after Watch riders"));
  act(() => socket().serverDisconnect());
  expect(pick(/#2/)).toBeDisabled();
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "Deploy 3" })).toBeDisabled();
  expect(screen.getByText(/The board cannot be changed right now/)).toBeVisible();
  if (changed) next(advance(start));
  act(() => socket().serverConnect());
  await waitFor(() => expect(pick(/#2/)).toBeEnabled());
  expect(pick(/#2/)).toHaveAttribute("aria-pressed", "false");
  expect(!!screen.queryByText(/may have changed while it was disconnected/)).toBe(changed);
  expect(String(screen.queryByLabelText<HTMLInputElement>(/^Act (next|after)/)?.checked)).toBe(priority);
});
