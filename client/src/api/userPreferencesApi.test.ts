import { QueryClient } from "@tanstack/react-query";
import { http } from "msw";
import { afterEach, expect, test } from "vitest";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { getUserPreferences, preferenceSession, preferencesQuery, saveUserPreferences } from "./userPreferencesApi.js";

afterEach(() => localStorage.clear());

test("a stale query cannot read a replacement login, even for the same account", async () => {
  const seen: string[] = [];
  server.use(http.get("/api/users/me/preferences", ({ request }) => {
    seen.push(request.headers.get("Authorization")!);
    return json({ preferences: { feedback: { sound: true } } });
  }));
  const opening = preferenceSession({ id: 1 }, "old");
  const current = preferenceSession({ id: 1 }, "new");
  localStorage.setItem("sessionToken", "new");
  await expect(getUserPreferences(opening)).rejects.toThrow(/session changed/i);
  expect(opening.queryKey).not.toEqual(current.queryKey);
  expect(await getUserPreferences(current)).toEqual({ feedback: { sound: true } });
  expect(seen).toEqual(["Bearer new"]);
});

test("a session is one per account, token and role, however often it is checked", () => {
  const scope = (id: number, token: string, isGm = false) => preferenceSession({ id, isGm }, token).scope;
  const first = scope(41, "a");
  expect(scope(41, "a")).toBe(first);
  expect(new Set([first, scope(42, "a"), scope(41, "a", true), scope(41, "b")]).size).toBe(4);
});

test.each(["GET", "PATCH"])("an in-flight %s cannot populate preferences after a session switch", async method => {
  const client = new QueryClient();
  const session = preferenceSession({ id: 1 }, "opening");
  localStorage.setItem("sessionToken", "opening");
  let authorization: string | null = null;
  server.use(http.all("/api/users/me/preferences", ({ request }) => {
    authorization = request.headers.get("Authorization");
    localStorage.setItem("sessionToken", "other");
    return json({ preferences: { feedback: { sound: true } } });
  }));
  const result = method === "GET"
    ? client.fetchQuery(preferencesQuery(session))
    : saveUserPreferences(client, session, { feedback: { sound: true } });
  await expect(result).rejects.toThrow(/session changed/i);
  expect(authorization).toBe("Bearer opening");
  expect(client.getQueryData(session.queryKey)).toBeUndefined();
});
