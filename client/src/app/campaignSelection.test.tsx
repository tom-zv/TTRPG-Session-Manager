import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CampaignMemberDTO, CreateCampaignDTO } from "shared/DTO/campaigns/types.js";
import type { CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { User } from "src/api/types.js";
import { json, apiError } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { WAITING_READ_MS } from "src/api/query/useCampaignQueries.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import "src/test/preloadPrepSections.js";
import { AppRoutes } from "./router.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
// Sections outside campaign selection only show where the app landed; the live board has its own suites.
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => <p>Compendium section</p> }));
vi.mock("src/pages/EncounterManager/components/dnd5e/LiveEncounter/LiveEncounterView.js", () => ({
  LiveEncounter: ({ campaignId, encounterId }: { campaignId: number; encounterId: number }) =>
    <p>{`Live encounter ${encounterId} of campaign ${campaignId}`}</p>,
}));

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const otherGm = testUser({ id: 3, username: "second-gm", isGm: true });
const player = testUser({ id: 2, username: "table-player", isGm: false });

const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 12, name: "Brine", description: "", driveUrl: null, archived: false };

const encounter = (id: number, campaignId: number, name: string): DnD5eEncounterSummary => ({
  id, campaignId, name, system: "dnd5e", description: "", status: "planned", location: "", difficulty: "medium",
  createdAt: "2026-11-01T00:00:00.000Z", entityCount: 0,
});
const encountersByCampaign: Record<number, DnD5eEncounterSummary[]> = {
  [ashes.id]: [encounter(101, ashes.id, "Ambush at the ford")],
  [brine.id]: [encounter(201, brine.id, "Wreck of the Gull")],
};

let campaignsByUser: Record<number, CampaignDTO[]>;
let summaryRequests: number[];
let joinRequests: number[];

const tokens: Record<number, string> = { [gm.id]: "gm-token", [otherGm.id]: "other-gm-token", [player.id]: "player-token" };
/** The account a request's `Bearer` header signs in, or none for an absent, bare or unfamiliar token. */
const requestUser = (request: Request): User | undefined => {
  const authorization = request.headers.get("Authorization");
  return [gm, otherGm, player].find(({ id }) => authorization === `Bearer ${tokens[id]}`);
};
const notSignedIn = () => apiError(401, "Not signed in");

beforeEach(() => {
  sessionStorage.clear();
  campaignsByUser = { [gm.id]: [ashes, brine], [otherGm.id]: [ashes, brine], [player.id]: [brine] };
  summaryRequests = [];
  joinRequests = [];
  server.use(
    // The player's campaigns to join, and joining one: every campaign they are not a member of yet.
    http.get("/api/campaigns/joinable", () =>
      json({ campaigns: [ashes, brine].filter((campaign) => !campaignsByUser[player.id].some(({ id }) => id === campaign.id)) })),
    http.put("/api/campaigns/:id/membership", ({ params }) => {
      const campaign = [ashes, brine].find(({ id }) => id === Number(params.id))!;
      joinRequests.push(campaign.id);
      campaignsByUser[player.id] = [...campaignsByUser[player.id], campaign];
      return json({ campaign });
    }),
    http.get("/api/campaigns", ({ request }) => {
      const user = requestUser(request);
      return user ? json({ campaigns: campaignsByUser[user.id] }) : notSignedIn();
    }),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      summaryRequests.push(campaignId);
      return json({ encounters: encountersByCampaign[campaignId] ?? [] });
    }),
    http.get("/api/users", () => json({ users: [] })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
    http.get("/api/campaigns/:id/members", ({ params, request }) => {
      const user = requestUser(request);
      if (!user) return notSignedIn();
      if (!user.isGm) return apiError(403, "GM access required");
      const campaignId = Number(params.id);
      if (campaignId !== ashes.id && campaignId !== brine.id) return apiError(404, "Campaign not found");
      return json({ members: [] });
    }),
    http.get("/api/campaigns/:id/party", ({ params, request }) => {
      const user = requestUser(request);
      if (!user) return notSignedIn();
      if (!user.isGm) return apiError(403, "GM access required");
      const campaignId = Number(params.id);
      if (campaignId !== ashes.id && campaignId !== brine.id) return apiError(404, "Campaign not found");
      return json({ party: [] });
    }),
    http.get("/api/campaigns/:id/encounter-history", ({ params, request }) => {
      const user = requestUser(request);
      if (!user) return notSignedIn();
      const campaignId = Number(params.id);
      if (!campaignsByUser[user.id].some(({ id }) => id === campaignId)) return apiError(404, "Campaign not found");
      return json({ encounters: [] });
    }),
    // No board has been started in any campaign; the player board has its own suite.
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: null })),
  );
});

/** The encounter section, once the session has loaded and the shell has mounted it. */
const encounterPage = async () => within(await waitFor(() => {
  const page = document.getElementById("encounter-manager-page");
  if (!page) throw new Error("The encounter section is not mounted yet");
  return page;
}));
const switcher = () => within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: /^Campaign\b/ });
/** Opens the shell's campaign menu and picks a campaign from it. */
const chooseInSwitcher = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(switcher());
  await user.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${name}\\b`) }));
};
const stored = (user: User) => localStorage.getItem(`ttrpg.lastCampaign.${user.id}`);
const renderShell = (route: string, user: User) =>
  renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route, user, sessionToken: tokens[user.id] });

function refusePreferenceWrites(user: User) {
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === `ttrpg.lastCampaign.${user.id}`) throw new DOMException("Full", "QuotaExceededError");
    set.call(this, key, value);
  });
}

afterEach(() => vi.restoreAllMocks());

describe("campaign selection", () => {
  test("an unreadable preference still opens the player's only membership", async () => {
    const get = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      if (key === `ttrpg.lastCampaign.${player.id}`) throw new DOMException("Denied", "SecurityError");
      return get.call(this, key);
    });
    renderShell("/encounter-manager", player);

    expect(await (await encounterPage()).findByRole("heading", { name: "Brine" })).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
  });

  test("a linked campaign and a manual switch survive refused preference writes", async () => {
    const user = userEvent.setup();
    campaignsByUser[player.id] = [ashes, brine];
    refusePreferenceWrites(player);
    renderShell(`/encounter-manager/${ashes.id}`, player);
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Ashes"));
    await go("/compendium");
    await chooseInSwitcher(user, "Brine");
    await go("/encounter-manager");
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect(stored(player)).toBeNull();
  });

  test("the last campaign chosen in this browser opens prep, and the list is that campaign's", async () => {
    const page = renderShell(`/encounter-manager/${brine.id}`, gm);
    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    page.unmount();
    summaryRequests = [];
    renderShell("/encounter-manager", gm);

    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect((await encounterPage()).queryByText("Ambush at the ford")).not.toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect((await encounterPage()).getByRole("group", { name: "Encounters in Brine" })).toBeInTheDocument();
    expect(summaryRequests).toEqual([brine.id]);
  });

  test("a permitted deep link overrides the last choice and becomes it", async () => {
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(brine.id));
    renderShell(`/encounter-manager/${ashes.id}`, gm);

    expect(await (await encounterPage()).findByText("Ambush at the ford")).toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Ashes");
    await waitFor(() => expect(stored(gm)).toBe(String(ashes.id)));
    expect(summaryRequests).toEqual([ashes.id]);
  });

  test("a stale stored campaign is ignored and the GM chooses; choosing records it", async () => {
    const user = userEvent.setup();
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, "99");
    renderShell("/encounter-manager", gm);

    expect(await (await encounterPage()).findByRole("heading", { name: "Choose a campaign" })).toBeInTheDocument();
    expect(summaryRequests).toEqual([]);
    await user.click((await encounterPage()).getByRole("button", { name: "Ashes" }));

    expect(await (await encounterPage()).findByText("Ambush at the ford")).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(stored(gm)).toBe(String(ashes.id));
  });

  test("a URL for a campaign the account cannot open shows nothing of it", async () => {
    localStorage.setItem(`ttrpg.lastCampaign.${player.id}`, String(brine.id));
    renderShell(`/encounter-manager/${ashes.id}`, player);

    expect(await (await encounterPage()).findByRole("alert")).toHaveTextContent("This campaign is not available to you.");
    expect((await encounterPage()).getByRole("link", { name: "Open Brine" })).toHaveAttribute("href", `/encounter-manager/${brine.id}`);
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect(stored(player)).toBe(String(brine.id));
    expect(summaryRequests).toEqual([]);
  });

  test("a player whose stored campaign was withdrawn lands on their only membership", async () => {
    localStorage.setItem(`ttrpg.lastCampaign.${player.id}`, String(ashes.id));
    renderShell("/encounter-manager", player);

    expect(await (await encounterPage()).findByRole("status")).toHaveTextContent("Waiting for the GM to start an encounter.");
    expect((await encounterPage()).getByRole("heading", { name: "Brine" })).toBeInTheDocument();
    // The board mounts beside the redirect, so it can show before the address changes.
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect(summaryRequests).toEqual([]);
  });

  test("a player without a membership joins a campaign from the chooser and lands on it", async () => {
    const user = userEvent.setup();
    campaignsByUser[player.id] = [];
    renderShell("/encounter-manager", player);

    const page = await encounterPage();
    expect(await page.findByRole("heading", { name: "Join a campaign" })).toBeInTheDocument();
    expect(page.queryByRole("heading", { name: "Choose a campaign" })).not.toBeInTheDocument();
    await user.click(page.getByRole("button", { name: "Join Brine" }));

    expect(joinRequests).toEqual([brine.id]);
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect(await page.findByRole("status")).toHaveTextContent("Waiting for the GM to start an encounter.");
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect(stored(player)).toBe(String(brine.id));
  });

  test("a player with no campaign to join waits for the GM and keeps Compendium", async () => {
    const user = userEvent.setup();
    campaignsByUser[player.id] = [];
    server.use(http.get("/api/campaigns/joinable", () => json({ campaigns: [] })));
    renderShell("/encounter-manager", player);

    expect(await (await encounterPage()).findByRole("status")).toHaveTextContent("Waiting for your GM to create one.");
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Compendium" }));
    expect(currentUrl()).toBe("/compendium");
    expect(screen.getByText("Compendium section")).toBeInTheDocument();
  });
  test("a player who opens the campaign menu finds the campaign the GM added them to meanwhile", async () => {
    const user = userEvent.setup();
    campaignsByUser[player.id] = [];
    renderShell("/compendium", player);
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign No campaign"));

    campaignsByUser[player.id] = [ashes, brine];
    await user.click(switcher());
    await user.click(await screen.findByRole("menuitemradio", { name: /^Brine\b/ }));
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
  });

  test("the only campaign stays current when the GM adds the player to a second one", async () => {
    const user = userEvent.setup();
    renderShell("/compendium", player);
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Brine"));

    campaignsByUser[player.id] = [ashes, brine];
    await user.click(switcher());
    expect(await screen.findByRole("menuitemradio", { name: /^Ashes\b/ })).toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
  });

  test("creating during the first campaign read puts the new card and selection in the shell", async () => {
    const user = userEvent.setup();
    const older = Promise.withResolvers<void>();
    campaignsByUser[gm.id] = [];
    server.use(
      http.get("/api/campaigns", async () => {
        await older.promise;
        return json({ campaigns: [] });
      }, { once: true }),
      http.post("/api/campaigns", async ({ request }) => {
        const input = await request.json() as CreateCampaignDTO;
        if (input.name !== ashes.name) return apiError(400, "Expected a campaign name");
        campaignsByUser[gm.id] = [ashes];
        return json({ campaign: ashes }, 201);
      }),
    );
    renderShell("/campaigns", gm);
    await user.click(await screen.findByRole("button", { name: "New campaign" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), ashes.name);
    await user.click(screen.getByRole("button", { name: "Create campaign" }));
    await waitFor(() => expect(campaignsByUser[gm.id]).toEqual([ashes]));
    await act(async () => { older.resolve(); });

    expect(await screen.findByRole("heading", { name: "Ashes" })).toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Ashes");
  });

  test("adding a player during the first roster read keeps them on the card", async () => {
    const user = userEvent.setup();
    const older = Promise.withResolvers<void>();
    const members: CampaignMemberDTO[] = [];
    server.use(
      http.get("/api/users", () => json({ users: [player] })),
      http.get("/api/campaigns/11/members", async () => {
        await older.promise;
        return json({ members: [] });
      }, { once: true }),
      http.get("/api/campaigns/11/members", () => json({ members })),
      http.put("/api/campaigns/11/members/2", () => {
        members.push({ userId: player.id, username: player.username, addedAt: "2026-11-01T00:00:00.000Z" });
        return json({ members });
      }),
    );
    renderShell("/campaigns", gm);
    const picker = await screen.findByRole("combobox", { name: "Add player to Ashes" });
    await user.selectOptions(picker, await within(picker).findByRole("option", { name: player.username }));
    await waitFor(() => expect(members).toHaveLength(1));
    await act(async () => { older.resolve(); });

    expect(await screen.findByRole("button", { name: "Remove table-player from Ashes" })).toBeInTheDocument();
  });

  test("a failed refresh after saving closes only the saved form and keeps the last list", async () => {
    const user = userEvent.setup();
    renderShell("/campaigns", gm);
    await user.click(await screen.findByRole("button", { name: "Edit Brine" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), " draft");
    await user.click(screen.getByRole("button", { name: "Edit Ashes" }));
    const form = within(screen.getByRole("form", { name: "Edit Ashes" }));
    await user.type(form.getByRole("textbox", { name: "Name" }), " and Embers");

    let saves = 0;
    let failed = false;
    server.use(
      http.patch("/api/campaigns/11", () => {
        saves += 1;
        return json({ campaign: { ...ashes, name: "Ashes and Embers" } });
      }),
      http.get("/api/campaigns", () => { failed = true; return apiError(500, "Database away"); }),
    );
    await user.click(form.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { name: "Ashes" })).toBeInTheDocument();
    expect(failed).toBe(true);
    expect(saves).toBe(1);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Brine draft");
    expect(switcher()).toBeEnabled();
  });

  test("a later read of the campaigns that fails keeps the menu and what the GM is typing", async () => {
    const user = userEvent.setup();
    renderShell("/campaigns", gm);
    await user.click((await screen.findAllByRole("button", { name: /^Edit\b/ }))[0]);
    await user.type(screen.getByRole("textbox", { name: "Name" }), " and Embers");

    let failed = 0;
    server.use(http.get("/api/campaigns", () => { failed += 1; return apiError(500, "Database away"); }));
    await go("/compendium");
    await go("/campaigns");
    await waitFor(() => expect(failed).toBeGreaterThan(0));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Ashes and Embers");
    expect(switcher()).toBeEnabled();
  });

  test("a GM who returns to Campaigns can add a player who registered meanwhile", async () => {
    const accounts = [{ id: 7, username: "nell", isGm: false }];
    server.use(http.get("/api/users", () => json({ users: accounts })));
    renderShell("/campaigns", gm);
    const picker = () => within(screen.getByRole("combobox", { name: "Add player to Ashes" }));
    await waitFor(() => expect(picker().getByRole("option", { name: "nell" })).toBeInTheDocument());

    await go("/compendium");
    accounts.push({ id: 8, username: "orin", isGm: false });
    await go("/campaigns");
    await waitFor(() => expect(picker().getByRole("option", { name: "orin" })).toBeInTheDocument());
  });

  describe("while somebody waits", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });
    afterEach(() => { vi.useRealTimers(); });
    const waited = () => act(async () => { await vi.advanceTimersByTimeAsync(WAITING_READ_MS); });

    test("a player waiting without a campaign lands on the one the GM adds them to", async () => {
      campaignsByUser[player.id] = [];
      server.use(http.get("/api/campaigns/joinable", () => json({ campaigns: [] })));
      renderShell("/encounter-manager", player);
      expect(await (await encounterPage()).findByText(/Waiting for your GM to create one/)).toBeInTheDocument();

      campaignsByUser[player.id] = [brine];
      await waited();
      expect(await (await encounterPage()).findByRole("heading", { name: "Brine" })).toBeInTheDocument();
      expect(switcher()).toHaveAccessibleName("Campaign Brine");
    });

    test("a GM can add a player who registers while Campaigns is open", async () => {
      const accounts = [{ id: 7, username: "nell", isGm: false }];
      server.use(http.get("/api/users", () => json({ users: accounts })));
      renderShell("/campaigns", gm);
      const picker = () => within(screen.getByRole("combobox", { name: "Add player to Ashes" }));
      await waitFor(() => expect(picker().getByRole("option", { name: "nell" })).toBeInTheDocument());

      accounts.push({ id: 8, username: "orin", isGm: false });
      await waited();
      await waitFor(() => expect(picker().getByRole("option", { name: "orin" })).toBeInTheDocument());
    });

    test("an invitation somebody used leaves the GM's list while Campaigns is open", async () => {
      let invitations = [{ id: 1, createdAt: "2026-12-01T10:00:00.000Z", expiresAt: "2026-12-08T10:00:00.000Z" }];
      server.use(http.get(`/api/campaigns/${ashes.id}/invitations`, () => json({ invitations })));
      renderShell("/campaigns", gm);
      await screen.findByRole("button", { name: /^Revoke the invitation/ });

      invitations = [];
      await waited();
      await waitFor(() => expect(screen.queryByRole("button", { name: /^Revoke the invitation/ })).toBeNull());
    });
  });

  test("a GM's archived campaign is never selected: the stored choice falls back and the menu omits it", async () => {
    const user = userEvent.setup();
    campaignsByUser[gm.id] = [{ ...ashes, archived: true }, brine];
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
    renderShell("/encounter-manager", gm);

    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    await user.click(switcher());
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([expect.stringMatching(/^Brine/)]);
    expect(summaryRequests).toEqual([brine.id]);
  });
});

describe("campaign menu", () => {
  test("a GM reaches campaign administration through the campaign menu, not a tab", async () => {
    const user = userEvent.setup();
    renderShell(`/encounter-manager/${ashes.id}`, gm);
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Ashes"));
    expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("link", { name: "Campaigns" })).not.toBeInTheDocument();

    await user.click(switcher());
    await user.click(screen.getByRole("menuitem", { name: "Manage campaigns" }));

    expect(currentUrl()).toBe("/campaigns");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(await within(document.getElementById("campaigns-page")!).findByRole("heading", { name: "Brine" })).toBeInTheDocument();
  });

  test("a player's campaign menu switches campaigns and offers none to manage", async () => {
    const user = userEvent.setup();
    campaignsByUser[player.id] = [ashes, brine];
    renderShell(`/encounter-manager/${ashes.id}`, player);

    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Ashes"));
    await user.click(switcher());
    expect(screen.getByRole("menuitemradio", { name: "Ashes" })).toBeChecked();
    expect(screen.getByRole("menuitemradio", { name: "Brine" })).not.toBeChecked();
    expect(await screen.findByText("No other campaigns.")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();

    await user.click(screen.getByRole("menuitemradio", { name: /^Brine/ }));
    expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`);
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
  });

  test("a player joins another campaign from the campaign menu and switches to it", async () => {
    const user = userEvent.setup();
    renderShell(`/encounter-manager/${brine.id}`, player);

    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Brine"));
    await user.click(switcher());
    expect(screen.queryByRole("menuitem", { name: "Join Brine" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("menuitem", { name: "Join Ashes" }));

    expect(joinRequests).toEqual([ashes.id]);
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`));
    expect(switcher()).toHaveAccessibleName("Campaign Ashes");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(switcher());
    expect(screen.getByRole("menuitemradio", { name: "Ashes" })).toBeChecked();
    expect(screen.getByRole("menuitemradio", { name: "Brine" })).not.toBeChecked();
  });

  test("Escape closes the campaign menu without switching and returns focus to it", async () => {
    const user = userEvent.setup();
    renderShell(`/encounter-manager/${ashes.id}`, gm);
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Ashes"));

    await user.click(switcher());
    expect(screen.getByRole("menuitemradio", { name: /^Ashes/ })).toHaveFocus();
    await user.keyboard("{ArrowDown}{Escape}");

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(switcher()).toHaveFocus();
    expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}`);
  });
});

describe("campaign-scoped prep", () => {
  test("switching campaigns never shows a late list or an open create dialog of the previous one", async () => {
    const user = userEvent.setup();
    let releaseAshes!: () => void;
    const ashesHeld = new Promise<void>(resolve => { releaseAshes = resolve; });
    server.use(http.get("/api/dnd5e/encounters/summaries", async ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      summaryRequests.push(campaignId);
      if (campaignId === ashes.id) await ashesHeld;
      return json({ encounters: encountersByCampaign[campaignId] });
    }));
    const { queryClient } = renderShell(`/encounter-manager/${ashes.id}`, gm);

    await user.click(await (await encounterPage()).findByRole("button", { name: "New Encounter" }));
    expect(screen.getByRole("dialog", { name: "New encounter in Ashes" })).toBeInTheDocument();

    // The dialog is modal; a link or Back changes the campaign under it.
    await go(`/encounter-manager/${brine.id}`);
    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect(screen.queryByRole("dialog", { name: "New encounter in Ashes" })).not.toBeInTheDocument();

    releaseAshes();
    expect(summaryRequests).toEqual([ashes.id, brine.id]);
    await waitFor(() => expect(queryClient.getQueryState(ENCOUNTER_KEYS.campaignSummaries(gm.id, ashes.id))?.fetchStatus).toBe("idle"));
    expect((await encounterPage()).queryByText("Ambush at the ford")).not.toBeInTheDocument();
    expect(switcher()).toHaveAccessibleName("Campaign Brine");
    expect((await encounterPage()).getByRole("group", { name: "Encounters in Brine" })).toBeInTheDocument();
  });

  test("while the next campaign's list loads, the previous campaign's list is not shown for it", async () => {
    let releaseBrine!: () => void;
    const brineHeld = new Promise<void>(resolve => { releaseBrine = resolve; });
    server.use(http.get("/api/dnd5e/encounters/summaries", async ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      summaryRequests.push(campaignId);
      if (campaignId === brine.id) await brineHeld;
      return json({ encounters: encountersByCampaign[campaignId] });
    }));
    renderShell(`/encounter-manager/${ashes.id}`, gm);
    expect(await (await encounterPage()).findByText("Ambush at the ford")).toBeInTheDocument();

    await go(`/encounter-manager/${brine.id}`);
    const page = await encounterPage();
    await waitFor(() => expect(switcher()).toHaveAccessibleName("Campaign Brine"));
    await waitFor(() => expect(summaryRequests).toEqual([ashes.id, brine.id]));
    expect(page.queryByText("Ambush at the ford")).not.toBeInTheDocument();

    releaseBrine();
    expect(await page.findByText("Wreck of the Gull")).toBeInTheDocument();
    expect(page.getByRole("group", { name: "Encounters in Brine" })).toBeInTheDocument();
  });

  test("a late creation receipt stays with the original campaign without redirecting", async () => {
    const user = userEvent.setup();
    const reply = Promise.withResolvers<void>();
    server.use(http.post("/api/dnd5e/encounters", async () => {
      await reply.promise;
      return json({ insertId: 777 }, 201);
    }));
    const { queryClient } = renderShell("/encounter-manager/11", gm);
    await user.click(await (await encounterPage()).findByRole("button", { name: "New Encounter" }));
    await user.type(screen.getByLabelText("Encounter name"), "Ford{Enter}");
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    await go("/encounter-manager/12");
    reply.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(currentUrl()).toBe("/encounter-manager/12");
    await go("/encounter-manager/11");
    await user.click(await screen.findByRole("button", { name: "Review new encounter" }));
    expect(await screen.findByRole("button", { name: "Open encounter #777" })).toBeEnabled();
  });

  test("the create form sends the campaign it was opened for", async () => {
    const user = userEvent.setup();
    const created: unknown[] = [];
    server.use(http.get("/api/dnd5e/encounters/202/details", () =>
      json({ encounterDetails: encounter(202, brine.id, "Reef crossing") })));
    server.use(http.post("/api/dnd5e/encounters", async ({ request }) => {
      created.push(await request.json());
      return json({ insertId: 202 }, 201);
    }));
    renderShell(`/encounter-manager/${brine.id}`, gm);

    await user.click(await (await encounterPage()).findByRole("button", { name: "New Encounter" }));
    const dialog = screen.getByRole("dialog", { name: "New encounter in Brine" });
    const name = within(dialog).getByRole("textbox", { name: "Encounter name" });
    // Wait for the dialog to focus the name field before typing.
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, "Reef crossing");
    await user.click(within(dialog).getByRole("button", { name: "Create & prepare" }));

    expect(await screen.findByText("Live encounter 202 of campaign 12")).toBeVisible();
    await waitFor(() => expect(created).toEqual([
      { campaignId: brine.id, data: expect.objectContaining({ name: "Reef crossing" }) },
    ]));
    await waitFor(() => expect(summaryRequests).toEqual([brine.id, brine.id]));
  });

  test("a direct encounter URL opens only inside the encounter's own campaign", async () => {
    const detailRequests: string[] = [];
    server.use(http.get("/api/dnd5e/encounters/:id/details", ({ params, request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      detailRequests.push(`${params.id}@${campaignId}`);
      const match = encountersByCampaign[campaignId]?.find(row => row.id === Number(params.id));
      return match ? json({ encounterDetails: match }) : apiError(404, "Encounter not found");
    }));
    const { unmount } = renderShell(`/encounter-manager/${brine.id}/101`, gm);

    expect(await (await encounterPage()).findByRole("alert")).toHaveTextContent("This encounter is not part of Brine.");
    expect(screen.queryByText(/Live encounter/)).not.toBeInTheDocument();
    unmount();

    renderShell(`/encounter-manager/${ashes.id}/101`, gm);
    expect(await screen.findByText(`Live encounter 101 of campaign ${ashes.id}`)).toBeInTheDocument();
    expect(detailRequests).toEqual([`101@${brine.id}`, `101@${ashes.id}`]);
  });

  test("a failed encounter details read is distinct from an encounter in the wrong campaign", async () => {
    server.use(http.get("/api/dnd5e/encounters/:id/details", () =>
      apiError(500, "Encounter details are unavailable"),
    ));
    renderShell(`/encounter-manager/${brine.id}/201`, gm);

    const alert = await (await encounterPage()).findByRole("alert");
    expect(alert).toHaveTextContent("Could not open this encounter.");
    expect(alert).toHaveTextContent("Encounter details are unavailable");
    expect(alert).toHaveTextContent(`Back to ${brine.name}`);
    expect(alert).not.toHaveTextContent("This encounter is not part");
    expect(screen.queryByText(/Live encounter/)).not.toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  test("an open encounter survives visiting another section and closes when another campaign is chosen", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/dnd5e/encounters/:id/details", () => json({ encounterDetails: encountersByCampaign[ashes.id][0] })));
    renderShell(`/encounter-manager/${ashes.id}/101`, gm);
    const board = await screen.findByText(`Live encounter 101 of campaign ${ashes.id}`);

    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    await user.click(nav.getByRole("link", { name: "Compendium" }));
    expect(board).toBeInTheDocument();
    // The tab's bare path redirects to the open encounter without taking the board (and its socket) down.
    await user.click(nav.getByRole("link", { name: "Encounter Manager" }));
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ashes.id}/101`));
    expect(board).toBeInTheDocument();

    await user.click(nav.getByRole("link", { name: "Compendium" }));
    await chooseInSwitcher(user, "Brine");
    expect(currentUrl()).toBe("/compendium");
    await waitFor(() => expect(screen.queryByText(/Live encounter/)).not.toBeInTheDocument());
    await user.click(nav.getByRole("link", { name: "Encounter Manager" }));
    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
  });

  test("returning to the encounter list shows what another session changed meanwhile", async () => {
    const user = userEvent.setup();
    renderShell(`/encounter-manager/${ashes.id}`, gm);
    expect(await (await encounterPage()).findByText("Ambush at the ford")).toBeInTheDocument();

    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    await user.click(nav.getByRole("link", { name: "Compendium" }));
    server.use(http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter(102, ashes.id, "Burning mill")] })));
    await user.click(nav.getByRole("link", { name: "Encounter Manager" }));

    expect(await (await encounterPage()).findByText("Burning mill")).toBeInTheDocument();
    expect((await encounterPage()).queryByText("Ambush at the ford")).not.toBeInTheDocument();
  });

  test.each([true, false])("another account starts from its own campaign and list when saving the first choice succeeds = %s", async saved => {
    const user = userEvent.setup();
    if (!saved) refusePreferenceWrites(gm);
    localStorage.setItem(`ttrpg.lastCampaign.${otherGm.id}`, String(brine.id));
    renderShell(`/encounter-manager/${ashes.id}`, gm);
    expect(await (await encounterPage()).findByText("Ambush at the ford")).toBeInTheDocument();

    server.use(
      http.post("/api/auth/logout", () => new HttpResponse(null, { status: 205 })),
      http.post("/api/auth/login", () => json({ user: otherGm, session: { token: "other-gm-token", createdAt: otherGm.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })),
      http.get("/api/auth/user-session", () => json({ user: otherGm, session: { token: "other-gm-token", createdAt: otherGm.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })),
      http.get(`/api/campaigns/${brine.id}/stats`, ({ request }) => {
        const user = requestUser(request);
        if (!user) return notSignedIn();
        if (user.id !== otherGm.id) return apiError(403, "Unexpected viewer");
        return json({
          campaignId: brine.id,
          campaignName: brine.name,
          encountersCompleted: 0,
          totalRounds: 0,
          includesRunning: false,
          partyStats: [], combatants: [],
          enemySummary: { totalDamageDealt: 0, totalDamageTaken: 0, totalKilled: 0, topThreats: [] },
          encounterTimeline: [],
          attribution: { totalDamageEvents: 0, attributedDamageEvents: 0, environmentDamageEvents: 0, unattributedDamageEvents: 0, coveragePercent: 100 },
        } satisfies CampaignCombatStats);
      }),
    );
    await user.click(screen.getByRole("button", { name: /table-gm/ }));
    await user.click(screen.getByRole("button", { name: "Logout" }));
    await user.type(await screen.findByLabelText("Username"), "second-gm");
    await user.type(screen.getByLabelText("Password"), "secret{Enter}");

    // Login returns to the app root; the Encounter tab resolves this account's own last choice.
    await user.click(within(await screen.findByRole("navigation", { name: "Main" })).getByRole("link", { name: "Encounter Manager" }));
    expect(await (await encounterPage()).findByText("Wreck of the Gull")).toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${brine.id}`));
    expect((await encounterPage()).queryByText("Ambush at the ford")).not.toBeInTheDocument();
    expect(stored(gm)).toBe(saved ? String(ashes.id) : null);
  });
});
