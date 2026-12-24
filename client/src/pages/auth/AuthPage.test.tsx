import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { Route, Routes } from "react-router-dom";
import { expect, test } from "vitest";
import { AuthProvider, useAuth } from "src/app/contexts/AuthContext.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import AuthPage from "./AuthPage.js";

const newbie = testUser({ id: 5, username: "newbie", isGm: false });
const Home = () => <p>Home of {useAuth().currentUser?.username}</p>;

async function register() {
  const user = userEvent.setup();
  renderWithProviders(<AuthProvider><Routes>
    <Route path="/login" element={<AuthPage />} />
    <Route path="/" element={<Home />} />
  </Routes></AuthProvider>, { route: "/login" });
  await user.click(await screen.findByRole("tab", { name: "Register" }));
  await user.type(screen.getByLabelText("Username"), "newbie");
  await user.type(screen.getByLabelText("Email"), "newbie@example.test");
  await user.type(screen.getByLabelText("Password"), "secret");
  await user.type(screen.getByLabelText("Confirm Password"), "secret");
  await user.click(screen.getByRole("button", { name: "Register" }));
}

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
    { username: "newbie", email: "newbie@example.test", password: "secret" },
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
  expect(screen.getByRole("tab", { name: "Log in" })).toHaveAttribute("aria-selected", "true");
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
