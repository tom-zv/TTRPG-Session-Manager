import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { DEFAULT_PLAYER_CHARACTER } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { persistentContext } from "../pcSheet/testSupport/fixtures.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { User } from "src/api/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import type { ItemListResult, ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import type { DnD5eInventoryEntry, DnD5eInventoryItem, DnD5eInventoryItemLink } from "shared/domain/encounters/dnd5e/inventory.js";
import { MY_CHARACTER_KEYS } from "../../api/query/myCharacterKeys.js";
import { INVENTORY_KEYS } from "../../api/query/inventoryKeys.js";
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

const toSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId,
  name: entity.name,
  role: entity.role,
  hp: entity.hp,
  cr: entity.cr,
  creatureType: entity.creatureType,
  size: entity.size,
  featuredNpc: entity.role === "npc" && entity.settings?.compendium?.featured === true,
  source: entity.source,
  imported: entity.imported,
  locallyEdited: entity.locallyEdited,
});

const magicMissile: SpellSummary = {
  id: 7, name: "Magic Missile", source: "PHB", level: 1, school: "evocation", ritual: false,
  concentration: false, castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: false },
  classes: ["wizard"], damageTypes: ["force"], saves: [], aliases: [],
};

// The plan's cast: a PC run by the player but outside Ashes' party, a party PC run by no one, and an
// NPC assigned to the player. Which characters a player's My Characters answers with is set per test.
const bram = template(11, "Bram", {
  role: "pc", hp: 33, ac: 16, hpFormula: "5d10 + 5", skills: { athletics: "+5" },
  abilityScores: { str: 10, dex: 14, con: 12, int: 8, wis: 10, cha: 10 },
  actions: [{ name: "Longsword", description: "Melee attack.", actionType: "action" }],
  spellcasting: [{ name: "Spellcasting", ability: "wis", saveDc: 13, descriptions: [], levels: [{ level: 1, slots: 2, spells: [{ name: "Magic Missile" }] }] }],
});
const aria = template(12, "Aria", { role: "pc", hp: 40 });
const mara = template(13, "Mara", {
  role: "npc", hp: 27, cr: "2", creatureType: "humanoid",
  actions: [{ name: "Scimitar", description: "Melee attack.", actionType: "action" }],
});
const goblin = template(14, "Goblin", { cr: "1/4", creatureType: "humanoid", size: "small", hp: 7 });
// Featured NPCs still carry a carried-items table (`InventorySection`); PCs have the Gear tab.
const kest = template(15, "Kest", { role: "npc", hp: 30, settings: { compendium: { featured: true } } });
const TEMPLATES = [bram, aria, mara, goblin, kest];

const gm = testUser({ id: 1, username: "gm", isGm: true });
const player = testUser({ id: 2, username: "player", isGm: false });
const otherPlayer = testUser({ id: 3, username: "other", isGm: false });
const ashes: CampaignDTO = { id: 21, name: "Ashes", description: "", driveUrl: null, archived: false };
const brine: CampaignDTO = { id: 22, name: "Brine", description: "", driveUrl: null, archived: false };
const gmViewer = { userId: gm.id, isGm: true, campaignId: ashes.id };
/** Ashes' party as the GM reads it. */
const ASHES_PARTY = [aria];

/** My Characters as the server answers it: per campaign, the characters each user runs in its party. */
type PartyCharacters = Record<number, DnD5eEntityDetails[]>;
const campaignOf = (request: Request) => Number(new URL(request.url).searchParams.get("campaignId"));

type Requests = { summaries: number; batches: number[][]; mine: number; mineDetails: number[] };

type InventoryWrite = { id: number; items: DnD5eInventoryItem[]; expectedRevision?: number };
type InventoryServer = {
  stored: Map<number, DnD5eInventoryItem[]>;
  revisions: Map<number, number>;
  /** Catalog items as the signed-in viewer may see them; a linked row without one reads as its saved name. */
  catalog: Map<number, DnD5eInventoryItemLink>;
  reads: number[];
  sheetReads: number[];
  ownerSaves: Map<number, DnD5eEntityDetails>;
  writes: InventoryWrite[];
  /** Store a list as if another session saved it: the revision moves on. */
  saveElsewhere: (id: number, items: DnD5eInventoryItem[]) => void;
  /** While set, each GET reads the stored list at once but answers only after it settles. */
  holdReads: Promise<void> | null;
};

// The inventory endpoints as the server enforces them: GMs reach PCs and featured NPCs, players
// only their characters in the party of the `campaignId` they send (`assigned` for Ashes, `brineAssigned`
// for Brine). The maps are read on each request, so tests can change them.
// A PUT with a stale expectedRevision is a 409 carrying the stored list, as on the server.
function serveInventory(
  templates: () => DnD5eEntityDetails[],
  assigned: PartyCharacters = {},
  options: { failSave?: string; holdSave?: Promise<void>; brineAssigned?: PartyCharacters } = {}
): InventoryServer {
  const inventory: InventoryServer = {
    stored: new Map(), revisions: new Map(), catalog: new Map(), reads: [], sheetReads: [], ownerSaves: new Map(), writes: [], holdReads: null,
    saveElsewhere: (id, items) => {
      inventory.stored.set(id, items);
      inventory.revisions.set(id, revision(id) + 1);
    },
  };
  const revision = (id: number) => inventory.revisions.get(id) ?? 0;
  const signedIn = () => Number(localStorage.getItem("test-user-id"));
  // The role as the server knows it: one account can be a GM, then a player.
  const signedInAsGm = () => localStorage.getItem("test-user-gm") === "true";
  const partyIn = (campaignId: number) =>
    campaignId === ashes.id ? assigned : campaignId === brine.id ? options.brineAssigned ?? {} : {};
  const reachable = (id: number, campaignId: number) => {
    if (!signedInAsGm()) return (partyIn(campaignId)[signedIn()] ?? []).some(entity => entity.templateId === id && entity.role === "pc");
    const entity = templates().find(item => item.templateId === id);
    return entity !== undefined && (entity.role === "pc" || (entity.role === "npc" && entity.settings?.compendium?.featured === true));
  };
  const entries = (id: number): DnD5eInventoryEntry[] => (inventory.stored.get(id) ?? []).map(({ itemId, ...row }) => {
    const item = itemId === undefined ? undefined : inventory.catalog.get(itemId);
    // A player gets neither the ID nor the name of a hidden or deleted item.
    if (itemId === undefined || (!signedInAsGm() && (!item || item.hidden))) return row;
    return item ? { ...row, itemId, item } : { ...row, itemId };
  });
  const body = (id: number) => ({ items: entries(id), revision: revision(id) });
  const sheetProjection = (entity: DnD5eEntityDetails, campaignId: number) => projectPcSheet({
    entity, context: { ...persistentContext(), campaignId },
    inventory: entries(entity.templateId).map((row, index) => ({ ...row, rowId: row.rowId ?? `row-${index}` })),
    revisions: { inventory: revision(entity.templateId) },
  });
  server.use(
    http.post("/api/dnd5e/items/resolve", async ({ request }) => {
      const { refs } = await request.json() as { refs: ItemRef[] };
      const visible = [...inventory.catalog].filter(([, link]) => signedInAsGm() || !link.hidden);
      return json({ results: refs.map(ref => {
        const found = visible.find(([, link]) => link.name === ref.name && link.source === ref.source);
        return { ref, item: found ? {
          id: found[0], kind: "concrete", origin: "imported", name: found[1].name, source: found[1].source,
          rarity: "none", requiresAttunement: false, aliases: [],
        } : null };
      }) });
    }),
    http.get("/api/dnd5e/entities/:id/pc-sheet", async ({ params, request }) => {
      const id = Number(params.id);
      const campaignId = campaignOf(request);
      const entity = reachable(id, campaignId) && (signedInAsGm()
        ? templates().find(entry => entry.templateId === id)
        : inventory.ownerSaves.get(id) ?? (partyIn(campaignId)[signedIn()] ?? []).find(entry => entry.templateId === id));
      inventory.sheetReads.push(id);
      const answer = entity && entity.role === "pc" ? json(sheetProjection(entity, campaignId)) : apiError(404, "Character not found");
      await inventory.holdReads;
      return answer;
    }),
    http.get("/api/dnd5e/entities/:id/inventory", async ({ params, request }) => {
      const id = Number(params.id);
      inventory.reads.push(id);
      const response = reachable(id, campaignOf(request)) ? json(body(id)) : json({ message: "Inventory not found" }, 404);
      await inventory.holdReads;
      return response;
    }),
    http.put("/api/dnd5e/entities/:id/inventory", async ({ params, request }) => {
      const id = Number(params.id);
      const sent = (await request.json()) as { items: DnD5eInventoryItem[]; expectedRevision?: number };
      inventory.writes.push({ id, ...sent });
      if (options.failSave) return apiError(400, options.failSave);
      if (sent.expectedRevision !== undefined && sent.expectedRevision !== revision(id)) {
        return json({ message: "The inventory changed since it was loaded.", ...body(id) }, 409);
      }
      // The server trims text, so the response can differ from what was sent.
      const saved = sent.items.map(item => ({ ...item, name: item.name.trim(), ...(item.notes ? { notes: item.notes.trim() } : {}) }));
      inventory.saveElsewhere(id, saved);
      const response = json(body(id));
      await options.holdSave;
      return response;
    })
  );
  return inventory;
}

// Concrete catalog items for the inventory picker, matched by name like the server's search and
// served one page (offset, limit) at a time.
function serveItemSearch(items: ItemSummary[]) {
  const searches: string[] = [];
  server.use(
    http.get(ITEM_LISTS, ({ request }) => {
      const params = new URL(request.url).searchParams;
      const q = params.get("q") ?? "";
      const offset = Number(params.get("offset") ?? 0);
      const limit = Number(params.get("limit") ?? 50);
      searches.push(`${q}|${params.getAll("kinds").join(",")}${offset ? `|${offset}` : ""}`);
      const matches = items.filter(item => item.kind === "concrete" && item.name.toLowerCase().includes(q.toLowerCase()));
      const result: ItemListResult = {
        items: matches.slice(offset, offset + limit), total: matches.length, offset, limit,
        facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] },
      };
      return json(result);
    })
  );
  return searches;
}

// `assigned` is My Characters in Ashes, `brineAssigned` in Brine.
function serveCompendiumApi(assigned: PartyCharacters, brineAssigned: PartyCharacters = {}) {
  const requests: Requests = { summaries: 0, batches: [], mine: 0, mineDetails: [] };
  const signedIn = () => Number(localStorage.getItem("test-user-id"));
  const partyIn = (campaignId: number) => campaignId === ashes.id ? assigned : campaignId === brine.id ? brineAssigned : {};
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [magicMissile] })),
    http.get("/api/dnd5e/spells/:id", () =>
      json({ spell: { ...magicMissile, range: "120 feet", materialConsumed: false, duration: "Instantaneous", description: "Darts.", conditions: [], locallyEdited: false } })),
    http.get("/api/dnd5e/entities/summary", () => {
      requests.summaries += 1;
      return json({ entities: TEMPLATES.map(toSummary) });
    }),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = (await request.json()) as { entityIds: number[] };
      requests.batches.push(entityIds);
      return json({ entities: TEMPLATES.filter(entity => entityIds.includes(entity.templateId)) });
    }),
    http.get("/api/dnd5e/entities/mine", ({ request }) => {
      requests.mine += 1;
      return json({ entities: (partyIn(campaignOf(request))[signedIn()] ?? []).map(toSummary) });
    }),
    http.get("/api/dnd5e/entities/mine/:id", ({ params, request }) => {
      requests.mineDetails.push(Number(params.id));
      const entity = (partyIn(campaignOf(request))[signedIn()] ?? []).find(item => item.templateId === Number(params.id));
      return entity ? json({ entity }) : json({ message: "Character not found" }, 404);
    })
  );
  const inventory = serveInventory(() => TEMPLATES, assigned, { brineAssigned });
  return { ...requests, inventory, get summaries() { return requests.summaries; }, get mine() { return requests.mine; } };
}

// Signs another account in while the page stays mounted, as the login form does.
const AccountSwitcher = ({ to }: { to: User }) => {
  const { login } = useAuth();
  return (
    <button
      type="button"
      onClick={() => {
        server.use(
          http.post("/api/auth/login", () =>
            json({ user: to, session: { token: `token-${to.id}`, createdAt: to.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })),
          http.get("/api/auth/user-session", () =>
            json({ user: to, session: { token: `token-${to.id}`, createdAt: to.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } }))
        );
        localStorage.setItem("test-user-id", String(to.id));
        localStorage.setItem("test-user-gm", String(to.isGm));
        void login({ username: to.username, password: "secret" });
      }}
    >
      Switch to {to.username}
    </button>
  );
};

// The shell's campaign menu, reduced to one button per campaign.
const CampaignMenu = () => {
  const { campaigns, select } = useCampaignSelection();
  return <>{campaigns?.map(campaign => <button key={campaign.id} type="button" onClick={() => select(campaign.id)}>Open {campaign.name}</button>)}</>;
};

// The account sees only Ashes unless `campaigns` says otherwise; a sole campaign is selected.
const renderAs = (user: User, route: string, switchTo?: User, campaigns: CampaignDTO[] = [ashes]) => {
  localStorage.setItem("test-user-id", String(user.id));
  localStorage.setItem("test-user-gm", String(user.isGm));
  return renderWithProviders(
    <>
      <Compendium />
      <RouterProbe />
      <CampaignMenu />
      {switchTo && <AccountSwitcher to={switchTo} />}
    </>,
    { route, user, campaigns, party: { [ashes.id]: ASHES_PARTY.map(entity => ({ entityId: entity.templateId, name: entity.name, controllers: [] })) } }
  );
};

const tab = (name: string) => within(screen.getByRole("tablist", { name: "Compendium sections" })).getByRole("tab", { name });
const option = (name: string) => screen.getByRole("option", { name: new RegExp(`^${name}`) });
const details = (name = "Entity details") => screen.getByLabelText(name);

// In the desktop split pane, jsdom's zero-size rects make react-resizable-panels treat every press
// as a separator grab and cancel it (see Compendium.test.tsx); press rows with their mousedown.
const pressRowInSplitPane = (row: HTMLElement) => act(() => void fireEvent.mouseDown(row));

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280, { pointer: "coarse" });
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
});

describe("GM entity browser", () => {
  test("opening Entities requests the summaries, and selecting a row loads only that template", async () => {
    const requests = serveCompendiumApi({});
    renderAs(gm, "/compendium?section=entities");

    await screen.findByRole("listbox", { name: "Entities" });
    expect(requests.summaries).toBe(1);
    expect(requests.batches).toEqual([]);

    await pressRowInSplitPane(option("Bram"));
    expect(option("Bram")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${bram.templateId}`));
    expect(await within(details()).findByRole("heading", { name: "Bram" })).toBeVisible();
    expect(requests.batches).toEqual([[bram.templateId]]);
    expect(requests.summaries).toBe(1);
  });

  test("finds an assigned PC outside the party, an unassigned party PC and an assigned NPC through the views", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    renderAs(gm, "/compendium?section=entities");
    await screen.findByRole("listbox", { name: "Entities" });
    const views = screen.getByRole("group", { name: "Entity views" });
    const names = () => within(screen.getByRole("listbox", { name: "Entities" })).getAllByRole("option")
      .map(item => item.textContent?.match(/^(Aria|Bram|Goblin|Kest|Mara)/)?.[0]);

    expect(names()).toEqual(["Aria", "Bram", "Goblin", "Kest", "Mara"]);
    await user.click(within(views).getByRole("button", { name: "PCs" }));
    expect(names()).toEqual(["Aria", "Bram"]);
    await user.click(within(views).getByRole("button", { name: "NPCs" }));
    expect(names()).toEqual(["Kest", "Mara"]);
    expect(screen.getByText("2 of 5 entities")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(names()).toHaveLength(5);
  });

  test("a PC opens its Play vitals, reads legacy actions in Features, and shows Party only in the selected party", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    renderAs(gm, `/compendium?entity=${bram.templateId}`);

    const sheet = await within(await screen.findByLabelText("Entity details")).findByRole("article", { name: "Bram character sheet" });
    const facts = within(sheet);
    const vitals = within(facts.getByRole("region", { name: "Combat vitals" }));
    expect(vitals.getByRole("button", { name: /hit points 33 \/ 33/i })).toBeInTheDocument();
    expect(facts.queryByText("Party")).not.toBeInTheDocument();
    expect(vitals.getByRole("button", { name: /Armor Class 16\b/ })).toBeInTheDocument();
    expect(facts.getByRole("button", { name: /athletics/i })).toHaveTextContent("+5");

    await user.click(facts.getByRole("tab", { name: "Spells" }));
    expect(await facts.findByRole("button", { name: "Magic Missile" })).toBeVisible();
    await user.click(facts.getByRole("tab", { name: "Features" }));
    const features = within(facts.getByRole("list", { name: "Acquired features" }));
    await user.click(features.getByRole("button", { name: "Longsword" }));
    expect(within(screen.getByRole("dialog", { name: "Longsword" })).getByText("Melee attack.")).toBeVisible();
    await user.keyboard("{Escape}");

    expect(option("Aria")).toHaveTextContent("Party");
    expect(option("Bram")).not.toHaveTextContent("Party");
    await pressRowInSplitPane(option("Aria"));
    const aria = within(await within(details()).findByRole("article", { name: "Aria character sheet" }));
    expect(aria.getByText("Party")).toBeVisible();
  });

  test("a sheet links the items its text names; a spell preview keeps its own item mentions plain; an item link opens Items", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const wand: ItemSummary = { id: 51, kind: "concrete", origin: "imported", name: "Wand", source: "DMG", rarity: "none", requiresAttunement: false, aliases: [] };
    const sword: ItemSummary = { ...wand, id: 52, name: "Longsword", source: "PHB" };
    const armed: DnD5eEntityDetails = {
      ...bram,
      actions: [{ name: "Longsword", description: "Swings a {@item Longsword|PHB|longsword} or a {@item Broom|HB}.", actionType: "action" }],
      spellcasting: [{ ...bram.spellcasting![0], descriptions: ["Casts through a {@item Wand|DMG}."] }],
    };
    const resolveRequests: ItemRef[][] = [];
    server.use(
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [armed] })),
      http.get("/api/dnd5e/spells/:id", () => json({ spell: {
        ...magicMissile, range: "120 feet", materialConsumed: false, duration: "Instantaneous", conditions: [], locallyEdited: false,
        description: "Darts fly from a {@item Wand|DMG}.",
      } })),
      http.post("/api/dnd5e/items/resolve", async ({ request }) => {
        const { refs } = (await request.json()) as { refs: ItemRef[] };
        resolveRequests.push(refs);
        return json({ results: refs.map(ref => ({ ref, item: [wand, sword].find(item => item.name === ref.name && item.source === ref.source) ?? null })) });
      }),
      http.get(ITEM_LISTS, () => json({
        items: [wand, sword], total: 2, offset: 0, limit: null,
        facets: { kinds: ["concrete"], categories: [], origins: ["imported"], rarities: ["none"], sources: ["DMG", "PHB"] },
      } satisfies ItemListResult)),
      http.get("/api/dnd5e/items/:id/members", () => json({ relation: null, members: [], total: 0, offset: 0, limit: 50 })),
      http.get("/api/dnd5e/items/:id/usage", () => json({ entities: [], items: [], spells: [], options: [], characters: [] })),
      http.get("/api/dnd5e/items/:id", ({ params }) => {
        const found = [wand, sword].find(item => item.id === Number(params.id));
        return found ? json({ item: { ...found, details: {} } }) : apiError(404, "Item not found");
      })
    );
    renderAs(gm, `/compendium?entity=${bram.templateId}`, undefined, []);

    const article = await within(await screen.findByLabelText("Entity details")).findByRole("article", { name: "Bram" });
    const sheet = within(article);
    expect(await sheet.findByRole("button", { name: "Wand" })).toBeVisible();
    await user.click(sheet.getByRole("button", { name: "Magic Missile" }));
    const spellPreview = await screen.findByRole("dialog", { name: "Magic Missile" });
    expect(await within(spellPreview).findByText("Darts fly from a Wand.")).toBeVisible();
    expect(within(spellPreview).queryByRole("button", { name: "Wand" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(sheet.getByText("Traits and actions"));
    expect(await sheet.findByRole("button", { name: "longsword" })).toBeVisible();
    expect(sheet.queryByRole("button", { name: "Broom" })).not.toBeInTheDocument();
    expect(article).toHaveTextContent("Swings a longsword or a Broom.");
    // The spellcasting and the traits-and-actions sections each resolve their own text once.
    expect(resolveRequests).toEqual([
      [{ name: "Wand", source: "DMG" }],
      [{ name: "Broom", source: "HB" }, { name: "Longsword", source: "PHB" }],
    ]);

    await user.click(sheet.getByRole("button", { name: "longsword" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Longsword" })).getByRole("link", { name: "Open in Compendium" }));
    expect(tab("Items")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?item=52");
  });

  test("following a spell link from an entity and going Back returns to that entity", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    // What uses a spell is GM-only: only the GM's preview of Magic Missile asks, with Ashes. Any
    // other usage read has no handler.
    server.use(http.get(`/api/dnd5e/spells/${magicMissile.id}/usage`, ({ request }) => {
      if (localStorage.getItem("test-user-gm") !== "true" || campaignOf(request) !== ashes.id) return;
      return json({ entities: [], items: [], spells: [], options: [], characters: [] });
    }));
    renderAs(gm, `/compendium?entity=${bram.templateId}&tab=spells`);

    await user.click(await within(await screen.findByLabelText("Entity details")).findByRole("button", { name: "Magic Missile" }));
    await user.click(await screen.findByRole("link", { name: "Open in Compendium" }));
    expect(tab("Spells")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?spell=7");

    await go(-1);
    expect(tab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe(`/compendium?entity=${bram.templateId}&tab=spells`);
    expect(await within(details()).findByRole("heading", { name: "Bram" })).toBeVisible();
  });

  test("on a narrow screen a direct entity link opens its details dialog, and closing it returns to the list", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    serveCompendiumApi({});
    renderAs(gm, `/compendium?entity=${mara.templateId}`);

    const dialog = await screen.findByRole("dialog", { name: "Mara" });
    expect(await within(dialog).findByRole("article", { name: "Mara" })).toBeVisible();
    // An NPC's sheet shows its whole stat block, actions included.
    expect(within(dialog).getByRole("heading", { name: "Actions" })).toBeVisible();
    expect(within(dialog).getByText("Scimitar.")).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Nothing was focused before the link opened the dialog; focus lands on the list.
    await waitFor(() => expect(screen.getByRole("listbox", { name: "Entities" })).toHaveFocus());
    expect(option("Mara")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe(`/compendium?entity=${mara.templateId}`);

    // Arrow keys in the list move without opening the dialog again.
    screen.getByRole("listbox", { name: "Entities" }).focus();
    await user.keyboard("{ArrowUp}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("a creature's page", () => {
  const spear: ItemSummary = { id: 61, kind: "concrete", origin: "imported", name: "Spear", source: "XPHB", rarity: "none", requiresAttunement: false, aliases: [] };
  const summonBeast: SpellSummary = { ...magicMissile, id: 62, name: "Summon Beast", source: "XPHB" };
  const guard = template(63, "Guard", {
    cr: "1/8", source: "XMM", page: 162, imported: true, origin: "imported", languages: ["Common"], senses: ["Darkvision 60 ft."],
    actions: [{ name: "Thrust", description: "Melee attack.", actionType: "action" }],
    printedDetails: { gear: "{@item Spear|XPHB|Spears} (2), {@item Secret Blade|HB}", summonedBy: "{@spell Summon Beast|XPHB}" },
    classification: { habitat: ["planar, feywild", "urban"], treasure: ["any"], group: ["town guard"] },
  });
  /** The page of one creature. `spells` answers the spell index when it settles. */
  const openPage = async (user: User, creature: DnD5eEntityDetails, spells: SpellSummary[] | Promise<SpellSummary[]> = []) => {
    serveCompendiumApi({});
    server.use(
      http.get("/api/dnd5e/spells", async () => json({ spells: await spells })),
      http.get("/api/dnd5e/entities/summary", () => json({ entities: [toSummary(creature)] })),
      http.post("/api/dnd5e/entities/batch", () => json({ entities: [creature] })),
      http.get("/api/dnd5e/entities/:id", () => json({ entity: creature })),
      http.post("/api/dnd5e/items/resolve", async ({ request }) => {
        const { refs } = await request.json() as { refs: ItemRef[] };
        return json({ results: refs.map(ref => ({ ref, item: ref.name === spear.name && ref.source === spear.source ? spear : null })) });
      }),
    );
    renderAs(user, `/compendium?entity=${creature.templateId}${user.isGm ? "" : "&view=browse"}`);
    return screen.findByRole("article", { name: creature.name });
  };
  const labels = (page: HTMLElement) => [...page.querySelectorAll("dt")].map(label => label.textContent);
  const valueOf = (page: HTMLElement, label: string) => within(page).getByText(label, { selector: "dt" }).nextElementSibling;

  test("reads in the order the books print, its gear and its summoning spell open, and the tags and provenance come last", async () => {
    const page = await openPage(gm, guard, [summonBeast]);
    expect(await within(page).findByRole("button", { name: "Spears" })).toBeVisible();
    expect(await within(page).findByRole("button", { name: "Summon Beast" })).toBeVisible();
    expect(labels(page)).toEqual(["AC", "Initiative", "HP", "Speed", "Gear", "Senses", "Languages", "CR", "Proficiency Bonus", "Summoned by"]);
    // An item this viewer cannot open is its words.
    expect(valueOf(page, "Gear")).toHaveTextContent(/^Spears \(2\), Secret Blade$/);
    expect(within(page).queryByRole("button", { name: "Secret Blade" })).not.toBeInTheDocument();
    expect(valueOf(page, "CR")).toHaveTextContent(/^1\/8 \(XP 25\)$/);
    expect(valueOf(page, "Proficiency Bonus")).toHaveTextContent(/^\+2$/);
    expect(within(page).getByText("XMM 162")).toBeVisible();

    const text = page.textContent ?? "";
    const order = ["Melee attack.", "Habitat: Planar (Feywild), Urban · Treasure: Any · Group: Town Guard", "As published in"].map(part => text.indexOf(part));
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("a player has no summoner row while the spells load, nor when none is theirs to open", async () => {
    let answer: (spells: SpellSummary[]) => void = () => undefined;
    const talker = { ...guard, traits: [{ name: "Lore", description: "Knows {@spell Magic Missile|PHB}." }] };
    const page = await openPage(player, talker, new Promise(resolve => { answer = resolve; }));
    expect(await within(page).findByRole("button", { name: "Spears" })).toBeVisible();
    expect(within(page).queryByText("Summoned by")).not.toBeInTheDocument();
    answer([magicMissile]);
    // The other spell is a link, so the index has answered.
    expect(await within(page).findByRole("button", { name: "Magic Missile" })).toBeVisible();
    expect(page).not.toHaveTextContent(/Summon/);
  });

  test.each<[string, Partial<DnD5eEntityDetails>, Array<[label: string, value: string]>]>([
    ["a printed rating stands as it is", { cr: "21", printedDetails: { cr: "21 (XP 33,000, or 41,000 in lair)" } },
      [["CR", "21 (XP 33,000, or 41,000 in lair)"], ["Proficiency Bonus", "+7"]]],
    ["a printed bonus stands without a rating", { cr: undefined, printedDetails: { proficiencyBonus: "equals your bonus" } }, [["Proficiency Bonus", "equals your bonus"]]],
    ["neither is made up without a rating", { cr: undefined, printedDetails: undefined }, []],
  ])("%s", async (_name, patch, expected) => {
    const page = await openPage(gm, { ...guard, ...patch });
    const rows = labels(page).map(label => [label, valueOf(page, label ?? "")?.textContent]);
    expect(rows.slice(rows.findIndex(([label]) => label === "Languages"))).toEqual([["Languages", "Common"], ...expected]);
  });
});

type Saves = {
  created: DnD5eEntityDetails[];
  updated: Array<{ id: number; data: Partial<DnD5eEntityDetails> }>;
  patched: Array<{ id: number; patch: unknown }>;
  summaries: number;
};

// A catalog the editor can write to: POST assigns the next ID, PUT updates the template's stat
// block, and the settings PATCH merges the sent settings into the stored ones.
// `hold`, when set, delays each create and stat-block answer until it settles.
function serveEditableCatalog(initial: DnD5eEntityDetails[], options: { failCreate?: string; hold?: Promise<void> } = {}) {
  const store = new Map(initial.map(entity => [entity.templateId, entity]));
  let nextId = 101;
  const saves: Saves = { created: [], updated: [], patched: [], summaries: 0 };
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [magicMissile] })),
    http.get("/api/dnd5e/entities/summary", () => {
      saves.summaries += 1;
      return json({ entities: [...store.values()].map(toSummary) });
    }),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = (await request.json()) as { entityIds: number[] };
      return json({ entities: entityIds.flatMap(id => store.get(id) ?? []) });
    }),
    http.post("/api/dnd5e/entities", async ({ request }) => {
      if (options.failCreate) return apiError(500, options.failCreate);
      const { data } = (await request.json()) as { data: Omit<DnD5eEntityDetails, "templateId" | "createdAt"> };
      const entity: DnD5eEntityDetails = {
        ...data, templateId: nextId++, createdAt: "2026-02-01T00:00:00.000Z", source: "homebrew", imported: false, locallyEdited: false,
      };
      store.set(entity.templateId, entity);
      saves.created.push(entity);
      await options.hold;
      return json({ insertId: entity.templateId, entity, summary: toSummary(entity) }, 201);
    }),
    http.put("/api/dnd5e/entities/:id", async ({ params, request }) => {
      const id = Number(params.id);
      const { data } = (await request.json()) as { data: Partial<DnD5eEntityDetails> };
      const entity: DnD5eEntityDetails = { ...store.get(id)!, ...data, templateId: id };
      store.set(id, entity);
      saves.updated.push({ id, data });
      await options.hold;
      return json({ entity });
    }),
    http.patch("/api/dnd5e/entities/:id/settings", async ({ params, request }) => {
      const id = Number(params.id);
      const patch = (await request.json()) as NonNullable<DnD5eEntityDetails["settings"]>;
      const stored = store.get(id)!;
      const settings = { ...stored.settings };
      for (const [group, leaves] of Object.entries(patch)) Object.assign(settings, { [group]: { ...settings[group as keyof typeof settings], ...leaves } });
      store.set(id, { ...stored, settings });
      saves.patched.push({ id, patch });
      return json({ settings });
    })
  );
  serveInventory(() => [...store.values()]);
  return saves;
}

type TestUser = ReturnType<typeof userEvent.setup>;
const editor = () => within(details()).getByRole("toolbar", { name: "Editing" });
// The GM's Edit lives in the sheet's actions menu; it opens the sheet in edit mode.
const openEdit = async (user: TestUser, name: string) => {
  await user.click(await within(details()).findByRole("button", { name: `Actions for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: "Edit" }));
  expect(editor()).toBeVisible();
};
const rename = async (user: TestUser, from: string, to: string) => {
  // The inline editor opens with its text selected, so typing replaces it.
  await user.click(within(details()).getByRole("button", { name: `Edit Name, ${from}` }));
  await user.keyboard(`${to}{Enter}`);
};
const saveEdits = async (user: TestUser) => {
  await user.click(within(editor()).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(within(details()).queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument());
};
const listedNames = () => within(screen.getByRole("listbox", { name: "Entities" })).getAllByRole("option")
  .map(item => item.textContent?.match(/^(Mara|Goblin|Wolf)/)?.[0]);

describe("GM create and edit", () => {
  test("creating an NPC from an empty catalog selects its generated ID, and it can be edited right away", async () => {
    const user = userEvent.setup();
    const saves = serveEditableCatalog([]);
    renderAs(gm, "/compendium?section=entities");

    // 14-E17: the toolbar's New entity is there while the list loads; the empty catalog's box takes it over.
    await screen.findByText("No entities yet.");
    // A fresh campaign can start with a character: the empty box offers it beside New entity.
    expect(screen.getByRole("button", { name: "New character" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "New entity" }));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=new"));
    await rename(user, "New Entity", "Mara");
    await user.click(within(details()).getByRole("button", { name: /^Edit Type/ }));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Role" }), "NPC");
    await user.click(screen.getByRole("button", { name: "Done" }));
    await saveEdits(user);

    const id = saves.created[0]?.templateId;
    expect(id).toBe(101);
    expect(saves.created[0]).toMatchObject({ name: "Mara", role: "npc" });
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${id}`));
    expect(await within(details()).findByRole("heading", { name: "Mara" })).toBeVisible();
    expect(option("Mara")).toHaveAttribute("aria-selected", "true");

    await openEdit(user, "Mara");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${id}&edit=1`));
    await user.click(within(details()).getByRole("button", { name: "Edit Armor Class, 10" }));
    await user.keyboard("15{Enter}");
    await saveEdits(user);

    expect(saves.updated.map(save => [save.id, save.data.ac])).toEqual([[id, 15]]);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${id}`));
    expect(within(details()).getByText("AC").nextElementSibling).toHaveTextContent("15");
    expect(saves.summaries).toBe(1);
  });

  test("New character asks only for a name, creates a PC in the campaign through the GM route and opens its Build on Origin", async () => {
    const user = userEvent.setup();
    const saves = serveEditableCatalog([mara]);
    server.use(http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })));
    renderAs(gm, "/compendium?section=entities");
    await screen.findByRole("listbox", { name: "Entities" });

    await user.click(screen.getByRole("button", { name: "New character" }));
    const form = within(await screen.findByRole("form", { name: "New character" }));
    expect(form.queryByRole("spinbutton")).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: "Create character" }));
    expect(form.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription("Must not be empty.");
    expect(saves.created).toEqual([]);

    fireEvent.change(form.getByRole("textbox", { name: "Name" }), { target: { value: "Thalia" } });
    await user.click(form.getByRole("button", { name: "Create character" }));

    await waitFor(() => expect(saves.created).toHaveLength(1));
    expect(saves.created[0]).toMatchObject({ name: "Thalia", role: "pc", ac: DEFAULT_PLAYER_CHARACTER.ac, hp: DEFAULT_PLAYER_CHARACTER.hp });
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${saves.created[0].templateId}`));
    // O3: a new character starts on Origin; the class picker waits for Level 1, after Origin's Confirm.
    expect(await screen.findByRole("form", { name: "Origin" })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Choose a class" })).not.toBeInTheDocument();
  });

  test("New character from a campaign with no entities opens its form, Cancel returns to the empty box, and creating lands on Origin without a level", async () => {
    const user = userEvent.setup();
    const saves = serveEditableCatalog([]);
    server.use(http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })));
    renderAs(gm, "/compendium?section=entities");
    await screen.findByText("No entities yet.");

    await user.click(screen.getByRole("button", { name: "New character" }));
    const form = within(await screen.findByRole("form", { name: "New character" }));
    expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await user.click(form.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "New character" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "New character" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "New character" }));
    const again = within(await screen.findByRole("form", { name: "New character" }));
    fireEvent.change(again.getByRole("textbox", { name: "Name" }), { target: { value: "Thalia" } });
    await user.click(again.getByRole("button", { name: "Create character" }));

    await waitFor(() => expect(saves.created).toHaveLength(1));
    expect(saves.created[0]).toMatchObject({ name: "Thalia", role: "pc" });
    expect(await screen.findByRole("form", { name: "Origin" })).toBeVisible();
    // No level number before a class is confirmed: neither the header nor the Build mode bar shows one.
    expect(screen.getByText("Max HP", { selector: "dt" })).toBeVisible();
    expect(screen.queryByText("Level", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Level \d+$/, { selector: "span:not([class*=name])" })).not.toBeInTheDocument();
  });

  test("a new entity's role list has no Player character; an existing entity keeps it", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara]);
    renderAs(gm, `/compendium?entity=${mara.templateId}`);
    await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" });

    await user.click(screen.getByRole("button", { name: "New entity" }));
    await user.click(await within(details()).findByRole("button", { name: /^Edit Type/ }));
    const roles = await screen.findByRole("combobox", { name: "Role" });
    expect(within(roles).getAllByRole("option").map(item => item.textContent)).toEqual(["Creature", "NPC"]);
  });

  test("a duplicate of a player character keeps Player character in its role list", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([aria]);
    renderAs(gm, `/compendium?entity=new&from=${aria.templateId}`);
    await user.click(await within(await screen.findByLabelText("Entity details")).findByRole("button", { name: /^Edit Type/ }));
    const roles = await screen.findByRole("combobox", { name: "Role" });
    expect(within(roles).getAllByRole("option").map(item => item.textContent)).toEqual(["Creature", "NPC", "Player character"]);
  });

  test("a failed save keeps the draft and shows the error; Cancel returns to the previous selection", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara], { failCreate: "Database unavailable" });
    renderAs(gm, `/compendium?entity=${mara.templateId}`);
    await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" });

    await user.click(screen.getByRole("button", { name: "New entity" }));
    await rename(user, "New Entity", "Wolf");
    await user.click(within(editor()).getByRole("button", { name: "Save" }));

    expect(await within(details()).findByRole("alert")).toHaveTextContent("Database unavailable");
    expect(within(details()).getByRole("button", { name: "Edit Name, Wolf" })).toBeVisible();

    await user.click(within(editor()).getByRole("button", { name: "Cancel" }));
    const confirm = within(within(details()).getByRole("group", { name: "Discard unsaved changes?" }));
    await user.click(confirm.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${mara.templateId}`));
    expect(within(details()).getByRole("heading", { name: "Mara" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  test("marking an NPC Featured lists it under Featured NPCs without a reload and keeps its other settings", async () => {
    const user = userEvent.setup();
    const saves = serveEditableCatalog([{ ...mara, settings: { combat: { deathSaves: true } }, controllerUserIds: [2] }, goblin]);
    renderAs(gm, `/compendium?entity=${mara.templateId}`);
    const views = within(await screen.findByRole("group", { name: "Entity views" }));
    await user.click(views.getByRole("button", { name: "NPCs" }));
    await user.click(screen.getByRole("button", { name: "Featured only" }));
    expect(screen.getByText("No entities match.")).toBeVisible();

    await openEdit(user, "Mara");
    await user.click(within(details()).getByRole("checkbox", { name: /Featured NPC/ }));
    await saveEdits(user);

    expect(saves.updated[0]?.data).not.toHaveProperty("settings");
    expect(saves.patched).toEqual([{ id: mara.templateId, patch: { compendium: { featured: true } } }]);
    expect(listedNames()).toEqual(["Mara"]);
    expect(within(details()).getByText(/Featured NPC/)).toBeVisible();
    expect(saves.summaries).toBe(1);
  });

  test("a save the active filters hide keeps the filters and the detail, and Show in list resets them", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara, goblin]);
    renderAs(gm, "/compendium?section=entities");
    const views = within(await screen.findByRole("group", { name: "Entity views" }));
    await user.click(views.getByRole("button", { name: "NPCs" }));

    await user.click(screen.getByRole("button", { name: "New entity" }));
    await rename(user, "New Entity", "Wolf");
    await saveEdits(user);

    expect(await within(details()).findByRole("heading", { name: "Wolf" })).toBeVisible();
    expect(listedNames()).toEqual(["Mara"]);
    expect(views.getByRole("button", { name: "NPCs" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Show in list" }));
    expect(views.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    expect(listedNames()).toEqual(["Goblin", "Mara", "Wolf"]);
    expect(option("Wolf")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "Show in list" })).not.toBeInTheDocument();
  });
});

describe("A save that lands late", () => {
  test("05-E4: a GM's save that lands after the account switched to a player keeps the player's selection", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const saves = serveEditableCatalog(TEMPLATES, { hold: new Promise<void>(resolve => { release = resolve; }) });
    serveCompendiumApi({ [player.id]: [bram] });
    const { queryClient } = renderAs(gm, `/compendium?entity=${mara.templateId}`, player);

    try {
      await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" });
      await openEdit(user, "Mara");
      await rename(user, "Mara", "Mara the Bold");
      await user.click(within(editor()).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saves.updated).toHaveLength(1));

      await user.click(screen.getByRole("button", { name: "Switch to player" }));
      expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();
      await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${bram.templateId}`));

      await act(async () => release());
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(currentUrl()).toBe(`/compendium?entity=${bram.templateId}`);
      expect(within(screen.getByLabelText("Character details")).getByRole("article", { name: "Bram character sheet" })).toBeVisible();
    } finally {
      release();
    }
  });

  test("a save that lands after the GM selected another entity keeps that selection", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const saves = serveEditableCatalog([mara, goblin], { hold: new Promise<void>(resolve => { release = resolve; }) });
    renderAs(gm, `/compendium?entity=${mara.templateId}`);

    try {
      await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" });
      await openEdit(user, "Mara");
      await rename(user, "Mara", "Mara the Bold");
      await user.click(within(editor()).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saves.updated).toHaveLength(1));

      pressRowInSplitPane(option("Goblin"));
      expect(await within(details()).findByRole("heading", { name: "Goblin" })).toBeVisible();
      expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Mara the Bold");

      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument());
      expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`);
      expect(within(details()).getByRole("heading", { name: "Goblin" })).toBeVisible();
      expect(await screen.findByRole("option", { name: /^Mara the Bold/ })).toBeVisible();
    } finally {
      release();
    }
  });

  test("a create that lands after the GM opened another campaign leaves edit mode without selecting the new entity", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const saves = serveEditableCatalog([mara], { hold: new Promise<void>(resolve => { release = resolve; }) });
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
    renderAs(gm, "/compendium?section=entities", undefined, [ashes, brine]);

    try {
      await user.click(await screen.findByRole("button", { name: "New entity" }));
      await rename(user, "New Entity", "Wolf");
      await user.click(within(editor()).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saves.created).toHaveLength(1));

      await user.click(screen.getByRole("button", { name: "Open Brine" }));
      expect(await within(details()).findByText("Return to Ashes to continue this draft, or discard it.")).toBeVisible();
      expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Wolf (Ashes)");
      expect(currentUrl()).toBe("/compendium?entity=new");

      await act(async () => release());
      await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument());
      await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
    } finally {
      release();
    }
  });
});

describe("player characters", () => {
  test("a player's character opens on its sheet, read through the assigned-PC API only", async () => {
    // The general summary and batch endpoints are served here, so the counts prove they are never called.
    const requests = serveCompendiumApi({ [player.id]: [bram] });
    renderAs(player, "/compendium?section=entities");

    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();
    // One character is the focus: no list to choose from.
    expect(screen.queryByRole("listbox", { name: "My characters" })).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${bram.templateId}`));
    expect(requests.summaries).toBe(0);
    expect(requests.batches).toEqual([]);
    expect(requests.mineDetails).toEqual([bram.templateId]);
  });

  test("with several characters, the first by name opens and a list switches between them", async () => {
    serveCompendiumApi({ [player.id]: [bram, aria] });
    renderAs(player, "/compendium?section=entities");

    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Aria character sheet" })).toBeVisible();
    const list = screen.getByRole("listbox", { name: "My characters" });
    expect(within(list).getAllByRole("option")).toHaveLength(2);

    await pressRowInSplitPane(option("Bram"));
    expect(await within(details("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();
  });

  test("a player without a character creates one by name, which opens Build on its Origin stop", async () => {
    const user = userEvent.setup();
    const assigned: Record<number, DnD5eEntityDetails[]> = { [player.id]: [] };
    serveCompendiumApi(assigned);
    const created: unknown[] = [];
    server.use(http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })));
    server.use(http.post("/api/dnd5e/entities/mine", async ({ request }) => {
      const input = await request.json();
      created.push(input);
      const entity = template(21, "Thalia", { role: "pc", ac: 10, hp: 10 });
      assigned[player.id] = [entity];
      return json({ entity }, 201);
    }));
    renderAs(player, "/compendium?section=entities");

    // The name is all the form asks; an empty one is refused at the field and nothing is sent.
    const form = within(await screen.findByRole("form", { name: "Create your character" }));
    expect(form.queryByRole("spinbutton")).not.toBeInTheDocument();
    // A tab landing on a player's first form does not raise a phone keyboard; the press on Create does focus the field.
    expect(form.getByRole("textbox", { name: "Name" })).not.toHaveFocus();
    await user.click(form.getByRole("button", { name: "Create character" }));
    expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus();
    expect(form.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription("Must not be empty.");
    expect(created).toEqual([]);

    // In the split pane jsdom presses land on the separator (see pressRowInSplitPane): set values directly.
    fireEvent.change(form.getByRole("textbox", { name: "Name" }), { target: { value: "Thalia" } });
    await user.click(form.getByRole("button", { name: "Create character" }));

    // The server needs every field: the defaults go with the name.
    expect(created).toEqual([{ ...DEFAULT_PLAYER_CHARACTER, name: "Thalia" }]);
    // O3: Build opens on Origin, background first; the class picker waits for Level 1, after Origin's Confirm.
    const sheet = within(await screen.findByLabelText("Character details"));
    const stop = within(await sheet.findByRole("form", { name: "Origin" }));
    expect(screen.queryByRole("dialog", { name: "Choose a class" })).not.toBeInTheDocument();
    // Build keeps the sheet's header: the character's name is its heading.
    expect(sheet.getByRole("heading", { level: 2, name: "Thalia" })).toBeVisible();
    expect(within(stop.getByRole("listitem", { name: "Background" })).getByRole("button", { name: "Choose…" })).toBeVisible();
    // Until something is answered there is nothing to confirm.
    expect(stop.getByRole("button", { name: "Confirm Origin" })).toBeDisabled();
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=21"));
  });

  test("a direct link to an NPC or an unassigned PC shows the unavailable state", async () => {
    serveCompendiumApi({ [player.id]: [bram] });
    renderAs(player, `/compendium?entity=${mara.templateId}`);

    expect(await within(await screen.findByLabelText("Character details")).findByText("This character is not available to you.")).toBeVisible();

    await go(`/compendium?entity=${aria.templateId}`);
    expect(await within(details("Character details")).findByText("This character is not available to you.")).toBeVisible();
  });

  test("reopening Entities refreshes the list and sheet; revoked access shows unavailable instead of the cached sheet", async () => {
    const user = userEvent.setup();
    const assigned: Record<number, DnD5eEntityDetails[]> = { [player.id]: [bram] };
    const requests = serveCompendiumApi(assigned);
    renderAs(player, `/compendium?entity=${bram.templateId}`);
    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();

    await user.click(tab("Spells"));
    assigned[player.id] = [];
    await user.click(tab("Entities"));

    expect(await within(details("Character details")).findByText("This character is not available to you.")).toBeVisible();
    expect(within(details("Character details")).queryByRole("article")).not.toBeInTheDocument();
    expect(await screen.findByRole("form", { name: "Create your character" })).toBeVisible();
    expect(requests.mine).toBeGreaterThan(1);
  });

  test("switching accounts clears the selection and the previous player's cached sheets", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({ [player.id]: [bram], [otherPlayer.id]: [aria] });
    const { queryClient } = renderAs(player, `/compendium?entity=${bram.templateId}`, otherPlayer);
    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Switch to other" }));

    // Bram's selection is cleared, and the other player's one character opens.
    expect(await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Aria character sheet" })).toBeVisible();
    expect(screen.queryByRole("article", { name: "Bram character sheet" })).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${aria.templateId}`));
    expect(queryClient.getQueriesData({ queryKey: MY_CHARACTER_KEYS.user(player.id) })).toEqual([]);
    expect(queryClient.getQueriesData({ queryKey: INVENTORY_KEYS.viewer({ userId: player.id, isGm: false, campaignId: null }) })).toEqual([]);
  });

  test("My Characters follows the selected campaign: after a switch, the other campaign's character and its inventory do not display", async () => {
    const user = userEvent.setup();
    // Bram is the player's character in Ashes' party, Aria in Brine's.
    const requests = serveCompendiumApi({ [player.id]: [bram] }, { [player.id]: [aria] });
    const inventory = serveInventory(() => TEMPLATES, { [player.id]: [bram] }, { brineAssigned: { [player.id]: [aria] } });
    inventory.stored.set(bram.templateId, [{ name: "Potion of healing", quantity: 2 }]);
    inventory.stored.set(aria.templateId, [{ name: "Lute", quantity: 1 }]);
    localStorage.setItem(`ttrpg.lastCampaign.${player.id}`, String(ashes.id));
    renderAs(player, `/compendium?entity=${bram.templateId}`, undefined, [ashes, brine]);

    const bramSheet = await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" });
    const bramInventory = await openInventory(user, bramSheet);
    expect(await within(bramInventory).findByText("Potion of healing")).toBeVisible();

    // The same direct link in Brine shows nothing of Bram, neither sheet nor inventory.
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await within(details("Character details")).findByText("This character is not available to you.")).toBeVisible();
    expect(screen.queryByRole("article", { name: "Bram character sheet" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Inventory" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Show Aria" }));
    const ariaInventory = await openInventory(user, await within(details("Character details")).findByRole("article", { name: "Aria character sheet" }));
    expect(await within(ariaInventory).findByText("Lute")).toBeVisible();

    // Back in Ashes, Aria's link is the unavailable state and Bram's sheet returns.
    await user.click(screen.getByRole("button", { name: "Open Ashes" }));
    expect(await within(details("Character details")).findByText("This character is not available to you.")).toBeVisible();
    await go(`/compendium?entity=${bram.templateId}`);
    expect(await within(details("Character details")).findByRole("article", { name: "Bram character sheet" })).toBeVisible();
    expect(requests.mineDetails).toEqual([bram.templateId, bram.templateId, aria.templateId, aria.templateId, bram.templateId]);
  });

  test("a player who has not chosen a campaign is asked to, and no character is read", async () => {
    const requests = serveCompendiumApi({ [player.id]: [bram] });
    renderAs(player, `/compendium?entity=${bram.templateId}`, undefined, [ashes, brine]);

    expect(await screen.findByText("Choose a campaign to see your characters.")).toBeVisible();
    expect(requests.mine).toBe(0);
    expect(requests.mineDetails).toEqual([]);
  });

  test("auth must finish before a browser mounts", async () => {
    serveCompendiumApi({ [player.id]: [bram] });
    renderAs(player, "/compendium?section=entities");

    expect(screen.queryByRole("listbox", { name: "Entities" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Edit sheet" })).toBeVisible();
    await act(async () => {});
    expect(screen.queryByRole("listbox", { name: "Entities" })).not.toBeInTheDocument();
  });
});

const inventoryOf = (container: HTMLElement) => within(container).findByRole("region", { name: "Inventory" });
// A PC shows the list in its Gear tab; a featured NPC has it collapsed until opened, which loads it.
const openInventory = async (user: ReturnType<typeof userEvent.setup>, container: HTMLElement) => {
  const sheet = within(container);
  const gear = await waitFor(() => {
    const gearTab = sheet.queryByRole("tab", { name: "Gear" });
    if (!gearTab) sheet.getByRole("region", { name: "Inventory" });
    return gearTab;
  });
  if (gear) {
    await user.click(gear);
    return inventoryOf(container);
  }
  const region = await inventoryOf(container);
  const toggle = within(region).getByText("Inventory");
  const details = toggle.closest("details");
  if (details && !details.open) await user.click(toggle);
  return region;
};
/** Catalog-linked names in a Gear list: each opens an item preview. */
const itemRefs = (region: HTMLElement) =>
  within(region).queryAllByRole("button").filter(button => button.getAttribute("aria-haspopup") === "dialog");
const inventoryRows = (region: HTMLElement) => within(region).getAllByRole("row").slice(1)
  .map(row => [within(row).getByRole("rowheader"), ...within(row).getAllByRole("cell")].map(cell => cell.textContent));

// Same split-pane limit as row presses: the press user.type uses to focus a field is cancelled,
// so focus the field directly and type without clicking.
const typeInSplitPane = async (user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) => {
  act(() => field.focus());
  await user.type(field, text, { skipClick: true });
};

describe("inventory", () => {
  test("a GM fills a featured NPC's empty inventory; the server's saved list replaces the cache, in order", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    const { queryClient } = renderAs(gm, `/compendium?entity=${kest.templateId}`);

    await screen.findByRole("heading", { name: "Kest" });
    expect(inventory.reads).toEqual([]);
    const region = await openInventory(user, details());
    expect(await within(region).findByText("Nothing in the inventory yet.")).toBeVisible();
    await user.click(within(region).getByRole("button", { name: "Add item" }));
    const editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    // The editor opens on a blank row, ready to type in.
    expect(editor.getByLabelText("Item 1 name")).toHaveFocus();
    expect(editor.getByLabelText("Item 1 quantity")).toHaveValue(1);
    // Item 4 stays blank: a blank row at the end is not saved.
    for (let i = 0; i < 3; i++) await user.click(editor.getByRole("button", { name: "Add item" }));
    expect(editor.getByLabelText("Item 4 name")).toHaveValue("");

    await typeInSplitPane(user, editor.getByLabelText("Item 1 name"), "  Potion of healing ");
    await user.clear(editor.getByLabelText("Item 1 quantity"));
    await typeInSplitPane(user, editor.getByLabelText("Item 1 quantity"), "2");
    await typeInSplitPane(user, editor.getByLabelText("Item 2 name"), "Rope");
    await typeInSplitPane(user, editor.getByLabelText("Item 3 name"), "Iron key");
    await typeInSplitPane(user, editor.getByLabelText("Item 3 notes"), "Opens the crypt");
    await user.click(editor.getByRole("button", { name: "Remove item 2" }));
    await user.click(editor.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(within(region).queryByRole("form")).not.toBeInTheDocument());
    expect(inventory.writes).toEqual([{ id: kest.templateId, expectedRevision: 0, items: [
      { name: "  Potion of healing ", quantity: 2 },
      { name: "Iron key", quantity: 1, notes: "Opens the crypt" },
    ] }]);
    expect(inventoryRows(region)).toEqual([["Potion of healing", "2", ""], ["Iron key", "1", "Opens the crypt"]]);
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(gmViewer, kest.templateId)))
      .toEqual({ items: inventory.stored.get(kest.templateId)?.map(item => expect.objectContaining(item)), revision: 1 });
    expect(inventory.reads).toEqual([kest.templateId]);
  });

  test("a failed save keeps the draft and shows the error; Cancel returns to the saved list", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES, {}, { failSave: "Item 1: quantity must be a whole number of at least 1" });
    inventory.stored.set(kest.templateId, [{ name: "Potion of healing", quantity: 2 }]);
    renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const region = await openInventory(user, await screen.findByLabelText("Entity details"));
    await user.click(await within(region).findByRole("button", { name: "Add item" }));
    const editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    await user.clear(editor.getByLabelText("Item 1 quantity"));
    await typeInSplitPane(user, editor.getByLabelText("Item 1 quantity"), "0");
    await user.click(editor.getByRole("button", { name: "Save" }));

    expect(await editor.findByRole("alert")).toHaveTextContent("quantity must be a whole number");
    expect(editor.getByLabelText("Item 1 quantity")).toHaveValue(0);
    expect(editor.getByLabelText("Item 1 name")).toHaveValue("Potion of healing");

    await user.click(editor.getByRole("button", { name: "Cancel" }));
    expect(inventoryRows(region)).toEqual([["Potion of healing", "2", ""]]);
  });

  test("10-R4: a saved list keeps each kept row's ID through edits, removals and a detach, and a new row has none", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.catalog.set(51, { name: "Wand of sparks", source: "HB" });
    inventory.stored.set(kest.templateId, [
      { rowId: "r-rope", name: "Rope", quantity: 1 },
      { rowId: "r-wand", name: "Wand of sparks", quantity: 1, notes: "Spent once", itemId: 51 },
      { rowId: "r-key", name: "Iron key", quantity: 1 },
    ]);
    renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const region = await openInventory(user, await screen.findByLabelText("Entity details"));
    await user.click(await within(region).findByRole("button", { name: "Add item" }));
    const editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    await user.click(editor.getByRole("button", { name: "Remove item 1" }));
    await user.clear(editor.getByLabelText("Item 1 notes"));
    await typeInSplitPane(user, editor.getByLabelText("Item 1 notes"), "2 charges left");
    await user.click(editor.getByRole("button", { name: "Detach item 1 from its catalog item" }));
    await typeInSplitPane(user, editor.getByLabelText("Item 2 notes"), "Opens the crypt");
    await typeInSplitPane(user, editor.getByLabelText("Item 3 name"), "Torch");
    await user.click(editor.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(within(region).queryByRole("form")).not.toBeInTheDocument());
    expect(inventory.writes).toEqual([{ id: kest.templateId, expectedRevision: 0, items: [
      { rowId: "r-wand", name: "Wand of sparks", quantity: 1, notes: "2 charges left" },
      { rowId: "r-key", name: "Iron key", quantity: 1, notes: "Opens the crypt" },
      { name: "Torch", quantity: 1 },
    ] }]);
  });

  test("an ordinary NPC has no inventory; un-featuring hides it and featuring again brings the same items back", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara, goblin]);
    const inventory = serveInventory(() => [], {});
    renderAs(gm, `/compendium?entity=${mara.templateId}`);
    expect(await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" })).toBeVisible();
    expect(within(details()).queryByRole("region", { name: "Inventory" })).not.toBeInTheDocument();
    expect(inventory.reads).toEqual([]);

    const toggleFeatured = async () => {
      await openEdit(user, "Mara");
      await user.click(within(details()).getByRole("checkbox", { name: /Featured NPC/ }));
      await saveEdits(user);
    };
    // Serve the inventory as if for the catalog's current Featured setting.
    let featured = false;
    const served = serveInventory(() => (featured ? [{ ...mara, settings: { compendium: { featured: true } } }] : []));
    served.stored.set(mara.templateId, [{ name: "Silver dagger", quantity: 1, notes: "Engraved" }]);

    featured = true;
    await toggleFeatured();
    const region = await openInventory(user, details());
    await waitFor(() => expect(inventoryRows(region)).toEqual([["Silver dagger", "1", "Engraved"]]));

    featured = false;
    await toggleFeatured();
    expect(within(details()).queryByRole("region", { name: "Inventory" })).not.toBeInTheDocument();

    featured = true;
    await toggleFeatured();
    const reopened = await openInventory(user, details());
    await waitFor(() => expect(inventoryRows(reopened)).toEqual([["Silver dagger", "1", "Engraved"]]));
  });

    test("a player edits their PC's inventory in the Gear tab, and reads it again when they reopen Entities", async () => {
    const user = userEvent.setup();
    const assigned = { [player.id]: [bram] };
    serveCompendiumApi(assigned);
    const inventory = serveInventory(() => TEMPLATES, assigned);
    inventory.stored.set(bram.templateId, [{ name: "Potion of healing", quantity: 2 }]);
    renderAs(player, `/compendium?entity=${bram.templateId}`);

    const region = await openInventory(user, await screen.findByLabelText("Character details"));
    expect(await within(region).findByText("Potion of healing")).toBeVisible();
    await user.click(await within(region).findByRole("button", { name: "Add item" }));
    const panel = within(within(region).getByRole("region", { name: "Add item" }));
    await user.click(panel.getByRole("tab", { name: "Custom item" }));
    await typeInSplitPane(user, panel.getByRole("textbox", { name: "Name" }), "Rope");
    await user.click(panel.getByRole("button", { name: "Add item" }));
    expect(await within(region).findByText("Rope")).toBeVisible();
    expect(within(region).getByText("Potion of healing")).toBeVisible();
    expect(inventory.writes).toEqual([expect.objectContaining({ id: bram.templateId })]);

    await user.click(tab("Spells"));
    inventory.stored.set(bram.templateId, [{ name: "Potion of healing", quantity: 1 }, { name: "Iron key", quantity: 1 }]);
    await user.click(tab("Entities"));

    const reopened = await openInventory(user, details("Character details"));
    expect(await within(reopened).findByText("Iron key")).toBeVisible();
    expect(within(reopened).queryByText("Rope")).not.toBeInTheDocument();
    expect(inventory.sheetReads).toContain(bram.templateId);
  });
});

describe("linked inventory", () => {
  const summary = (id: number, name: string, patch: Partial<ItemSummary> = {}): ItemSummary => ({
    id, kind: "concrete", origin: "imported", name, source: "DMG", rarity: "uncommon", requiresAttunement: false, aliases: [], ...patch,
  });
  const family = { id: 1, name: "+1 Weapon", source: "DMG" };
  const plusOnePhb = summary(4, "+1 Longsword", { family, base: { id: 2, name: "Longsword", source: "PHB" } });
  const plusOneXphb = summary(5, "+1 Longsword", { family, base: { id: 3, name: "Longsword", source: "XPHB" } });
  const lantern = summary(6, "Whispering Lantern", { source: "HB", origin: "homebrew", gm: { hidden: true, hiddenByFamily: false } });
  const CATALOG = [summary(1, "+1 Weapon", { kind: "family" }), plusOnePhb, plusOneXphb, lantern];

  const openEditor = async (user: ReturnType<typeof userEvent.setup>) => {
    const region = await openInventory(user, await screen.findByLabelText("Entity details"));
    await user.click(await within(region).findByRole("button", { name: "Add item" }));
    return { region, editor: within(within(region).getByRole("form", { name: "Edit inventory" })) };
  };

  test("a GM sees links in their campaign and keeps the editable inventory row in another campaign", async () => {
    const user = userEvent.setup();
    const key = { name: "Saved label", itemId: 17, quantity: 2 };
    serveCompendiumApi({});
    const rowIn = (request: Request) => campaignOf(request) === ashes.id
      ? { ...key, rowId: "key-1", item: { name: "Ashen Key", source: "HB" } }
      : { ...key, rowId: "key-1", catalogOutOfScope: true as const };
    server.use(
      http.get("/api/dnd5e/entities/:id/inventory", ({ request }) => json({ items: [rowIn(request)], revision: 1 })),
      http.get("/api/dnd5e/entities/:id/pc-sheet", ({ request }) => json(projectPcSheet({
        entity: bram, context: persistentContext(), inventory: [rowIn(request)], revisions: { inventory: 1 },
      }))),
    );
    localStorage.setItem(`ttrpg.lastCampaign.${gm.id}`, String(ashes.id));
    renderAs(gm, `/compendium?entity=${kest.templateId}`, undefined, [ashes, brine]);

    const region = within(await openInventory(user, await screen.findByLabelText("Entity details")));
    expect(await region.findByRole("link", { name: "Ashen Key" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open Brine" }));
    expect(await region.findByText("Catalog item is in another campaign")).toBeVisible();
    expect(region.getByRole("rowheader")).toHaveTextContent(key.name);
    expect(region.queryByRole("link", { name: "Ashen Key" })).not.toBeInTheDocument();

    await user.click(region.getByRole("button", { name: "Add item" }));
    const editor = within(region.getByRole("form", { name: "Edit inventory" }));
    expect(editor.getByText("Linked to a catalog item in another campaign")).toBeVisible();
    await typeInSplitPane(user, editor.getByRole("textbox", { name: "Item 1 notes" }), "Keep this label");
    await user.click(screen.getByRole("button", { name: "Open Ashes" }));
    expect(await editor.findByText("Linked to Ashen Key (HB)")).toBeVisible();
    expect(editor.getByRole("textbox", { name: "Item 1 notes" })).toHaveValue("Keep this label");
  });

  test("a GM links a free-text row to an exact printing; the saved label stays and the row then opens the item", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.stored.set(kest.templateId, [{ name: "Old sword", quantity: 1 }]);
    const searches = serveItemSearch(CATALOG);
    server.use(http.get("/api/dnd5e/items/:id", () => json({ message: "Item not found" }, 404)));
    renderAs(gm, `/compendium?entity=${kest.templateId}&campaign=7`);

    const { region, editor } = await openEditor(user);
    await user.click(editor.getByRole("button", { name: "Link item 1 to a catalog item" }));
    const picker = within(editor.getByRole("group", { name: "Choose a catalog item for item 1" }));
    await typeInSplitPane(user, picker.getByRole("searchbox", { name: "Search the item catalog" }), "+1 long");

    // Only concrete items are searched, and the two printings differ by their base.
    const results = within(await picker.findByRole("list", { name: "Matching items" }));
    expect(results.getAllByRole("button").map(button => button.textContent))
      .toEqual(["+1 LongswordDMG · Longsword (PHB)", "+1 LongswordDMG · Longsword (XPHB)"]);
    expect(searches.at(-1)).toBe("+1 long|concrete");
    await user.click(results.getByRole("button", { name: /Longsword \(XPHB\)/ }));
    expect(editor.getByText("Linked to +1 Longsword (DMG)")).toBeVisible();
    expect(editor.getByLabelText("Item 1 name")).toHaveValue("Old sword");

    inventory.catalog.set(plusOneXphb.id, { name: "+1 Longsword", source: "DMG" });
    await user.click(editor.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(region).queryByRole("form")).not.toBeInTheDocument());
    expect(inventory.writes).toEqual([
      { id: kest.templateId, expectedRevision: 0, items: [{ name: "Old sword", quantity: 1, itemId: plusOneXphb.id }] },
    ]);

    const itemLink = within(region).getByRole("link", { name: "+1 Longsword" });
    expect(within(region).getByText("Saved as “Old sword”")).toBeVisible();
    await user.click(itemLink);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?campaign=7&item=${plusOneXphb.id}`));
    expect(tab("Items")).toHaveAttribute("aria-selected", "true");
  });

  test("Detach keeps the label without its link; Add from catalog adds a row named after the item; a deleted link is marked", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.stored.set(kest.templateId, [
      { name: "Old sword", quantity: 1, itemId: plusOnePhb.id },
      { name: "Lost ring", quantity: 1, itemId: 99 },
    ]);
    inventory.catalog.set(plusOnePhb.id, { name: "+1 Longsword", source: "DMG" });
    serveItemSearch(CATALOG);
    renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const region = await openInventory(user, await screen.findByLabelText("Entity details"));
    // Item 99 was deleted from the catalog: the GM sees the saved name and why it has no link.
    await waitFor(() => expect(within(region).getByText("Catalog item deleted")).toBeVisible());
    await user.click(within(region).getByRole("button", { name: "Add item" }));
    const editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    expect(editor.getByText("Linked to a deleted catalog item")).toBeVisible();

    await user.click(editor.getByRole("button", { name: "Detach item 1 from its catalog item" }));
    expect(editor.queryByText("Linked to +1 Longsword (DMG)")).not.toBeInTheDocument();
    await user.click(editor.getByRole("button", { name: "Add from catalog" }));
    const picker = within(editor.getByRole("group", { name: "Add an item from the catalog" }));
    await typeInSplitPane(user, picker.getByRole("searchbox", { name: "Search the item catalog" }), "lantern");
    await user.click(await picker.findByRole("button", { name: /Whispering Lantern/ }));
    expect(editor.getByLabelText("Item 3 name")).toHaveValue("Whispering Lantern");
    expect(editor.getByText(/Linked to Whispering Lantern \(HB\) · Hidden from players/)).toBeVisible();

    await user.click(editor.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(inventory.writes).toHaveLength(1));
    expect(inventory.writes[0].items).toEqual([
      { name: "Old sword", quantity: 1 },
      { name: "Lost ring", quantity: 1, itemId: 99 },
      { name: "Whispering Lantern", quantity: 1, itemId: lantern.id },
    ]);
  });

  test("a stale save keeps the draft; the GM can load the other save or save over it with the new revision", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.saveElsewhere(kest.templateId, [{ name: "Rope", quantity: 1 }]);
    const { queryClient } = renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const opened = await openEditor(user);
    const { region } = opened;
    let { editor } = opened;
    // Someone gives Kest a torch while this editor is open.
    inventory.saveElsewhere(kest.templateId, [{ name: "Rope", quantity: 1 }, { name: "Torch", quantity: 2 }]);
    await typeInSplitPane(user, editor.getByLabelText("Item 2 name"), "Lantern");
    await user.click(editor.getByRole("button", { name: "Save" }));

    expect(await editor.findByRole("alert")).toHaveTextContent("Someone changed this inventory");
    expect(editor.getByLabelText("Item 2 name")).toHaveValue("Lantern");
    expect(queryClient.getQueryData(INVENTORY_KEYS.projection(gmViewer, kest.templateId)))
      .toEqual({ items: [
        expect.objectContaining({ name: "Rope", quantity: 1 }),
        expect.objectContaining({ name: "Torch", quantity: 2 }),
      ], revision: 2 });

    await user.click(editor.getByRole("button", { name: "Discard mine and load theirs" }));
    editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    expect(editor.getByLabelText("Item 2 name")).toHaveValue("Torch");
    expect(editor.getByLabelText("Item 3 name")).toHaveValue("");

    inventory.saveElsewhere(kest.templateId, [{ name: "Rope", quantity: 3 }]);
    await user.clear(editor.getByLabelText("Item 2 quantity"));
    await typeInSplitPane(user, editor.getByLabelText("Item 2 quantity"), "5");
    await user.click(editor.getByRole("button", { name: "Save" }));
    await user.click(await editor.findByRole("button", { name: "Save mine over theirs" }));

    await waitFor(() => expect(within(region).queryByRole("form")).not.toBeInTheDocument());
    expect(inventory.writes.map(write => write.expectedRevision)).toEqual([1, 2, 3]);
    expect(inventoryRows(region)).toEqual([["Rope", "1", ""], ["Torch", "5", ""]]);
  });

  test("a player follows a visible linked item; a hidden one shows only its saved label, quantity and notes", async () => {
    const user = userEvent.setup();
    const assigned = { [player.id]: [bram] };
    serveCompendiumApi(assigned);
    const inventory = serveInventory(() => TEMPLATES, assigned);
    inventory.stored.set(bram.templateId, [
      { name: "Sword", quantity: 1, itemId: plusOnePhb.id },
      { name: "Strange lamp", quantity: 2, notes: "Warm", itemId: lantern.id },
    ]);
    // As the server answers a player: the hidden lantern has no catalog entry for them.
    inventory.catalog.set(plusOnePhb.id, { name: "+1 Longsword", source: "DMG" });
    renderAs(player, `/compendium?entity=${bram.templateId}`);

    const region = await openInventory(user, await screen.findByLabelText("Character details"));
    expect(await within(region).findByText("Strange lamp")).toBeVisible();
    expect(within(region).getByRole("button", { name: "Edit quantity for Strange lamp (currently 2)" })).toBeVisible();
    expect(within(region).getByText("Warm")).toBeVisible();
    await waitFor(() => expect(itemRefs(region)).toHaveLength(1));
    expect(itemRefs(region)[0]).toHaveTextContent("Sword");
    expect(within(region).queryByText(/deleted|Hidden/)).not.toBeInTheDocument();
  });

  test("13-F011: when one account switches from GM to player, the player reads its own redacted inventory and a late GM save stays out", async () => {
    const user = userEvent.setup();
    const samGm = testUser({ id: 5, username: "sam", isGm: true });
    const samPlayer = testUser({ id: 5, username: "sam", isGm: false });
    const assigned = { [samGm.id]: [bram] };
    serveCompendiumApi(assigned);
    let releaseSave = () => {};
    const inventory = serveInventory(() => TEMPLATES, assigned, { holdSave: new Promise<void>(resolve => { releaseSave = resolve; }) });
    inventory.stored.set(bram.templateId, [{ name: "Strange lamp", quantity: 1, itemId: lantern.id }]);
    inventory.catalog.set(lantern.id, { name: "Whispering Lantern", source: "HB", hidden: true });
    const { queryClient } = renderAs(samGm, `/compendium?entity=${bram.templateId}`, samPlayer);

    // As GM: the hidden item's name and link, then a save the server is slow to answer.
    const region = await openInventory(user, await screen.findByLabelText("Entity details"));
    await waitFor(() => expect(itemRefs(region)).toHaveLength(1));
    await user.click(within(region).getByRole("button", { name: "Add item" }));
    const panel = within(within(region).getByRole("region", { name: "Add item" }));
    await user.click(panel.getByRole("tab", { name: "Custom item" }));
    await typeInSplitPane(user, panel.getByRole("textbox", { name: "Name" }), "Rope");
    await user.click(panel.getByRole("button", { name: "Add item" }));
    await waitFor(() => expect(inventory.writes).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Switch to sam" }));
    const playerRegion = await openInventory(user, await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Bram character sheet" }));
    expect(await within(playerRegion).findByText("Strange lamp")).toBeVisible();
    expect(itemRefs(playerRegion)).toHaveLength(0);
    expect(inventory.reads).toEqual([]);
    expect(inventory.sheetReads.filter(id => id === bram.templateId).length).toBeGreaterThanOrEqual(2);

    releaseSave();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(queryClient.getQueriesData({ queryKey: INVENTORY_KEYS.viewer({ userId: samGm.id, isGm: true, campaignId: null }) })).toEqual([]);
    expect(within(playerRegion).getByText("Strange lamp")).toBeVisible();
    expect(screen.queryByText("Whispering Lantern")).not.toBeInTheDocument();
  });

  test("13-F012: back on Entities, a player's collapsed or open inventory shows only a fresh answer, never a since-hidden link", async () => {
    const user = userEvent.setup();
    const assigned = { [player.id]: [aria] };
    serveCompendiumApi(assigned);
    const inventory = serveInventory(() => TEMPLATES, assigned);
    inventory.stored.set(aria.templateId, [
      { name: "Lamp", quantity: 2, itemId: lantern.id },
      { name: "Sword", quantity: 1, itemId: plusOnePhb.id },
    ]);
    inventory.catalog.set(lantern.id, { name: "Whispering Lantern", source: "HB" });
    inventory.catalog.set(plusOnePhb.id, { name: "+1 Longsword", source: "DMG" });
    renderAs(player, `/compendium?entity=${aria.templateId}`);
    let release = () => {};
    // The GM hides an item while the player is on Spells; the player's next inventory read is slow.
    const hideWhileAway = async (itemId: number, link: DnD5eInventoryItemLink) => {
      await user.click(tab("Spells"));
      inventory.catalog.set(itemId, { ...link, hidden: true });
      inventory.holdReads = new Promise<void>(resolve => { release = resolve; });
      await user.click(tab("Entities"));
    };

    // Opened, then left on its tab.
    const region = await openInventory(user, await screen.findByLabelText("Character details"));
    await waitFor(() => expect(itemRefs(region)).toHaveLength(2));
    await hideWhileAway(lantern.id, { name: "Whispering Lantern", source: "HB" });
    expect(await screen.findByText("Loading character sheet…")).toBeVisible();
    expect(itemRefs(document.body)).toHaveLength(0);
    release();
    const afterFirst = await openInventory(user, details("Character details"));
    await waitFor(() => expect(itemRefs(afterFirst)).toHaveLength(1));
    expect(within(afterFirst).getByText("Lamp")).toBeVisible();

    await hideWhileAway(plusOnePhb.id, { name: "+1 Longsword", source: "DMG" });
    expect(await screen.findByText("Loading character sheet…")).toBeVisible();
    expect(itemRefs(document.body)).toHaveLength(0);
    release();
    const afterSecond = await openInventory(user, details("Character details"));
    expect(await within(afterSecond).findByText("Sword")).toBeVisible();
    expect(itemRefs(afterSecond)).toHaveLength(0);
  });

  test("13-F018: back on Entities, a player's sheet waits for a fresh item lookup and a since-hidden item reads as authored", async () => {
    const user = userEvent.setup();
    const wand: ItemSummary = { id: 51, kind: "concrete", origin: "imported", name: "Wand", source: "DMG", rarity: "none", requiresAttunement: false, aliases: [] };
    const sword: ItemSummary = { ...wand, id: 52, name: "Longsword", source: "PHB" };
    const armed: DnD5eEntityDetails = {
      ...aria,
      actions: [{ name: "Strike", description: "Swings a {@item Longsword|PHB|longsword} or waves a {@item Wand|DMG}.", actionType: "action" }],
    };
    serveCompendiumApi({ [player.id]: [armed] });
    const hidden = new Set<number>();
    const resolveRequests: ItemRef[][] = [];
    const hold: { reads?: Promise<void> } = {};
    server.use(
      http.post("/api/dnd5e/items/resolve", async ({ request }) => {
        const { refs } = (await request.json()) as { refs: ItemRef[] };
        resolveRequests.push(refs);
        await hold.reads;
        const visible = [wand, sword].filter(item => !hidden.has(item.id));
        return json({ results: refs.map(ref => ({ ref, item: visible.find(item => item.name === ref.name && item.source === ref.source) ?? null })) });
      }),
      http.get("/api/dnd5e/items/:id", ({ params }) => {
        const found = [wand, sword].find(item => item.id === Number(params.id) && !hidden.has(item.id));
        return found ? json({ item: { ...found, details: {} } }) : apiError(404, "Item not found");
      })
    );
    renderAs(player, `/compendium?entity=${aria.templateId}&tab=features`);

    const article = await within(await screen.findByLabelText("Character details")).findByRole("article", { name: "Aria character sheet" });
    let sheet = within(article);
    await user.click(within(sheet.getByRole("list", { name: "Acquired features" })).getByRole("button", { name: "Strike" }));
    await user.click(within(screen.getByRole("dialog", { name: "Strike" })).getByRole("button", { name: "Open full feature" }));
    expect(await sheet.findByRole("button", { name: "Wand" })).toBeVisible();
    expect(resolveRequests).toHaveLength(1);

    // Away on Spells, the GM hides the wand; the player's next lookup is slow.
    await user.click(tab("Spells"));
    hidden.add(wand.id);
    let release = () => {};
    hold.reads = new Promise<void>(resolve => { release = resolve; });
    await user.click(tab("Entities"));

    sheet = within(await within(details("Character details")).findByRole("article", { name: "Aria character sheet" }));
    if (!sheet.queryByRole("article", { name: "Strike" })) {
      await user.click(within(sheet.getByRole("list", { name: "Acquired features" })).getByRole("button", { name: "Strike" }));
      await user.click(within(screen.getByRole("dialog", { name: "Strike" })).getByRole("button", { name: "Open full feature" }));
    }
    expect(await sheet.findByText(/Swings a longsword or waves a Wand\./)).toBeVisible();
    expect(sheet.queryByRole("button", { name: "Wand" })).not.toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: "longsword" })).not.toBeInTheDocument();
    await waitFor(() => expect(resolveRequests).toHaveLength(2));

    release();
    expect(await sheet.findByRole("button", { name: "longsword" })).toBeVisible();
    expect(sheet.queryByRole("button", { name: "Wand" })).not.toBeInTheDocument();
  });

  test("13-F014: on a narrow screen, Escape from the picker's Cancel or a result closes only the picker and keeps the draft", async () => {
    installMatchMedia(500);
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.stored.set(kest.templateId, [{ name: "Old sword", quantity: 1 }]);
    serveItemSearch(CATALOG);
    renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const dialog = await screen.findByRole("dialog", { name: "Kest" });
    const region = await openInventory(user, dialog);
    await user.click(await within(region).findByRole("button", { name: "Add item" }));
    const editor = within(within(region).getByRole("form", { name: "Edit inventory" }));
    await user.type(editor.getByLabelText("Item 2 name"), "Lantern");
    const linkButton = editor.getByRole("button", { name: "Link item 1 to a catalog item" });
    const pickerName = "Choose a catalog item for item 1";

    await user.click(linkButton);
    act(() => within(editor.getByRole("group", { name: pickerName })).getByRole("button", { name: "Cancel" }).focus());
    await user.keyboard("{Escape}");
    expect(editor.queryByRole("group", { name: pickerName })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Kest" })).toBeVisible();
    expect(editor.getByLabelText("Item 2 name")).toHaveValue("Lantern");
    expect(linkButton).toHaveFocus();

    await user.keyboard("{Enter}");
    const picker = within(editor.getByRole("group", { name: pickerName }));
    await user.type(picker.getByRole("searchbox", { name: "Search the item catalog" }), "+1 long");
    const result = (await picker.findAllByRole("button", { name: /Longsword \(PHB\)/ }))[0];
    act(() => result.focus());
    await user.keyboard("{Escape}");
    expect(editor.queryByRole("group", { name: pickerName })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Kest" })).toBeVisible();
    expect(editor.getByLabelText("Item 2 name")).toHaveValue("Lantern");
    expect(linkButton).toHaveFocus();
  });

  test("13-F015: every printing of one name can be reached in the picker; the 21st is linked and saved with its own ID", async () => {
    const user = userEvent.setup();
    serveCompendiumApi({});
    const inventory = serveInventory(() => TEMPLATES);
    inventory.stored.set(kest.templateId, [{ name: "Warm ring", quantity: 1 }]);
    const printings = Array.from({ length: 21 }, (_, index) =>
      summary(200 + index, "Ring of Warmth", { source: `B${String(index + 1).padStart(2, "0")}` }));
    const searches = serveItemSearch(printings);
    renderAs(gm, `/compendium?entity=${kest.templateId}`);

    const { region, editor } = await openEditor(user);
    await user.click(editor.getByRole("button", { name: "Link item 1 to a catalog item" }));
    const picker = within(editor.getByRole("group", { name: "Choose a catalog item for item 1" }));
    await typeInSplitPane(user, picker.getByRole("searchbox", { name: "Search the item catalog" }), "ring of warmth");
    const results = within(await picker.findByRole("list", { name: "Matching items" }));
    expect(results.getAllByRole("button")).toHaveLength(20);
    expect(picker.getByText("Showing 20 of 21.")).toBeVisible();

    await user.click(picker.getByRole("button", { name: "Show more items" }));
    const last = await results.findByRole("button", { name: /B21/ });
    expect(searches.at(-1)).toBe("ring of warmth|concrete|20");
    expect(picker.queryByRole("button", { name: "Show more items" })).not.toBeInTheDocument();
    await user.click(last);
    expect(editor.getByText("Linked to Ring of Warmth (B21)")).toBeVisible();

    await user.click(editor.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(region).queryByRole("form")).not.toBeInTheDocument());
    expect(inventory.writes[0].items).toEqual([{ name: "Warm ring", quantity: 1, itemId: 220 }]);
  });
});

describe("List states", () => {
  // The toolbar a GM sees with rows: search, filters and New entity, once each.
  const expectToolbar = () => {
    expect(screen.getByRole("searchbox", { name: "Search entities by name" })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Filters/ })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "New entity" })).toHaveLength(1);
  };

  test("14-E17: the toolbar stays while the entity list loads, has failed or the catalog is empty", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let available = false;
    serveEditableCatalog([]);
    server.use(http.get("/api/dnd5e/entities/summary", async () => {
      await gate;
      return available ? json({ entities: [] }) : apiError(500, "Entities are unavailable");
    }));
    renderAs(gm, "/compendium?section=entities");

    expect(await screen.findByText("Loading entities…")).toBeVisible();
    expectToolbar();
    // A list that is loading or failed has no count (as Items): no "0 entities" in the live label.
    expect(screen.queryByText(/^\d+ entities$/)).not.toBeInTheDocument();

    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");
    expectToolbar();
    expect(screen.queryByText(/^\d+ entities$/)).not.toBeInTheDocument();

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry entities" }));
    expect(await screen.findByText("No entities yet.")).toBeVisible();
    expectToolbar();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("0 entities")).toBeVisible();
  });

  test("16-E21: an entity opened by its address shows while the list loads, after it has failed, and when a refetch fails over it", async () => {
    const user = userEvent.setup();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let available = false;
    serveEditableCatalog([mara, goblin]);
    server.use(http.get("/api/dnd5e/entities/summary", async () => {
      await gate;
      return available ? json({ entities: [mara, goblin].map(toSummary) }) : apiError(500, "Entities are unavailable");
    }));
    const { queryClient } = renderAs(gm, `/compendium?entity=${goblin.templateId}`);

    expect(await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Goblin" })).toBeVisible();
    expect(screen.getByText("Loading entities…")).toBeVisible();

    release();
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");
    expect(within(details()).getByRole("heading", { name: "Goblin" })).toBeVisible();

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry entities" }));
    expect(await screen.findByRole("option", { name: /^Mara/ })).toBeVisible();

    available = false;
    await act(() => queryClient.refetchQueries({ queryKey: ["entities", "dnd5e", "summaries"] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");
    expect(within(details()).getByRole("heading", { name: "Goblin" })).toBeVisible();
  });

  test("16-E21: with the list failed, Resume opens the unsaved entity's editor", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara, goblin]);
    const { queryClient } = renderAs(gm, `/compendium?entity=${mara.templateId}`);
    await within(await screen.findByLabelText("Entity details")).findByRole("heading", { name: "Mara" });
    await openEdit(user, "Mara");
    await rename(user, "Mara", "Mara the Bold");
    pressRowInSplitPane(option("Goblin"));
    expect(await within(details()).findByRole("heading", { name: "Goblin" })).toBeVisible();

    server.use(http.get("/api/dnd5e/entities/summary", () => apiError(500, "Entities are unavailable")));
    await act(() => queryClient.resetQueries({ queryKey: ["entities", "dnd5e", "summaries"] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");

    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${mara.templateId}&edit=1`));
    expect(await within(details()).findByRole("toolbar", { name: "Editing" })).toBeVisible();
    expect(within(details()).getByRole("button", { name: "Edit Name, Mara the Bold" })).toBeVisible();
  });

  test("16-E23: one entity reads \"1 entity\"; a filtered count keeps the plural of the total", async () => {
    serveEditableCatalog([mara, goblin]);
    const { unmount } = renderAs(gm, "/compendium?section=entities");
    expect(await screen.findByRole("option", { name: /^Mara/ })).toBeVisible();
    expect(screen.getByText("2 entities")).toBeVisible();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search entities by name" }), { target: { value: "gob" } });
    expect(await screen.findByText("1 of 2 entities")).toBeVisible();
    unmount();

    serveEditableCatalog([goblin]);
    renderAs(gm, "/compendium?section=entities");
    expect(await screen.findByRole("option", { name: /^Goblin/ })).toBeVisible();
    expect(screen.getByText("1 entity")).toBeVisible();
  });

  test("09-E5: a failed entity list read offers Retry, which reads again", async () => {
    const user = userEvent.setup();
    serveEditableCatalog([mara, goblin]);
    let available = false;
    server.use(http.get("/api/dnd5e/entities/summary", () =>
      available ? json({ entities: [mara, goblin].map(toSummary) }) : apiError(500, "Entities are unavailable")));
    renderAs(gm, "/compendium?section=entities");
    expect(await screen.findByRole("alert")).toHaveTextContent("Entities are unavailable");

    available = true;
    await user.click(screen.getByRole("button", { name: "Retry entities" }));
    expect(await screen.findByRole("option", { name: /^Mara/ })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

test("the GM chooses credited art and supported roles independently of editing a stat block", async () => {
  const user = userEvent.setup();
  serveCompendiumApi({});
  let sent: unknown;
  server.use(http.patch("/api/dnd5e/entities/14/catalog", async ({ request }) => {
    sent = await request.json();
    return json({ entity: { ...goblin, iconKey: "ttrpg:badger", catalog: { revision: 1, icon: { kind: "manual", value: "ttrpg:badger" } } } });
  }));
  renderAs(gm, "/compendium?entity=14");
  const trigger = await screen.findByRole("button", { name: "Actions for Goblin" });
  await user.click(trigger);
  await user.click(screen.getByRole("menuitem", { name: "Icon and roles" }));
  const dialog = within(screen.getByRole("dialog", { name: /Icon and roles/ }));
  await user.type(dialog.getByLabelText("Search icons"), "badger");
  await user.click(dialog.getAllByRole("button", { name: /Badger/i })[0]);
  expect(dialog.getByText(/Caro Asercion/)).toBeVisible();
  await user.selectOptions(dialog.getByLabelText("Primary role"), "Skirmisher");
  expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await user.type(dialog.getByLabelText("Primary evidence"), "Nimble Escape");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /Icon and roles/ })).toBeNull());
  expect(sent).toEqual({ expectedRevision: 0, icon: { kind: "manual", value: "ttrpg:badger" },
    roles: { kind: "manual", value: [{ role: "Skirmisher", evidence: "Nimble Escape" }] } });
  expect(trigger).toHaveFocus();
});

test.each(["edit", "clear"] as const)("a refused PNG does not block a role %s", async action => {
  const user = userEvent.setup();
  serveCompendiumApi({});
  renderAs(gm, "/compendium?entity=14");
  await user.click(await screen.findByRole("button", { name: "Actions for Goblin" }));
  await user.click(screen.getByRole("menuitem", { name: "Icon and roles" }));
  const dialog = within(screen.getByRole("dialog", { name: /Icon and roles/ }));
  await user.upload(dialog.getByLabelText(/Custom PNG/), new File([], "empty.png", { type: "image/png" }));
  expect(dialog.getByRole("alert")).toHaveTextContent(/PNG/);
  if (action === "edit") {
    await user.selectOptions(dialog.getByLabelText("Primary role"), "Skirmisher");
    await user.type(dialog.getByLabelText("Primary evidence"), "Nimble Escape");
  } else {
    await user.click(dialog.getByRole("button", { name: "Clear roles" }));
  }
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
});
