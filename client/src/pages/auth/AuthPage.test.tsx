import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuthProvider, useAuth } from "src/app/contexts/AuthContext.js";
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

async function register() {
  open(LINK);
  await submitRegistration();
}

async function submitRegistration() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Username"), "newbie");
  await user.type(screen.getByLabelText("Email"), "newbie@example.test");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.type(screen.getByLabelText("Confirm Password"), "secret");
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
