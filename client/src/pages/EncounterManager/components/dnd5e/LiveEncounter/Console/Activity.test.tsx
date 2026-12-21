import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { Console } from "./Console.js";

const scope = { userId: 1, campaignId: 2, encounterId: 3 };
const url = "/api/dnd5e/encounters/3/history";
const page = (summary: string, version = 5, runId = "first"): EncounterHistory => ({
  encounterId: 3, phase: "running", version, runId,
  entries: [{
    operationId: summary, version, round: 2, createdAt: "", actorUserId: 1, source: "gm",
    summary, affected: [], results: [], isEffective: true, correction: null, reversal: null,
  }],
  nextCursor: { runId, beforeVersion: version },
});

test("the GM reopens with tools closed and a disappearing tool falls back to Activity", async () => {
  server.use(http.get(url, () => json(page("Healing 4"))));
  const user = userEvent.setup();
  const board = <Console {...scope} slots={{ Pending: <p>Check save</p> }} />;
  const first = renderWithProviders(board);
  await user.click(await screen.findByRole("button", { name: /Activity.*Healing 4/ }));
  await user.click(screen.getByRole("button", { name: "Pending" }));
  first.unmount();
  const second = renderWithProviders(board);
  expect(screen.queryByText("Check save")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Pending" }));
  expect(screen.getByText("Check save")).toBeVisible();
  second.rerender(<Console {...scope} />);
  expect(await screen.findByRole("heading", { name: "Round 2" })).toBeInTheDocument();
  second.unmount();
  renderWithProviders(<Console {...scope} userId={9} />);
  expect(await screen.findByRole("button", { name: /Activity.*Healing 4/ })).toHaveAttribute("aria-expanded", "false");
});

test.each(["reset", "new run", "new hit"])("an older page racing a %s restarts at the newest action", async race => {
  let changed = false;
  let cursor: string | undefined;
  server.use(http.get(url, ({ request }) => {
    const params = new URL(request.url).searchParams;
    if (params.size) {
      cursor = params.get("runId") + "/" + params.get("beforeVersion");
      changed = true;
      return race === "reset" ? apiError(409, "Reset")
        : json({ ...page("Stale", race === "new hit" ? 6 : 5, race === "new hit" ? "first" : "second"), nextCursor: null });
    }
    return json(changed ? page("Damage 8", 6) : page("Healing 4"));
  }));
  const user = userEvent.setup();
  renderWithProviders(<Console {...scope} />);
  await user.click(await screen.findByRole("button", { name: /Activity.*Healing 4/ }));
  await user.click(screen.getByRole("button", { name: "Load older" }));
  expect(await screen.findByText("Damage 8")).toBeInTheDocument();
  expect(cursor).toBe("first/5");
  expect(screen.queryByText(/Stale|Healing/)).toBeNull();
});

test("a GM correction cancels pagination and loss of access hides all previously loaded rows", async () => {
  let denied = false;
  let pending: AbortSignal | undefined;
  const older = Promise.withResolvers<void>();
  server.use(http.get(url, async ({ request }) => {
    if (denied) return apiError(404, "Unavailable");
    if (new URL(request.url).search) {
      pending = request.signal;
      await older.promise;
      return json({ ...page("Earlier hit"), nextCursor: null });
    }
    return json(page("Healing 4"));
  }));
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(<Console {...scope} />);
  await user.click(await screen.findByRole("button", { name: /Activity.*Healing 4/ }));
  await user.click(screen.getByRole("button", { name: "Load older" }));
  await waitFor(() => expect(pending).toBeDefined());
  denied = true;
  const filter = { queryKey: ENCOUNTER_KEYS.stats(scope.encounterId) };
  await act(async () => {
    await queryClient.cancelQueries(filter);
    await queryClient.invalidateQueries(filter);
    older.resolve();
  });
  expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  expect(pending?.aborted).toBe(true);
  expect(screen.queryByText(/Earlier hit|Healing/)).toBeNull();
  const cached = queryClient.getQueryData(ENCOUNTER_KEYS.history(scope.userId, scope.campaignId, scope.encounterId));
  expect(JSON.stringify(cached) ?? "").not.toContain("Healing 4");
  denied = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Healing 4")).toBeInTheDocument();
});

test("switching campaigns aborts the previous read even with the same encounter selected", async () => {
  let pending: AbortSignal | undefined;
  const first = Promise.withResolvers<void>();
  server.use(http.get(url, async ({ request }) => {
    if (pending) return json(page("New campaign"));
    pending = request.signal;
    await first.promise;
    return json(page("Old campaign"));
  }));
  const { rerender } = renderWithProviders(<Console {...scope} />);
  await waitFor(() => expect(pending).toBeDefined());
  rerender(<Console {...scope} campaignId={4} />);
  expect(await screen.findByText("New campaign")).toBeInTheDocument();
  first.resolve();
  expect(pending?.aborted).toBe(true);
  expect(screen.queryByText("Old campaign")).toBeNull();
});

test.each([true, false])("rows stay for the GM while a newer page loads, and wait for it for a player (GM %s)", async isGm => {
  const newer = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.get(url, async () => {
    if (!reads++) return json(page("Healing 4"));
    await newer.promise;
    return json(page("Damage 8", 6));
  }));
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(<Console {...scope} isGm={isGm} />);
  await user.click(await screen.findByRole("button", { name: /Activity/ }));
  const row = await screen.findByText("Healing 4");
  act(() => void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(scope.encounterId) }));
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() => expect([row.isConnected, !!screen.queryByText("Loading activity…")]).toEqual([isGm, !isGm]));
  newer.resolve();
  expect(await screen.findByText("Damage 8")).toBeVisible();
  expect(screen.queryByText("Healing 4")).toBeNull();
});
