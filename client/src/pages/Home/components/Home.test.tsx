import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { writeLastCampaign } from "src/app/campaignSelection.js";
import { CampaignSelectionProvider } from "src/app/contexts/CampaignSelectionContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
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
    <CampaignSelectionProvider userId={gm.id}><Home /></CampaignSelectionProvider>,
    { route: "/", user: gm, sessionToken: "gm-token" },
  );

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
    expect(screen.getByRole("link", { name: "Resume" })).toHaveAttribute("href", "/encounter-manager/11/101");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("with no campaign selected, it offers to choose one instead of campaign details", async () => {
    campaigns = [ashes, brine];
    renderHome();
    expect(await screen.findByRole("heading", { name: "No campaign selected" })).toBeInTheDocument();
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
        <CampaignSelectionProvider userId={gm.id}><Home /></CampaignSelectionProvider>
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
