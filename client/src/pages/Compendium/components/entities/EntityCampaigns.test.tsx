import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { persistentContext } from "../pcSheet/testSupport/fixtures.js";
import type { CompendiumGmState, CompendiumPlacement } from "shared/domain/compendiumScope.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { ItemListResult } from "shared/domain/dnd5e/item.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { CreateEntityBody } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import type { User } from "src/api/types.js";
import { updateTemplateCache } from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { PC_CATALOG_KEYS } from "../../api/query/pcSheetKeys.js";
import { Compendium } from "../Compendium.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const template = (templateId: number, name: string, patch: Partial<DnD5eEntityDetails> = {}): DnD5eEntityDetails => ({
  templateId,
  name,
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "creature",
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 10, cha: 10 },
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  ...patch,
});

const gm = testUser({ id: 1, username: "gm", isGm: true });
const ann = testUser({ id: 2, username: "ann", isGm: false });
const ashes: CampaignDTO = { id: 21, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 22, name: "Brine", description: "", driveUrl: null, archived: false };

// Goblin is in every campaign and shown. Mayor Hale is hidden in Ashes. Wren is Ann's PC in the
// Ashes party, hidden from browsing in Ashes. The Kraken is only in Brine.
const goblin = template(31, "Goblin", { cr: "1/4" });
const mayor = template(32, "Mayor Hale", { role: "npc", settings: { compendium: { featured: true } }, controllerUserIds: [] });
const wren = template(33, "Wren", { role: "pc", hp: 30, controllerUserIds: [ann.id] });
const kraken = template(34, "Kraken", { cr: "23", size: "gargantuan" });

/** An entity's campaigns: every one (`listed: null`) with a library default and overrides, or a list with each campaign's flag. */
type Scope = { listed: number[] | null; libraryHidden: boolean; flags: Map<number, boolean> };

type Request = { method: string; campaignId: number | null; id?: number; body?: unknown };

const campaignOf = (request: globalThis.Request) => {
  const raw = new URL(request.url).searchParams.get("campaignId");
  return raw === null ? null : Number(raw);
};
const signedInAsGm = () => localStorage.getItem("test-user-gm") === "true";

// The entity endpoints as the server scopes them (see entityScopeModel.ts on the server).
function serveEntities() {
  const store = new Map([goblin, mayor, wren, kraken].map(entity => [entity.templateId, entity]));
  const scopes = new Map<number, Scope>([
    [goblin.templateId, { listed: null, libraryHidden: false, flags: new Map() }],
    [mayor.templateId, { listed: null, libraryHidden: false, flags: new Map([[ashes.id, true]]) }],
    [wren.templateId, { listed: null, libraryHidden: false, flags: new Map([[ashes.id, true]]) }],
    [kraken.templateId, { listed: [brine.id], libraryHidden: false, flags: new Map([[brine.id, false]]) }],
  ]);
  const requests: Request[] = [];
  const holds = new Map<number | null, Promise<void>>();
  let nextId = 101;

  const available = (id: number, campaignId: number | null) => {
    const scope = scopes.get(id)!;
    return scope.listed === null || (campaignId !== null && scope.listed.includes(campaignId));
  };
  const hidden = (id: number, campaignId: number | null) => {
    const scope = scopes.get(id)!;
    return (campaignId === null ? undefined : scope.flags.get(campaignId)) ?? scope.libraryHidden;
  };
  const gmState = (id: number, campaignId: number | null): CompendiumGmState => {
    const scope = scopes.get(id)!;
    if (scope.listed !== null) return { hidden: hidden(id, campaignId), campaignIds: scope.listed };
    const overridden = campaignId !== null && scope.flags.has(campaignId);
    return { hidden: hidden(id, campaignId), libraryHidden: scope.libraryHidden, ...(overridden ? { overridden: true as const } : {}) };
  };
  const visible = (id: number, campaignId: number | null) =>
    available(id, campaignId) && (signedInAsGm() || !hidden(id, campaignId));
  const summary = (entity: DnD5eEntityDetails, campaignId: number | null): DnD5eEntitySummary => ({
    templateId: entity.templateId, name: entity.name, role: entity.role, hp: entity.hp, cr: entity.cr,
    creatureType: entity.creatureType, size: entity.size,
    featuredNpc: entity.role === "npc" && entity.settings?.compendium?.featured === true,
    source: entity.source, imported: entity.imported, locallyEdited: entity.locallyEdited,
    ...(signedInAsGm() ? { gm: gmState(entity.templateId, campaignId) } : {}),
  });
  const list = (campaignId: number | null) => [...store.values()]
    .filter(entity => visible(entity.templateId, campaignId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(entity => summary(entity, campaignId));
  const empty: ItemListResult = { items: [], total: 0, offset: 0, limit: 50, facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] } };

  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get(ITEM_LISTS, () => json(empty)),
    http.get("/api/dnd5e/entities/summary", async ({ request }) => {
      const campaignId = campaignOf(request);
      requests.push({ method: "SUMMARY", campaignId });
      const answer = list(campaignId);
      await holds.get(campaignId);
      return json({ entities: answer });
    }),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = (await request.json()) as { entityIds: number[] };
      return json({ entities: entityIds.flatMap(id => store.get(id) ?? []) });
    }),
    http.get("/api/dnd5e/entities/mine", ({ request }) =>
      json({ entities: campaignOf(request) === ashes.id ? [summary(wren, ashes.id)] : [] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", ({ params, request }) =>
      campaignOf(request) === ashes.id && Number(params.id) === wren.templateId
        ? json(projectPcSheet({
          entity: wren, context: persistentContext(), revisions: { inventory: 1 },
          inventory: [{ rowId: "rope-1", name: "Rope", quantity: 1 }],
        }))
        : json({ message: "Character not found" }, 404)),
    http.get("/api/dnd5e/entities/mine/:id", ({ params, request }) =>
      campaignOf(request) === ashes.id && Number(params.id) === wren.templateId
        ? json({ entity: wren })
        : json({ message: "Character not found" }, 404)),
    http.get("/api/dnd5e/entities/:id/inventory", ({ params }) =>
      Number(params.id) === wren.templateId
        ? json({ items: [{ name: "Rope", quantity: 1 }], revision: 1 })
        : json({ message: "Inventory not found" }, 404)),
    http.get("/api/dnd5e/entities/:id", ({ params, request }) => {
      const id = Number(params.id);
      const campaignId = campaignOf(request);
      requests.push({ method: "GET", campaignId, id });
      const entity = store.get(id);
      if (!entity || !visible(id, campaignId)) return json({ message: "Entity not found" }, 404);
      // A player's reference sheet: no settings, no controllers.
      const reference: DnD5eEntityDetails = { ...entity };
      delete reference.settings;
      delete reference.controllerUserIds;
      return json({ entity: reference });
    }),
    http.post("/api/dnd5e/entities", async ({ request }) => {
      const campaignId = campaignOf(request);
      const body = (await request.json()) as CreateEntityBody;
      requests.push({ method: "POST", campaignId, body });
      const entity: DnD5eEntityDetails = {
        ...body.data, templateId: nextId++, createdAt: "2026-02-01T00:00:00.000Z", source: "homebrew", imported: false, locallyEdited: false,
      };
      store.set(entity.templateId, entity);
      const { campaignIds, hidden: startsHidden }: CompendiumPlacement = body.placement;
      scopes.set(entity.templateId, {
        listed: campaignIds, libraryHidden: startsHidden, flags: new Map((campaignIds ?? []).map(id => [id, startsHidden])),
      });
      return json({ insertId: entity.templateId, entity, summary: summary(entity, campaignId) }, 201);
    }),
    http.put("/api/dnd5e/entities/:id/visibility", async ({ params, request }) => {
      const id = Number(params.id);
      const campaignId = campaignOf(request);
      const body = (await request.json()) as { scope: "campaign" | "library"; hidden: boolean | null };
      requests.push({ method: "VISIBILITY", campaignId, id, body });
      const scope = scopes.get(id)!;
      if (body.scope === "library") scope.libraryHidden = body.hidden as boolean;
      else if (body.hidden === null) scope.flags.delete(campaignId!);
      else scope.flags.set(campaignId!, body.hidden);
      return json({ entity: summary(store.get(id)!, campaignId) });
    }),
    http.put("/api/dnd5e/entities/:id/campaigns", async ({ params, request }) => {
      const id = Number(params.id);
      const campaignId = campaignOf(request);
      const body = (await request.json()) as { campaignIds: number[] | null };
      requests.push({ method: "CAMPAIGNS", campaignId, id, body });
      const scope = scopes.get(id)!;
      if (body.campaignIds !== null) {
        scope.flags = new Map(body.campaignIds.map(listed => [listed, hidden(id, listed)]));
      }
      scope.listed = body.campaignIds;
      return json({ entity: available(id, campaignId) ? summary(store.get(id)!, campaignId) : null });
    }),
  );
  return {
    requests,
    scopes,
    /** Holds the summary answers for one campaign until the returned release is called. */
    holdSummaries: (campaignId: number) => {
      let release!: () => void;
      holds.set(campaignId, new Promise<void>(done => { release = done; }));
      return () => { holds.delete(campaignId); release(); };
    },
  };
}

// The shell's campaign menu, reduced to one button per campaign.
const CampaignMenu = () => {
  const { campaigns, select } = useCampaignSelection();
  return <>{campaigns?.map(campaign => <button key={campaign.id} type="button" onClick={() => select(campaign.id)}>Open {campaign.name}</button>)}</>;
};

const renderAs = (user: User, route: string, campaign = ashes) => {
  localStorage.setItem("test-user-id", String(user.id));
  localStorage.setItem("test-user-gm", String(user.isGm));
  localStorage.setItem(`ttrpg.lastCampaign.${user.id}`, String(campaign.id));
  return renderWithProviders(
    <><Compendium /><RouterProbe /><CampaignMenu /></>,
    { route, user, campaigns: [ashes, brine], party: { [ashes.id]: [] } },
  );
};

const details = () => within(screen.getByLabelText("Entity details"));
const toolbar = () => within(details().getByRole("toolbar", { name: "Editing" }));
const entityList = () => screen.findByRole("listbox", { name: "Entities" });
const names = async () => within(await entityList()).queryAllByRole("option")
  .map(option => option.textContent?.match(/^(Goblin|Mayor Hale|Wren|Kraken|Wolf)/)?.[0]);
// jsdom's zero-size panes make react-resizable-panels cancel clicks; press rows with mousedown.
const pressRow = async (name: string) => {
  const row = within(await entityList()).getByRole("option", { name: new RegExp(`^${name}`) });
  act(() => void fireEvent.mouseDown(row));
};
const chooseAction = async (user: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await user.click(await details().findByRole("button", { name: `Actions for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: action }));
};

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280, { pointer: "coarse" });
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
});

describe("GM campaign scope", () => {
  test("the previous sheet stays open during a switch without offering entity authoring actions", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    const release = catalog.holdSummaries(ashes.id);
    renderAs(gm, `/compendium?entity=${kraken.templateId}`, brine);

    try {
      await screen.findByRole("button", { name: "Actions for Kraken" });
      await user.click(screen.getByRole("button", { name: "Open Ashes" }));
      expect(await screen.findByText("Loading entities…")).toBeVisible();
      expect(details().getByRole("article", { name: "Kraken" })).toBeVisible();
      expect(details().queryByRole("button", { name: "Actions for Kraken" })).not.toBeInTheDocument();
    } finally {
      release();
    }
    expect(await details().findByText("That entity is not in the compendium.")).toBeVisible();
  });

  test("a duplicate URL waits for the new campaign to confirm its source", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    const release = catalog.holdSummaries(ashes.id);
    renderAs(gm, `/compendium?entity=${kraken.templateId}`, brine);

    try {
      await screen.findByRole("article", { name: "Kraken" });
      await user.click(screen.getByRole("button", { name: "Open Ashes" }));
      expect(await screen.findByText("Loading entities…")).toBeVisible();
      await go(`/compendium?entity=new&from=${kraken.templateId}`);
      expect(details().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    } finally {
      release();
    }
    expect(await details().findByText("That entity is not in the compendium.")).toBeVisible();
  });

  test("the list is the selected campaign's, and a new entity starts listed for it only, hidden", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    renderAs(gm, "/compendium?section=entities");
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Mayor Hale", "Wren"]));
    expect(within(await entityList()).getByRole("option", { name: /^Mayor Hale/ })).toHaveTextContent("Hidden");

    await user.click(screen.getByRole("button", { name: "New entity" }));
    await screen.findByRole("article", { name: "New Entity" });
    const placement = within(details().getByRole("group", { name: "New entity" }));
    expect(placement.getByRole("radio", { name: "Only some campaigns" })).toBeChecked();
    expect(placement.getByRole("checkbox", { name: "Ashes" })).toBeChecked();
    expect(placement.getByRole("checkbox", { name: "Ashes" })).toBeDisabled();
    expect(placement.getByRole("checkbox", { name: "Show to players" })).not.toBeChecked();
    await user.click(details().getByRole("button", { name: "Edit Name, New Entity" }));
    await user.keyboard("Wolf{Enter}");
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=101"));
    expect(catalog.requests.find(request => request.method === "POST"))
      .toMatchObject({ campaignId: ashes.id, body: { placement: { campaignIds: [ashes.id], hidden: true } } });
    expect(await details().findByText("Only in Ashes. Hidden from players.")).toBeVisible();
    const row = within(await entityList()).getByRole("option", { name: /^Wolf/ });
    expect(row).toHaveTextContent("Some campaigns");
    expect(row).toHaveTextContent("Hidden");

    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Kraken", "Mayor Hale", "Wren"]));
  });

  test("hiding in this campaign and taking the campaign off the list follow the shared visibility actions", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    renderAs(gm, `/compendium?entity=${goblin.templateId}`);
    await screen.findByRole("article", { name: "Goblin" });

    await chooseAction(user, "Goblin", "Hide from players in this campaign");
    expect(await details().findByText("Hidden from players in this campaign (library default: shown).")).toBeVisible();
    expect(catalog.requests.find(request => request.method === "VISIBILITY"))
      .toMatchObject({ campaignId: ashes.id, id: goblin.templateId, body: { scope: "campaign", hidden: true } });

    await chooseAction(user, "Goblin", "Available in…");
    const dialog = await screen.findByRole("dialog", { name: "Campaigns for Goblin" });
    await user.click(within(dialog).getByRole("radio", { name: "Only some campaigns" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Brine" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Ashes" }));
    expect(within(dialog).getByRole("note")).toHaveTextContent("Goblin will no longer be in Ashes, for you or its players.");
    await user.click(within(dialog).getByRole("button", { name: "Save campaigns" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
    await waitFor(async () => expect(await names()).toEqual(["Mayor Hale", "Wren"]));
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Kraken", "Mayor Hale", "Wren"]));
    await pressRow("Goblin");
    expect(await details().findByText("Only in Brine.")).toBeVisible();
  });

  test("a draft started in one campaign waits there, and saves there after a return", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    renderAs(gm, "/compendium?entity=new");
    await screen.findByRole("article", { name: "New Entity" });
    await user.click(details().getByRole("button", { name: "Edit Name, New Entity" }));
    await user.keyboard("Wolf{Enter}");

    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await details().findByText("Return to Ashes to continue this draft, or discard it.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Wolf (Ashes)");

    await user.click(screen.getByRole("button", { name: "Open Ashes" }));
    await screen.findByRole("article", { name: "Wolf" });
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=101"));
    expect(catalog.requests.filter(request => request.method === "POST"))
      .toEqual([expect.objectContaining({ campaignId: ashes.id, body: expect.objectContaining({ placement: { campaignIds: [ashes.id], hidden: true } }) })]);
  });

  test("an encounter template refresh patches the list but never adds an entity the campaign does not have", async () => {
    serveEntities();
    const { queryClient } = renderAs(gm, "/compendium?section=entities");
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Mayor Hale", "Wren"]));

    // As the live board does when it loads or refreshes its combatants' templates.
    act(() => {
      updateTemplateCache(queryClient, kraken);
      updateTemplateCache(queryClient, { ...goblin, name: "Goblin Boss" });
    });
    await waitFor(async () => expect(within(await entityList()).getByRole("option", { name: /^Goblin Boss/ })).toBeVisible());
    expect(within(await entityList()).queryByRole("option", { name: /^Kraken/ })).not.toBeInTheDocument();
  });
});

describe("player browsing", () => {
  test("Browse lists the visible entities with reference sheets; a hidden party PC stays in My characters with its inventory", async () => {
    const user = userEvent.setup();
    serveEntities();
    renderAs(ann, "/compendium?section=entities");

    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Wren character sheet" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Browse" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin"]));
    await pressRow("Goblin");
    const sheet = await details().findByRole("article", { name: "Goblin" });
    expect(within(sheet).queryByRole("region", { name: "Inventory" })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "My characters" }));
    const character = within(screen.getByLabelText("Character details"));
    const pcSheet = within(await character.findByRole("article", { name: "Wren character sheet" }));
    await user.click(pcSheet.getByRole("tab", { name: "Gear" }));
    const region = await pcSheet.findByRole("region", { name: "Inventory" });
    expect(await within(region).findByText("Rope")).toBeVisible();
  });

  test("a return to Entities reads again: an entity the GM has since hidden leaves the list, and its open sheet is unavailable", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    catalog.scopes.get(mayor.templateId)!.flags.delete(ashes.id);
    renderAs(ann, "/compendium?section=entities");
    await user.click(await screen.findByRole("button", { name: "Browse" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Mayor Hale"]));
    await pressRow("Mayor Hale");
    await details().findByRole("article", { name: "Mayor Hale" });

    // The GM hides the mayor in Ashes while Ann looks at Items.
    await user.click(screen.getByRole("tab", { name: /Items/ }));
    catalog.scopes.get(mayor.templateId)!.flags.set(ashes.id, true);
    await user.click(screen.getByRole("tab", { name: /Entities/ }));

    expect(await details().findByText("That entity is not available.")).toBeVisible();
    await waitFor(async () => expect(await names()).toEqual(["Goblin"]));
    expect(screen.queryByRole("article", { name: "Mayor Hale" })).not.toBeInTheDocument();
  });

  test("19-E27: Browse keeps its toolbar while the list loads and after it fails, with the state where the rows go and Retry", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let available = false;
    server.use(http.get("/api/dnd5e/entities/summary", async ({ request }) => {
      catalog.requests.push({ method: "SUMMARY", campaignId: campaignOf(request) });
      await gate;
      return available
        ? json({ entities: [{ templateId: goblin.templateId, name: goblin.name, role: goblin.role, hp: goblin.hp, cr: goblin.cr,
          creatureType: goblin.creatureType, size: goblin.size, featuredNpc: false, source: goblin.source,
          imported: goblin.imported, locallyEdited: goblin.locallyEdited }] })
        : json({ message: "Entities are unavailable" }, 500);
    }));
    // A link to the goblin: its sheet is read only once the list holds it.
    renderAs(ann, `/compendium?section=entities&view=browse&entity=${goblin.templateId}`);
    const expectToolbar = () => {
      expect(screen.getByRole("searchbox", { name: "Search entities by name" })).toBeVisible();
      expect(screen.getByRole("button", { name: /^Filters/ })).toBeVisible();
      expect(screen.queryByRole("button", { name: "New entity" })).not.toBeInTheDocument();
    };

    expect(await screen.findByText("Loading entities…")).toBeVisible();
    expectToolbar();
    expect(screen.queryByText(/^\d+ (entity|entities)$/)).not.toBeInTheDocument();

    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");
    expectToolbar();
    expect(screen.queryByText("Loading entities…")).not.toBeInTheDocument();
    expect(screen.queryByText(/^\d+ (entity|entities)$/)).not.toBeInTheDocument();
    expect(catalog.requests.filter(request => request.method === "GET")).toEqual([]);

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry entities" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin"]));
    expect(catalog.requests.filter(request => request.method === "SUMMARY")).toHaveLength(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("1 entity")).toBeVisible();
    expect(await details().findByRole("article", { name: "Goblin" })).toBeVisible();
  });

  test("19-E27: an empty Browse list keeps its toolbar and its text", async () => {
    const catalog = serveEntities();
    for (const scope of catalog.scopes.values()) scope.libraryHidden = true;
    for (const scope of catalog.scopes.values()) scope.flags.clear();
    renderAs(ann, "/compendium?section=entities&view=browse");

    expect(await screen.findByText("The GM has not shown any entities in this campaign yet.")).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "Search entities by name" })).toBeVisible();
    expect(screen.getByText("0 entities")).toBeVisible();
  });

  test("switching campaigns discards the previous campaign's PC catalog lists and previews", async () => {
    const user = userEvent.setup();
    serveEntities();
    const { queryClient } = renderAs(ann, "/compendium?section=entities");
    await screen.findByRole("button", { name: "Open Brine" });
    const oldViewer = { userId: ann.id, isGm: false, campaignId: ashes.id };
    const nextViewer = { ...oldViewer, campaignId: brine.id };
    const oldList = PC_CATALOG_KEYS.list(oldViewer, {});
    const oldDetail = PC_CATALOG_KEYS.detail(oldViewer, 1);
    const nextList = PC_CATALOG_KEYS.list(nextViewer, {});
    const nextDetail = PC_CATALOG_KEYS.detail(nextViewer, 1);
    const oldPage = { rows: [], total: 0, offset: 0, limit: 25 };
    const nextPage = { ...oldPage, total: 1 };
    queryClient.setQueryData(oldList, oldPage);
    queryClient.setQueryData(oldDetail, { id: 1, name: "Ward in Ashes" });
    queryClient.setQueryData(nextList, nextPage);
    queryClient.setQueryData(nextDetail, { id: 1, name: "Ward in Brine" });

    await user.click(screen.getByRole("button", { name: "Open Brine" }));

    await waitFor(() => expect(queryClient.getQueryData(oldList)).toBeUndefined());
    expect(queryClient.getQueryData(oldDetail)).toBeUndefined();
    expect(queryClient.getQueryData(nextList)).toEqual(nextPage);
    expect(queryClient.getQueryData(nextDetail)).toMatchObject({ name: "Ward in Brine" });
  });

  test("a campaign switch with an earlier campaign's list still on the way shows only the new campaign's", async () => {
    const user = userEvent.setup();
    const catalog = serveEntities();
    catalog.scopes.get(kraken.templateId)!.listed = [brine.id];
    const release = catalog.holdSummaries(ashes.id);
    renderAs(ann, "/compendium?section=entities");
    await user.click(await screen.findByRole("button", { name: "Browse" }));
    await waitFor(() => expect(catalog.requests).toContainEqual({ method: "SUMMARY", campaignId: ashes.id }));

    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin", "Kraken", "Mayor Hale", "Wren"]));
    await act(async () => release());
    expect(await names()).toEqual(["Goblin", "Kraken", "Mayor Hale", "Wren"]);

    await user.click(screen.getByRole("button", { name: "Open Ashes" }));
    await waitFor(async () => expect(await names()).toEqual(["Goblin"]));
  });
});
