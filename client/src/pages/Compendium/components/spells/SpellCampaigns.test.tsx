import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { Spell, SpellInput, SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import type { User } from "src/api/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { persistentContext } from "../pcSheet/testSupport/fixtures.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";

// Campaign scope for spells (shared/domain/compendiumScope.ts): every read and write names the
// selected campaign, a shared spell can be revealed or hidden per campaign, a new spell starts in
// the campaign only and hidden, and a mention of a spell a campaign lacks keeps its authored label.

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser({ id: 1, username: "gm", isGm: true });
const player = testUser({ id: 2, username: "ann", isGm: false });
const ashes = testCampaign({ id: 11, name: "Ashes" });
const brine = testCampaign({ id: 12, name: "Brine" });

const spell = (id: number, name: string, patch: Partial<Spell> = {}): Spell => ({
  id,
  name,
  source: "XPHB",
  level: 3,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: false },
  materialConsumed: false,
  range: "150 feet",
  rangeFeet: 150,
  duration: "Instantaneous",
  description: `${name} text.`,
  classes: ["Wizard"],
  damageTypes: [],
  saves: [],
  conditions: [],
  aliases: [],
  cast: { steps: [] },
  revision: 1,
  locallyEdited: false,
  ...patch,
});

const fireball = spell(7, "Fireball", { description: "A bright streak flashes from you." });
// Its text mentions Fireball under an authored label.
const bolt = spell(8, "Lightning Bolt", { description: "Stronger than {@spell Fireball|XPHB|the streak} in rain." });
const wren: DnD5eEntityDetails = {
  templateId: 1,
  name: "Wren",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "pc",
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  spellcasting: [{
    name: "Spellcasting",
    descriptions: [],
    frequencyGroups: [{ frequency: "will", spells: [{ name: fireball.name }, { name: bolt.name }] }],
  }],
};

// `listed`: the spell's campaigns, or null for every campaign. `flags`: an every-campaign spell's
// overrides, or a listed spell's flag in each of its campaigns.
type Stored = { spell: Spell; libraryHidden: boolean; listed: number[] | null; flags: Map<number, boolean> };

/** A spell server that answers per campaign, as the spell API does. */
function serveSpells(spells: Spell[], options: { hiddenIn?: Record<number, number[]> } = {}) {
  const stored = new Map<number, Stored>(spells.map(entry => [entry.id, {
    spell: entry,
    libraryHidden: false,
    listed: null,
    flags: new Map(Object.entries(options.hiddenIn ?? {}).flatMap(([campaign, ids]) =>
      (ids.includes(entry.id) ? [[Number(campaign), true] as const] : []))),
  }]));
  const state = {
    stored,
    requests: [] as Array<{ method: string; path: string; campaignId: number | null; body?: unknown }>,
    holdDetail: new Map<number, Promise<void>>(),
    afterDelete: Promise.resolve(),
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
    ...(entry.listed !== null ? { campaignIds: entry.listed } : { libraryHidden: entry.libraryHidden }),
    ...(entry.listed === null && campaignId !== null && entry.flags.has(campaignId) ? { overridden: true as const } : {}),
  });
  const detailOf = (entry: Stored, campaignId: number | null): Spell =>
    (isGm() ? { ...entry.spell, gm: gmState(entry, campaignId) } : entry.spell);
  const summaryOf = (entry: Stored, campaignId: number | null): SpellSummary => {
    const { id, name, source, level, school, ritual, concentration, castingTime, castingUnit, components, classes, damageTypes, saves, aliases } = entry.spell;
    const summary: SpellSummary = { id, name, source, level, school, ritual, concentration, castingTime, castingUnit, components, classes, damageTypes, saves, aliases };
    if (!isGm()) return summary;
    const { hidden } = gmState(entry, campaignId);
    return { ...summary, gm: { hidden, ...(entry.listed !== null ? { campaignIds: entry.listed } : {}) } };
  };
  const record = (method: string, url: string, body?: unknown) =>
    state.requests.push({ method, path: new URL(url).pathname, campaignId: campaignOf(url), ...(body !== undefined ? { body } : {}) });
  let nextId = 100;

  server.use(
    http.get("/api/dnd5e/spells", ({ request }) => {
      const campaignId = campaignOf(request.url);
      record("LIST", request.url);
      return json({ spells: [...stored.values()].filter(entry => available(entry, campaignId)).map(entry => summaryOf(entry, campaignId)) });
    }),
    http.get("/api/dnd5e/spells/:id", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      record("DETAIL", request.url);
      if (campaignId !== null) await state.holdDetail.get(campaignId);
      const entry = stored.get(Number(params.id));
      return entry && available(entry, campaignId) ? json({ spell: detailOf(entry, campaignId) }) : apiError(404, "Spell not found");
    }),
    http.get("/api/dnd5e/spells/:id/usage", () => json({ entities: [] })),
    // A create, or a "Duplicate as homebrew" draft's full input at its original's duplicate endpoint.
    ...["/api/dnd5e/spells", "/api/dnd5e/spells/:id/duplicate"].map(path => http.post(path, async ({ request }) => {
      const campaignId = campaignOf(request.url);
      const { placement, ...input } = (await request.json()) as SpellInput & { placement: CompendiumPlacement };
      record("POST", request.url, { ...input, placement });
      const created: Stored = {
        spell: { ...spell(nextId++, input.name), ...input, locallyEdited: false },
        libraryHidden: placement.hidden,
        listed: placement.campaignIds,
        flags: new Map((placement.campaignIds ?? []).map(id => [id, placement.hidden])),
      };
      stored.set(created.spell.id, created);
      return json({ spell: detailOf(created, campaignId) }, 201);
    })),
    http.put("/api/dnd5e/spells/:id/visibility", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      const change = (await request.json()) as CompendiumVisibilityInput;
      record("VISIBILITY", request.url, change);
      const entry = stored.get(Number(params.id))!;
      if (change.scope === "library") entry.libraryHidden = change.hidden;
      else if (change.hidden === null) entry.flags.delete(campaignId!);
      else entry.flags.set(campaignId!, change.hidden);
      return json({ spell: detailOf(entry, campaignId) });
    }),
    http.put("/api/dnd5e/spells/:id/campaigns", async ({ params, request }) => {
      const campaignId = campaignOf(request.url);
      const { campaignIds } = (await request.json()) as { campaignIds: number[] | null };
      record("CAMPAIGNS", request.url, { campaignIds });
      const entry = stored.get(Number(params.id))!;
      if (campaignIds !== null) entry.flags = new Map(campaignIds.map(id => [id, entry.flags.get(id) ?? entry.libraryHidden]));
      entry.listed = campaignIds;
      return json({ spell: inCampaign(entry, campaignId) ? detailOf(entry, campaignId) : null });
    }),
    http.delete("/api/dnd5e/spells/:id", async ({ params, request }) => {
      const id = Number(params.id);
      const entry = stored.get(id);
      if (!entry || !available(entry, campaignOf(request.url)) || !isGm()) return apiError(404, "Spell not found");
      stored.delete(id);
      record("DELETE", request.url);
      await state.afterDelete;
      return new Response(null, { status: 204 });
    }),
    // The other tabs stay mounted; they are covered in their own tests.
    http.get(ITEM_LISTS, () =>
      json({ items: [], total: 0, offset: 0, limit: null, facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] } })),
    http.post("/api/dnd5e/items/resolve", () => json({ results: [] })),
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

const details = () => screen.findByLabelText("Spell details");
const card = async (name: string) => within(await details()).findByRole("article", { name });
const spellList = () => screen.findByRole("listbox", { name: "Spells" });
const listed = async () => within(await spellList()).getAllByRole("option").map(option => option.textContent ?? "");
const pressRow = (row: HTMLElement) => act(() => void fireEvent.mouseDown(row));
const toolbar = () => within(screen.getByRole("toolbar", { name: "Editing" }));
const openCampaign = (campaign: CampaignDTO) => userEvent.click(screen.getByRole("button", { name: `Open ${campaign.name}` }));

async function chooseAction(name: string, action: string) {
  // The menu comes with the full spell, which can land after the card (14-E17: the pane is drawn before the list arrives).
  await userEvent.click(await within(await card(name)).findByRole("button", { name: `Options for ${name}` }));
  await userEvent.click(screen.getByRole("menuitem", { name: action }));
}

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function serveBrineCaster(affectedReady = Promise.resolve()) {
  serveSpells([fireball]);
  server.use(http.get("/api/dnd5e/spells/:id/usage", async ({ request }) => {
    const query = new URL(request.url).searchParams;
    const affected = query.get("scope") === "affected";
    if (affected) await affectedReady;
    const includesBrine = affected || Number(query.get("campaignId")) === brine.id;
    return json({ entities: includesBrine ? [{ id: 41, name: "Tide Mage" }] : [] });
  }));
}

describe("Spells in a campaign", () => {
  test("the current campaign's usage and the delete confirmation reflect their respective scopes", async () => {
    let release = () => {};
    serveBrineCaster(new Promise<void>(resolve => { release = resolve; }));
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);

    try {
      const usedBy = within(await screen.findByRole("region", { name: "Used by" }));
      expect(await usedBy.findByText("Nothing in this campaign uses it.")).toBeVisible();
      await chooseAction("Fireball", "Delete…");
      const confirm = within(screen.getByRole("dialog", { name: "Delete Fireball?" }));
      expect(confirm.getByRole("button", { name: "Delete spell" })).toBeDisabled();
    } finally {
      release();
    }
    const confirm = within(screen.getByRole("dialog", { name: "Delete Fireball?" }));
    expect(await confirm.findByText(/1 creature names it/)).toBeVisible();
    expect(confirm.getByRole("button", { name: "Delete spell" })).toBeEnabled();
  });

  test("renaming a shared spell warns about a creature whose campaign also uses it", async () => {
    const user = userEvent.setup();
    installMatchMedia(1280, { pointer: "fine" });
    serveBrineCaster();
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);

    await chooseAction("Fireball", "Edit");
    const name = await screen.findByRole("textbox", { name: "Name" });
    await user.clear(name);
    act(() => name.focus());
    await user.type(name, "Flame Ball{Enter}", { skipClick: true });
    expect(await screen.findByText(/1 creature names this spell/)).toBeVisible();
  });

  test("a player's reads name the campaign; a spell hidden there leaves the list and its mention keeps the authored label", async () => {
    const catalog = serveSpells([fireball, bolt], { hiddenIn: { [brine.id]: [fireball.id] } });
    renderAs(player, `/compendium?spell=${bolt.id}`, [ashes, brine]);

    const inAshes = await card("Lightning Bolt");
    expect(await within(inAshes).findByRole("link", { name: "the streak" })).toBeVisible();
    expect(await listed()).toEqual([expect.stringMatching(/^Fireball/), expect.stringMatching(/^Lightning Bolt/)]);

    await openCampaign(brine);
    const inBrine = await card("Lightning Bolt");
    await waitFor(() => expect(within(inBrine).queryByRole("link", { name: "the streak" })).not.toBeInTheDocument());
    expect(within(inBrine).getByText("Stronger than the streak in rain.")).toBeVisible();
    await waitFor(async () => expect(await listed()).toEqual([expect.stringMatching(/^Lightning Bolt/)]));
    expect(catalog.requests.every(request => request.campaignId !== null)).toBe(true);
  });

  test("a player without a selected campaign is asked to choose one and reads nothing", async () => {
    const catalog = serveSpells([fireball]);
    localStorage.setItem("test-user-id", String(player.id));
    renderWithProviders(<Compendium />, { route: "/compendium?section=spells", user: player, campaigns: [ashes, brine] });

    expect(await screen.findByText("Choose a campaign to browse spells.")).toBeVisible();
    expect(catalog.requests).toEqual([]);
  });

  test.each(["tab switch", "remount"])("returning to My Characters after a %s refreshes spell links and previews", async returnVia => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball, bolt]);
    server.use(
      http.get("/api/dnd5e/entities/mine", () => json({ entities: [wren] })),
      http.get("/api/dnd5e/entities/mine/1", () => json({ entity: wren })),
      http.get("/api/dnd5e/entities/1/pc-sheet", () => json(projectPcSheet({ entity: wren, context: persistentContext() }))),
    );
    const { rerender } = renderAs(player, "/compendium?entity=1&tab=spells", [ashes]);
    const sheet = await screen.findByLabelText("Character details");
    await user.click(await within(sheet).findByRole("button", { name: "Fireball" }));
    expect(await screen.findByText(fireball.description)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close spell preview" }));
    await user.click(within(sheet).getByRole("button", { name: "Lightning Bolt" }));
    expect(await screen.findByText("Stronger than the streak in rain.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close spell preview" }));

    if (returnVia === "tab switch") await user.click(screen.getByRole("tab", { name: "Items" }));
    else rerender(<></>);
    catalog.stored.get(fireball.id)!.flags.set(ashes.id, true);
    const lightningBolt = catalog.stored.get(bolt.id)!;
    lightningBolt.spell = { ...bolt, description: "A fresh stroke of lightning." };
    if (returnVia === "tab switch") await user.click(screen.getByRole("tab", { name: "Entities" }));
    else rerender(<Compendium />);

    const revisitedSheet = within(await screen.findByLabelText("Character details"));
    expect(await revisitedSheet.findByText("Fireball")).toBeVisible();
    expect(revisitedSheet.queryByRole("button", { name: "Fireball" })).not.toBeInTheDocument();
    await user.click(await revisitedSheet.findByRole("button", { name: "Lightning Bolt" }));
    expect(await screen.findByText("A fresh stroke of lightning.")).toBeVisible();
    expect(screen.queryByText(fireball.description)).not.toBeInTheDocument();
  });

  test("switching campaigns while a spell's page is pending never shows the old campaign's answer", async () => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball, bolt], { hiddenIn: { [brine.id]: [fireball.id] } });
    renderAs(player, `/compendium?spell=${bolt.id}`, [ashes, brine]);

    // A mention in the reader selects the spell it names; its page is slow in Ashes.
    const page = await card("Lightning Bolt");
    let releaseAshes = () => {};
    catalog.holdDetail.set(ashes.id, new Promise<void>(resolve => { releaseAshes = resolve; }));
    await user.click(await within(page).findByRole("link", { name: "the streak" }));
    await waitFor(() => expect(catalog.requests.some(request => request.method === "DETAIL" && request.path.endsWith(`/${fireball.id}`))).toBe(true));
    expect(await within(await card("Fireball")).findByLabelText("Loading spell")).toBeVisible();

    await openCampaign(brine);
    releaseAshes();
    // Brine hides Fireball: its held Ashes page never shows there.
    expect(await within(await details()).findByText("That spell is not in the compendium.")).toBeVisible();
    await waitFor(async () => expect(await listed()).toEqual([expect.stringMatching(/^Lightning Bolt/)]));
    expect(screen.queryByText("A bright streak flashes from you.")).not.toBeInTheDocument();
  });

  test("a duplicate starts in this campaign only, hidden, and the GM can list another campaign and show it", async () => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball]);
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);

    await chooseAction("Fireball", "Duplicate as homebrew");
    await screen.findByRole("toolbar", { name: "Editing" });
    expect(screen.getByRole("radio", { name: "Only some campaigns" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ashes" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ashes" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Brine" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Show to players" })).not.toBeChecked();
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=100"));
    expect(catalog.requests.find(request => request.method === "POST")).toMatchObject({
      path: `/api/dnd5e/spells/${fireball.id}/duplicate`, campaignId: ashes.id,
      body: { name: "Fireball", source: "homebrew", placement: { campaignIds: [ashes.id], hidden: true } },
    });
    const created = await card("Fireball");
    expect(within(created).getByText("Only in Ashes. Hidden from players.")).toBeVisible();
    const row = within(await spellList()).getAllByRole("option").find(option => option.getAttribute("aria-selected") === "true")!;
    expect(within(row).getByText("Some campaigns")).toBeVisible();
    expect(within(row).getByText("Hidden")).toBeVisible();

    // A second duplicate, listed for Brine too and shown.
    pressRow(within(await spellList()).getAllByRole("option").find(option => option.getAttribute("aria-selected") !== "true")!);
    await chooseAction("Fireball", "Duplicate as homebrew");
    await screen.findByRole("toolbar", { name: "Editing" });
    await user.click(screen.getByRole("checkbox", { name: "Brine" }));
    await user.click(screen.getByRole("checkbox", { name: "Show to players" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.requests.filter(request => request.method === "POST")).toHaveLength(2));
    expect(catalog.requests.filter(request => request.method === "POST")[1].body)
      .toMatchObject({ placement: { campaignIds: [ashes.id, brine.id], hidden: false } });
    expect(await within(await card("Fireball")).findByText("Only in Ashes and Brine.")).toBeVisible();
  });

  test("a GM hides a shared spell in this campaign only, then returns it to the library default", async () => {
    const catalog = serveSpells([fireball]);
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);
    await card("Fireball");

    await chooseAction("Fireball", "Hide from players in this campaign");
    expect(await within(await card("Fireball")).findByText("Hidden from players in this campaign (library default: shown).")).toBeVisible();
    expect(catalog.requests.find(request => request.method === "VISIBILITY"))
      .toMatchObject({ campaignId: ashes.id, body: { scope: "campaign", hidden: true } });

    await openCampaign(brine);
    await waitFor(async () => expect(within(await card("Fireball")).queryByRole("status")).not.toBeInTheDocument());

    await openCampaign(ashes);
    await chooseAction("Fireball", "Use the library default (shown)");
    await waitFor(async () => expect(within(await card("Fireball")).queryByRole("status")).not.toBeInTheDocument());
    expect(catalog.requests.filter(request => request.method === "VISIBILITY").at(-1))
      .toMatchObject({ campaignId: ashes.id, body: { scope: "campaign", hidden: null } });
  });

  test("Available in… taking off the current campaign removes the spell here, also for the GM", async () => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball, bolt]);
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);
    await card("Fireball");

    await chooseAction("Fireball", "Available in…");
    const dialog = await screen.findByRole("dialog", { name: "Campaigns for Fireball" });
    await user.click(within(dialog).getByRole("radio", { name: "Only some campaigns" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Brine" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Ashes" }));
    expect(within(dialog).getByRole("note")).toHaveTextContent("Fireball will no longer be in Ashes, for you or its players.");
    // The last checked campaign stays.
    expect(within(dialog).getByRole("checkbox", { name: "Brine" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Save campaigns" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=spells"));
    expect(catalog.requests.find(request => request.method === "CAMPAIGNS"))
      .toMatchObject({ campaignId: ashes.id, body: { campaignIds: [brine.id] } });
    await waitFor(async () => expect(await listed()).toEqual([expect.stringMatching(/^Lightning Bolt/)]));

    await openCampaign(brine);
    await waitFor(async () => expect(await listed()).toEqual([expect.stringMatching(/^Fireball/), expect.stringMatching(/^Lightning Bolt/)]));
    pressRow(within(await spellList()).getByRole("option", { name: /^Fireball/ }));
    expect(await within(await card("Fireball")).findByText("Only in Brine.")).toBeVisible();
  });

  test.each(["Ashes", "Brine"])("a delayed delete leaves the spell the GM opened in %s selected", async campaignName => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball, bolt]);
    catalog.stored.get(fireball.id)!.listed = [ashes.id];
    let release = () => {};
    catalog.afterDelete = new Promise<void>(resolve => { release = resolve; });
    const { queryClient } = renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);

    try {
      await chooseAction("Fireball", "Delete…");
      const confirm = screen.getByRole("button", { name: "Delete spell" });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);
      await waitFor(() => expect(catalog.requests.find(request => request.method === "DELETE"))
        .toMatchObject({ campaignId: ashes.id }));
      // Closing the dialog does not stop a delete already sent.
      await user.click(screen.getByRole("button", { name: "Cancel" }));

      if (campaignName === "Brine") await openCampaign(brine);
      pressRow(within(await spellList()).getByRole("option", { name: /^Lightning Bolt/ }));
      expect(await within(await card("Lightning Bolt")).findByRole("button", { name: "Options for Lightning Bolt" })).toBeVisible();
      await act(async () => release());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(currentUrl()).toBe(`/compendium?spell=${bolt.id}`);
      expect(await card("Lightning Bolt")).toBeVisible();
    } finally {
      release();
    }
  });

  test("deleting the selected spell clears the reader and removes the spell from the list", async () => {
    const user = userEvent.setup();
    serveSpells([fireball, bolt]);
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes]);

    await chooseAction("Fireball", "Delete…");
    const confirm = screen.getByRole("button", { name: "Delete spell" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=spells"));
    expect(await listed()).toEqual([expect.stringMatching(/^Lightning Bolt/)]);
  });

  test("a new spell's draft stays parked in its campaign and saves there after Ashes → Brine → Ashes", async () => {
    const user = userEvent.setup();
    const catalog = serveSpells([fireball]);
    renderAs(gm, `/compendium?spell=${fireball.id}`, [ashes, brine]);

    await chooseAction("Fireball", "Duplicate as homebrew");
    await screen.findByRole("toolbar", { name: "Editing" });
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    act(() => name.focus());
    await user.type(name, "Ember Ball{Enter}", { skipClick: true });

    await openCampaign(brine);
    expect(await screen.findByText("Return to Ashes to continue this draft, or discard it.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Ember Ball (Ashes)");
    expect(screen.queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();

    await openCampaign(ashes);
    await screen.findByRole("toolbar", { name: "Editing" });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Ember Ball");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(catalog.requests.filter(request => request.method === "POST")).toHaveLength(1));
    expect(catalog.requests.find(request => request.method === "POST"))
      .toMatchObject({ campaignId: ashes.id, body: { name: "Ember Ball", placement: { campaignIds: [ashes.id], hidden: true } } });
  });
});
