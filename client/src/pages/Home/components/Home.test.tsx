import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { CampaignSelectionProvider } from "src/app/contexts/CampaignSelectionContext.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { EncounterListView } from "src/pages/EncounterManager/components/EncounterListView/EncounterListView.js";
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
  partyStats: [],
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
    let deleted = false;
    server.use(
      http.get("/api/campaigns/:id/stats", () => json({
        encountersCompleted: deleted ? 0 : 1,
        encounterTimeline: deleted ? [] : [{ partyDamageDealt: 14, partyDowns: 0 }],
        partyStats: [],
      })),
      http.delete("/api/dnd5e/encounters/:id", () => {
        deleted = true;
        return json({ success: true });
      }),
    );
    renderWithProviders(
      <>
        <Home />
        <EncounterListView campaign={ashes} encounterSummaries={[{ ...ford, status: "completed" }]}
          system="dnd5e" isGm showStats={false} setSystem={vi.fn()} onOpen={vi.fn()} />
      </>,
      { route: "/", user: gm, campaigns: [ashes], sessionToken: "gm-token" },
    );
    const highlights = within(await screen.findByRole("region", { name: "Combat highlights" }));
    expect(await highlights.findByText("14")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Delete encounter?" })).getByRole("button", { name: "Delete" }));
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
