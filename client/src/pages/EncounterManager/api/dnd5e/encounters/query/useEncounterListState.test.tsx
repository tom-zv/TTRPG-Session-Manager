import { act, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useCurrentEncounterWatch } from "src/hooks/useCurrentEncounterWatch.js";
import { EncounterManager } from "src/pages/EncounterManager/components/EncounterManager.js";
import { useLiveEncounter } from "src/pages/EncounterManager/hooks/useLiveEncounter.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { ENCOUNTER_KEYS } from "./keys.js";
import { useCreateDnD5eEncounter, useDeleteDnD5eEncounter } from "./useDnD5eEncounterMutations.js";
import { useEncounterListState } from "./useEncounterListState.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/EncounterManager/components/dnd5e/LiveEncounter/LiveEncounterView.js", () => ({ LiveEncounter: () => <p>Open board</p> }));

const gm = testUser({ id: 1, isGm: true });
const ASHES = 11;
const BRINE = 12;

const row = (id: number, name: string, overrides: Partial<DnD5eEncounterSummary> = {}): DnD5eEncounterSummary => ({
  id, name, campaignId: ASHES, system: "dnd5e", description: "", location: "", difficulty: "", status: "active",
  createdAt: "2026-12-01T00:00:00.000Z", entityCount: 2, phase: "running", ...overrides,
});
const seen = ({ id, name, campaignId, system, description, location, difficulty, status, createdAt }: DnD5eEncounterSummary): CurrentEncounterDTO =>
  ({ id, name, campaignId, system, description, location, difficulty, status, createdAt });

const ford = row(32, "Blackwater Ford");
const mine = row(34, "Copper Mine");
const wreck = row(41, "Wreck of the Gull", { campaignId: BRINE });

type Answer = Response | Promise<Response>;
let list: (campaignId: number) => Answer;
let current: (campaignId: number) => Answer;
let reads: { list: number; current: number };

const lists = (...encounters: DnD5eEncounterSummary[]) => () => json({ encounters });
const shows = (encounter: DnD5eEncounterSummary | null) => () => json({ encounter: encounter && seen(encounter) });
/** An answer that waits for `release`, whatever changed meanwhile. */
const held = (answer: () => Answer) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { release: () => act(async () => { resolve(); }), answer: async () => { await promise; return answer(); } };
};

beforeEach(() => {
  reads = { list: 0, current: 0 };
  list = lists(ford, mine);
  current = shows(ford);
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [testCampaign({ id: ASHES }), testCampaign({ id: BRINE })] })),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) => {
      reads.list += 1;
      return list(Number(new URL(request.url).searchParams.get("campaignId")));
    }),
    http.get("/api/campaigns/:id/current-encounter", ({ params }) => {
      reads.current += 1;
      return current(Number(params.id));
    }),
  );
});
afterEach(() => resetFakeSockets());

type State = ReturnType<typeof useEncounterListState>;
const named = ({ selection }: State) =>
  selection.status === "selected" ? `${selection.encounter.name} ${selection.phase}` : selection.status;

/** The hook beside the watch, with every selection it ever returned. */
function renderState(campaignId = ASHES) {
  const history: string[] = [];
  const rendered = renderHookWithProviders(({ campaignId }: { campaignId: number }) => {
    useCurrentEncounterWatch(campaignId);
    const auth = useAuth();
    const state = useEncounterListState(campaignId);
    history.push(named(state));
    return { ...state, auth };
  }, { user: gm, sessionToken: "opening", initialProps: { campaignId } });
  return { ...rendered, history };
}
/** Long enough for a read that should not happen to be counted. */
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const signal = (campaignId = ASHES) =>
  act(async () => { fakeSocket("/encounter").serverEmit("campaign:currentEncounterChanged", { campaignId }); });

describe("what players see", () => {
  test("an ended selection stays named by its stored phase while another fight runs, and the list keeps zero, absent and unknown apart", async () => {
    const ended = { ...ford, phase: "ended" as const, status: "planned" as const };
    const uncounted = row(35, "Bridge", { phase: null, entityCount: undefined });
    list = lists(ended, mine, row(36, "Ruins", { entityCount: 0, phase: "setup" }), uncounted);
    const { result } = renderState();
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford ended"));
    const { summaries } = result.current;
    expect(summaries.status === "ready" && summaries.encounters.map(({ entityCount, phase }) => [entityCount, phase]))
      .toEqual([[2, "ended"], [2, "running"], [0, "setup"], [undefined, null]]);
  });

  test("a selection of unknown phase stays unknown without reading again", async () => {
    list = lists({ ...ford, phase: null }, mine);
    const { result } = renderState();
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford null"));
    await settle();
    expect(reads).toEqual({ list: 1, current: 1 });
  });

  test("waiting is said only once this view has read it: not while loading, and not after a failed refresh of a cached wait", async () => {
    const first = held(shows(null));
    current = first.answer;
    const { result, history } = renderState();
    await waitFor(() => expect(result.current.summaries.status).toBe("ready"));
    expect(result.current.selection.status).toBe("pending");
    await first.release();
    await waitFor(() => expect(result.current.selection.status).toBe("waiting"));

    history.length = 0;
    current = () => apiError(500, "Database is down");
    await signal();
    await waitFor(() => expect(result.current.selection).toMatchObject({ status: "error", error: { message: "Database is down" } }));
    expect(new Set(history)).not.toContain("selected");
    expect(result.current.summaries.status).toBe("ready");

    current = shows(null);
    await act(() => result.current.retry());
    await waitFor(() => expect(result.current.selection.status).toBe("waiting"));
  });

  test("a failed list leaves the selection named with an unknown phase and keeps the last rows for retry", async () => {
    const { result } = renderState();
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    list = () => apiError(500, "Database is down");
    await signal();
    await waitFor(() => expect(result.current.summaries.status).toBe("error"));
    expect(named(result.current)).toBe("Blackwater Ford null");
    expect(result.current.summaries).toMatchObject({ encounters: [{ id: ford.id }, { id: mine.id }] });
  });

  test.each([404, 403, 401])("losing access (%i) is not a retryable failure, also with both answers cached", async (status) => {
    const { result } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("selected"));
    list = current = () => apiError(status, "Campaign not found");
    await signal();
    await waitFor(() => expect(result.current.selection).toMatchObject({ status: "unavailable", reason: "access" }));
    expect(result.current.summaries).toMatchObject({ status: "unavailable", reason: "access" });
    expect(result.current.summaries).not.toHaveProperty("encounters");
  });
});

describe("reads that straddle a change", () => {
  test("a replaced selection missing from the newer list is read again before anything is named", async () => {
    list = lists(mine);
    current = () => (reads.current === 1 ? shows(ford)() : shows(mine)());
    const { result, history } = renderState();
    await waitFor(() => expect(named(result.current)).toBe("Copper Mine running"));
    expect(new Set(history)).toEqual(new Set(["pending", "Copper Mine running"]));
    expect(reads).toEqual({ list: 2, current: 2 });
  });

  test.each([
    { case: "still in setup", rows: [{ ...ford, phase: "setup" as const }] },
    { case: "missing", rows: [mine] },
    { case: "listed in another campaign", rows: [{ ...ford, campaignId: BRINE }] },
  ])("a selection that stays $case is read again once, then offered for retry", async ({ rows }) => {
    list = lists(...rows);
    const { result, history } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("error"));
    await settle();
    expect(reads).toEqual({ list: 2, current: 2 });
    expect(new Set(history)).toEqual(new Set(["pending", "error"]));

    list = lists(ford);
    await act(() => result.current.retry());
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    expect(reads).toEqual({ list: 3, current: 3 });
  });

  test("a change signalled during both first reads replaces them, whichever answer arrives last", async () => {
    const oldList = held(lists({ ...ford, phase: "setup" }));
    const oldCurrent = held(shows(null));
    list = oldList.answer;
    current = oldCurrent.answer;
    const { result, history } = renderState();
    await waitFor(() => expect(reads).toEqual({ list: 1, current: 1 }));
    list = lists(ford);
    current = shows(ford);
    await signal();
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    await oldCurrent.release();
    await oldList.release();
    expect(named(result.current)).toBe("Blackwater Ford running");
    expect(new Set(history)).toEqual(new Set(["pending", "Blackwater Ford running"]));
  });

  test("a reconnect reads both again", async () => {
    fakeSocket("/encounter").autoAck("campaign:watch", () => ({ success: true }));
    const { result } = renderState();
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    act(() => fakeSocket("/encounter").serverDisconnect());
    current = shows(mine);
    act(() => fakeSocket("/encounter").serverConnect());
    await waitFor(() => expect(named(result.current)).toBe("Copper Mine running"));
  });
});

test("a GM whose watch got no reply reads the selection again, and an open board stays in place", async () => {
  const socket = fakeSocket("/encounter");
  let shown: State | undefined;
  const Probe = () => { shown = useEncounterListState(ASHES); return null; };
  server.use(http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ford })));
  renderWithProviders(<><EncounterManager /><Probe /><RouterProbe /></>, {
    user: gm, route: `/encounter-manager/${ASHES}/${ford.id}`, campaigns: [testCampaign({ id: ASHES })],
  });
  const board = await screen.findByText("Open board");
  await waitFor(() => expect(shown && named(shown)).toBe("Blackwater Ford running"));

  current = shows(mine);
  act(() => socket.ack("campaign:watch"));
  await waitFor(() => expect(shown && named(shown)).toBe("Copper Mine running"));
  await waitFor(() => expect(socket.emitsOf("campaign:watch")).toHaveLength(2), { timeout: 4_000 });
  current = shows(ford);
  act(() => socket.ack("campaign:watch", { success: true }));
  await waitFor(() => expect(shown && named(shown)).toBe("Blackwater Ford running"));
  expect(screen.getByText("Open board")).toBe(board);
  expect(currentUrl()).toBe(`/encounter-manager/${ASHES}/${ford.id}`);
});

describe("another campaign or session in a view that stays mounted", () => {
  test("late replies of the first campaign never label the second, and coming back reads the first again", async () => {
    current = shows(null);
    const { result, rerender, history } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("waiting"));

    const lateList = held(lists(ford));
    const lateCurrent = held(shows(ford));
    list = lateList.answer;
    current = lateCurrent.answer;
    await signal();
    await waitFor(() => expect(reads.current).toBe(2));
    history.length = 0;
    list = lists(wreck);
    current = shows(wreck);
    rerender({ campaignId: BRINE });
    await waitFor(() => expect(named(result.current)).toBe("Wreck of the Gull running"));
    await lateCurrent.release();
    await lateList.release();
    expect(new Set(history)).toEqual(new Set(["pending", "Wreck of the Gull running"]));

    // Ashes still holds its cached wait. It must not be shown before the new read.
    history.length = 0;
    list = lists(ford);
    current = shows(ford);
    rerender({ campaignId: ASHES });
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    expect(new Set(history)).toEqual(new Set(["pending", "Blackwater Ford running"]));
  });

  test("going back before the second campaign answered never shows the first one's cached wait", async () => {
    current = shows(null);
    const { result, rerender, history } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("waiting"));
    const slow = held(shows(wreck));
    current = slow.answer;
    rerender({ campaignId: BRINE });
    await waitFor(() => expect(reads.current).toBeGreaterThan(1));
    current = shows(ford);
    history.length = 0;
    rerender({ campaignId: ASHES });
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    await slow.release();
    expect(named(result.current)).toBe("Blackwater Ford running");
    expect(new Set(history)).toEqual(new Set(["pending", "Blackwater Ford running"]));
  });

  test.each([
    { held: "a reply still on its way", refreshing: true },
    { held: "a cached wait", refreshing: false },
  ])("the same user signing in again reads as the new session, and the earlier session's $held is dropped", async ({ refreshing }) => {
    current = shows(null);
    const { result, history, queryClient } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("waiting"));
    await waitFor(() => expect(result.current.summaries.status).toBe("ready"));
    const late = held(shows(null));
    if (refreshing) {
      current = late.answer;
      await signal();
    }
    await waitFor(() => expect(reads.current).toBe(refreshing ? 2 : 1));

    server.use(
      http.post("/api/auth/login", () => json({ user: gm, session: { token: "second" } })),
      http.get("/api/auth/user-session", () => json({ user: gm, session: { token: "second" } })),
    );
    current = shows(ford);
    history.length = 0;
    await act(() => result.current.auth.login({ username: "gm", password: "pw" }));
    await waitFor(() => expect(named(result.current)).toBe("Blackwater Ford running"));
    await late.release();
    expect(named(result.current)).toBe("Blackwater Ford running");
    expect(new Set(history)).toEqual(new Set(["pending", "Blackwater Ford running"]));
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map(query => query.queryKey))).not.toMatch(/opening|second/);
  });

  test("a session replaced in another tab is not offered for retry", async () => {
    const { result } = renderState();
    await waitFor(() => expect(result.current.selection.status).toBe("selected"));
    localStorage.setItem("sessionToken", "other");
    await signal();
    await waitFor(() => expect(result.current.selection).toMatchObject({ status: "unavailable", reason: "session" }));
    expect(result.current.summaries).toMatchObject({ status: "unavailable", reason: "session" });
    expect(reads).toEqual({ list: 1, current: 1 });
  });
});

describe("changes made here", () => {
  test("deleting the selected encounter leaves players waiting, and a creation joins the list", async () => {
    server.use(
      http.delete("/api/dnd5e/encounters/:id", () => { list = lists(mine); current = shows(null); return json({ success: true }); }),
      http.post("/api/dnd5e/encounters", () => { list = lists(mine, row(37, "Vault", { phase: "setup" })); return json({ insertId: 37 }, 201); }),
    );
    const { result, queryClient } = renderHookWithProviders(() => ({
      state: useEncounterListState(ASHES), remove: useDeleteDnD5eEncounter(), create: useCreateDnD5eEncounter(),
    }), { user: gm });
    await waitFor(() => expect(named(result.current.state)).toBe("Blackwater Ford running"));
    const history = CAMPAIGN_KEYS.encounterHistory(gm.id, ASHES);
    const activity = ENCOUNTER_KEYS.history(gm.id, ASHES, ford.id);
    queryClient.setQueryData(history, [ford]);
    queryClient.setQueryData(activity, "old run");
    await act(() => result.current.remove.mutateAsync({ id: ford.id, campaignId: ASHES, review: "accepted" }));
    expect(queryClient.getQueryState(history)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(activity)).toBeUndefined();
    await waitFor(() => expect(result.current.state.selection.status).toBe("waiting"));
    await act(() => result.current.create.mutateAsync({ campaignId: ASHES, encounter: {} as never }));
    await waitFor(() => expect(result.current.state.summaries).toMatchObject({ status: "ready", encounters: [{ id: mine.id }, { id: 37 }] }));
  });

  test("on the open board an End changes the phase without a selection signal, and a Reset leaves players waiting", async () => {
    const socket = fakeSocket("/encounter");
    socket.autoAck("encounter:join", () => ({ success: true, encounterState: state(2, { id: ford.id, version: 3, phase: "running", entityStates: [] }) }));
    server.use(http.post("/api/dnd5e/entities/batch", () => json({ entities: [] })));
    const { result } = renderHookWithProviders(() => ({
      state: useEncounterListState(ASHES), board: useLiveEncounter("dnd5e", ASHES, ford.id),
    }), { user: gm });
    await waitFor(() => expect(result.current.board.isLifecycleReady).toBe(true));
    await waitFor(() => expect(named(result.current.state)).toBe("Blackwater Ford running"));
    const operate = (version: number, event: DnD5eEncounterEvent) => act(async () => {
      socket.serverEmit("encounter:operation", {
        encounterId: ford.id, operationId: `op-${version}`, version, createdAt: "2026-12-21T00:00:00.000Z", appliedEvents: [event],
      });
    });

    const ended = { ...ford, phase: "ended" as const, status: "completed" as const };
    list = lists(ended, mine);
    current = shows(ended);
    await operate(4, { type: "endCombat", values: {} });
    await waitFor(() => expect(named(result.current.state)).toBe("Blackwater Ford ended"));
    expect(result.current.state.selection).toMatchObject({ encounter: { status: "completed" } });

    list = lists({ ...ford, phase: "setup" }, mine);
    current = shows(null);
    await operate(5, { type: "resetEncounter", values: {} });
    await waitFor(() => expect(result.current.state.selection.status).toBe("waiting"));
  });
});

test("a direct address cannot open from details that arrive after another tab replaces the session", async () => {
  const late = held(() => json({ encounterDetails: ford }));
  const started = Promise.withResolvers<void>();
  server.use(http.get("/api/dnd5e/encounters/:id/details", () => {
    started.resolve();
    return late.answer();
  }));
  renderWithProviders(<EncounterManager />, {
    user: gm, route: `/encounter-manager/${ASHES}/${ford.id}`, campaigns: [testCampaign({ id: ASHES })],
  });
  await started.promise;
  localStorage.setItem("sessionToken", "replacement");
  await late.release();
  expect(await screen.findByRole("alert")).toHaveTextContent(/Session changed/);
  expect(screen.queryByText("Open board")).toBeNull();
});

test("the same GM signing in again must revalidate an open address before joining it again", async () => {
  let auth!: ReturnType<typeof useAuth>;
  const Probe = () => { auth = useAuth(); return null; };
  const refused = held(() => apiError(404, "Encounter not found"));
  server.use(
    http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ford })),
    http.post("/api/auth/login", () => json({ user: gm, session: { token: "second" } })),
    http.get("/api/auth/user-session", () => json({ user: gm, session: { token: "second" } })),
  );
  renderWithProviders(<><EncounterManager /><Probe /></>, {
    user: gm, route: `/encounter-manager/${ASHES}/${ford.id}`, campaigns: [testCampaign({ id: ASHES })],
  });
  await screen.findByText("Open board");
  server.use(http.get("/api/dnd5e/encounters/:id/details", refused.answer));
  await act(() => auth.login({ username: "gm", password: "pw" }));
  expect(screen.queryByText("Open board")).toBeNull();
  await refused.release();
  expect(await screen.findByRole("alert")).toHaveTextContent(/not part of/);
  const socket = fakeSocket("/encounter");
  expect(socket.emitsOf("campaign:unwatch")).toEqual([[{ campaignId: ASHES }]]);
  expect(socket.listenerCount("campaign:currentEncounterChanged")).toBe(1);
});

test("a GM switching campaigns leaves the open board's watch and still respects a details refusal", async () => {
  const socket = fakeSocket("/encounter");
  server.use(http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ford })));
  const { queryClient, unmount } = renderWithProviders(<><EncounterManager /><RouterProbe /></>, {
    user: gm, route: `/encounter-manager/${ASHES}/${ford.id}`, campaigns: [testCampaign({ id: ASHES }), testCampaign({ id: BRINE })],
  });
  await screen.findByText("Open board");
  server.use(http.get("/api/dnd5e/encounters/:id/details", () => apiError(403, "Access denied")));
  await act(() => queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.details(gm.id, ASHES, ford.id) }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Access denied");
  expect(screen.queryByText("Open board")).toBeNull();
  list = lists(wreck);
  await go(`/encounter-manager/${BRINE}`);
  await screen.findByText(wreck.name);
  expect(socket.emitsOf("campaign:watch")).toEqual([[{ campaignId: ASHES }], [{ campaignId: BRINE }]]);
  expect(socket.emitsOf("campaign:unwatch")).toEqual([[{ campaignId: ASHES }]]);
  expect(socket.listenerCount("campaign:currentEncounterChanged")).toBe(1);
  unmount();
  expect(socket.listenerCount("campaign:currentEncounterChanged")).toBe(0);
});

test("the GM section follows signals beside the list, copy changes on an open board and the return from another section", async () => {
  let shown: State | undefined;
  const Probe = () => { shown = useEncounterListState(ASHES); return null; };
  server.use(http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: ford })));
  const { queryClient } = renderWithProviders(<><EncounterManager /><Probe /><RouterProbe /></>,
    { user: gm, route: `/encounter-manager/${ASHES}`, campaigns: [testCampaign({ id: ASHES })] });
  await waitFor(() => expect(shown && named(shown)).toBe("Blackwater Ford running"));

  current = shows(mine);
  await signal();
  await waitFor(() => expect(named(shown!)).toBe("Copper Mine running"));

  await go(`/encounter-manager/${ASHES}/${ford.id}`);
  const board = (copies: number) => act(async () => {
    queryClient.setQueryData(ENCOUNTER_KEYS.state(ford.id), {
      encounterState: state(1, { id: ford.id, entityStates: Array.from({ length: copies }, (_, instanceId) => entity({ instanceId })) }),
    });
  });
  await waitFor(() => expect(queryClient.getQueryState(ENCOUNTER_KEYS.state(ford.id))).toBeDefined());
  await board(2);
  await settle();
  list = lists({ ...ford, entityCount: 3 }, mine);
  await board(3);
  await waitFor(() => expect(shown!.summaries).toMatchObject({ status: "ready", encounters: [{ entityCount: 3 }, {}] }));

  await go("/notes");
  current = shows(null);
  await go(`/encounter-manager/${ASHES}/${ford.id}`);
  await waitFor(() => expect(shown!.selection.status).toBe("waiting"));
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.currentEncounter(gm.id, ASHES))).toBeNull();
});
