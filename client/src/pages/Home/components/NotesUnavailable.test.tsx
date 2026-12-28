import { fireEvent, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { AppRoutes } from "src/app/router.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";

const chunk = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock("src/pages/Notes/components/Notes.js", async () => {
  await chunk.promise;
  throw new Error("Lost section during deployment");
});
vi.mock("src/pages/Campaigns/components/Campaigns.js", () => ({ Campaigns: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => null }));
vi.mock("src/pages/EncounterManager/components/EncounterManager.js", () => ({ EncounterManager: () => null }));
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

test("A failed Notes import releases the Home request and explains how to reload", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [testCampaign()] })),
    http.get("/api/campaigns/:id/current-encounter", () => apiError(500, "Unavailable")),
    http.get("/api/campaigns/:id/members", () => json({ members: [] })),
    http.get("/api/campaigns/:id/stats", () => apiError(500, "Unavailable")),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [] })),
  );
  renderWithProviders(<AppRoutes />, { user: testUser() });
  const button = await screen.findByRole("button", { name: "Resume session note" });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  chunk.resolve();
  expect(await screen.findByText(/Notes could not load.*reload/i)).toBeVisible();
  expect(screen.getByText("This section could not load")).toBeInTheDocument();
  await waitFor(() => expect(button).toBeEnabled());
});
