import { screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { AiFeature } from "./index.js";

const Page = () => (
  <>
    <p>{useAuth().currentUser?.username}</p>
    <AiFeature><p>Made with AI</p></AiFeature>
  </>
);
const preferences = (ai?: { enabled: boolean }) => {
  let reads = 0;
  server.use(http.get("/api/users/me/preferences", () => { reads += 1; return json({ preferences: { ai } }); }));
  return () => reads;
};

test("a GM who switched AI on sees it", async () => {
  preferences({ enabled: true });
  renderWithProviders(<Page />, { user: testUser() });
  expect(await screen.findByText("Made with AI")).toBeInTheDocument();
});

test("a GM who did not sees nothing of it", async () => {
  const reads = preferences();
  renderWithProviders(<Page />, { user: testUser() });
  await waitFor(() => expect(reads()).toBe(1));
  expect(screen.queryByText("Made with AI")).not.toBeInTheDocument();
});

test("a player sees nothing of it and is not even asked about a switch", async () => {
  const reads = preferences({ enabled: true });
  renderWithProviders(<Page />, { user: testUser({ username: "player", isGm: false }) });
  expect(await screen.findByText("player")).toBeInTheDocument();
  expect(screen.queryByText("Made with AI")).not.toBeInTheDocument();
  expect(reads()).toBe(0);
});
