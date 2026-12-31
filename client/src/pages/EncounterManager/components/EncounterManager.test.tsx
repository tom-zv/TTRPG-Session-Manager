import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import "src/test/preloadPrepSections.js";
import { AppRoutes } from "src/app/router.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { prepReads } from "src/test/msw/prepReads.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => null }));

const gm = testUser({ id: 1, isGm: true });
const ASHES = 11;
const BRINE = 12;
const LIST = `/encounter-manager/${ASHES}`;
const goblin = {
  templateId: 103, name: "Goblin", role: "creature", controllerUserIds: [], createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew",
  imported: false, locallyEdited: false, ac: 14, hp: 7, speeds: { walk: 30 }, size: "small", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const row = (id: number, name: string, overrides: Partial<DnD5eEncounterSummary> = {}): DnD5eEncounterSummary => ({
  id, name, campaignId: ASHES, system: "dnd5e", description: "", location: "", difficulty: "", status: "active",
  createdAt: `2026-12-${id}T12:00:00.000Z`, entityCount: 1, phase: "running", ...overrides,
});
const bridge = row(19, "Bridge Patrol", { phase: "setup", status: "planned" });
const ford = row(12, "Blackwater Ford");
const mine = row(11, "Copper Mine");
const wreck = row(21, "Wreck of the Gull", { campaignId: BRINE });

let rows: DnD5eEncounterSummary[];
let selected: DnD5eEncounterSummary | null;
let answerCurrent: () => Response | Promise<Response>;
let writes: string[];

beforeEach(() => {
  server.use(...prepReads);
  installLayoutApis();
  localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ASHES));
  rows = [ford, mine, bridge];
  selected = ford;
  answerCurrent = () => json({ encounter: selected });
  writes = [];
  server.events.on("request:start", ({ request }) => {
    if (request.method !== "GET" && !request.url.endsWith("/batch")) writes.push(`${request.method} ${request.url}`);
  });
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [testCampaign({ id: ASHES, name: "Ashes" }), testCampaign({ id: BRINE, name: "Brine" })] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [] })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
    http.get("/api/campaigns/:id/members", () => json({ members: [] })),
    http.get("/api/campaigns/:id/stats", () => json({ partyStats: [], encounterTimeline: [] })),
    http.get("/api/campaigns/:id/current-encounter", ({ params }) =>
      Number(params.id) === ASHES ? answerCurrent() : json({ encounter: null })),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) =>
      json({ encounters: new URL(request.url).searchParams.get("campaignId") === String(ASHES) ? rows : [wreck] })),
    http.get("/api/dnd5e/encounters/:id/details", ({ params }) =>
      json({ encounterDetails: rows.find(({ id }) => id === Number(params.id)) })),
    http.get("/api/dnd5e/encounters/:id/history", ({ params }) => json({
      encounterId: Number(params.id), runId: "fight", version: 1, phase: "running", nextCursor: null, entries: [],
    })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [goblin] })),
    http.get("/api/notes/tree", () => json({ tree: [] })),
    http.get("/api/users", () => json({ users: [] })),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("campaign:watch", () => ({ success: true }));
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:join", (request) => {
    const { encounterId } = request as { encounterId: number };
    const phase = rows.find(({ id }) => id === encounterId)?.phase ?? "setup";
    // Its creature has no initiative yet.
    return { success: true, encounterState: state(0, { id: encounterId, phase, entityStates: [entity({ instanceId: 0, templateId: goblin.templateId })] }) };
  });
});
afterEach(() => {
  server.events.removeAllListeners();
  resetFakeSockets();
});

const page = () => within(document.getElementById("encounter-manager-page")!);
const pinned = async (name: string) => within(await page().findByRole("region", { name: "Players see" })).findByRole("heading", { name });
const search = () => page().getByRole("searchbox", { name: "Search encounters" });
const follow = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  act(() => screen.getByRole("link", { name }).focus());
  await user.keyboard("{Enter}");
};
/** Another GM changes what players see, and both new answers land before the page draws a pending one. */
const switchTo = (next: DnD5eEncounterSummary) => act(async () => {
  selected = next;
  rows = rows.map(old => (old.id === next.id ? next : old));
  fakeSocket("/encounter").serverEmit("campaign:currentEncounterChanged", { campaignId: ASHES });
  await new Promise(resolve => setTimeout(resolve, 50));
});
const open = (route = LIST) => renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route, user: gm, sessionToken: "gm-token" });

test("the GM shortcut follows confirmed changes without moving either board until opened", async () => {
  const user = userEvent.setup();
  open(`${LIST}/${bridge.id}`);
  await screen.findByRole("link", { name: "Players see · Blackwater Ford" });
  await switchTo(mine);
  const shortcut = await page().findByRole("link", { name: "Players see · Copper Mine" });
  expect(currentUrl()).toBe(`${LIST}/${bridge.id}`);
  await user.click(shortcut);
  await page().findByRole("heading", { name: mine.name });
  expect(currentUrl()).toBe(`${LIST}/${mine.id}`);
  expect(page().queryByRole("link", { name: /Players see/ })).toBeNull();
  expect(writes).toEqual([]);
  expect(fakeSocket("/encounter").emitsOf("encounter:request")).toHaveLength(0);
});

test("a GM opens another running fight, visits Notes and returns to the same search and row, with players left where they were", async () => {
  const user = userEvent.setup();
  open();
  await waitFor(() => expect(document.getElementById("encounter-manager-page")).not.toBeNull());
  expect(await pinned("Blackwater Ford")).toBeInTheDocument();
  await user.type(search(), "copper");
  await user.click(page().getByRole("button", { name: "Open Copper Mine" }));
  const heading = await page().findByRole("heading", { name: "Copper Mine" });
  await waitFor(() => expect(heading).toHaveFocus());

  // By keyboard: without layout, the board's resize handle takes focus from any press.
  await follow(user, "Notes");
  await follow(user, "Encounter Manager");
  await waitFor(() => expect(currentUrl()).toBe(`${LIST}/${mine.id}`));
  await waitFor(() => expect(heading).toHaveFocus());

  await user.click(page().getByRole("button", { name: "← Encounters" }));
  expect(currentUrl()).toBe(LIST);
  expect(search()).toHaveValue("copper");
  expect(await pinned("Blackwater Ford")).toBeInTheDocument();
  expect(page().getByRole("button", { name: "Open Copper Mine" })).toHaveFocus();
  expect(page().queryByRole("button", { name: "Prepare Bridge Patrol" })).toBeNull();

  // Nothing here started, selected or asked anything.
  const socket = fakeSocket("/encounter");
  expect(writes).toEqual([]);
  expect(socket.emitsOf("encounter:request")).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(socket.emitsOf("campaign:watch")).toEqual([[{ campaignId: ASHES }]]);
});

test("the list keeps its place behind Notes, and another campaign starts with a clean one", async () => {
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole("button", { name: "Prepare Bridge Patrol" }));
  await user.click(await page().findByRole("button", { name: "← Encounters" }));
  await user.type(search(), "bridge");
  await go("/notes");
  await user.click(screen.getByRole("link", { name: "Encounter Manager" }));
  await waitFor(() => expect(search()).toHaveFocus());
  expect(search()).toHaveValue("bridge");

  await go(`/encounter-manager/${BRINE}`);
  expect(await page().findByRole("button", { name: "Open Wreck of the Gull" })).toBeInTheDocument();
  expect(search()).toHaveValue("");
  expect(await page().findByText("Players are waiting")).toBeInTheDocument();
});

test("focus returns to the fight players see even while its selection is still being checked", async () => {
  const user = userEvent.setup();
  open();
  await user.click(await screen.findByRole("button", { name: "Open Blackwater Ford as GM" }));
  await page().findByRole("heading", { name: "Blackwater Ford" });
  const held = Promise.withResolvers<void>();
  answerCurrent = async () => { await held.promise; return json({ encounter: selected }); };
  await user.click(page().getByRole("button", { name: "← Encounters" }));
  // The earlier answer is not offered as what players see now.
  expect(await page().findByText(/Checking which encounter players see/)).toBeInTheDocument();
  await waitFor(() => expect(page().getByRole("button", { name: "Open Blackwater Ford" })).toHaveFocus());
  await act(async () => held.resolve());
  await waitFor(() => expect(page().getByRole("button", { name: "Open Blackwater Ford as GM" })).toHaveFocus());
});

test("a failed selection is retried in place, and an ended selection stays pinned", async () => {
  const user = userEvent.setup();
  answerCurrent = () => apiError(500, "Database is down");
  open();
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(page().queryByText("Players are waiting")).toBeNull();
  expect(page().getByRole("button", { name: "Open Blackwater Ford" })).toBeInTheDocument();
  rows = [{ ...ford, phase: "ended" }, mine];
  answerCurrent = () => json({ encounter: ford });
  await user.click(retry);
  expect(await pinned("Blackwater Ford")).toBeInTheDocument();
  expect(within(page().getByRole("region", { name: "Players see" })).getByText("Ended")).toBeInTheDocument();
  expect(page().queryByRole("button", { name: "Open Blackwater Ford" })).toBeNull();
});

describe("a switch of what players see while the GM is on the pinned fight", () => {
  const patrol = { ...bridge, phase: "running" as const };
  const chooseDelete = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "More actions for Blackwater Ford" }));
    return screen.findByRole("menuitem", { name: "Delete encounter…" });
  };
  const fordRow = () => page().getByRole("button", { name: "Open Blackwater Ford" });

  test("closes the open menu, and Enter reaches the original fight without deleting anything", async () => {
    const user = userEvent.setup();
    open();
    expect(await chooseDelete(user)).toHaveFocus();
    await switchTo(patrol);
    expect(await pinned("Bridge Patrol")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(fordRow()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(currentUrl()).toBe(`${LIST}/${ford.id}`);
    expect(writes).toEqual([]);
  });

  test("keeps a focused Open on the original fight", async () => {
    const user = userEvent.setup();
    open();
    const button = await screen.findByRole("button", { name: "Open Blackwater Ford as GM" });
    act(() => button.focus());
    await switchTo(patrol);
    expect(await pinned("Bridge Patrol")).toBeInTheDocument();
    expect(fordRow()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(currentUrl()).toBe(`${LIST}/${ford.id}`);
  });

  test("leaves an open question about the original fight, which gets focus back on Cancel and the deletion on confirm", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/dnd5e/encounters/:id/lifecycle", () => json({
        encounterId: ford.id, campaignId: ASHES, name: ford.name, phase: "running", action: "deleteEncounter",
        selected, sheets: [], review: String(selected?.id),
      })),
      http.delete("/api/dnd5e/encounters/:id", async ({ request }) =>
        (await request.json() as { review: string }).review === String(selected?.id)
          ? json({ success: true }) : apiError(409, "Selection changed")),
    );
    open();
    await user.click(await chooseDelete(user));
    await screen.findByRole("dialog", { name: "Delete Blackwater Ford?" });
    await switchTo(patrol);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);
    await waitFor(() => expect(fordRow()).toHaveFocus());

    await switchTo(ford);
    await user.click(await chooseDelete(user));
    await screen.findByText(/Players will wait/);
    await switchTo(patrol);
    const question = within(screen.getByRole("dialog"));
    await user.click(question.getByRole("button", { name: "Delete encounter" }));
    expect(await question.findByText(/details changed during review/)).toBeVisible();
    expect(question.getByText(`Players stay on ${patrol.name}.`)).toBeVisible();
    expect(writes).toHaveLength(1);
    await user.click(question.getByRole("button", { name: "Delete encounter" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual(Array(2).fill(expect.stringMatching(`^DELETE .*/${ford.id}$`)));
  });
});

describe("returning from Notes by keyboard after the focused encounter is gone", () => {
  /** Copper Mine had focus and was deleted while the GM is in Notes. */
  async function loseMineBehindNotes(user: ReturnType<typeof userEvent.setup>) {
    open();
    const mineRow = await screen.findByRole("button", { name: "Open Copper Mine" });
    act(() => mineRow.focus());
    await follow(user, "Notes");
    rows = [ford, bridge];
    await switchTo(ford);
    expect(mineRow).not.toBeInTheDocument();
  }
  const link = () => screen.getByRole("link", { name: "Encounter Manager" });
  const heading = () => page().getByRole("heading", { level: 1 });
  const holdRows = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    server.use(http.get("/api/dnd5e/encounters/summaries", async () => { await promise; return json({ encounters: rows }); }));
    return resolve;
  };
  /** The reads of the return wait for `release`. */
  async function returnWithoutMine(user: ReturnType<typeof userEvent.setup>) {
    await loseMineBehindNotes(user);
    const resolve = holdRows();
    await follow(user, "Encounter Manager");
    expect(await page().findByText(/Checking which encounter/)).toBeInTheDocument();
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
    const answers = () => act(async () => {
      resolve();
      await new Promise(done => setTimeout(done, 20));
    });
    return Object.assign(async () => {
      await answers();
      expect(await pinned("Blackwater Ford")).toBeInTheDocument();
    }, { answers });
  }

  test("the heading gets focus once the answers are in", async () => {
    const release = await returnWithoutMine(userEvent.setup());
    expect(link()).toHaveFocus();
    await release();
    expect(heading()).toHaveFocus();
  });

  test("the heading gets focus also when the answers are in before the first frame", async () => {
    const user = userEvent.setup();
    await loseMineBehindNotes(user);
    const frames: FrameRequestCallback[] = [];
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
    try {
      const release = holdRows();
      await follow(user, "Encounter Manager");
      expect(await page().findByText(/Checking which encounter/)).toBeInTheDocument();
      await act(async () => release());
      expect(await pinned("Blackwater Ford")).toBeInTheDocument();
      await act(() => new Promise(resolve => setTimeout(resolve, 20)));
      expect(link()).toHaveFocus();
      act(() => frames.forEach(callback => callback(0)));
      expect(heading()).toHaveFocus();
    } finally {
      frame.mockRestore();
    }
  });

  /** Leaves by shortcut with Copper Mine focused, which is deleted meanwhile, and returns by shortcut. */
  async function returnByShortcut(user: ReturnType<typeof userEvent.setup>) {
    open();
    const mineRow = await screen.findByRole("button", { name: "Open Copper Mine" });
    act(() => mineRow.focus());
    await user.keyboard("gn");
    expect(currentUrl()).toBe("/notes");
    // A browser takes focus from a page that turns inert. jsdom does not.
    act(() => mineRow.blur());
    rows = [ford, bridge];
    await switchTo(ford);
    const release = holdRows();
    await user.keyboard("ge");
    expect(await page().findByText(/Checking which encounter/)).toBeInTheDocument();
    expect(document.body).toHaveFocus();
    return () => act(async () => {
      release();
      await new Promise(done => setTimeout(done, 20));
    });
  }

  test("a return by shortcut, with nothing focused, reaches the heading when the answers beat the first frame", async () => {
    const frames: FrameRequestCallback[] = [];
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
    try {
      const release = await returnByShortcut(userEvent.setup());
      await release();
      expect(await pinned("Blackwater Ford")).toBeInTheDocument();
      act(() => frames.forEach(callback => callback(0)));
      expect(heading()).toHaveFocus();
    } finally {
      frame.mockRestore();
    }
  });

  test("a return by shortcut reaches the heading after a slow answer, but not from the search the GM moved to", async () => {
    const user = userEvent.setup();
    const release = await returnByShortcut(user);
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
    expect(document.body).toHaveFocus();
    await release();
    expect(heading()).toHaveFocus();

    act(() => page().getByRole("button", { name: "Prepare Bridge Patrol" }).focus());
    await user.keyboard("gn");
    act(() => (document.activeElement as HTMLElement).blur());
    rows = [ford];
    await switchTo(ford);
    const releaseAgain = holdRows();
    await user.keyboard("ge");
    await page().findByText(/Checking which encounter/);
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
    await user.keyboard("/");
    expect(search()).toHaveFocus();
    await act(async () => releaseAgain());
    expect(await pinned("Blackwater Ford")).toBeInTheDocument();
    expect(search()).toHaveFocus();
  });

  test("a second return waits for its own answers, whatever becomes of the first one's", async () => {
    const user = userEvent.setup();
    const releaseFirst = await returnWithoutMine(user);
    await follow(user, "Notes");
    const release = holdRows();
    await follow(user, "Encounter Manager");
    await releaseFirst.answers();
    expect(page().getByText(/Checking which encounter/)).toBeInTheDocument();
    expect(link()).toHaveFocus();
    await act(async () => release());
    expect(await pinned("Blackwater Ford")).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveFocus());
  });

  test("a late answer does not take focus from where the GM moved it, also when that is the link again", async () => {
    const user = userEvent.setup();
    const release = await returnWithoutMine(user);
    await user.tab();
    await user.tab({ shift: true });
    expect(link()).toHaveFocus();
    await release();
    expect(link()).toHaveFocus();
  });
});

test("a duplicate waits through a failed join and a reload, and is over once joined, with nothing sent to the board", async () => {
  const user = userEvent.setup();
  const key = `duplicateEncounter.${gm.id}.${ASHES}`;
  sessionStorage.setItem(key, JSON.stringify({ sourceId: 12, sourceName: "Blackwater Ford", name: "Bridge Patrol", encounterId: bridge.id }));
  const socket = fakeSocket("/encounter");
  let refused = true;
  socket.autoAck("encounter:join", () => refused ? { success: false, error: "Unavailable" }
    : { success: true, encounterState: state(1, { id: bridge.id, phase: "setup", entityStates: [entity({ instanceId: 0, templateId: goblin.templateId })] }) });
  const enter = async () => {
    await user.click(await screen.findByRole("button", { name: "Review duplicate" }));
    await user.click(await screen.findByRole("button", { name: `Open encounter #${bridge.id}` }));
    await waitFor(() => expect(currentUrl()).toBe(`${LIST}/${bridge.id}`));
  };
  const before = open();
  await enter();
  await screen.findByRole("button", { name: `Retry joining encounter #${bridge.id}` });
  expect(sessionStorage.getItem(key)).not.toBeNull();
  before.unmount();
  refused = false;
  open();
  await enter();
  await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
  expect(socket.emitsOf("encounter:request")).toEqual([]);
  expect(writes).toEqual([]);
});
