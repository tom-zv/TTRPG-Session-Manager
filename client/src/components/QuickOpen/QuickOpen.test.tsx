import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AppRoutes } from "src/app/router.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// The sections have their own suites; here they show the address and hold somewhere to type.
const Landing = ({ name }: { name: string }) => <p>{`${name} section at ${useLocation().pathname}`}</p>;
const Editor = ({ name }: { name: string }) => <textarea aria-label={name} />;
vi.mock("src/pages/Home/components/Home.js", () => ({ Home: () => null }));
vi.mock("src/pages/Campaigns/components/Campaigns.js", () => ({ Campaigns: () => null }));
vi.mock("src/pages/SoundManager/components/SoundManager.js", () => ({ default: () => null }));
vi.mock("src/pages/Notes/components/Notes.js", () => ({ Notes: () => <Editor name="Note editor" /> }));
vi.mock("src/pages/EncounterManager/components/EncounterManager.js", () => ({ EncounterManager: () => <Landing name="Encounter" /> }));
vi.mock("src/pages/EncounterManager/components/PlayerEncounter.js", () => ({ PlayerEncounter: () => null }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => <Editor name="Compendium search" /> }));

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const player = testUser({ id: 2, username: "table-player", isGm: false });

const creature = (templateId: number, name: string, extra: object = {}) =>
  ({ templateId, name, role: "creature", hp: 7, cr: "1/4", size: "small", featuredNpc: false, source: "MM", imported: true, locallyEdited: false, ...extra });
const spell = (id: number, name: string, level: number, source: string, extra: object = {}) =>
  ({ id, name, level, source, aliases: [], ...extra });
const item = (id: number, name: string, extra: object = {}) =>
  ({ id, name, kind: "concrete", origin: "official", source: "XPHB", category: "armor", rarity: "none", ...extra });
const encounter = (id: number, campaignId: number, name: string, phase = "running") =>
  ({ id, campaignId, system: "dnd5e", name, phase, description: "", status: "active", location: "", difficulty: "", createdAt: "" });

const items = [
  item(1, "Shield"),
  item(2, "+1 Longsword", {
    category: "weapon", rarity: "uncommon", source: "XDMG",
    family: { id: 90, name: "+1 Weapon", source: "XDMG" }, base: { id: 91, name: "Longsword", source: "XPHB" },
  }),
  item(3, "Moon Blade"),
];
/** The server's search also looks at other names; Moon Blade's is "Lunar Edge". */
const found = (q: string) => items.filter(row => `${row.name} ${row.id === 3 ? "Lunar Edge" : ""}`.toLowerCase().includes(q.toLowerCase()));

let creatureReads = 0;
let creaturesFail = false;
let itemSearches: string[] = [];
let itemGate: Promise<void> | null = null;
let noteTree = { configured: true, vaultId: "vault", notes: [] as { path: string }[], assets: [], truncated: false };
let noteReads = 0;

class NoLayoutResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoLayoutResizeObserver);
  localStorage.setItem("ttrpg.lastCampaign.1", "1");
  creatureReads = 0;
  creaturesFail = false;
  itemSearches = [];
  itemGate = null;
  noteReads = 0;
  noteTree = { configured: true, vaultId: "vault", notes: [{ path: "Campaign/Session 3.md" }, { path: "Seed Goblin.md" }], assets: [], truncated: false };
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [testCampaign({ id: 1, name: "Ashes" }), testCampaign({ id: 2, name: "Brine" })] })),
    http.all("/api/audio/*", () => json([])),
    http.get("/api/audio/downloads", () => json({ jobs: [] })),
    http.get("/api/dnd5e/entities/summary", () => {
      creatureReads += 1;
      if (creaturesFail) return apiError(500, "No creatures");
      return json({ entities: [
        creature(1, "Seed Goblin", { gm: { hidden: true } }),
        creature(2, "Twin"), creature(3, "Twin"),
        creature(4, "Sildar", { role: "npc", source: "HB" }),
      ] });
    }),
    http.get("/api/dnd5e/spells", () => json({ spells: [
      spell(10, "Fireball", 3, "PHB"), spell(11, "Fireball", 3, "XPHB"),
      spell(12, "Shield", 1, "XPHB"), spell(13, "Shield of Faith", 1, "XPHB"),
      spell(14, "Fire Bolt", 0, "XPHB", { aliases: ["Firebolt"] }),
    ] })),
    http.get("/api/dnd5e/items/rows", async ({ request }) => {
      const q = new URL(request.url).searchParams.get("q") ?? "";
      itemSearches.push(q);
      if (itemGate) await itemGate;
      return json({ items: found(q), total: found(q).length, offset: 0, limit: null });
    }),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) => {
      const campaignId = Number(new URL(request.url).searchParams.get("campaignId"));
      return json({ encounters: campaignId === 1
        ? [encounter(1, 1, "Seed Skirmish"), encounter(2, 1, "Seed Ambush", "setup")]
        : [encounter(3, 2, "Seed Harbour", "ended")] });
    }),
    http.get("/api/notes/tree", () => {
      noteReads += 1;
      return json(noteTree);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const open = async (route = "/encounter-manager/1/1", user = gm) => {
  const actor = userEvent.setup();
  renderWithProviders(<><AppRoutes /><RouterProbe /></>, { route, user });
  await screen.findByRole("navigation");
  return actor;
};

const box = () => screen.queryByRole("dialog", { name: "Quick open" });
const field = () => screen.getByRole("combobox", { name: "Quick open" });
const options = () => within(screen.getByRole("listbox")).queryAllByRole("option").map(option => option.textContent);

/** Ctrl+K, then the text. */
async function lookUp(actor: UserEvent, text = "") {
  await actor.keyboard("{Control>}k{/Control}");
  await screen.findByRole("combobox", { name: "Quick open" });
  if (text) await actor.type(field(), text);
}

const openFirst = async (actor: UserEvent, text: string, first: RegExp) => {
  await lookUp(actor, text);
  await screen.findByRole("option", { name: first, selected: true });
  await actor.keyboard("{Enter}");
  await waitFor(() => expect(box()).not.toBeInTheDocument());
};

describe("quick open", () => {
  test("tells two printings apart and opens the highlighted one", async () => {
    const actor = await open();
    await lookUp(actor, "fireball");
    await waitFor(() => expect(options()).toEqual(["FireballSpell · Level 3 · PHB", "FireballSpell · Level 3 · XPHB"]));

    await actor.keyboard("{ArrowDown}{Enter}");

    expect(box()).not.toBeInTheDocument();
    expect(currentUrl()).toBe("/compendium?spell=11");
  });

  test("lists the spell above the item, marks hidden entries and numbers rows that read the same", async () => {
    const actor = await open();
    await lookUp(actor, "shield");
    await waitFor(() => expect(options()).toEqual([
      "ShieldSpell · Level 1 · XPHB", "ShieldItem · Armor · XPHB", "Shield of FaithSpell · Level 1 · XPHB",
    ]));

    await actor.clear(field());
    await actor.type(field(), "twin");
    await waitFor(() => expect(options()).toEqual(["TwinCreature · CR 1/4 · MM#2", "TwinCreature · CR 1/4 · MM#3"]));

    await actor.clear(field());
    await actor.type(field(), "goblin");
    await waitFor(() => expect(options()).toEqual([
      "Seed GoblinCreature · CR 1/4 · MMHidden", "Seed GoblinNote",
    ]));
  });

  test("opens a note by its title, reads the list again each time and says when it is cut", async () => {
    const actor = await open();
    await lookUp(actor, "session");
    await waitFor(() => expect(options()).toEqual(["Session 3Note · Campaign"]));
    expect(screen.queryByText(/too many notes/)).not.toBeInTheDocument();
    await actor.keyboard("{Escape}");

    noteTree = { ...noteTree, truncated: true };
    await lookUp(actor, "session");
    expect(await screen.findByText("The vault has too many notes to list them all.")).toBeInTheDocument();
    expect(noteReads).toBe(2);
    await actor.keyboard("{Enter}");

    expect(currentUrl()).toBe("/notes?note=Campaign%2FSession+3.md");
  });

  test("finds a generated variant and names its base printing", async () => {
    const actor = await open();
    await lookUp(actor, "+1 longsword");
    await waitFor(() => expect(options()).toEqual(["+1 LongswordItem · Weapon · uncommon · XDMG · Longsword (XPHB)"]));
    expect(itemSearches).toEqual(["+1 longsword"]);
  });

  test("searches items from two characters and ranks the server's other-name matches", async () => {
    const actor = await open();
    await lookUp(actor, "l");
    await actor.type(field(), "unar");
    await waitFor(() => expect(options()).toEqual(["Moon BladeItem · Armor · XPHB"]));
    expect(itemSearches).toEqual(["lunar"]);
  });

  test("lists only name matches among an earlier answer's items", async () => {
    const actor = await open();
    await lookUp(actor, "lunar");
    await waitFor(() => expect(options()).toEqual(["Moon BladeItem · Armor · XPHB"]));

    let answer!: () => void;
    itemGate = new Promise<void>(resolve => { answer = resolve; });
    await actor.type(field(), " e");
    // Before the pause ends, and while the answer is on its way, the last answer is not for this text.
    expect(options()).toEqual([]);
    expect(screen.queryByText(/Nothing named/)).not.toBeInTheDocument();
    await waitFor(() => expect(itemSearches).toEqual(["lunar", "lunar e"]));
    expect(options()).toEqual([]);
    expect(screen.getByText("Loading items…")).toBeInTheDocument();

    await act(async () => answer());
    await waitFor(() => expect(options()).toEqual(["Moon BladeItem · Armor · XPHB"]));
  });

  test("says when nothing matches, and Enter then does nothing", async () => {
    const actor = await open();
    await lookUp(actor, "beholdr");
    expect(await screen.findByText("Nothing named “beholdr”.")).toBeInTheDocument();

    await actor.keyboard("{Enter}");

    expect(box()).toBeInTheDocument();
    expect(currentUrl()).toBe("/encounter-manager/1/1");
  });

  test("keeps the other sources when one fails, and reads it again the next time", async () => {
    creaturesFail = true;
    const actor = await open();
    await lookUp(actor, "fire");
    expect(await screen.findByText("Could not load creatures. Close and open this box to try again.")).toBeInTheDocument();
    expect(options()).toContain("FireballSpell · Level 3 · PHB");
    await actor.keyboard("{Escape}");

    creaturesFail = false;
    const readsBefore = creatureReads;
    await lookUp(actor, "goblin");
    await waitFor(() => expect(options()).toEqual(["Seed GoblinCreature · CR 1/4 · MMHidden", "Seed GoblinNote"]));
    expect(creatureReads).toBe(readsBefore + 1);
    expect(screen.queryByText(/Could not load/)).not.toBeInTheDocument();
  });

  test("lists only the selected campaign's encounters", async () => {
    const actor = await open();
    await lookUp(actor, "seed");
    await waitFor(() => expect(options()).toContain("Seed SkirmishEncounter · Running"));
    expect(options()).toContain("Seed AmbushEncounter · In prep");
    await actor.keyboard("{Escape}");

    await go("/encounter-manager/2");
    await lookUp(actor, "seed");
    await waitFor(() => expect(options()).toContain("Seed HarbourEncounter · Ended"));
    expect(options().filter(row => row?.includes("Encounter ·"))).toEqual(["Seed HarbourEncounter · Ended"]);
  });

  test("offers the fight again after a spell and an item", async () => {
    const actor = await open();
    await openFirst(actor, "fire bolt", /Fire Bolt/);
    await openFirst(actor, "longsword", /Longsword/);
    expect(currentUrl()).toBe("/compendium?item=2");

    await lookUp(actor);
    await waitFor(() => expect(options()).toEqual(["Back to Seed SkirmishEncounter · Running"]));
    await actor.keyboard("{Enter}");

    expect(currentUrl()).toBe("/encounter-manager/1/1");
    await lookUp(actor);
    expect(options()).toEqual([]);
    expect(screen.getByText("Type part of a name.")).toBeInTheDocument();
  });

  test("offers the second encounter after moving to it and looking a spell up", async () => {
    const actor = await open();
    await openFirst(actor, "ambush", /Seed Ambush/);
    expect(currentUrl()).toBe("/encounter-manager/1/2");
    await openFirst(actor, "fire bolt", /Fire Bolt/);

    await lookUp(actor);

    await waitFor(() => expect(options()).toEqual(["Back to Seed AmbushEncounter · In prep"]));
  });

  test("opens from a text field, closes on the same keys and returns focus there", async () => {
    const actor = await open("/notes");
    const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Note editor" });
    await actor.type(editor, "tavern");
    editor.setSelectionRange(2, 2);

    await lookUp(actor);
    expect(field()).toHaveFocus();
    await actor.keyboard("{Control>}k{/Control}");

    expect(box()).not.toBeInTheDocument();
    await waitFor(() => expect(editor).toHaveFocus());
    expect(editor.selectionStart).toBe(2);
    await lookUp(actor);
    await actor.keyboard("{Escape}");
    await waitFor(() => expect(editor).toHaveFocus());
  });

  test("opens from the top bar's button too", async () => {
    const actor = await open();
    await actor.click(screen.getByRole("button", { name: "Quick open" }));
    expect(await screen.findByRole("combobox", { name: "Quick open" })).toHaveFocus();
  });

  test("stays shut behind another dialog", async () => {
    const actor = await open();
    await actor.click(screen.getByRole("button", { name: /table-gm/ }));
    await actor.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByRole("dialog", { name: "Change password" });

    await actor.keyboard("{Control>}k{/Control}");

    expect(box()).not.toBeInTheDocument();
  });

  test("is listed once by the shortcuts help", async () => {
    const actor = await open();
    await actor.keyboard("?");

    const help = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(help).getAllByText("Quick open", { selector: "dt" })).toHaveLength(1);
  });

  test("is not there for a player", async () => {
    const actor = await open("/compendium", player);
    await actor.keyboard("{Control>}k{/Control}");

    expect(box()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quick open" })).not.toBeInTheDocument();
  });
});
