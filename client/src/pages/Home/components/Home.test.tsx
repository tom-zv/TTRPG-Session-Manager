import { Suspense } from "react";
import { BrowserRouter, useLocation } from "react-router-dom";
import { SessionResumeProvider } from "src/app/contexts/SessionResumeContext.js";
import { AuthProvider, useAuth } from "src/app/contexts/AuthContext.js";
import { NOTE_KEYS } from "src/pages/Notes/api/query/keys.js";
import { draftRecoveryStore } from "src/pages/Notes/services/draftRecovery.js";
import { loadWorkspace, saveWorkspace } from "src/pages/Notes/services/savedWorkspace.js";
import { TOP_POSITION } from "src/pages/Notes/services/workspaceState.js";
import { Notes } from "src/pages/Notes/components/Notes.js";
import { sessionNoteOf, setSessionNote } from "src/pages/Notes/services/sessionNote.js";
import { noteText, setNoteText } from "src/test/noteText.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteMoveOperationDTO } from "shared/DTO/notes/types.js";
import type { CampaignDTO, CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { writeLastCampaign } from "src/app/campaignSelection.js";
import { CampaignSelectionProvider, useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { createTestQueryClient, renderWithProviders, testUser } from "src/test/render.js";
import { currentHash, currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { EncounterListView, useEncounterListPlace } from "src/pages/EncounterManager/components/EncounterListView/EncounterListView.js";
import { Home } from "./Home.js";

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "Embers of an old war", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 12, name: "Brine", description: "", driveUrl: null, archived: false };

const summary = (id: number, name: string, createdAt: string, status: DnD5eEncounterSummary["status"]): DnD5eEncounterSummary => ({
  id, campaignId: ashes.id, name, system: "dnd5e", description: "", status, location: "", difficulty: "medium",
  createdAt, entityCount: 3,
});
const ford = summary(101, "Ambush at the ford", "2026-11-01T00:00:00.000Z", "active");
const crypt = summary(102, "The sunken crypt", "2026-11-20T00:00:00.000Z", "planned");
const shown: CurrentEncounterDTO = {
  id: ford.id, system: "dnd5e", campaignId: ashes.id, name: ford.name, description: "", location: "Riverside",
  difficulty: "medium", status: "active", createdAt: ford.createdAt,
};

const emptyStats = (campaign: CampaignDTO): CampaignCombatStats => ({
  campaignId: campaign.id,
  campaignName: campaign.name,
  encountersCompleted: 0,
  totalRounds: 0,
  includesRunning: false,
  partyStats: [], combatants: [],
  enemySummary: { totalDamageDealt: 0, totalDamageTaken: 0, totalKilled: 0, topThreats: [] },
  encounterTimeline: [],
  attribution: { totalDamageEvents: 0, attributedDamageEvents: 0, environmentDamageEvents: 0, unattributedDamageEvents: 0, coveragePercent: 100 },
});

let campaigns: CampaignDTO[];
let current: CurrentEncounterDTO | null;

beforeEach(() => {
  campaigns = [ashes];
  current = shown;
  server.use(
    http.get("/api/campaigns", () => json({ campaigns })),
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: current })),
    http.get("/api/campaigns/:id/members", () => json({ members: [{ userId: 2, username: "rowan", addedAt: "2026-11-01T00:00:00.000Z" }] })),
    http.get(`/api/campaigns/${ashes.id}/stats`, () => json(emptyStats(ashes))),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [ford, crypt] })),
  );
});

const renderHome = () =>
  renderWithProviders(
    <CampaignSelectionProvider userId={gm.id}><SessionResumeProvider><Home /></SessionResumeProvider></CampaignSelectionProvider>,
    { route: "/", user: gm, sessionToken: "gm-token" },
  );

describe("Home backup warning", () => {
  const day = 24 * 60 * 60 * 1000;
  const failure = { failedAt: "2026-12-01T00:00:00Z", message: "Disk full." };

  test("an overdue backup warns even without an error and a new visit checks for recovery", async () => {
    let age = 3 * day;
    server.use(http.get("/api/backups/status", () => json({ completeAgeMs: age, lastFailure: null })));
    const { queryClient } = renderWithProviders(<><Home /><RouterProbe /></>, { user: gm, campaigns: [ashes] });
    expect(await screen.findByText(/No complete database backup for 3 days/)).toBeVisible();
    expect(screen.queryByText(/Last attempt failed/)).toBeNull();
    await go("/notes");
    age = 2 * day;
    await go("/");
    await screen.findByText("rowan");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(/No complete database backup/)).toBeNull();
  });

  test("with no complete set, a failed attempt explains the problem even without a campaign", async () => {
    campaigns = [];
    server.use(http.get("/api/backups/status", () => json({ completeAgeMs: null, lastFailure: failure })));
    renderHome();
    expect(await screen.findByText(/No complete database backup was found.*Disk full/)).toBeVisible();
  });

  test("an overdue copy alone warns and its external reason stays plain text", async () => {
    const copyWarning = "Backups have not been copied off this server for 5 days. Last attempt failed: <b>Offline</b>";
    server.use(http.get("/api/backups/status", () => json({ completeAgeMs: 0, copyWarning })));
    renderHome();
    expect(await screen.findByText(copyWarning)).toBeVisible();
  });

  test("a sharp size drop warns even with a fresh complete backup", async () => {
    server.use(http.get("/api/backups/status", () => json({
      completeAgeMs: 0, lastFailure: null, sizeWarning: "The newest backup is under half the size of the one before.",
    })));
    renderHome();
    expect(await screen.findByText(/under half/)).toBeVisible();
    expect(screen.queryByText(/No complete database backup/)).toBeNull();
  });

  test("the GM sees a skipped backup even if it was the only file", async () => {
    server.use(http.get("/api/backups/status", () => json({
      completeAgeMs: null, lastFailure: null, sizeWarning: null, inspectionWarning: "A backup is dated in the future.",
    })));
    renderHome();
    expect(await screen.findByText(/dated in the future/)).toBeVisible();
  });

  test("a player never requests the GM's backup status", async () => {
    const read = vi.fn(() => json({ completeAgeMs: 3 * day, lastFailure: failure }));
    server.use(http.get("/api/backups/status", read));
    renderWithProviders(<Home />, { user: testUser({ isGm: false }), campaigns: [ashes] });
    await screen.findByText("rowan");
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByText(/Disk full/)).toBeNull();
  });
});

describe("GM home", () => {
  test("a failed campaign read offers one keyboard retry and restores the stored campaign and overview", async () => {
    const user = userEvent.setup();
    writeLastCampaign(gm.id, ashes.id);
    const retry = Promise.withResolvers<void>();
    let reads = 0;
    server.use(http.get("/api/campaigns", async () => {
      reads += 1;
      if (reads === 1) return apiError(500, "Database away");
      await retry.promise;
      return json({ campaigns: [brine, ashes] });
    }));
    renderHome();

    const expectNoPrompt = () => {
      expect(screen.queryByRole("heading", { name: /No campaign/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/Pick a campaign/)).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Choose|Create/ })).not.toBeInTheDocument();
    };
    expect(await screen.findByRole("alert")).toHaveTextContent(/campaigns/i);
    expectNoPrompt();
    expect(screen.queryByText("Resume session note")).toBeNull();
    const sections = within(screen.getByRole("list", { name: "Sections" }));
    expect(sections.getAllByRole("link").map(link => link.getAttribute("href")))
      .toEqual(["/sound-manager", "/encounter-manager", "/compendium"]);
    const button = screen.getByRole("button", { name: "Try again" });
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.dblClick(button);
    expectNoPrompt();
    expect(screen.queryByRole("region", { name: "Shown to players" })).not.toBeInTheDocument();

    retry.resolve();
    expect(await screen.findByRole("heading", { name: ashes.name })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Resume" })).toHaveAttribute("href", "/encounter-manager/11/101");
    expect(await screen.findByText("rowan")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await resume()).toBeEnabled();
    expect(reads).toBe(2);
  });

  test("a failed campaign refresh keeps the selected campaign and its overview", async () => {
    const { queryClient } = renderHome();
    await screen.findByRole("link", { name: "Resume" });
    server.use(http.get("/api/campaigns", () => apiError(500, "Database away")));
    await act(async () => {
      await expect(queryClient.refetchQueries({ queryKey: CAMPAIGN_KEYS.list(gm.id) }, { throwOnError: true }))
        .rejects.toThrow("Database away");
    });
    expect(screen.getByRole("heading", { name: ashes.name })).toBeInTheDocument();
    expect(await resume()).toBeEnabled();
    expect(screen.getByRole("link", { name: "Resume" })).toHaveAttribute("href", "/encounter-manager/11/101");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("with no campaign selected, it offers to choose one instead of campaign details", async () => {
    campaigns = [ashes, brine];
    renderHome();
    expect(await screen.findByRole("heading", { name: "No campaign selected" })).toBeInTheDocument();
    expect(screen.queryByText("Resume session note")).toBeNull();
    expect(screen.getByRole("link", { name: "Choose a campaign" })).toHaveAttribute("href", "/campaigns");
    expect(screen.queryByRole("heading", { name: "Shown to players" })).not.toBeInTheDocument();
  });

  test("without any campaign, it offers to create the first one", async () => {
    campaigns = [];
    renderHome();
    expect(await screen.findByRole("link", { name: "Create a campaign" })).toHaveAttribute("href", "/campaigns");
  });

  test("the encounter players see links back into it, and a running one reads as resumable", async () => {
    renderHome();
    expect(await screen.findByRole("heading", { level: 1, name: "Ashes" })).toBeInTheDocument();
    const spotlight = screen.getByRole("region", { name: "Shown to players" });
    expect(await within(spotlight).findByText("Ambush at the ford")).toBeInTheDocument();
    expect(within(spotlight).getByRole("link", { name: "Resume" })).toHaveAttribute("href", "/encounter-manager/11/101");
  });

  test("when players wait for a first encounter, it says so", async () => {
    current = null;
    renderHome();
    const spotlight = await screen.findByRole("region", { name: "Shown to players" });
    expect(await within(spotlight).findByText(/No encounter yet/)).toBeInTheDocument();
    expect(within(spotlight).queryByRole("link")).not.toBeInTheDocument();
  });

  test("deleting a completed encounter refreshes combat highlights on the mounted Home page", async () => {
    installLayoutApis();
    let deleted = false;
    server.use(
      http.get("/api/campaigns/:id/stats", () => json({
        encountersCompleted: deleted ? 0 : 1,
        encounterTimeline: deleted ? [] : [{ partyDamageDealt: 14, partyDowns: 0 }],
        partyStats: [], combatants: [],
      })),
      http.get("/api/dnd5e/encounters/:id/lifecycle", () => json({
        encounterId: ford.id, campaignId: ashes.id, name: ford.name, phase: "ended", action: "deleteEncounter",
        selected: null, sheets: [], review: "delete",
      })),
      http.delete("/api/dnd5e/encounters/:id", () => {
        deleted = true;
        return json({ success: true });
      }),
    );
    const List = () => (
      <EncounterListView campaign={ashes} place={useEncounterListPlace()}
        list={{ summaries: { status: "ready", encounters: [{ ...ford, phase: "running" }] }, selection: { status: "waiting" }, retry: async () => {} }}
        system="dnd5e" isGm showStats={false} setSystem={vi.fn()} onOpen={vi.fn()} />
    );
    renderWithProviders(
      <><Home /><List /></>,
      { route: "/", user: gm, campaigns: [ashes], sessionToken: "gm-token" },
    );
    const highlights = within(await screen.findByRole("region", { name: "Combat highlights" }));
    expect(await highlights.findByText("14")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `More actions for ${ford.name}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete encounter…" }));
    await screen.findByText(/It disappears from Past fights/);
    fireEvent.click(screen.getByRole("button", { name: "Delete encounter" }));
    await waitFor(() => expect(highlights.getAllByText("0")).toHaveLength(3));
  });

  test("recent encounters are listed newest first, each opening its encounter", async () => {
    renderHome();
    const recent = await screen.findByRole("region", { name: "Recent encounters" });
    const links = await within(recent).findAllByRole("link", { name: /ford|crypt/ });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/encounter-manager/11/102", "/encounter-manager/11/101"]);
    expect(within(recent).getByRole("link", { name: "All encounters" })).toHaveAttribute("href", "/encounter-manager/11");
  });
});

describe("returning to Home", () => {
  afterEach(() => onlineManager.setOnline(true));

  const spotlight = () => within(screen.getByRole("region", { name: "Shown to players" }));
  const pressR = () => act(async () => { fireEvent.keyDown(document.body, { key: "r" }); });

  /** Reads `cached`, leaves for another section, and returns to a current encounter answered by `next`. */
  async function returnTo(cached: CurrentEncounterDTO | null, next: () => Response | Promise<Response>, online = true) {
    current = cached;
    renderWithProviders(
      <KeyboardShortcutsProvider>
        <CampaignSelectionProvider userId={gm.id}><SessionResumeProvider><Home /></SessionResumeProvider></CampaignSelectionProvider>
        <RouterProbe />
      </KeyboardShortcutsProvider>,
      { route: "/", user: gm, sessionToken: "gm-token" },
    );
    await screen.findByText(cached ? cached.name : /No encounter yet/, { selector: "section[aria-labelledby=home-current-encounter] *" });
    await go("/notes");
    server.use(http.get("/api/campaigns/:id/current-encounter", next));
    act(() => onlineManager.setOnline(online));
    await go("/");
    await screen.findByRole("region", { name: "Shown to players" });
  }
  /** Neither the earlier answer nor its shortcut is offered. */
  const expectUnconfirmed = async () => {
    expect(spotlight().queryByText(shown.name)).not.toBeInTheDocument();
    expect(spotlight().queryByText(/No encounter yet/)).not.toBeInTheDocument();
    expect(spotlight().queryByRole("link")).not.toBeInTheDocument();
    await pressR();
    expect(currentUrl()).toBe("/");
  };
  const mine = { ...shown, id: 102, name: "Copper Mine" };

  test.each([{ was: "a fight", cached: shown }, { was: "a wait", cached: null }])(
    "$was from the last visit is not shown or opened by R until the new read answers", async ({ cached }) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      await returnTo(cached, async () => { await promise; return json({ encounter: mine }); });
      await expectUnconfirmed();
      resolve();
      expect(await spotlight().findByText("Copper Mine")).toBeInTheDocument();
      await pressR();
      expect(currentUrl()).toBe("/encounter-manager/11/102");
    });

  test.each([{ was: "a fight", cached: shown }, { was: "a wait", cached: null }])(
    "$was from the last visit stays unconfirmed while offline", async ({ cached }) => {
      await returnTo(cached, () => json({ encounter: mine }), false);
      await expectUnconfirmed();
      act(() => onlineManager.setOnline(true));
      expect(await spotlight().findByText("Copper Mine")).toBeInTheDocument();
    });

  test("after a failed read the alert stands alone and R does not open the earlier fight", async () => {
    await returnTo(shown, () => apiError(500, "Database is down"));
    expect(await spotlight().findByRole("alert")).toHaveTextContent("Could not load the current encounter.");
    await expectUnconfirmed();
  });
});

const scope = { accountId: "1", vaultId: "fixture-vault" };
const target = "Session + 3.md";
const destination = "/notes?" + new URLSearchParams({ note: target });
const resume = () => screen.findByRole("button", { name: "Resume session note" });

function SwitchScope() {
  const { select } = useCampaignSelection();
  const { login, logout, currentUser } = useAuth();
  return <>
    <button onClick={() => select(ashes.id)}>Choose Ashes</button>
    <button onClick={() => select(brine.id)}>Choose Brine</button>
    <button onClick={() => void login({ username: "", password: "" })}>Change account</button>
    <button onClick={() => void logout()}>Sign out</button>
    <span>{currentUser?.username ?? "Signed out"}</span>
  </>;
}

const together = (mounted: boolean) => (
  <KeyboardShortcutsProvider>
    <SessionResumeProvider><Home />{mounted && <Notes />}<RouterProbe /><SwitchScope /></SessionResumeProvider>
  </KeyboardShortcutsProvider>
);

function siblings(route = "/", mounted = true, bookmark: string | null = target) {
  installLayoutApis();
  installMatchMedia(1280);
  if (bookmark) setSessionNote(scope, ashes.id, bookmark);
  const saves: string[] = [];
  const reads: string[] = [];
  server.use(
    http.get("/api/notes/tree", () => json({
      configured: true, vaultId: scope.vaultId, notes: [target, "Other.md"].map(path => ({ path })), assets: [], truncated: false,
    })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      reads.push(path);
      return json({ path, content: "Text of " + path, hash: "hash-1" });
    }),
    http.put("/api/notes/note", ({ request }) => {
      saves.push(request.url);
      return apiError(500, "Unexpected save");
    }),
  );
  const view = renderWithProviders(
    together(mounted),
    { route, user: gm, campaigns: [ashes] },
  );
  return { ...view, saves, reads };
}

test("Resume session note selects the dirty sibling pane without replacing the active file", async () => {
  localStorage.setItem("ttrpg:notes:autosave", "off");
  const { saves } = siblings(destination);
  await screen.findByText("Text of " + target);
  fireEvent.click(screen.getByRole("button", { name: "Split pane right" }));
  const right = within(await screen.findByRole("region", { name: "Pane 2" }));
  fireEvent.click(await right.findByRole("button", { name: "Edit" }));
  const field = await right.findByRole("textbox", { name: "Note text" });
  await act(async () => setNoteText(field, "Pending edit"));
  const left = within(screen.getByRole("region", { name: "Pane 1" }));
  fireEvent.click(left.getByRole("tab"));
  fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: "Other" }));
  await left.findByText("Text of Other.md");
  await go("/?from=another");
  fireEvent.click(await resume());
  await waitFor(() => expect(currentUrl()).toBe(destination));
  expect(noteText(right.getByRole("textbox", { name: "Note text" }))).toBe("Pending edit");
  expect(left.getByText("Text of Other.md")).toBeVisible();
  expect(saves).toEqual([]);
  await go(-1);
  expect(currentUrl()).toBe("/?from=another");
  await go(1);
  expect(currentUrl()).toBe(destination);
});

function savedReader() {
  const tab = (path: string) => ({ path, position: TOP_POSITION, back: [], forward: [] });
  saveWorkspace(scope, {
    version: 1, activePane: 0, recent: [],
    panes: [
      { width: 55, activeTab: 0, tabs: [tab("Other.md")] },
      { width: 45, activeTab: 0, tabs: [tab("Other.md"), { ...tab(target), fragment: "Day 2" }] },
    ],
  });
}

test.each(["tree", "operations"])("Late Notes restores the saved sibling once while %s refreshes last", async last => {
  current = null;
  savedReader();
  const view = siblings("/?ignore=yes", false);
  const user = userEvent.setup();
  const button = await resume();
  button.focus();
  await user.keyboard("{Enter}");
  expect(button).toBeDisabled();
  const delayed = Promise.withResolvers<void>();
  let calls = 0;
  server.use(http.get("/api/notes/" + last, async () => {
    if (++calls > 1) await delayed.promise;
    return json(last === "tree"
      ? { configured: true, vaultId: scope.vaultId, notes: [target, "Other.md"].map(path => ({ path })), assets: [], truncated: false }
      : { vaultId: scope.vaultId, operation: null, setupProblems: [], trashProblems: [], mover: "obsidian" });
  }));
  view.rerender(together(true));
  const pane = within(await screen.findByRole("region", { name: "Pane 2" }));
  await pane.findByText("Text of " + target);
  await waitFor(() => expect(calls).toBeGreaterThan(1));
  expect(currentUrl()).toBe(destination);
  expect(currentHash()).toBe("#Day 2");
  delayed.resolve();
  await waitFor(() => expect(view.queryClient.isFetching({ queryKey: NOTE_KEYS.all })).toBe(0));
  expect(pane.getByRole("tab", { selected: true })).toHaveTextContent("Session + 3");
  expect(screen.getAllByRole("tab")).toHaveLength(3);
});

test.each(["copy", "saved reader", "malformed"])("Recovery stays manual with a %s and no live draft", async kind => {
  if (kind === "saved reader") savedReader();
  if (kind === "malformed") localStorage.setItem("ttrpg:notes:draft:v1:1:fixture-vault:d", "{");
  else draftRecoveryStore.checkpoint({
    ...scope, draftId: "d", path: target, draft: "Pending", saved: "Disk", baseHash: "hash", revision: 1, updatedAt: 1,
  });
  const { queryClient, reads } = siblings();
  fireEvent.click(await resume());
  expect(await screen.findByRole("alert")).toHaveTextContent(/recovery/i);
  expect(currentUrl()).toBe("/");
  expect(queryClient.getQueryData(NOTE_KEYS.tree())).toBeUndefined();
  expect(queryClient.getQueryData(NOTE_KEYS.operations())).toBeUndefined();
  expect(reads).toEqual([]);
  expect(localStorage.getItem("ttrpg:notes:draft:v1:1:fixture-vault:d")).not.toBeNull();
});

test.each(["campaign", "account", "logout", "departure", "unmount", "bookmark"])("A late read cannot navigate after %s changes", async kind => {
  campaigns = [ashes, brine];
  writeLastCampaign(gm.id, ashes.id);
  const view = siblings();
  const next = testUser({ id: 2, username: "new-gm" });
  const signedIn = () => json({ user: next, session: { token: "two", createdAt: next.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } });
  const delayed = Promise.withResolvers<void>();
  let calls = 0;
  server.use(
    http.get("/api/campaigns/12/stats", () => json(emptyStats(brine))),
    http.post("/api/auth/logout", () => json({})),
    http.post("/api/auth/login", signedIn),
    http.get("/api/notes/operations", async () => {
      calls++;
      await delayed.promise;
      return json({ vaultId: scope.vaultId, operation: null, setupProblems: [], trashProblems: [] });
    }),
  );
  const button = await resume();
  expect(calls).toBe(0);
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button).toBeDisabled();
  await waitFor(() => expect(calls).toBe(1));
  if (kind === "campaign") {
    fireEvent.click(screen.getByText("Choose Brine"));
    await screen.findByRole("heading", { name: brine.name });
    fireEvent.click(screen.getByText("Choose Ashes"));
    await screen.findByRole("heading", { name: ashes.name });
  } else if (kind === "account") {
    server.use(http.get("/api/auth/user-session", signedIn));
    fireEvent.click(screen.getByText("Change account"));
    await screen.findByText("new-gm");
  } else if (kind === "logout") {
    fireEvent.click(screen.getByText("Sign out"));
    await screen.findByText("Signed out");
  } else if (kind === "departure") {
    await go("/campaigns");
    await go(-1);
  } else if (kind === "unmount") view.unmount();
  else setSessionNote(scope, ashes.id, "Other.md");
  await act(async () => { delayed.resolve(); await delayed.promise; });
  if (kind === "bookmark") await screen.findByRole("alert");
  expect(screen.queryByText(/session note changed/i) !== null).toBe(kind === "bookmark");
  expect(screen.queryByText("Checking Notes…")).toBeNull();
  expect(currentUrl()).toBe("/");
  expect(view.queryClient.getQueryData(NOTE_KEYS.tree())).toBeUndefined();
  expect(view.reads).toEqual([]);
  expect(calls).toBe(1);
});

test("A vault mismatch leaves the active tab alone and retry reads only the verified file", async () => {
  const { reads, queryClient } = siblings("/notes?note=Other.md");
  await screen.findByText("Text of Other.md");
  await go("/");
  reads.length = 0;
  const previous = queryClient.getQueryData(NOTE_KEYS.tree());
  server.use(http.get("/api/notes/operations", () => json({
    vaultId: "elsewhere", operation: null, setupProblems: [], trashProblems: [],
  }), { once: true }));
  fireEvent.click(await resume());
  expect(await screen.findByRole("alert")).toHaveTextContent(/vault changed/i);
  expect(queryClient.getQueryData(NOTE_KEYS.tree())).toBe(previous);
  expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Other");
  expect(reads).toEqual([]);
  fireEvent.click(await resume());
  await screen.findByText("Text of " + target);
  expect(currentUrl()).toBe(destination);
  expect(new Set(reads)).toEqual(new Set([target]));
  expect(screen.getAllByRole("tab")).toHaveLength(2);
});

test("A matching path in a new vault never displays old text or a late previous response", async () => {
  const { queryClient } = siblings(destination);
  await screen.findByText("Text of " + target);
  await go("/");
  const old = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<void>();
  const oldRead = async () => { await old.promise; return { path: target, content: "Late old text", hash: "old" }; };
  const previous = queryClient.fetchQuery({
    queryKey: NOTE_KEYS.note(target),
    queryFn: oldRead,
    staleTime: 0,
  }).catch(() => {});
  const vaultId = "new-vault";
  setSessionNote({ ...scope, vaultId }, ashes.id, target);
  const actions: string[] = [];
  server.use(
    http.get("/api/notes/tree", () => json({ configured: true, vaultId, notes: [{ path: target }], assets: [], truncated: false })),
    http.get("/api/notes/operations", () => json({ vaultId, operation: null, setupProblems: [], trashProblems: [] })),
    http.get("/api/notes/note", async () => {
      await fresh.promise;
      return json({ path: target, content: "New text\n\n%%ttrpg Creak :: sfx:41%%", hash: "new" });
    }),
    http.all("/api/audio/*", ({ request }) => { actions.push(request.url); return json([]); }),
  );
  fireEvent.click(await resume());
  await waitFor(() => expect(currentUrl()).toBe(destination));
  expect(screen.queryByText("Text of " + target)).toBeNull();
  fresh.resolve();
  await screen.findByText("New text");
  await act(async () => { old.resolve(); await previous; });
  expect(screen.getByText("New text")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit action Creak" })).toBeInTheDocument();
  expect(actions).toEqual([]);
});

test("A session note in another vault never falls back to the no-campaign choice", async () => {
  setSessionNote({ ...scope, vaultId: "elsewhere" }, ashes.id, "Private.md");
  setSessionNote(scope, null, target);
  setSessionNote(scope, brine.id, target);
  setSessionNote({ ...scope, accountId: "2" }, ashes.id, target);
  const { reads } = siblings("/", true, null);
  fireEvent.click(await resume());
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/another vault/i);
  expect(alert).not.toHaveTextContent(/Private/);
  expect(currentUrl()).toBe("/");
  expect(reads).toEqual([]);
});

test("A verified move updates the choice and reads only the destination, even after a failed preflight", async () => {
  localStorage.setItem("ttrpg:notes:recent", JSON.stringify(["Other.md"]));
  const { reads } = siblings("/", true, "Old.md");
  server.use(
    http.get("/api/notes/tree", () => apiError(500, "Offline"), { once: true }),
    http.get("/api/notes/operations", () => json({
      vaultId: scope.vaultId, setupProblems: [], trashProblems: [], mover: "obsidian",
      operation: {
        id: "move", kind: "move", state: "verified", phase: null, filesDone: 1, filesTotal: 1,
        source: "Old.md", destination: target, moves: [{ from: "Old.md", to: target }],
        startedAt: "2026-12-25T10:00:00.000Z", finishedAt: null, backupId: "b", linksChecked: 0, message: null, problems: [],
      } satisfies NoteMoveOperationDTO,
    })),
  );
  fireEvent.click(await resume());
  expect(await screen.findByRole("alert")).toHaveTextContent(/try again/i);
  expect(sessionNoteOf(scope, ashes.id).path).toBe("Old.md");
  expect(localStorage.getItem("ttrpg:notes:recent")).not.toBeNull();
  expect(loadWorkspace(scope)).toBeNull();
  fireEvent.click(await resume());
  await screen.findByText("Text of " + target);
  expect(currentUrl()).toBe(destination);
  expect(new Set(reads)).toEqual(new Set([target]));
  expect(sessionNoteOf(scope, ashes.id).path).toBe(target);
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(loadWorkspace(scope)?.recent).toEqual([target, "Other.md"]);
});

test.each(["link", "Back", "Forward"])("A pending %s to Campaigns wins before its route renders", async step => {
  installLayoutApis();
  installMatchMedia(1280);
  const previous = { url: window.location.href, state: window.history.state as unknown };
  window.history.replaceState(null, "", step === "Back" ? "/campaigns" : "/");
  const tree = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<void>();
  const route = Promise.withResolvers<void>();
  let blocked = false;
  function PendingPage() {
    const { pathname } = useLocation();
    if (blocked && pathname === "/campaigns") throw route.promise;
    return null;
  }
  localStorage.setItem("sessionToken", "gm-token");
  setSessionNote(scope, ashes.id, target);
  server.use(
    http.get("/api/auth/user-session", () => json({
      user: gm, session: { token: "gm-token", createdAt: gm.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" },
    })),
    http.get("/api/notes/tree", async () => {
      reading.resolve();
      await tree.promise;
      return json({ configured: true, vaultId: scope.vaultId, notes: [{ path: target }], assets: [], truncated: false });
    }),
    http.get("/api/notes/note", () => json({ path: target, content: "Unexpected", hash: "hash" })),
  );
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <AuthProvider>
          <CampaignSelectionProvider userId={gm.id}>
            <Suspense fallback={null}><PendingPage />{together(true)}</Suspense>
          </CampaignSelectionProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  try {
    await screen.findByText(gm.username);
    if (step === "Back") await go("/");
    if (step === "Forward") {
      await go("/campaigns");
      await go(-1);
    }
    await waitFor(() => expect(currentUrl()).toBe("/"));
    fireEvent.click(await resume());
    await reading.promise;
    blocked = true;
    if (step === "link") fireEvent.click(screen.getByRole("link", { name: "Manage campaigns" }));
    else await go(step === "Back" ? -1 : 1);
    await waitFor(() => expect(window.location.pathname).toBe("/campaigns"));
    expect(currentUrl()).toBe("/");
    tree.resolve();
    await waitFor(() => expect(screen.queryByText("Checking Notes…")).toBeNull());
    expect(window.location.pathname).toBe("/campaigns");
    expect(client.getQueryData(NOTE_KEYS.tree())).toBeUndefined();
    expect(client.getQueryData(NOTE_KEYS.operations())).toBeUndefined();
    blocked = false;
    await act(async () => route.resolve());
    await waitFor(() => expect(currentUrl()).toBe("/campaigns"));
  } finally {
    view.unmount();
    tree.resolve();
    route.resolve();
    window.history.replaceState(previous.state, "", previous.url);
  }
});

test("The first ordinary tree and operation answers may arrive during resume for the same vault", async () => {
  const { queryClient } = siblings();
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  server.use(http.get("/api/notes/tree", async () => {
    reading.resolve();
    await release.promise;
    return json({ configured: true, vaultId: scope.vaultId, notes: [{ path: target }], assets: [], truncated: false });
  }));
  fireEvent.click(await resume());
  await reading.promise;
  queryClient.setQueryData(NOTE_KEYS.tree(), {
    configured: true, vaultId: scope.vaultId, notes: [], assets: [], truncated: false,
  });
  queryClient.setQueryData(NOTE_KEYS.operations(), {
    vaultId: scope.vaultId, operation: null, setupProblems: [], trashProblems: [],
  });
  release.resolve();
  await screen.findByText("Text of " + target);
  expect(currentUrl()).toBe(destination);
});

test("Returning to a draft’s vault through Home closes clean tabs from the temporary vault", async () => {
  localStorage.setItem("ttrpg:notes:autosave", "off");
  siblings(destination);
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const field = await screen.findByRole("textbox", { name: "Note text" });
  await act(async () => setNoteText(field, "Still here"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
  server.use(
    http.get("/api/notes/tree", () => json({
      configured: true, vaultId: "temporary", notes: [{ path: "Bee.md" }], assets: [], truncated: false,
    }), { once: true }),
    http.get("/api/notes/operations", () => json({
      vaultId: "temporary", operation: null, setupProblems: [], trashProblems: [],
    }), { once: true }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  fireEvent.click(await screen.findByRole("button", { name: "Bee" }), { ctrlKey: true });
  await screen.findByText("Text of Bee.md");
  await go("/");
  fireEvent.click(await resume());
  await waitFor(() => expect(currentUrl()).toBe(destination));
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Still here");
  expect(screen.queryByRole("tab", { name: /Bee/ })).toBeNull();
});
