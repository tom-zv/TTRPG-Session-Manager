import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CampaignDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Campaigns } from "./Campaigns.js";

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const ashes: CampaignDTO = { id: 11, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { ...ashes, id: 12, name: "Brine" };

const players: Record<number, string> = { 2: "bea", 3: "watcher", 4: "cy", 9: "outsider" };
const pc = (entityId: number, name: string, ...userIds: number[]): CampaignPartyMemberDTO => ({
  entityId, name, controllers: userIds.map(userId => ({ userId, username: players[userId], member: userId !== 9 })),
});

let campaigns: CampaignDTO[];
let roster: Record<number, number[]>;
let party: Record<number, CampaignPartyMemberDTO[]>;
let unlisted: number[];
let writes: string[];

const prepBody = (campaignId: number): EncounterPrep => ({
  campaignId,
  templates: party[campaignId].filter(each => !unlisted.includes(each.entityId)).map(each => ({
    templateId: each.entityId, name: each.name, role: "pc", partyMember: true, source: "homebrew", hp: 10, size: "medium",
    imported: false, locallyEdited: false, creatureType: null, featuredNpc: false, cr: null, hpFormula: null, dexterity: null, pcLevel: null,
  })),
});

const recordWrites = ({ request }: { request: Request }) => {
  if (request.method !== "GET") writes.push(`${request.method} ${new URL(request.url).pathname}`);
};

beforeEach(() => {
  campaigns = [ashes, brine];
  roster = { 11: [2, 3, 4], 12: [3] };
  party = {
    11: [pc(100, "Bram", 2), pc(101, "Aria"), pc(102, "Cora", 9), pc(103, "Dell", 2, 4), pc(104, "Elm", 2)],
    12: [pc(200, "Gale", 3)],
  };
  unlisted = [104];
  writes = [];
  server.events.on("request:start", recordWrites);
  server.use(
    http.get("/api/campaigns", () => json({ campaigns })),
    http.get("/api/users", () => json({ users: [] })),
    http.get("/api/campaigns/:id/members", ({ params }) => json({
      members: roster[Number(params.id)].map(userId => ({ userId, username: players[userId], addedAt: "2026-11-01T00:00:00.000Z" })),
    })),
    http.get("/api/campaigns/:id/invitations", () => json({ invitations: [] })),
    http.get("/api/campaigns/:id/party", ({ params }) => json({ party: party[Number(params.id)] })),
    // The GM's own Compendium lists none of these characters: that says nothing about the players.
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/prep", ({ request }) =>
      json(prepBody(Number(new URL(request.url).searchParams.get("campaignId"))))),
  );
});

afterEach(() => server.events.removeListener("request:start", recordWrites));

let navigate: (path: string) => void;
function Navigation() {
  const go = useNavigate();
  useEffect(() => { navigate = path => { void go(path); }; }, [go]);
  return null;
}

async function openCheck(user: ReturnType<typeof userEvent.setup>, name = "Ashes") {
  const card = await screen.findByRole("listitem", { name });
  await user.click(within(card).getByRole("button", { name: "Check player sheets" }));
  return within(screen.getByRole("dialog", { name: `Player sheets in ${name}` }));
}

const render = () => renderWithProviders(<><Campaigns /><Navigation /></>, { user: gm, campaigns, route: "/campaigns" });

/** Holds the next prep answer, as it was when asked, until released. */
function holdPrep() {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  server.use(http.get("/api/dnd5e/encounters/prep", async ({ request }) => {
    const body = prepBody(Number(new URL(request.url).searchParams.get("campaignId")));
    await gate;
    return json(body);
  }, { once: true }));
  return () => release();
}

describe("the GM's check of player sheets", () => {
  test("shows who can open what, with spectators, shared, unavailable and unrostered gaps, and writes nothing", async () => {
    const user = userEvent.setup();
    render();
    const dialog = await openCheck(user);
    const rows = within(await dialog.findByRole("list", { name: "Players" })).getAllByRole("listitem");
    const row = (name: string) => rows.find(each => each.querySelector("strong")?.textContent === name)!;

    expect(row("bea")).toHaveTextContent("Bram: can open");
    expect(row("bea")).toHaveTextContent("Dell: can open (shared with cy)");
    expect(row("bea")).toHaveTextContent("Elm: unavailable");
    expect(row("cy")).toHaveTextContent("Dell: can open (shared with bea)");
    expect(row("watcher")).toHaveTextContent(/No character in this party.*spectator/);
    const gaps = dialog.getByRole("list", { name: "Other characters and controllers" });
    expect(gaps).toHaveTextContent("Aria: no player runs it.");
    expect(gaps).toHaveTextContent("Cora: outsider runs it but is not on the roster");
    expect(writes).toEqual([]);
  });

  test("calls a character prep leaves out unavailable without guessing why, one line for each of the same name", async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, "error");
    party[11] = [pc(101, "Aria"), pc(106, "Aria")];
    unlisted = [106];
    render();
    const dialog = await openCheck(user);
    const gaps = await dialog.findByRole("list", { name: "Other characters and controllers" });

    expect(within(gaps).getAllByRole("listitem").map(each => each.textContent)).toEqual([
      "Aria: no player runs it.", "Aria: no player runs it.", "Aria: unavailable, so no player can open it.",
    ]);
    expect(dialog.queryByText(/deleted/)).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test.each([
    ["the party still counts a player the roster dropped", () => { roster[11] = [3, 4]; }],
    ["the roster has a player the party did not count", () => {
      party[11] = [{ entityId: 100, name: "Bram", controllers: [{ userId: 2, username: "bea", member: false }] }];
    }],
  ])("claims no access when %s", async (_, disagree) => {
    const user = userEvent.setup();
    disagree();
    render();
    const dialog = await openCheck(user);

    expect(await dialog.findByRole("alert")).toHaveTextContent("Not checked. The roster changed during the check.");
    expect(dialog.queryByText(/can open/)).toBeNull();
  });

  test("offers Check again only once the first read has finished, then reads anew", async () => {
    const user = userEvent.setup();
    render();
    const release = holdPrep();
    const dialog = await openCheck(user);
    const again = dialog.getByRole("button", { name: "Check again" });
    expect(again).toBeDisabled();

    party[11] = [...party[11], pc(105, "Fen", 3)];
    release();
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    expect(await dialog.findByText(/Fen: can open/)).toBeInTheDocument();
  });

  test("reads again on Check again, on reopening and on return to the page", async () => {
    const user = userEvent.setup();
    render();
    let dialog = await openCheck(user);
    expect(await dialog.findByText(/No character in this party/)).toBeInTheDocument();

    party[11] = [...party[11], pc(105, "Fen", 3)];
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByText(/Fen: can open/)).toBeInTheDocument();

    unlisted = [105];
    await user.click(dialog.getAllByRole("button", { name: "Close" })[1]);
    dialog = await openCheck(user);
    expect(await dialog.findByText(/Fen: unavailable/)).toBeInTheDocument();

    act(() => navigate("/compendium"));
    unlisted = [];
    act(() => navigate("/campaigns"));
    expect(await dialog.findByText(/Fen: can open/)).toBeInTheDocument();
  });

  test("shows no earlier answer while checking again or after a failed read", async () => {
    const user = userEvent.setup();
    render();
    const dialog = await openCheck(user);
    expect(await dialog.findByText(/Bram: can open/)).toBeInTheDocument();

    server.use(http.get("/api/campaigns/:id/party", () => apiError(500, "Database is down"), { once: true }));
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Not checked. Database is down");
    expect(dialog.queryByText(/can open/)).toBeNull();

    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByText(/Bram: can open/)).toBeInTheDocument();
    const release = holdPrep();
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Checking");
    expect(dialog.queryByText(/can open/)).toBeNull();
    release();
    expect(await dialog.findByText(/Bram: can open/)).toBeInTheDocument();
  });

  test("a late answer never stands in for another card or a later opening", async () => {
    const user = userEvent.setup();
    render();
    const release = holdPrep();
    let dialog = await openCheck(user);
    await user.click(dialog.getAllByRole("button", { name: "Close" })[1]);

    dialog = await openCheck(user, "Brine");
    expect(await dialog.findByText(/Gale: can open/)).toBeInTheDocument();
    await act(async () => { release(); });
    expect(dialog.queryByText(/Bram/)).toBeNull();
    await user.click(dialog.getAllByRole("button", { name: "Close" })[1]);

    unlisted = [100];
    dialog = await openCheck(user);
    await waitFor(() => expect(dialog.getByText(/Bram: unavailable/)).toBeInTheDocument());
  });

  test("says nobody can open a sheet through a campaign archived since the card was read", async () => {
    const user = userEvent.setup();
    render();
    await screen.findByRole("listitem", { name: "Ashes" });
    server.use(http.get("/api/campaigns", () => HttpResponse.json({ campaigns: [{ ...ashes, archived: true }, brine] })));
    const dialog = await openCheck(user);
    expect(await dialog.findByText(/players cannot open any sheet/)).toBeInTheDocument();
  });
});
