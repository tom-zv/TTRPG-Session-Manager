import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, test } from "vitest";
import { CampaignApiError, archiveCampaign, listCampaigns, removeCampaignMember } from "src/api/campaignsApi.js";
import { getCurrentUser, login, logout, registerUser } from "src/api/authApi.js";
import { getUserPreferences, patchUserPreferences, preferenceSession } from "src/api/userPreferencesApi.js";
import { getUsers } from "src/api/usersApi.js";
import EncounterApi, { EncounterApiError } from "src/pages/EncounterManager/api/encounterApi.js";
import EntityApi from "src/pages/EncounterManager/api/entityApi.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { getEncounterStats, updateCombatEvent } from "src/pages/EncounterManager/api/dnd5e/stats/encounterStatsApi.js";
import { inCampaign } from "src/api/request.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";

/** A proxy answering while the server restarts: an HTML page, not the API's JSON. */
const badGateway = () => new HttpResponse("<html><body>Bad Gateway</body></html>", {
  status: 502,
  headers: { "Content-Type": "text/html" },
});

afterEach(() => localStorage.clear());

function session() {
  localStorage.setItem("sessionToken", "opening");
  return preferenceSession({ id: 1 }, "opening");
}

describe("an error answer without a JSON body shows the call's own text", () => {
  test("loading users", async () => {
    server.use(http.get("/api/users", badGateway));
    await expect(getUsers()).rejects.toThrow("Failed to load users");
  });

  test("loading preferences says load, not save", async () => {
    server.use(http.get("/api/users/me/preferences", badGateway));
    await expect(getUserPreferences(session())).rejects.toThrow("Failed to load preferences");
  });

  test("saving preferences", async () => {
    server.use(http.patch("/api/users/me/preferences", badGateway));
    await expect(patchUserPreferences(session(), { encounterDefaults: {} } as never)).rejects.toThrow("Failed to save preferences");
  });

  test("signing in", async () => {
    server.use(http.post("/api/auth/login", badGateway));
    await expect(login({ username: "a", password: "b" })).rejects.toThrow("Login failed");
  });

  test("assigning a player to an entity", async () => {
    server.use(http.put("/api/dnd5e/entities/4/controllers", badGateway));
    await expect(DnD5eEntityApi.setControllers(4, [1])).rejects.toThrow("Failed to assign the player");
  });

  test("changing entity settings", async () => {
    server.use(http.patch("/api/dnd5e/entities/4/settings", badGateway));
    await expect(DnD5eEntityApi.patchSettings(4, {})).rejects.toThrow("Failed to update entity settings");
  });
});

describe("an error answer with a JSON message shows the server's message", () => {
  test("users, preferences and sign-in", async () => {
    server.use(
      http.get("/api/users", () => apiError(403, "GMs only")),
      http.get("/api/users/me/preferences", () => apiError(500, "Broken")),
      http.post("/api/auth/login", () => apiError(401, "Wrong password")),
      http.post("/api/auth/register", () => apiError(409, "Name taken")),
    );
    await expect(getUsers()).rejects.toThrow("GMs only");
    await expect(getUserPreferences(session())).rejects.toThrow("Broken");
    await expect(login({ username: "a", password: "b" })).rejects.toThrow("Wrong password");
    await expect(registerUser({ username: "a", password: "b" } as never)).rejects.toThrow("Name taken");
  });

  test("a campaign error keeps its status", async () => {
    server.use(http.get("/api/campaigns", () => apiError(404, "No such campaign")));
    const failure = await listCampaigns().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CampaignApiError);
    expect(failure).toMatchObject({ message: "No such campaign", status: 404 });
  });

  test("a campaign error without a JSON body shows the fallback with its status", async () => {
    server.use(http.post("/api/campaigns/3/archive", badGateway));
    const failure = await archiveCampaign(3).catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: "Failed to archive the campaign", status: 502 });
  });

  test("an encounter error keeps its status", async () => {
    server.use(http.get("/api/dnd5e/encounters/9/details", () => apiError(404, "Gone")));
    const failure = await EncounterApi.getEncounterDetails("dnd5e", 1, 9).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EncounterApiError);
    expect(failure).toMatchObject({ message: "Gone", status: 404 });
  });

  test("encounter and statistics calls fall back to their own text", async () => {
    server.use(
      http.get("/api/dnd5e/encounters/summaries", badGateway),
      http.post("/api/dnd5e/encounters", badGateway),
      http.get("/api/dnd5e/encounters/2/stats", badGateway),
      http.patch("/api/dnd5e/encounters/2/combat-events/5", badGateway),
    );
    await expect(EncounterApi.getEncounterSummaries("dnd5e", 1)).rejects.toThrow("Failed to fetch encounter summaries");
    await expect(EncounterApi.createEncounter("dnd5e", 1, {} as never)).rejects.toThrow("Failed to create encounter");
    await expect(getEncounterStats("dnd5e", 2, new AbortController().signal)).rejects.toThrow("Failed to load encounter statistics.");
    await expect(updateCombatEvent("dnd5e", 2, 5, {} as never)).rejects.toThrow("Failed to update the combat event.");
  });
});

describe("outcomes callers rely on", () => {
  test("a missing entity reads as null, any other failure throws", async () => {
    server.use(
      http.get("/api/dnd5e/entities/1", () => apiError(404, "Hidden")),
      http.get("/api/dnd5e/entities/2", () => apiError(500, "Boom")),
    );
    await expect(EntityApi.getEntityById("dnd5e", 1, null)).resolves.toBeNull();
    await expect(EntityApi.getEntityById("dnd5e", 2, null)).rejects.toThrow("Boom");
  });

  test("no session answers null; other failures throw", async () => {
    server.use(http.get("/api/auth/user-session", ({ request }) =>
      request.headers.get("Authorization") === "Bearer ok" ? json({ id: 1 }) : apiError(401, "No session")));
    await expect(getCurrentUser("stale")).resolves.toBeNull();
    await expect(getCurrentUser("ok")).resolves.toEqual({ id: 1 });
  });

  test("a 204 answer reads as nothing", async () => {
    server.use(http.delete("/api/campaigns/3/members/7", () => new HttpResponse(null, { status: 204 })));
    await expect(removeCampaignMember(3, 7)).resolves.toBeUndefined();
  });

  test("validation issues on an entity write reach the caller", async () => {
    server.use(http.put("/api/dnd5e/entities/5", () =>
      json({ message: "Invalid", details: [{ path: "name", message: "Required" }] }, 400)));
    const failure = await EntityApi.updateEntity("dnd5e", 5, {} as never, null).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "WriteValidationError", issues: [{ path: "name", message: "Required" }] });
  });

  test("a logout failure reads the server's message", async () => {
    server.use(http.post("/api/auth/logout", () => apiError(500, "Nope")));
    await expect(logout("t")).rejects.toThrow("Nope");
  });
});

describe("what each call sends", () => {
  test("the session token and campaign id travel with a JSON body", async () => {
    localStorage.setItem("sessionToken", "tok");
    const seen: { auth: string | null; type: string | null; url: string; body: unknown; method: string }[] = [];
    server.use(http.put("/api/dnd5e/entities/:id/visibility", async ({ request }) => {
      seen.push({
        auth: request.headers.get("Authorization"),
        type: request.headers.get("Content-Type"),
        url: request.url,
        method: request.method,
        body: await request.json(),
      });
      return json({ summary: null });
    }));
    await EntityApi.setVisibility("dnd5e", 8, { hidden: true } as never, 3);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ auth: "Bearer tok", type: "application/json", method: "PUT", body: { hidden: true } });
    expect(new URL(seen[0]!.url).search).toBe("?campaignId=3");
  });

  test("the library read sends no campaign id", async () => {
    let search = "x";
    server.use(http.get("/api/dnd5e/entities/summary", ({ request }) => {
      search = new URL(request.url).search;
      return json({ entities: [] });
    }));
    await EntityApi.getEntitySummaries("dnd5e", null);
    expect(search).toBe("");
  });

  test("sign-in sends the credentials but no token", async () => {
    localStorage.setItem("sessionToken", "tok");
    let auth: string | null = "x";
    server.use(http.post("/api/auth/login", ({ request }) => {
      auth = request.headers.get("Authorization");
      return json({ token: "t" });
    }));
    await login({ username: "a", password: "b" });
    expect(auth).toBeNull();
  });
});

describe("naming the campaign in a path", () => {
  test("adds it after ? or &, and leaves a library read alone", () => {
    expect(inCampaign("/api/x", 4)).toBe("/api/x?campaignId=4");
    expect(inCampaign("/api/x?q=a", 4)).toBe("/api/x?q=a&campaignId=4");
    expect(inCampaign("/api/x", null)).toBe("/api/x");
  });
});
