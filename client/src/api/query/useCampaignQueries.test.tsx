import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useCurrentEncounterWatch } from "src/hooks/useCurrentEncounterWatch.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { CAMPAIGN_KEYS } from "./keys.js";
import { useCampaigns, useCurrentEncounter, useEncounterHistory } from "./useCampaignQueries.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const user = testUser({ id: 2, isGm: false });
const ASHES = 11;
const BRINE = 12;

/** Answers with one fight that names the campaign and the session that asked. */
const fightsOf = (campaign: unknown, request: Request) =>
  json({ encounters: [{ name: `${String(campaign)} for ${request.headers.get("Authorization")}` }] });

const renderHistory = () => renderHookWithProviders(
  ({ campaignId }: { campaignId: number }) => useEncounterHistory(campaignId),
  { user, sessionToken: "opening", initialProps: { campaignId: ASHES } },
);

test("each campaign keeps its own past fights, under keys without the session token", async () => {
  server.use(http.get("/api/campaigns/:id/encounter-history", ({ params, request }) => fightsOf(params.id, request)));
  const { result, rerender, queryClient } = renderHistory();
  await waitFor(() => expect(result.current.data).toEqual([{ name: "11 for Bearer opening" }]));
  rerender({ campaignId: BRINE });
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data).toEqual([{ name: "12 for Bearer opening" }]));
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.encounterHistory(user.id, ASHES))).toEqual([{ name: "11 for Bearer opening" }]);
  expect(JSON.stringify(queryClient.getQueryCache().getAll().map(query => query.queryKey))).not.toContain("opening");
});

test("a refetch after another session replaced this one sends nothing and keeps the opening session's list", async () => {
  let reads = 0;
  server.use(http.get("/api/campaigns/:id/encounter-history", ({ params, request }) => {
    reads += 1;
    return fightsOf(params.id, request);
  }));
  const { result } = renderHistory();
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  localStorage.setItem("sessionToken", "other");
  await act(() => result.current.refetch());
  await waitFor(() => expect(result.current.error?.message).toMatch(/session changed/i));
  expect(result.current.data).toEqual([{ name: "11 for Bearer opening" }]);
  expect(reads).toBe(1);
});

test("an answer that arrives after the session was replaced is not cached", async () => {
  const release = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  server.use(http.get("/api/campaigns/:id/encounter-history", async ({ params, request }) => {
    asked.resolve();
    await release.promise;
    return fightsOf(params.id, request);
  }));
  const { result, queryClient } = renderHistory();
  await asked.promise;
  localStorage.setItem("sessionToken", "other");
  release.resolve();
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(queryClient.getQueryData(CAMPAIGN_KEYS.encounterHistory(user.id, ASHES))).toBeUndefined();
});

describe.each([
  { read: "past fights", path: "/api/campaigns/:id/encounter-history", use: () => useEncounterHistory(ASHES) },
  { read: "current encounter", path: "/api/campaigns/:id/current-encounter", use: () => useCurrentEncounter(ASHES) },
  { read: "encounter list", path: "/api/dnd5e/encounters/summaries", use: () => useDnD5eEncounterSummaries(ASHES) },
])("the $read after another tab replaced the session", ({ path, use }) => {
  test.each([
    { late: "answer", respond: () => json({ encounters: [], encounter: { name: "Other account's fight" } }) },
    { late: "refusal", respond: () => apiError(404, "Campaign not found") },
  ])("a late $late is dropped and leaves the campaign list alone", async ({ respond }) => {
    const release = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<string | null>();
    let lists = 0;
    server.use(
      http.get("/api/campaigns", () => { lists += 1; return json({ campaigns: [] }); }),
      http.get(path, async ({ request }) => {
        asked.resolve(request.headers.get("Authorization"));
        await release.promise;
        return respond();
      }),
    );
    const { result } = renderHookWithProviders(() => ({ list: useCampaigns(), read: use() }), { user, sessionToken: "opening" });
    await expect(asked.promise).resolves.toBe("Bearer opening");
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    localStorage.setItem("sessionToken", "other");
    release.resolve();
    await waitFor(() => expect(result.current.read.error?.message).toMatch(/session changed/i));
    expect(result.current.read.data).toBeUndefined();
    expect(lists).toBe(1);
  });

  test("a refetch sends nothing", async () => {
    let reads = 0;
    server.use(
      http.get("/api/campaigns", () => json({ campaigns: [] })),
      http.get(path, () => { reads += 1; return json({ encounters: [], encounter: null }); }),
    );
    const { result } = renderHookWithProviders((): { data: unknown; isSuccess: boolean; error: Error | null; refetch: () => Promise<unknown> } => use(), { user, sessionToken: "opening" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    localStorage.setItem("sessionToken", "other");
    await act(() => result.current.refetch());
    await waitFor(() => expect(result.current.error?.message).toMatch(/session changed/i));
    expect(reads).toBe(1);
  });
});

test("losing the campaign reads the campaign list again", async () => {
  let lists = 0;
  server.use(
    http.get("/api/campaigns", () => { lists += 1; return json({ campaigns: [] }); }),
    http.get("/api/campaigns/:id/current-encounter", () => apiError(404, "Campaign not found")),
  );
  const { result } = renderHookWithProviders(() => ({ list: useCampaigns(), read: useCurrentEncounter(ASHES) }), { user, sessionToken: "opening" });
  await waitFor(() => expect(result.current.read.isError).toBe(true));
  await waitFor(() => expect(lists).toBe(2));
});

test("a change signalled during the first read starts a new one, and the older answer never lands", async () => {
  const older = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.get("/api/campaigns/:id/current-encounter", async () => {
    reads += 1;
    if (reads > 1) return json({ encounter: { name: "Copper Mine" } });
    await older.promise;
    return json({ encounter: null });
  }));
  const seen: unknown[] = [];
  const { result } = renderHookWithProviders(() => {
    useCurrentEncounterWatch(ASHES);
    const current = useCurrentEncounter(ASHES);
    seen.push(current.data);
    return current;
  }, { user, sessionToken: "opening" });
  await waitFor(() => expect(reads).toBe(1));
  act(() => fakeSocket("/encounter").serverEmit("campaign:currentEncounterChanged", { campaignId: ASHES }));
  await waitFor(() => expect(reads).toBe(2));
  await act(async () => { older.resolve(); });
  await waitFor(() => expect(result.current.data).toEqual({ name: "Copper Mine" }));
  expect(seen).not.toContain(null);
});
