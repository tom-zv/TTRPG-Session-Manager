import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { send } from "src/api/request.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testUser } from "src/test/render.js";
import { disconnectSocket, getSocket } from "src/services/SocketService/socket.js";
import { useAuth } from "./AuthContext.js";

afterEach(() => {
  disconnectSocket();
  vi.restoreAllMocks();
});

const Who = () => <p>{useAuth().currentUser?.username ?? "signed out"}</p>;

test("a device whose session was ended elsewhere signs out on its next refused request", async () => {
  renderWithProviders(<Who />, { user: testUser({ username: "bram" }) });
  await screen.findByText("bram");
  // The real socket, which never gets through here.
  server.use(http.all("/socket.io/", () => HttpResponse.error()));
  const socket = getSocket("/encounter");
  server.use(
    http.get("/api/campaigns", () => apiError(401, "Authentication failed")),
    http.get("/api/auth/user-session", () => apiError(401, "Authentication failed")),
  );

  await send("/api/campaigns");

  await screen.findByText("signed out");
  await waitFor(() => expect(localStorage.getItem("sessionToken")).toBeNull());
  // Dropped, so waking the device cannot open it again.
  expect(socket.active).toBe(false);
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

test.each([null, "another-tab"])("sign-out revokes this session and clears only its own cookies, replacement %s", async replacement => {
  const fetches = vi.spyOn(globalThis, "fetch");
  let sent: Request | undefined;
  server.use(http.post("/api/auth/logout", ({ request }) => {
    sent = request;
    return new HttpResponse(null, { status: 205 });
  }));
  const { result } = renderHookWithProviders(useAuth, { user: testUser(), sessionToken: "mine" });
  await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
  if (replacement) localStorage.setItem("sessionToken", replacement);

  await act(() => result.current.logout());

  expect(sent?.headers.get("Authorization")).toBe("Bearer mine");
  expect(fetches).toHaveBeenCalledWith("/api/auth/logout", expect.objectContaining({
    credentials: replacement ? "omit" : "include",
  }));
  expect(localStorage.getItem("sessionToken")).toBe(replacement);
  expect(result.current.isAuthenticated).toBe(false);
});

test("a logout reply after another tab signs in restores media access with the new bearer", async () => {
  const { result } = renderHookWithProviders(useAuth, { user: testUser(), sessionToken: "old" });
  await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
  const pending = Promise.withResolvers<Response>();
  const checks: (string | null)[] = [];
  server.use(
    http.post("/api/auth/logout", () => pending.promise),
    http.get("/api/auth/user-session", ({ request }) => {
      checks.push(request.headers.get("Authorization"));
      return json({ user: testUser({ username: "bram" }) });
    }),
  );
  let logout!: Promise<void>;
  act(() => { logout = result.current.logout(); });
  act(() => {
    localStorage.setItem("sessionToken", "winner");
    window.dispatchEvent(new StorageEvent("storage", { key: "sessionToken" }));
  });
  await waitFor(() => expect(result.current.currentUser?.username).toBe("bram"));
  checks.length = 0;
  pending.resolve(new HttpResponse(null, { status: 205 }));
  await logout;
  await waitFor(() => expect(checks).toEqual(["Bearer winner"]));
  expect(localStorage.getItem("sessionToken")).toBe("winner");
});
