import { screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { expect, test } from "vitest";
import { send } from "src/api/request.js";
import { apiError } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { useAuth } from "./AuthContext.js";

const Who = () => <p>{useAuth().currentUser?.username ?? "signed out"}</p>;

test("a device whose session was ended elsewhere signs out on its next refused request", async () => {
  renderWithProviders(<Who />, { user: testUser({ username: "bram" }) });
  await screen.findByText("bram");
  server.use(
    http.get("/api/campaigns", () => apiError(401, "Authentication failed")),
    http.get("/api/auth/user-session", () => apiError(401, "Authentication failed")),
  );

  await send("/api/campaigns");

  await screen.findByText("signed out");
  await waitFor(() => expect(localStorage.getItem("sessionToken")).toBeNull());
});

test("a refusal about an older session keeps a session the server still accepts", async () => {
  let checks = 0;
  server.events.on("response:mocked", ({ request }) => { if (request.url.endsWith("/user-session")) checks += 1; });
  renderWithProviders(<Who />, { user: testUser({ username: "bram" }) });
  await screen.findByText("bram");
  const before = checks;
  server.use(http.get("/api/campaigns", () => apiError(401, "Authentication failed")));

  await send("/api/campaigns");

  await waitFor(() => expect(checks).toBeGreaterThan(before));
  expect(screen.getByText("bram")).toBeInTheDocument();
  expect(localStorage.getItem("sessionToken")).not.toBeNull();
});
