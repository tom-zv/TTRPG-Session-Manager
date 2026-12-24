import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { reportSessionRefused } from "src/api/sessionRefused.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { reactiveNeris, summaryOf } from "../Shared/Reactions/reactionBoard.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign();
const player = testUser({ id: 2, isGm: false });
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "", difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const base = reactiveNeris();
const sheet = { ...base, context: { ...base.context, campaignId: campaign.id,
  authority: { ...base.context.authority, encounterId: encounter.id, instanceId: 3 } } } as typeof base;
const pc = { ...sheet.entity, controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, role: "creature", name: "Goblin", controllerUserIds: [] };
const socket = () => fakeSocket("/encounter");
let mine: () => Response | Promise<Response>;
let preferences: () => Response;
let places: string[];

/** Keeps every place the router showed: a sheet that opens and closes again leaves the final URL as it was. */
const Places = () => {
  const { pathname, search } = useLocation();
  useEffect(() => {
    places.push(pathname + search);
  }, [pathname, search]);
  return null;
};

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1366, { pointer: "fine" });
  mine = () => json({ entities: [pc] });
  preferences = () => json({ preferences: {} });
  places = [];
  server.use(
    http.get("/api/users/me/preferences", () => preferences()),
    http.get("/api/dnd5e/encounters/7", () => json({ encounter })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version: 41, phase: "running", runId: null, entries: [], nextCursor: null })),
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ ...summaryOf(sheet) })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin] })),
    http.get("/api/dnd5e/entities/mine", () => mine()),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: state(2, {
    id: 7, version: 41, currentTurn: 1, initiativeOrder: [3, 4], nextInstanceId: 5,
    entityStates: [entity({ instanceId: 3, templateId: pc.templateId, maxHp: 40, currentHp: 33 }), entity({ instanceId: 4, templateId: goblin.templateId })],
  }) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

const mark = () => within(document.querySelector<HTMLElement>('[data-roster-member="3"]')!).getByRole("button", { name: /^Reaction/ });
const group = () => screen.findByRole("group", { name: "Reaction actions" });

const preview = () => screen.queryByRole("dialog", { name: /^Reactions of/ });
const named = () => waitFor(() => expect(mark()).toHaveAttribute("aria-haspopup", "dialog"), { timeout: 4000 });
const wait = (ms: number) => act(() => new Promise<void>(resolve => { setTimeout(resolve, ms); }));

async function look(user: ReturnType<typeof userEvent.setup>) {
  await named();
  act(() => mark().focus());
  await user.keyboard("{ArrowDown}");
  return within(preview()!);
}
/** Opens the preview of the character's mark and presses the way to all its reactions. */
const openAll = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click((await look(user)).getByRole("button", { name: /^All 5 reactions in Play/ }));

const asPlayer = (route = "/encounter-manager/1") => renderWithProviders(
  <KeyboardShortcutsProvider><PlayerEncounter /><Places /><RouterProbe /></KeyboardShortcutsProvider>, { user: player, campaigns: [campaign], route });
const asGm = (route = "/encounter-manager/1/7") => renderWithProviders(
  <KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /><Places /><RouterProbe /></KeyboardShortcutsProvider>,
  { user: testUser(), campaigns: [campaign], route });

test("All reactions in Play brings the GM to the character's full reaction group, sends nothing and leaves no step to go Back over", async () => {
  const user = userEvent.setup();
  asGm();
  await openAll(user);
  const shown = await group();
  await waitFor(() => expect(shown).toHaveFocus());
  expect(within(shown).getByRole("button", { name: "Show fewer reactions" })).toBeInTheDocument();
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
  expect(places).toEqual(["/encounter-manager/1/7"]);
});

test("All reactions in Play opens a player's own sheet at the group, also when it was left on another tab", async () => {
  const user = userEvent.setup();
  asPlayer();
  await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
  await user.click(await screen.findByRole("tab", { name: "Gear" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Gear" })).toBeNull());
  await openAll(user);
  const shown = await group();
  await waitFor(() => expect(shown).toHaveFocus());
  expect(within(shown).getByRole("button", { name: "Show fewer reactions" })).toBeInTheDocument();
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
});

test("the way to all reactions waits for the player's own characters, and takes the focus that waited for it", async () => {
  let arrive!: () => void;
  const list = new Promise<void>(resolve => { arrive = resolve; });
  mine = async () => { await list; return json({ entities: [pc] }); };
  const user = userEvent.setup();
  asPlayer();
  const shown = await look(user);
  expect(shown.getByText("2 more in Play")).toBeInTheDocument();
  expect(shown.queryByRole("button")).toBeNull();
  await user.keyboard("{Enter}");
  expect(places).toEqual(["/encounter-manager/1"]);
  arrive();
  const all = await shown.findByRole("button", { name: /^All 5 reactions in Play/ });
  expect(all).toHaveFocus();
  expect(shown.queryByText("2 more in Play")).toBeNull();
  await user.keyboard("{Enter}");
  const revealed = await group();
  await waitFor(() => expect(revealed).toHaveFocus());
});

describe.each([
  ["player", 1366, asPlayer, "/encounter-manager/1"], ["player in the narrow layout", 390, asPlayer, "/encounter-manager/1"],
  ["GM", 1366, asGm, "/encounter-manager/1/7"],
] as const)("a kept board of a %s", (_who, width, show, board) => {
  beforeEach(() => { installMatchMedia(width, { pointer: "fine" }); });

  test("an open preview closes on the way Back, leaves the hidden mark without focus and stays closed on return", async () => {
    const user = userEvent.setup();
    show("/compendium");
    await go(board);
    await look(user);
    expect(preview()).not.toBeNull();
    await go(-1);
    expect(places.at(-1)).toBe("/compendium");
    expect(preview()).toBeNull();
    expect(mark()).not.toHaveFocus();
    await go(1);
    expect(mark()).toBeInTheDocument();
    await wait(600);
    expect(preview()).toBeNull();
  });

  test("a preview that was about to open does not open over another page or on return", async () => {
    const user = userEvent.setup();
    show("/compendium");
    await go(board);
    await named();
    await user.hover(mark());
    await wait(100);
    await go(-1);
    await wait(600);
    expect(preview()).toBeNull();
    await go(1);
    expect(preview()).toBeNull();
  });
});

test("alerts that were refused before a session check come back by themselves", async () => {
  preferences = () => HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
  const user = userEvent.setup();
  asPlayer();
  await user.click(await screen.findByRole("button", { name: "Alerts" }));
  expect(await screen.findByRole("switch", { name: /^Vibration/ })).not.toBeChecked();
  preferences = () => json({ preferences: { feedback: { vibration: true } } });
  act(() => reportSessionRefused());
  await waitFor(() => expect(screen.getByRole("switch", { name: /^Vibration/ })).toBeChecked());
});
