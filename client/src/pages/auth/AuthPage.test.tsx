import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuthProvider, useAuth } from "src/app/contexts/AuthContext.js";
import { reportSessionRefused } from "src/api/sessionRefused.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import AuthPage from "./AuthPage.js";

const newbie = testUser({ id: 5, username: "newbie", isGm: false });
const Home = () => <p>Home of {useAuth().currentUser?.username}</p>;

const LINK = "/login#invitation=the-code";
const Address = () => { const { pathname, hash } = useLocation(); return <p>Address {pathname + hash}</p>; };

const open = (route: string) => renderWithProviders(<AuthProvider><RouterProbe /><Address /><Routes>
  <Route path="/login" element={<AuthPage />} />
  <Route path="/" element={<Home />} />
</Routes></AuthProvider>, { route });
const address = () => screen.getByText(/^Address/).textContent;

afterEach(() => vi.restoreAllMocks());
beforeEach(() => sessionStorage.clear());

async function signIn() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Username"), "newbie");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Log in" }));
}

function refuseTokenWrite() {
  const set = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "sessionToken") throw new DOMException(`Cannot store ${value}`, "QuotaExceededError");
    set.call(this, key, value);
  });
}

test("a refused write revokes only the unsaved login and a manual retry signs in cleanly", async () => {
  // MSW reconstructs the request with same-origin, so observe cookie policy at fetch.
  const fetches = vi.spyOn(globalThis, "fetch");
  const revoked: (string | null)[] = [];
  const checks: (string | null)[] = [];
  server.use(
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "unsaved-secret" } }), { once: true }),
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "saved" } })),
    http.post("/api/auth/logout", ({ request }) => {
      revoked.push(request.headers.get("Authorization"));
      return new HttpResponse(null, { status: 205 });
    }),
    http.get("/api/auth/user-session", ({ request }) => {
      checks.push(request.headers.get("Authorization"));
      return json({ user: newbie });
    }),
  );
  open("/login");
  const denied = refuseTokenWrite();
  await signIn();

  expect(await screen.findByRole("alert")).toHaveTextContent(/storage/i);
  expect(address()).toBe("Address /login");
  expect(screen.queryByText(/unsaved-secret/)).toBeNull();
  expect(localStorage.getItem("sessionToken")).toBeNull();
  const retry = screen.getByRole("button", { name: "Log in" });
  expect(retry).toBeEnabled();
  await waitFor(() => expect(revoked).toEqual(["Bearer unsaved-secret"]));
  expect(fetches).toHaveBeenCalledWith("/api/auth/login", expect.objectContaining({ credentials: "omit" }));
  expect(fetches).toHaveBeenCalledWith("/api/auth/logout", expect.objectContaining({ credentials: "omit" }));
  expect(checks).toEqual([]);

  denied.mockRestore();
  await userEvent.setup().click(retry);
  await screen.findByText("Home of newbie");
  expect(localStorage.getItem("sessionToken")).toBe("saved");
  expect(checks).toEqual(["Bearer saved"]);
  expect(fetches).toHaveBeenCalledWith("/api/auth/user-session", expect.objectContaining({ credentials: "include" }));
});

test("a blocked browser can sign in once storage is available even with an expired login", async () => {
  localStorage.setItem("sessionToken", "expired");
  const denied = () => { throw new DOMException("Denied", "SecurityError"); };
  const local = vi.spyOn(window, "localStorage", "get").mockImplementation(denied);
  const tab = vi.spyOn(window, "sessionStorage", "get").mockImplementation(denied);
  open("/login");
  expect(await screen.findByRole("alert")).toHaveTextContent(/storage/i);
  expect(screen.getByLabelText("Username")).toBeEnabled();
  await signIn();
  expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled();

  local.mockRestore();
  tab.mockRestore();
  server.use(
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "saved" } })),
    http.get("/api/auth/user-session", ({ request }) =>
      request.headers.get("Authorization") === "Bearer saved" ? json({ user: newbie }) : apiError(401, "Expired")),
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Log in" }));
  await screen.findByText("Home of newbie");
  expect(localStorage.getItem("sessionToken")).toBe("saved");
});

test("a registration survives a failed token write and retries only login", async () => {
  const created: unknown[] = [];
  server.use(
    http.post("/api/auth/register", async ({ request }) => {
      created.push(await request.json());
      return json(newbie, 201);
    }),
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "unsaved" } })),
    http.post("/api/auth/logout", () => new HttpResponse(null, { status: 205 })),
  );
  const denied = refuseTokenWrite();
  await register();
  expect(await screen.findByRole("alert")).toHaveTextContent(/storage/i);
  expect(screen.getByRole("status")).toHaveTextContent(/account created/i);
  expect(sessionStorage).toHaveLength(0);
  expect(screen.queryByLabelText("Email")).toBeNull();

  denied.mockRestore();
  server.use(
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "saved" } })),
    http.get("/api/auth/user-session", () => json({ user: newbie })),
  );
  await signIn();
  await screen.findByText("Home of newbie");
  expect(created).toHaveLength(1);
});

test("a late refusal from the previous account cannot cancel a pending login", async () => {
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  server.use(
    http.post("/api/auth/login", () => { started.resolve(); return pending.promise; }),
    http.get("/api/auth/user-session", () => json({ user: newbie })),
  );
  open("/login");
  await signIn();
  await started.promise;
  act(() => reportSessionRefused());
  pending.resolve(json({ user: newbie, session: { token: "fresh" } }));
  await screen.findByText("Home of newbie");
  expect(localStorage.getItem("sessionToken")).toBe("fresh");
});

test("finishing registration leaves another tab's session check running", async () => {
  const registration = Promise.withResolvers<Response>();
  const checking = Promise.withResolvers<void>();
  const session = Promise.withResolvers<Response>();
  server.use(
    http.post("/api/auth/register", () => registration.promise),
    http.get("/api/auth/user-session", () => { checking.resolve(); return session.promise; }),
  );
  await register();
  localStorage.setItem("sessionToken", "winner");
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "sessionToken" })); });
  await checking.promise;
  registration.resolve(json(newbie, 201));
  await screen.findByRole("region", { name: "Log in" });
  session.resolve(json({ user: testUser() }));
  await screen.findByText("Home of gm");
  expect(localStorage.getItem("sessionToken")).toBe("winner");
});

test.each([true, false])("another tab wins while login is pending, with storage event delivered = %s", async delivered => {
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const revoked: (string | null)[] = [];
  server.use(
    http.post("/api/auth/login", () => { started.resolve(); return pending.promise; }),
    http.post("/api/auth/logout", ({ request }) => {
      revoked.push(request.headers.get("Authorization"));
      return new HttpResponse(null, { status: 205 });
    }),
    http.get("/api/auth/user-session", ({ request }) =>
      request.headers.get("Authorization") === "Bearer winner" ? json({ user: testUser() }) : apiError(401, "Expired")),
  );
  open("/login");
  await signIn();
  await started.promise;
  localStorage.setItem("sessionToken", "winner");
  if (delivered) {
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "sessionToken" })); });
    await screen.findByText("Home of gm");
  }
  pending.resolve(json({ user: newbie, session: { token: "late" } }));
  await waitFor(() => expect(revoked).toEqual(["Bearer late"]));
  await screen.findByText("Home of gm");
  expect(localStorage.getItem("sessionToken")).toBe("winner");
});

test("a dropped session check retries the saved bearer without submitting credentials again", async () => {
  const checks: (string | null)[] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  server.use(
    http.post("/api/auth/login", () => json({ user: newbie, session: { token: "saved" } }), { once: true }),
    http.get("/api/auth/user-session", ({ request }) => {
      checks.push(request.headers.get("Authorization"));
      return checks.length === 1 ? HttpResponse.error() : json({ user: newbie });
    }),
  );
  open("/login");
  await signIn();
  const retry = await screen.findByRole("button", { name: /check again/i });
  expect(address()).toBe("Address /login");
  expect(localStorage.getItem("sessionToken")).toBe("saved");
  await userEvent.setup().click(retry);
  await screen.findByText("Home of newbie");
  expect(checks).toEqual(["Bearer saved", "Bearer saved"]);
});

async function register() {
  open(LINK);
  await submitRegistration();
}

async function submitRegistration(password = "secret") {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Username"), "newbie");
  await user.type(screen.getByLabelText("Email"), "newbie@example.test");
  await user.type(screen.getByLabelText("Password"), password);
  await user.type(screen.getByLabelText("Confirm Password"), password);
  await user.click(screen.getByRole("button", { name: "Register" }));
}

test("without a link there is no Register form and no way to one", async () => {
  open("/login");
  expect(await screen.findByRole("button", { name: "Log in" })).toBeInTheDocument();
  expect(screen.getByText(/Ask your GM for an invitation/)).toBeInTheDocument();
  expect(screen.queryByLabelText("Email")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("the code leaves the address, a reload keeps the form, and an account holder can log in instead", async () => {
  const user = userEvent.setup();
  const page = open(LINK);
  await waitFor(() => expect(address()).toBe("Address /login"));
  expect(screen.getByLabelText("Email")).toBeInTheDocument();

  page.unmount();
  open("/login");
  expect(await screen.findByLabelText("Email")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "I already have an account" }));
  expect(screen.getByRole("button", { name: "Log in" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Email")).toBeNull();
});

test("signed in already, the link only opens the app and nothing of it stays", async () => {
  localStorage.setItem("sessionToken", "kept");
  server.use(http.get("/api/auth/user-session", () => json({ user: newbie })));
  const page = open(LINK);
  await screen.findByText("Home of newbie");
  expect(address()).toBe("Address /");

  page.unmount();
  localStorage.clear();
  open("/login");
  expect(await screen.findByText(/Ask your GM for an invitation/)).toBeInTheDocument();
});

test("registering signs the player in and opens Home, with no role choice offered or sent", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.post("/api/auth/register", async ({ request }) => {
      bodies.push(await request.json());
      return json(newbie, 201);
    }),
    http.post("/api/auth/login", async ({ request }) => {
      bodies.push(await request.json());
      return json({ user: newbie, session: { token: "new", createdAt: "", expiresAt: "2999-01-01T00:00:00.000Z" } });
    }),
    http.get("/api/auth/user-session", () => json({ user: newbie })),
  );
  await register();

  await screen.findByText("Home of newbie");
  expect(localStorage.getItem("sessionToken")).toBe("new");
  expect(bodies).toEqual([
    { invitation: "the-code", username: "newbie", email: "newbie@example.test", password: "secret" },
    { username: "newbie", password: "secret" },
  ]);
});

test("a password below 6 characters is refused in the form, which says the minimum and sends nothing", async () => {
  let sent = 0;
  server.use(http.post("/api/auth/register", () => { sent += 1; return apiError(403, "Invitation expired"); }));
  open(LINK);
  expect(await screen.findByLabelText("Password")).toHaveAccessibleDescription("At least 6 characters.");
  await submitRegistration("12345");
  expect(await screen.findByRole("alert")).toHaveTextContent("Password must be at least 6 characters");
  expect(screen.getByRole("button", { name: "Register" })).toBeEnabled();
  expect(sent).toBe(0);
});

test("an account that was made but could not be signed in to says so and asks to log in", async () => {
  server.use(
    http.post("/api/auth/register", () => json(newbie, 201)),
    http.post("/api/auth/login", () => apiError(500, "Internal server error")),
  );
  await register();

  expect(await screen.findByRole("status")).toHaveTextContent("Account created. Log in to continue.");
  expect(screen.getByRole("button", { name: "Log in" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Email")).toBeNull();
});

test("a refused registration stays on the form and signs nobody in", async () => {
  let logins = 0;
  server.use(
    http.post("/api/auth/register", () => apiError(400, "User name newbie already exists")),
    http.post("/api/auth/login", () => { logins += 1; return apiError(401, "no"); }),
  );
  await register();

  expect(await screen.findByRole("alert")).toHaveTextContent("User name newbie already exists");
  await waitFor(() => expect(screen.getByLabelText("Username")).toBeEnabled());
  expect(screen.getByLabelText("Username")).toHaveValue("newbie");
  expect(logins).toBe(0);
});

test("a refused invitation goes, with the server's reason, and leaves the way to log in", async () => {
  server.use(http.post("/api/auth/register", () => apiError(403, "This invitation is no longer valid. Ask your GM for a new one.")));
  await register();

  expect(await screen.findByRole("alert")).toHaveTextContent("This invitation is no longer valid. Ask your GM for a new one.");
  expect(screen.getByRole("button", { name: "Log in" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Email")).toBeNull();
  expect(sessionStorage).toHaveLength(0);
});

test("with tab storage blocked the link leaves history and the open form keeps its code through corrections", async () => {
  const user = userEvent.setup();
  const bodies: unknown[] = [];
  server.use(http.post("/api/auth/register", async ({ request }) => {
    bodies.push(await request.json());
    return apiError(403, "Invitation expired");
  }));
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw new DOMException("Denied", "SecurityError");
  });
  open("/login");
  await go(LINK);
  expect(address()).toBe("Address /login");
  await user.type(screen.getByLabelText("Username"), "newbie");
  await user.type(screen.getByLabelText("Email"), "newbie@example.test");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.type(screen.getByLabelText("Confirm Password"), "secre");
  await user.click(screen.getByRole("button", { name: "Register" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/do not match/);
  expect(bodies).toEqual([]);
  await user.type(screen.getByLabelText("Confirm Password"), "t");
  await user.click(screen.getByRole("button", { name: "Register" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Invitation expired");
  expect(bodies).toEqual([expect.objectContaining({ invitation: "the-code" })]);
  expect(localStorage).toHaveLength(0);
  expect(screen.queryByText(/the-code/)).toBeNull();
  await go(-1);
  expect(screen.queryByLabelText("Email")).toBeNull();
});

test("a second invitation starts fresh and a failed save cannot bring back the first on reload", async () => {
  const first = Promise.withResolvers<Response>();
  const bodies: unknown[] = [];
  server.use(http.post("/api/auth/register", async ({ request }) => {
    bodies.push(await request.json());
    return bodies.length === 1 ? first.promise : apiError(400, "Name taken");
  }));
  const page = open(LINK);
  await submitRegistration();
  await waitFor(() => expect(bodies).toHaveLength(1));
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (this === sessionStorage) throw new DOMException(value, "QuotaExceededError");
    set.call(this, key, value);
  });
  await go("/login#invitation=second-code");
  first.resolve(apiError(403, "First invitation expired"));
  expect(address()).toBe("Address /login");
  expect(screen.getByLabelText("Username")).toHaveValue("");
  expect(screen.getByLabelText("Email")).toBeEnabled();
  await submitRegistration();
  expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
  expect(bodies).toEqual([
    expect.objectContaining({ invitation: "the-code" }),
    expect.objectContaining({ invitation: "second-code" }),
  ]);
  expect(screen.queryByText(/second-code/)).toBeNull();
  page.unmount();
  open("/login");
  expect(screen.queryByLabelText("Email")).toBeNull();
});
