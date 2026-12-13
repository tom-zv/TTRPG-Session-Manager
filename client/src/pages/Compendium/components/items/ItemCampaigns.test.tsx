import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { Item, ItemInput, ItemListResult, ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import type { User } from "src/api/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";

// Campaign scope for items (shared/domain/compendiumScope.ts): every read and write names the
// selected campaign, a shared item can be revealed or hidden per campaign, and a new item starts
// as the campaign's own and hidden.

const gm = testUser({ id: 1, username: "gm", isGm: true });
const player = testUser({ id: 2, username: "ann", isGm: false });
const ashes = testCampaign({ id: 11, name: "Ashes" });
const brine = testCampaign({ id: 12, name: "Brine" });

const item = (id: number, name: string, patch: Partial<Item> = {}): Item => ({
  id,
  kind: "concrete",
  origin: "imported",
  name,
  source: "DMG",
  rarity: "uncommon",
  requiresAttunement: false,
  aliases: [],
  details: {},
  ...patch,
});

const bag = item(6, "Bag of Holding", { details: { description: "This bag has an interior space." } });
const rope = item(8, "Rope of Climbing", { details: { description: "Keep the {@item Bag of Holding} close." } });

// `listed`: the item's campaigns, or null for every campaign. `flags`: an every-campaign item's
// overrides, or a listed item's flag in each of its campaigns.
type Stored = { item: Item; libraryHidden: boolean; listed: number[] | null; flags: Map<number, boolean> };

/** A catalog server that answers per campaign, as the item API does. */
function serveCatalog(items: Item[], options: { hiddenIn?: Record<number, number[]> } = {}) {
  const stored = new Map<number, Stored>(items.map(entry => [entry.id, {
    item: entry,
    libraryHidden: false,
    listed: null,
    flags: new Map(Object.entries(options.hiddenIn ?? {}).flatMap(([campaign, ids]) =>
      (ids.includes(entry.id) ? [[Number(campaign), true] as const] : []))),
  }]));
  const state = {
    stored,
    requests: [] as Array<{ method: string; path: string; campaignId: number | null; body?: unknown }>,
    /** Usage reads by item and campaign, kept apart from the write log. */
    usageRequests: [] as Array<{ id: number; campaignId: number | null }>,
    /** Hold item-page answers in a campaign until the promise settles. */
    holdDetail: new Map<number, Promise<void>>(),
    holdList: new Map<number, Promise<void>>(),
    beforeVisibility: undefined as Promise<void> | undefined,
    afterVisibility: undefined as Promise<void> | undefined,
    afterCreate: undefined as Promise<void> | undefined,
  };
  const isGm = () => Number(localStorage.getItem("test-user-id")) === gm.id;
  const campaignOf = (url: string) => {
    const raw = new URL(url).searchParams.get("campaignId");
    return raw === null ? null : Number(raw);
  };
  const hiddenIn = (entry: Stored, campaignId: number | null) =>
    (campaignId !== null ? entry.flags.get(campaignId) : undefined) ?? entry.libraryHidden;
  const inCampaign = (entry: Stored, campaignId: number | null) =>
    entry.listed === null || (campaignId !== null && entry.listed.includes(campaignId));
  const available = (entry: Stored, campaignId: number | null) =>
    inCampaign(entry, campaignId) && (isGm() || !hiddenIn(entry, campaignId));
  const gmState = (entry: Stored, campaignId: number | null) => ({
    hidden: hiddenIn(entry, campaignId),
    hiddenByFamily: false,
    ...(entry.listed !== null ? { campaignIds: entry.listed } : { libraryHidden: entry.libraryHidden }),
    ...(entry.listed === null && campaignId !== null && entry.flags.has(campaignId) ? { overridden: true as const } : {}),
  });
  const detailOf = (entry: Stored, campaignId: number | null): Item =>
    (isGm() ? { ...entry.item, gm: { ...gmState(entry, campaignId), locallyEdited: false } } : entry.item);
  const summaryOf = (entry: Stored, campaignId: number | null): ItemSummary => {
    const summary: ItemSummary & Partial<Item> = { ...entry.item };
    delete summary.details;
    delete summary.page;
    delete summary.gm;
    if (!isGm()) return summary;
    const { hidden, hiddenByFamily } = gmState(entry, campaignId);
    return { ...summary, gm: { hidden, hiddenByFamily, ...(entry.listed !== null ? { campaignIds: entry.listed } : {}) } };
  };
  const record = (method: string, url: string, body?: unknown) =>
    state.requests.push({ method, path: new URL(url).pathname, campaignId: campaignOf(url), ...(body !== undefined ? { body } : {}) });
  let nextId = 100;

  server.use(
    http.get("/api/dnd5e/items", async ({ request }) => {
      const campaignId = campaignOf(request.url);
      record("LIST", request.url);
      if (campaignId !== null) await state.holdList.get(campaignId);
      const query = new URL(request.url).searchParams.get("q")?.toLowerCase() ?? "";
      const visible = [...stored.values()].filter(entry => available(entry, campaignId) && entry.item.name.toLowerCase().includes(query));
      const result: ItemListResult = {
        items: visible.map(entry => summaryOf(entry, campaignId)),
        total: visible.length,
        offset: 0,
        limit: null,
        facets: { kinds: ["concrete"], categories: [], origins: ["imported"], rarities: ["uncommon"], sources: ["DMG"] },
      };
      return json(result);
    }),
    http.post("/api/dnd5e/items/resolve", async ({ request }) => {
      const campaignId = campaignOf(request.url);
      const { refs } = (await request.json()) as { refs: ItemRef[] };
      record("RESOLVE", request.url, refs);
      return json({
        results: refs.map(ref => {
          const match = [...stored.values()].find(entry => entry.item.name.toLowerCase() === ref.name.toLowerCase() && available(entry, campaignId));
          return { ref, item: match ? summaryOf(match, campaignId) : null };
        }),
      });
    }),
    http.get("/api/dnd5e/items/:id", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      record("DETAIL", request.url);
      if (campaignId !== null) await state.holdDetail.get(campaignId);
      const entry = stored.get(Number(params.id));
      return entry && available(entry, campaignId) ? json({ item: detailOf(entry, campaignId) }) : apiError(404, "Item not found");
    }),
    http.get("/api/dnd5e/items/:id/members", () => json({ relation: null, members: [], total: 0, offset: 0, limit: 50 })),
    // What carries an item is GM-only; nothing carries these fixtures.
    http.get("/api/dnd5e/items/:id/usage", ({ params, request }) => {
      state.usageRequests.push({ id: Number(params.id), campaignId: campaignOf(request.url) });
      if (!isGm()) return apiError(403, "Only the GM can see what uses an item");
      return json({ entities: [], items: [], spells: [], options: [], characters: [] });
    }),
    // A create, or a "Duplicate as homebrew" draft's full input at its original's duplicate endpoint.
    ...["/api/dnd5e/items", "/api/dnd5e/items/:id/duplicate"].map(path => http.post(path, async ({ request }) => {
      const campaignId = campaignOf(request.url);
      const { placement, ...input } = (await request.json()) as ItemInput & { placement: CompendiumPlacement };
      record("POST", request.url, { ...input, placement });
      if (placement.campaignIds !== null && (campaignId === null || !placement.campaignIds.includes(campaignId))) {
        return apiError(400, "Wrong campaign");
      }
      const created: Stored = {
        item: { ...item(nextId++, input.name), ...input, origin: "homebrew" },
        libraryHidden: placement.hidden,
        listed: placement.campaignIds,
        flags: new Map((placement.campaignIds ?? []).map(id => [id, placement.hidden])),
      };
      stored.set(created.item.id, created);
      await state.afterCreate;
      return json({ item: detailOf(created, campaignId) }, 201);
    })),
    http.put("/api/dnd5e/items/:id", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      const input = (await request.json()) as ItemInput;
      record("PUT", request.url, input);
      const entry = stored.get(Number(params.id));
      if (!entry || !available(entry, campaignId)) return apiError(404, "Item not found");
      entry.item = { ...entry.item, ...input };
      return json({ item: detailOf(entry, campaignId) });
    }),
    http.put("/api/dnd5e/items/:id/visibility", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      const change = (await request.json()) as CompendiumVisibilityInput;
      record("VISIBILITY", request.url, change);
      await state.beforeVisibility;
      const entry = stored.get(Number(params.id))!;
      if (change.scope === "library") entry.libraryHidden = change.hidden;
      else if (change.hidden === null) entry.flags.delete(campaignId!);
      else entry.flags.set(campaignId!, change.hidden);
      const reply = json({ item: detailOf(entry, campaignId) });
      await state.afterVisibility;
      return reply;
    }),
    http.put("/api/dnd5e/items/:id/campaigns", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      const { campaignIds } = (await request.json()) as { campaignIds: number[] | null };
      record("CAMPAIGNS", request.url, { campaignIds });
      const entry = stored.get(Number(params.id))!;
      if (campaignIds !== null) {
        entry.flags = new Map(campaignIds.map(id => [id, entry.flags.get(id) ?? entry.libraryHidden]));
      }
      entry.listed = campaignIds;
      return json({ item: inCampaign(entry, campaignId) ? detailOf(entry, campaignId) : null });
    }),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
  );
  return state;
}

// The shell's campaign menu, reduced to one button per campaign.
const CampaignMenu = () => {
  const { campaigns, select } = useCampaignSelection();
  return <>{campaigns?.map(campaign => <button key={campaign.id} type="button" onClick={() => select(campaign.id)}>Open {campaign.name}</button>)}</>;
};

const renderAs = (user: User, route: string, campaigns: CampaignDTO[]) => {
  localStorage.setItem("test-user-id", String(user.id));
  // The first listed campaign is the account's last choice.
  localStorage.setItem(`ttrpg.lastCampaign.${user.id}`, String(campaigns[0].id));
  return renderWithProviders(<><Compendium /><RouterProbe /><CampaignMenu /></>, { route, user, campaigns });
};

const details = () => screen.findByLabelText("Item details");
const card = async (name: string) => within(await details()).findByRole("article", { name });
const pressRow = (row: HTMLElement) => act(() => void fireEvent.mouseDown(row));

async function chooseAction(name: string, action: string) {
  await userEvent.click(within(await card(name)).getByRole("button", { name: `Actions for ${name}` }));
  await userEvent.click(screen.getByRole("menuitem", { name: action }));
}

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

describe("Items in a campaign", () => {
  test("a player's item reads name the selected campaign, and a campaign that hides an item reads it as unavailable", async () => {
    const catalog = serveCatalog([bag, rope], { hiddenIn: { [brine.id]: [bag.id] } });
    renderAs(player, `/compendium?item=${bag.id}`, [ashes, brine]);

    expect(await within(await card("Bag of Holding")).findByText("This bag has an interior space.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await within(await details()).findByText("That item is not available.")).toBeVisible();
    expect(screen.queryByText("This bag has an interior space.")).not.toBeInTheDocument();
    const list = await screen.findByRole("listbox", { name: "Items" });
    await waitFor(() => expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual([expect.stringMatching(/^Rope of Climbing/)]));
    expect(catalog.requests.filter(request => request.method !== "RESOLVE").every(request => request.campaignId !== null)).toBe(true);
  });

  test("a player without a selected campaign is asked to choose one and reads nothing", async () => {
    const catalog = serveCatalog([bag]);
    localStorage.setItem("test-user-id", String(player.id));
    renderWithProviders(<Compendium />, { route: "/compendium?section=items", user: player, campaigns: [ashes, brine] });

    expect(await screen.findByText("Choose a campaign to browse items.")).toBeVisible();
    expect(catalog.requests).toEqual([]);
  });

  test("switching campaigns while a link preview and the next list are pending never shows the old campaign's answers", async () => {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag, rope], { hiddenIn: { [brine.id]: [bag.id] } });
    renderAs(player, `/compendium?item=${rope.id}`, [ashes, brine]);

    const page = await card("Rope of Climbing");
    const preview = await within(page).findByRole("button", { name: "Bag of Holding" });
    let releaseAshes = () => {};
    catalog.holdDetail.set(ashes.id, new Promise<void>(resolve => { releaseAshes = resolve; }));
    let releaseBrineList = () => {};
    catalog.holdList.set(brine.id, new Promise<void>(resolve => { releaseBrineList = resolve; }));
    await user.click(preview);
    await waitFor(() => expect(catalog.requests.some(request => request.method === "DETAIL" && request.path.endsWith(`/${bag.id}`))).toBe(true));

    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    // The Ashes list is not shown as Brine's while Brine's loads.
    await waitFor(() => expect(screen.queryByRole("listbox", { name: "Items" })).not.toBeInTheDocument());
    releaseAshes();
    releaseBrineList();
    const brinePage = await card("Rope of Climbing");
    // In Brine the mention is plain text: the bag is hidden there, and the held Ashes page never shows.
    expect(await within(brinePage).findByText("Keep the Bag of Holding close.")).toBeVisible();
    expect(within(brinePage).queryByRole("button", { name: "Bag of Holding" })).not.toBeInTheDocument();
    expect(screen.queryByText("This bag has an interior space.")).not.toBeInTheDocument();
    const list = await screen.findByRole("listbox", { name: "Items" });
    expect(within(list).getAllByRole("option")).toHaveLength(1);
  });

  test("a new item starts in this campaign only, hidden; the GM can list more campaigns or every campaign, and show it", async () => {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag]);
    renderAs(gm, "/compendium?section=items", [ashes, brine]);
    await screen.findByRole("listbox", { name: "Items" });

    await user.click(screen.getByRole("button", { name: "New item" }));
    expect(await screen.findByRole("radio", { name: "Only some campaigns" })).toBeChecked();
    // The campaign it is made in stays listed.
    expect(screen.getByRole("checkbox", { name: "Ashes" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ashes" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Brine" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show to players" })).not.toBeChecked();
    const name = screen.getByRole("textbox", { name: "Name" });
    act(() => name.focus());
    await user.type(name, "Ashen Key{Enter}", { skipClick: true });
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?item=100"));
    const post = catalog.requests.find(request => request.method === "POST")!;
    expect(post).toMatchObject({ campaignId: ashes.id, body: { name: "Ashen Key", placement: { campaignIds: [ashes.id], hidden: true } } });
    expect(await within(await card("Ashen Key")).findByText("Only in Ashes. Hidden from players.")).toBeVisible();
    const row = within(screen.getByRole("listbox", { name: "Items" })).getByRole("option", { name: /^Ashen Key/ });
    expect(within(row).getByText("Some campaigns")).toBeVisible();

    // A duplicate starts the same way; it can be listed for Brine too and shown.
    pressRow(within(screen.getByRole("listbox", { name: "Items" })).getByRole("option", { name: /^Bag of Holding/ }));
    await chooseAction("Bag of Holding", "Duplicate as homebrew");
    expect(await screen.findByRole("radio", { name: "Only some campaigns" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Brine" }));
    await user.click(screen.getByRole("checkbox", { name: "Show to players" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.requests.filter(request => request.method === "POST")).toHaveLength(2));
    expect(catalog.requests.filter(request => request.method === "POST")[1].body)
      .toMatchObject({ name: "Bag of Holding", placement: { campaignIds: [ashes.id, brine.id], hidden: false } });
    expect(await within(await card("Bag of Holding")).findByText("Only in Ashes and Brine.")).toBeVisible();

    // Or every campaign, shown by default.
    await user.click(screen.getByRole("button", { name: "New item" }));
    await user.click(await screen.findByRole("radio", { name: "Every campaign" }));
    expect(screen.queryByRole("checkbox", { name: "Brine" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Show to players by default" }));
    const third = screen.getByRole("textbox", { name: "Name" });
    act(() => third.focus());
    await user.type(third, "Open Lantern{Enter}", { skipClick: true });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.requests.filter(request => request.method === "POST")).toHaveLength(3));
    expect(catalog.requests.filter(request => request.method === "POST")[2].body)
      .toMatchObject({ name: "Open Lantern", placement: { campaignIds: null, hidden: false } });
  });

  test("a GM hides a shared item in this campaign only, then returns it to the library default", async () => {
    const catalog = serveCatalog([bag]);
    renderAs(gm, `/compendium?item=${bag.id}`, [ashes, brine]);
    await card("Bag of Holding");

    await chooseAction("Bag of Holding", "Hide from players in this campaign");
    expect(await within(await card("Bag of Holding")).findByText("Hidden from players in this campaign (library default: shown).")).toBeVisible();
    expect(catalog.requests.find(request => request.method === "VISIBILITY"))
      .toMatchObject({ campaignId: ashes.id, body: { scope: "campaign", hidden: true } });

    // Brine still follows the library default.
    await userEvent.click(screen.getByRole("button", { name: "Open Brine" }));
    const inBrine = await card("Bag of Holding");
    await waitFor(() => expect(within(inBrine).queryByRole("status")).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: "Open Ashes" }));
    await within(await card("Bag of Holding")).findByText(/Hidden from players in this campaign/);
    await chooseAction("Bag of Holding", "Use the library default (shown)");
    await waitFor(async () => expect(within(await card("Bag of Holding")).queryByRole("status")).not.toBeInTheDocument());
    expect(catalog.requests.filter(request => request.method === "VISIBILITY").at(-1))
      .toMatchObject({ campaignId: ashes.id, body: { scope: "campaign", hidden: null } });
  });

  test.each(["new", "duplicate", "edit"] as const)("the %s draft resumes only in its starting campaign", async kind => {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag]);
    catalog.stored.get(bag.id)!.listed = [ashes.id];
    renderAs(gm, `/compendium?item=${bag.id}`, [ashes, brine]);
    await card(bag.name);
    if (kind === "new") await user.click(screen.getByRole("button", { name: "New item" }));
    else await chooseAction(bag.name, kind === "duplicate" ? "Duplicate as homebrew" : "Edit");

    const name = screen.getByRole("textbox", { name: "Name" });
    act(() => name.focus());
    await user.keyboard("{Control>}a{/Control}Review Copy{Enter}");
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await screen.findByText("Return to Ashes to continue this draft, or discard it.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Ashes" }));
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Review Copy");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await card("Review Copy");
    const [write] = catalog.requests.filter(request => request.method === "POST" || request.method === "PUT");
    expect(write).toMatchObject({
      method: kind === "edit" ? "PUT" : "POST",
      campaignId: ashes.id,
      body: { name: "Review Copy", ...(kind === "edit" ? {} : { placement: { campaignIds: [ashes.id], hidden: true } }) },
    });
  });

  test.each(["campaign", "library"] as const)("a delayed %s visibility write leaves Brine with its own projection", async scope => {
    const catalog = serveCatalog([bag], scope === "library" ? { hiddenIn: { [ashes.id]: [bag.id] } } : {});
    const { queryClient } = renderAs(gm, `/compendium?item=${bag.id}`, [ashes, brine]);
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    if (scope === "library") catalog.beforeVisibility = gate;
    else catalog.afterVisibility = gate;

    try {
      await chooseAction(bag.name, scope === "library" ? "Hide by default in every campaign" : "Hide from players in this campaign");
      await waitFor(() => expect(catalog.requests).toContainEqual(expect.objectContaining({ method: "VISIBILITY", campaignId: ashes.id })));
      await userEvent.click(screen.getByRole("button", { name: "Open Brine" }));
      const current = await card(bag.name);
      expect(within(current).queryByText(/Hidden from players/)).not.toBeInTheDocument();
      release();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(within(current).queryAllByText("Hidden from players.")).toHaveLength(scope === "library" ? 1 : 0));
      expect(within(current).queryByText(/players in this campaign/)).not.toBeInTheDocument();
    } finally {
      release();
    }
  });

  test("an Ashes save that finishes in Brine leaves Brine on its own catalog", async () => {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag]);
    const { queryClient } = renderAs(gm, "/compendium?section=items", [ashes, brine]);
    let release = () => {};
    catalog.afterCreate = new Promise<void>(resolve => { release = resolve; });
    try {
      await user.click(await screen.findByRole("button", { name: "New item" }));
      const name = screen.getByRole("textbox", { name: "Name" });
      act(() => name.focus());
      await user.keyboard("Ashen Key{Enter}");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(catalog.requests).toContainEqual(expect.objectContaining({ method: "POST", campaignId: ashes.id })));
      await user.click(screen.getByRole("button", { name: "Open Brine" }));
      expect(await screen.findByText(/Return to Ashes/)).toBeVisible();
      release();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(currentUrl()).toBe("/compendium?section=items"));
      expect(screen.queryByRole("option", { name: /^Ashen Key/ })).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Open Ashes" }));
      expect(await screen.findByRole("option", { name: /^Ashen Key/ })).toBeVisible();
    } finally {
      release();
    }
  });

  test("a base item need not share the new item's campaigns: the picker offers this campaign's items and the save sends the base", async () => {
    const user = userEvent.setup();
    const key = item(9, "Ashen Bag");
    const catalog = serveCatalog([bag, rope, key]);
    catalog.stored.get(key.id)!.listed = [ashes.id];
    renderAs(gm, `/compendium?item=${rope.id}`, [ashes, brine]);

    await chooseAction(rope.name, "Duplicate as homebrew");
    await user.click(await screen.findByRole("button", { name: "+ Base item" }));
    await user.type(screen.getByRole("searchbox", { name: "Search the item catalog" }), "bag");
    const results = within(await screen.findByRole("list", { name: "Matching items" }));
    expect(results.getByRole("button", { name: /Bag of Holding/ })).toBeVisible();
    await user.click(results.getByRole("button", { name: /Ashen Bag/ }));
    await user.click(screen.getByRole("radio", { name: "Every campaign" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?item=100"));
    expect(catalog.requests.find(request => request.method === "POST")).toMatchObject({
      path: `/api/dnd5e/items/${rope.id}/duplicate`,
      body: { baseItemId: key.id, placement: { campaignIds: null, hidden: true } },
    });
  });

  test("Available in… lists more campaigns, and taking the current one off removes the item here only", async () => {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag, rope]);
    renderAs(gm, `/compendium?item=${bag.id}`, [ashes, brine]);
    await card(bag.name);

    await chooseAction(bag.name, "Available in…");
    let dialog = within(await screen.findByRole("dialog", { name: "Campaigns for Bag of Holding" }));
    expect(dialog.getByRole("radio", { name: "Every campaign" })).toBeChecked();
    await user.click(dialog.getByRole("radio", { name: "Only some campaigns" }));
    await user.click(dialog.getByRole("checkbox", { name: "Brine" }));
    await user.click(dialog.getByRole("button", { name: "Save campaigns" }));
    expect(await within(await card(bag.name)).findByText("Only in Ashes and Brine.")).toBeVisible();
    expect(catalog.requests.find(request => request.method === "CAMPAIGNS"))
      .toMatchObject({ campaignId: ashes.id, body: { campaignIds: [ashes.id, brine.id] } });
    const row = within(screen.getByRole("listbox", { name: "Items" })).getByRole("option", { name: /^Bag of Holding/ });
    await waitFor(() => expect(within(row).getByText("Some campaigns")).toBeVisible());

    // Taking Ashes off: the item leaves Ashes, for the GM too, and stays in Brine.
    await chooseAction(bag.name, "Available in…");
    dialog = within(await screen.findByRole("dialog", { name: "Campaigns for Bag of Holding" }));
    await user.click(dialog.getByRole("checkbox", { name: "Ashes" }));
    expect(dialog.getByRole("note")).toHaveTextContent("Bag of Holding will no longer be in Ashes, for you or its players.");
    // The last listed campaign cannot be unchecked.
    expect(dialog.getByRole("checkbox", { name: "Brine" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Save campaigns" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Campaigns for Bag of Holding" })).not.toBeInTheDocument());
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: "Items" })).queryByRole("option", { name: /^Bag of Holding/ }))
      .not.toBeInTheDocument());
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=items"));
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await screen.findByRole("option", { name: /^Bag of Holding/ })).toBeVisible();
  });

  /**
   * Hides the Bag in Ashes and holds that committed response, removes `removed` from the Bag's
   * campaigns through Edit → Available in…, then delivers the older response and goes Back to the
   * Bag's URL. `whileHeld` checks the page before delivery.
   */
  async function removeWhileVisibilityHeld(removed: CampaignDTO, whileHeld: () => Promise<void>) {
    const user = userEvent.setup();
    const catalog = serveCatalog([bag, rope]);
    const entry = catalog.stored.get(bag.id)!;
    entry.listed = [ashes.id, brine.id];
    let release = () => {};
    catalog.afterVisibility = new Promise<void>(resolve => { release = resolve; });
    const { queryClient } = renderAs(gm, `/compendium?item=${bag.id}`, [ashes, brine]);

    try {
      await chooseAction(bag.name, "Hide from players in this campaign");
      await waitFor(() => expect(entry.flags.get(ashes.id)).toBe(true));

      // Edit opens a history entry. After removal, Back returns to the earlier item URL.
      await chooseAction(bag.name, "Edit");
      await screen.findByRole("textbox", { name: "Name" });
      await chooseAction(bag.name, "Available in…");
      const dialog = within(await screen.findByRole("dialog", { name: `Campaigns for ${bag.name}` }));
      await user.click(dialog.getByRole("checkbox", { name: removed.name }));
      await user.click(dialog.getByRole("button", { name: "Save campaigns" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: `Campaigns for ${bag.name}` })).not.toBeInTheDocument());
      expect(queryClient.isMutating()).toBe(1);
      await whileHeld();

      await act(async () => release());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await go(-1);
      await waitFor(() => expect(currentUrl()).toBe(`/compendium?item=${bag.id}`));
    } finally {
      release();
    }
    return user;
  }

  test("a held visibility response cannot restore an item removed from this campaign", async () => {
    await removeWhileVisibilityHeld(ashes, () => waitFor(() => expect(currentUrl()).toBe("/compendium?section=items")));

    expect(await within(await details()).findByText("That item is not available.")).toBeVisible();
    expect(screen.queryByRole("option", { name: /^Bag of Holding/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: `Actions for ${bag.name}` })).not.toBeInTheDocument();
  });

  test("a held visibility response cannot restore an item removed from another campaign", async () => {
    const user = await removeWhileVisibilityHeld(brine, async () => {
      expect(await within(await details()).findByText(/Only in Ashes\./)).toBeVisible();
    });

    expect(await within(await card(bag.name)).findByText(/Only in Ashes\./)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await within(await details()).findByText("That item is not available.")).toBeVisible();
    expect(screen.queryByRole("option", { name: /^Bag of Holding/ })).not.toBeInTheDocument();
  });
});
