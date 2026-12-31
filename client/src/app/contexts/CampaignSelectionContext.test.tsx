import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BrowserRouter, useNavigate } from "react-router-dom";
import type { LeaveGuard } from "src/pages/Compendium/hooks/useCompendiumUrl.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { createTestQueryClient, testCampaign, testUser } from "src/test/render.js";
import { AuthProvider } from "./AuthContext.js";
import { CampaignSelectionProvider, useCampaignSelection, useCampaignSwitchGuard } from "./CampaignSelectionContext.js";

const ashes = testCampaign({ id: 1, name: "Ashes" });
const brine = testCampaign({ id: 2, name: "Brine" });
const user = testUser();
const here = () => window.location.pathname + window.location.search;

/** The provider under the app's BrowserRouter, in Ashes, with the answers of a page that guards the switch. */
async function renderGuarded() {
  const asked = vi.fn<LeaveGuard>();
  const mayLeave: LeaveGuard = (onLeave, onStay) => asked(onLeave, onStay);
  localStorage.setItem("sessionToken", "token");
  localStorage.setItem(`ttrpg.lastCampaign.${user.id}`, String(ashes.id));
  server.use(
    http.get("/api/auth/user-session", () =>
      json({ user, session: { token: "token", createdAt: user.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })),
    http.get("/api/campaigns", () => json({ campaigns: [ashes, brine] })),
  );
  const queryClient = createTestQueryClient();
  const rendered = renderHook(({ kept }: { kept: boolean }) => {
    useCampaignSwitchGuard(kept, mayLeave);
    return { ...useCampaignSelection(), navigate: useNavigate() };
  }, {
    initialProps: { kept: false },
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider><CampaignSelectionProvider userId={user.id}>{children}</CampaignSelectionProvider></AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    ),
  });
  await waitFor(() => expect(rendered.result.current.selected).not.toBeNull());
  return { ...rendered, asked };
}

const start = window.location.href;
beforeEach(() => window.history.pushState(null, "", "/encounter-manager/2"));
afterEach(() => window.history.replaceState(null, "", start));

test("Back to another campaign's address, declined, steps forward again: the next Back asks again", async () => {
  const { result, rerender, asked } = await renderGuarded();
  await act(async () => result.current.navigate("/compendium?entity=1"));
  act(() => result.current.select(ashes.id));
  asked.mock.lastCall?.[0]();
  await waitFor(() => expect(result.current.selected?.name).toBe("Ashes"));
  asked.mockClear();
  rerender({ kept: true });
  const length = window.history.length;

  for (let attempt = 1; attempt <= 2; attempt++) {
    act(() => window.history.back());
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(attempt));
    expect(here()).toBe("/encounter-manager/2");
    expect(result.current.selected?.name).toBe("Ashes");
    act(() => asked.mock.lastCall?.[1]?.());
    await waitFor(() => expect(here()).toBe("/compendium?entity=1"));
  }
  expect(window.history.length).toBe(length);
  expect(result.current.selected?.name).toBe("Ashes");
});

test("a choice begun on another page follows its answer to the encounter section", async () => {
  window.history.replaceState(null, "", "/compendium");
  const { result, rerender, asked } = await renderGuarded();
  rerender({ kept: true });
  // Held as the campaign menu holds it while a campaign is being joined.
  const { select } = result.current;
  await act(async () => result.current.navigate("/encounter-manager/1"));
  act(() => select(brine.id));
  expect(result.current.selected?.name).toBe("Ashes");
  act(() => asked.mock.lastCall?.[0]());
  await waitFor(() => expect(result.current.selected?.name).toBe("Brine"));
  expect(here()).toBe("/encounter-manager/2");
  expect(asked).toHaveBeenCalledTimes(1);
});
