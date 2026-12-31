import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser, testCampaign } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { Compendium } from "./Compendium.js";
import { CompendiumLink } from "./RichText/CompendiumLink.js";
import { catalogOption } from "./pcSheet/testSupport/catalogFixtures.js";

const summary = (id: number, name: string, level: number): SpellSummary => ({
  id,
  name,
  source: "PHB",
  level,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: false },
  classes: ["wizard"],
  damageTypes: [],
  saves: [],
  aliases: [],
});

const SPELLS = [summary(1, "Fire Bolt", 0), summary(7, "Magic Missile", 1), summary(9, "Shield", 1)];

const detail = (spell: SpellSummary): Spell => ({
  ...spell,
  range: "120 feet",
  materialConsumed: false,
  duration: "Instantaneous",
  description: `${spell.name} description.`,
  conditions: [],
  cast: { steps: [] },
  revision: 1,
  locallyEdited: false,
});

const renderCompendium = (route: string) =>
  renderWithProviders(
    <>
      <Compendium />
      <RouterProbe />
    </>,
    { route, user: testUser({ isGm: false, username: "player" }), campaigns: [testCampaign()] }
  );

const sectionTab = (name: string) => screen.getByRole("tab", { name });
const spellList = () => screen.findByRole("listbox", { name: "Spells" });
const spellOption = (name: string) => screen.getByRole("option", { name: new RegExp(`^${name}`) });

// In the desktop layout, react-resizable-panels hit-tests every pointerdown against its separator by
// geometry. jsdom reports zero-size rects, so each press looks like a separator grab and the library
// cancels it, suppressing the row's mousedown. Press rows there with the mousedown they listen for.
const pressRowInSplitPane = (option: HTMLElement) => act(() => void fireEvent.mouseDown(option));

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: SPELLS })),
    http.get("/api/dnd5e/effects/rows", () => json([])),
    http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })),
    http.get("/api/dnd5e/spells/:id", ({ params }) => {
      const spell = SPELLS.find(candidate => candidate.id === Number(params.id));
      return spell ? json({ spell: detail(spell) }) : json({ message: "Spell not found" }, 404);
    }),
    // The player in these tests has no characters; Entities is covered in entities/Entities.test.tsx.
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/entities/mine/:id", () => json({ message: "Character not found" }, 404)),
    // Items are covered in items/Items.test.tsx.
    http.get(ITEM_LISTS, () =>
      json({ items: [], total: 0, offset: 0, limit: 50, facets: { kinds: [], categories: [], origins: [], rarities: [], sources: [] } }))
  );
});

describe("Compendium sections and URL", () => {
  test("a first visit to /compendium opens Spells", async () => {
    renderCompendium("/compendium");

    expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
    expect(await spellList()).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=spells"));
  });

  test("an entity link opens Entities and keeps the ID, taking precedence over a spell ID", async () => {
    renderCompendium("/compendium?spell=7&entity=17");

    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Entities" })).toBeVisible();
    expect(screen.queryByRole("tabpanel", { name: "Spells" })).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=17"));
  });

  test("?section=entities opens the entity list without a selection", async () => {
    renderCompendium("/compendium?section=entities");

    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?section=entities");
  });

  test("following a spell link from Entities and going Back returns to Entities", async () => {
    renderCompendium("/compendium?entity=17");

    await go("/compendium?spell=7");
    expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(spellOption("Magic Missile")).toHaveAttribute("aria-selected", "true"));

    await go(-1);
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?entity=17");
  });

  test("each tab remembers its selection and the hidden tab never writes the URL", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium?spell=7&view=compact");
    await spellList();

    await user.click(sectionTab("Entities"));
    expect(currentUrl()).toBe("/compendium?view=compact&section=entities");

    await user.click(sectionTab("Spells"));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?view=compact&spell=7"));
    expect(spellOption("Magic Missile")).toHaveAttribute("aria-selected", "true");

    // Back undoes the tab switch.
    await go(-1);
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?view=compact&section=entities");
  });

  test("another page's URL is left alone, and a bare /compendium restores the last tab and selection", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium?spell=7");
    await spellList();
    await user.click(sectionTab("Entities"));

    await go("/encounter-manager?tab=encounters");
    await act(async () => {}); // let effects run
    expect(currentUrl()).toBe("/encounter-manager?tab=encounters");

    await go("/compendium");
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
  });

  test("the hidden page's resize handle does not catch presses made on another page", async () => {
    renderCompendium("/compendium");
    await spellList();
    // Every press lands on the handle in jsdom (see pressRowInSplitPane); a caught press is canceled.
    const isCaught = () => {
      const caught = !fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      return caught;
    };
    expect(isCaught()).toBe(true);

    await go("/notes");
    expect(isCaught()).toBe(false);

    await go("/compendium");
    expect(isCaught()).toBe(true);
  });
});

describe("Back returns to the page as it was left", () => {
  // jsdom does no layout, but keeps an assigned scrollTop: give every page room to hold one.
  const tallPages = () => vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
  const scrollTo = (element: HTMLElement, top: number) => {
    element.scrollTop = top;
    fireEvent.scroll(element);
  };
  const readSpell = async () => {
    const room = tallPages();
    renderCompendium("/compendium?spell=7");
    const pane = await screen.findByLabelText("Spell details");
    await within(pane).findByText("Magic Missile description.");
    scrollTo(pane, 200);
    return { pane, room };
  };

  test("after a tab switch, at the line that was being read", async () => {
    const user = userEvent.setup();
    const { pane, room } = await readSpell();

    await user.click(sectionTab("Items"));
    await go(-1);

    expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(pane.scrollTop).toBe(200));
    room.mockRestore();
  });

  test("after another page, at the line that was being read", async () => {
    const { pane, room } = await readSpell();

    await go("/notes");
    // A browser forgets where a hidden box was.
    pane.scrollTop = 0;
    await go(-1);

    await waitFor(() => expect(pane.scrollTop).toBe(200));
    room.mockRestore();
  });

  test("with the spell list that was open, which a fresh visit finds closed", async () => {
    const wizard = catalogOption({
      id: 1, kind: "class", name: "Wizard", source: "XPHB", origin: "imported",
      metadata: { spellcasting: { ability: "int", progression: "full", preparation: "prepared" } },
    });
    server.use(
      http.get("/api/dnd5e/pc-options/:id", () => json(wizard)),
      http.post("/api/dnd5e/items/resolve", () => json({ results: [] })),
      http.post("/api/dnd5e/pc-options/resolve", () => json({ results: [] })),
    );
    const user = userEvent.setup();
    renderCompendium("/compendium?option=1");
    const toggle = () => screen.findByRole("button", { name: "Spell list" });
    await user.click(await toggle());

    await go("/compendium?spell=7");
    await go(-1);
    expect(await toggle()).toHaveAttribute("aria-expanded", "true");

    await go("/compendium?option=1");
    expect(await toggle()).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the line being read, through a short editor and the Compendium link", () => {
  const LINE = 900;
  const wizard = catalogOption({
    id: 1, kind: "class", name: "Wizard", source: "XPHB", origin: "imported",
    metadata: { spellcasting: { ability: "int", progression: "full", preparation: "prepared" } },
    authoring: { kind: "class", name: "Wizard", source: "XPHB", sections: [], choices: [], references: [], metadata: {} },
  });
  const bard = catalogOption({ id: 2, kind: "class", name: "Bard", source: "XPHB", origin: "imported" });

  // jsdom does no layout. Here a class page is long only with its spell list open and an editor is
  // always short; like a browser, a box that gets shorter moves up and tells it with a scroll event.
  const tops = new Map<Element, number>();
  const heightOf = (box: Element) => {
    if (box.querySelector('[role="toolbar"][aria-label="Editing"], form')) return 300;
    if (box.querySelector('[aria-label="Spell list"]')) return box.querySelector('[aria-label="Spell list"] [aria-expanded="true"]') ? 2000 : 300;
    return box.querySelector("article") ? 2000 : 100;
  };
  let layout: MutationObserver;
  beforeEach(() => {
    tops.clear();
    const settle = (box: Element) => {
      const top = Math.min(tops.get(box) ?? 0, heightOf(box));
      if (tops.has(box)) tops.set(box, top);
      return top;
    };
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return heightOf(this); });
    vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return settle(this); });
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top: number) {
      tops.set(this, Math.max(0, Math.min(top, heightOf(this))));
    });
    const told = new Map<Element, number>();
    layout = new MutationObserver(() => tops.forEach((_, box) => {
      const top = settle(box);
      if (box.isConnected && told.get(box) !== top) {
        told.set(box, top);
        fireEvent.scroll(box);
      }
    }));
    layout.observe(document.body, { subtree: true, childList: true, attributes: true });
    server.use(
      http.get("/api/dnd5e/pc-options/:id", ({ params }) => json(Number(params.id) === 2 ? bard : wizard)),
      http.get("/api/dnd5e/pc-options/:id/usage", () => json({ entities: [] })),
      http.get("/api/dnd5e/spells/:id/usage", () => json({ entities: [] })),
      http.post("/api/dnd5e/items/resolve", () => json({ results: [] })),
      http.post("/api/dnd5e/pc-options/resolve", () => json({ results: [] })),
      http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
    );
  });
  afterEach(() => {
    layout.disconnect();
    vi.restoreAllMocks();
  });

  const renderAs = (isGm: boolean, route: string) => renderWithProviders(
    <><Compendium /><RouterProbe /><CompendiumLink section="options" id={1}>To the Wizard</CompendiumLink></>,
    { route, user: testUser({ isGm }), campaigns: [testCampaign()] },
  );
  const scrollTo = (box: HTMLElement, top: number) => {
    fireEvent.wheel(box);
    box.scrollTop = top;
    fireEvent.scroll(box);
  };
  const optionPane = () => screen.findByLabelText("Option details");
  const spellPane = () => screen.findByLabelText("Spell details");
  const listToggle = () => screen.findByRole("button", { name: "Spell list" });
  const expectAt = (pane: () => Promise<HTMLElement>, top: number) => waitFor(async () => expect((await pane()).scrollTop).toBe(top));
  /** The line stays once everything has settled. */
  const expectSettledAt = async (pane: () => Promise<HTMLElement>, top: number) => {
    await expectAt(pane, top);
    await act(() => new Promise<void>(done => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))); }));
    expect((await pane()).scrollTop).toBe(top);
  };
  const readClass = async (isGm = true) => {
    const user = userEvent.setup();
    renderAs(isGm, "/compendium?option=1");
    await user.click(await listToggle());
    scrollTo(await optionPane(), LINE);
    return user;
  };
  const edit = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    if (name === "Wizard") await user.click(within(await optionPane()).getByRole("button", { name: "Edit Wizard" }));
    else {
      await user.click(await screen.findByRole("button", { name: `Options for ${name}` }));
      await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    }
    await screen.findByRole("button", { name: "Cancel" });
  };

  test("the Compendium link on an open class list keeps the list and the line, there and on Back", async () => {
    await readClass();

    await go("/compendium");
    await waitFor(() => expect(currentUrl()).toBe("/compendium?option=1"));
    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(optionPane, LINE);

    scrollTo(await optionPane(), 400);
    await go(-1);
    await expectSettledAt(optionPane, LINE);
    await go(1);
    await expectSettledAt(optionPane, 400);
  });

  test("the Compendium link from another page returns to the open class list at its line", async () => {
    await readClass();

    await go("/notes");
    await go("/compendium");

    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(optionPane, LINE);
    // What the reader does next is theirs.
    scrollTo(await optionPane(), 100);
    await expectSettledAt(optionPane, 100);
  });

  test("a link to the same class still starts at the top with its list closed", async () => {
    await readClass();
    await go("/notes");
    await go("/compendium?option=1");

    expect(await listToggle()).toHaveAttribute("aria-expanded", "false");
    await expectSettledAt(optionPane, 0);
  });

  test("so does a link from the class to itself, and Back returns to the line", async () => {
    const user = await readClass();
    await user.click(screen.getByRole("link", { name: "To the Wizard" }));
    await waitFor(async () => expect(await listToggle()).toHaveAttribute("aria-expanded", "false"));
    await expectSettledAt(optionPane, 0);

    await go(-1);
    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(optionPane, LINE);
  });

  test("cancelling a short class editor returns to the open list at its line, with the focus in the reader", async () => {
    const user = await readClass();
    await edit(user, "Wizard");
    // A press in jsdom's zero-size panes focuses the panel separator.
    act(() => screen.getByRole("button", { name: "Cancel" }).focus());
    await user.keyboard("{Enter}");

    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(optionPane, LINE);
    expect(await optionPane()).toHaveFocus();
    await go(-1);
    await expectSettledAt(optionPane, LINE);
  });

  test("cancelling a short spell editor returns to the line, and Back out of it does too", async () => {
    const user = userEvent.setup();
    renderAs(true, "/compendium?spell=7");
    await within(await spellPane()).findByText("Magic Missile description.");
    scrollTo(await spellPane(), LINE);

    await edit(user, "Magic Missile");
    await go(-1);
    await expectSettledAt(spellPane, LINE);

    // Read on, then Forward into the editor: Cancel returns to where the page was last.
    scrollTo(await spellPane(), 700);
    await go(1);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await expectSettledAt(spellPane, 700);
    expect(currentUrl()).toBe("/compendium?spell=7");
  });

  test("the editor's own scroll is not the reader's, and another record starts at the top", async () => {
    const user = userEvent.setup();
    renderAs(true, "/compendium?spell=7&edit=1");
    await screen.findByRole("button", { name: "Cancel" });
    scrollTo(await spellPane(), 200);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByText("Magic Missile description.");
    await expectSettledAt(spellPane, 0);

    scrollTo(await spellPane(), LINE);
    await edit(user, "Magic Missile");
    await go("/compendium?spell=9");
    await screen.findByText("Shield description.");
    await expectSettledAt(spellPane, 0);
    await go(-2);
    await expectSettledAt(spellPane, LINE);
    expect(currentUrl()).toBe("/compendium?spell=7");
  });

  test("Back to a page left at its top shows its top", async () => {
    renderAs(true, "/compendium?spell=7");
    await screen.findByText("Magic Missile description.");
    await go("/compendium?spell=9");
    await screen.findByText("Shield description.");
    scrollTo(await spellPane(), LINE);
    await go(-1);
    expect(await screen.findByText("Magic Missile description.")).toBeVisible();
    await expectSettledAt(spellPane, 0);
  });

  test("a player's phone dialog keeps the open list and the line through the Compendium link, Back and Forward", async () => {
    installMatchMedia(390);
    const box = async () => {
      const dialog = await screen.findByRole("dialog", { name: "Option details" });
      return dialog.querySelector<HTMLElement>(".dialog-content")!;
    };
    const user = userEvent.setup();
    renderAs(false, "/compendium?option=1");
    await user.click(await listToggle());
    scrollTo(await box(), LINE);

    await go("/gallery");
    await go("/compendium");
    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(box, LINE);

    await go("/compendium?option=2");
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent("Bard"));
    await go(-1);
    expect(await listToggle()).toHaveAttribute("aria-expanded", "true");
    await expectSettledAt(box, LINE);
  });
});

describe("Compendium mode switch", () => {
  test("arrow keys move between modes, select them and keep one tab in the Tab order", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium?spell=7");
    await spellList();

    sectionTab("Spells").focus();
    await user.keyboard("{ArrowRight}");
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    expect(sectionTab("Entities")).toHaveFocus();
    expect(sectionTab("Spells")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel", { name: "Entities" })).toBeVisible();
    expect(currentUrl()).toBe("/compendium?section=entities");

    await user.keyboard("{ArrowRight}");
    expect(sectionTab("Items")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?section=items");

    await user.keyboard("{ArrowRight}");
    expect(sectionTab("Options")).toHaveAttribute("aria-selected", "true");
    expect(currentUrl()).toBe("/compendium?section=options");

    await user.keyboard("{ArrowRight}");
    expect(sectionTab("Effects")).toHaveFocus();
    expect(currentUrl()).toBe("/compendium?section=effects");

    // Wraps around, and Home/End jump to the ends.
    await user.keyboard("{ArrowRight}");
    expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}");
    expect(sectionTab("Effects")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(sectionTab("Effects")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(sectionTab("Spells")).toHaveFocus();
    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=7"));
  });
});

describe("spell list keyboard and pointer selection", () => {
  test("arrow, Home and End keys select spells, and Enter moves focus to the details", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium");
    const list = await spellList();

    list.focus();
    await user.keyboard("{ArrowDown}");
    expect(spellOption("Fire Bolt")).toHaveAttribute("aria-selected", "true");
    expect(list).toHaveAttribute("aria-activedescendant", spellOption("Fire Bolt").id);
    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=1"));

    await user.keyboard("{End}");
    expect(spellOption("Shield")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowUp}");
    expect(spellOption("Magic Missile")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(spellOption("Fire Bolt")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Enter}");
    const details = screen.getByLabelText("Spell details");
    expect(details).toHaveFocus();
    expect(await within(details).findByText("Fire Bolt description.")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("Back returns to the spell that was read before, passing over those the arrow keys went by", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium?section=effects");
    await go("/compendium?section=spells");
    const list = await spellList();

    // The first row chosen takes the place of the empty reader.
    pressRowInSplitPane(spellOption("Fire Bolt"));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=1"));
    pressRowInSplitPane(spellOption("Magic Missile"));
    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=7"));
    list.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=9"));

    await go(-1);
    expect(currentUrl()).toBe("/compendium?spell=1");
    expect(spellOption("Fire Bolt")).toHaveAttribute("aria-selected", "true");
    await go(1);
    expect(spellOption("Shield")).toHaveAttribute("aria-selected", "true");
    await go(-2);
    expect(currentUrl()).toBe("/compendium?section=effects");
  });

  test("on a narrow screen a tap opens the details dialog, and closing it returns to the filtered list", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    renderCompendium("/compendium");
    const list = await spellList();

    await user.type(screen.getByRole("searchbox", { name: "Search spells by name" }), "s");
    await waitFor(() => expect(screen.queryByRole("option", { name: /^Fire Bolt/ })).not.toBeInTheDocument());

    // Arrow keys only move the selection; a tap opens the dialog.
    list.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(spellOption("Shield"));
    const dialog = await screen.findByRole("dialog", { name: "Shield" });
    expect(await within(dialog).findByText("Shield description.")).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("listbox", { name: "Spells" })).toHaveFocus());
    expect(screen.getByRole("searchbox", { name: "Search spells by name" })).toHaveValue("s");
    expect(spellOption("Shield")).toHaveAttribute("aria-selected", "true");
  });

  test("widening past 800 px replaces the dialog with the reader pane and keeps the filters", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    renderCompendium("/compendium");
    await spellList();
    expect(screen.queryByLabelText("Spell details")).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search spells by name" }), "s");

    setViewportWidth(801);
    await pressRowInSplitPane(spellOption("Shield"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await within(screen.getByLabelText("Spell details")).findByText("Shield description.")).toBeVisible();
    // The column did not remount: the search survives the layout change.
    expect(screen.getByRole("searchbox", { name: "Search spells by name" })).toHaveValue("s");
  });

  test("details read in their own pane beside the finder column, not inside it", async () => {
    renderCompendium("/compendium?spell=7");
    await spellList();

    const details = screen.getByLabelText("Spell details");
    expect(await within(details).findByText("Magic Missile description.")).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "Spells" })).not.toContainElement(details);
    expect(screen.getByRole("tablist", { name: "Compendium sections" }).parentElement).not.toContainElement(details);
  });
});

// jsdom does no layout: give a scroller its sizes and position, then fire its scroll event. By
// default the reader scrolls with the wheel; byReader: false is a scroll nobody asked for.
const scrollPane = (
  element: HTMLElement,
  top: number,
  { scrollHeight = 2000, clientHeight = 400, byReader = true } = {}
) => {
  if (byReader) fireEvent.wheel(element);
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(element, "scrollTop", { configurable: true, value: top });
  fireEvent.scroll(element);
};

const filtersToggle = () => screen.getByRole("button", { name: "Filters" });
const filterTray = () => {
  const id = filtersToggle().getAttribute("aria-controls");
  const tray = id === null ? null : document.getElementById(id);
  if (!tray) throw new Error("The Filters toggle controls no tray");
  return tray;
};

describe("Compendium focus mode", () => {
  test("scrolling the list down folds the filters away; scrolling back to the top brings them back", async () => {
    renderCompendium("/compendium?spell=7");
    const list = await spellList();
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");

    scrollPane(list, 300);
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "false");
    // Folded filters leave the Tab order; the search box stays.
    expect(filterTray()).toHaveAttribute("inert");
    expect(screen.getByRole("searchbox", { name: "Search spells by name" })).toBeVisible();

    scrollPane(list, 0);
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");
    expect(filterTray()).not.toHaveAttribute("inert");
  });

  test("reading a long sheet in the reader pane leaves the filters alone", async () => {
    renderCompendium("/compendium?spell=7");
    await spellList();

    scrollPane(screen.getByLabelText("Spell details"), 300);
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");
  });

  test("a list that barely overflows keeps the filters, so folding cannot leave nothing to scroll", async () => {
    renderCompendium("/compendium?spell=7");

    scrollPane(await spellList(), 150, { scrollHeight: 600, clientHeight: 400 });
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");
  });

  test("a scroll the reader did not make, such as a row brought into view, keeps the filters", async () => {
    renderCompendium("/compendium?spell=7");

    scrollPane(await spellList(), 300, { byReader: false });
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");
  });

  test("filters folded with the toggle stay folded at the top of the list until the toggle reopens them", async () => {
    const user = userEvent.setup();
    renderCompendium("/compendium?spell=7");
    const list = await spellList();

    await user.click(filtersToggle());
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "false");
    scrollPane(list, 300);
    scrollPane(list, 0);
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "false");

    await user.click(filtersToggle());
    expect(filtersToggle()).toHaveAttribute("aria-expanded", "true");
  });
});

describe("the Library", () => {
  test("is a GM's dialog: a player has no Library button, and an old Library link shows Spells", async () => {
    renderCompendium("/compendium?section=library");
    expect(await spellList()).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Library/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^Library/ })).not.toBeInTheDocument();
    expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
  });

  test("a GM opens Sources and Custom lists from the button beside the tabs, without leaving the section", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/dnd5e/entities/summary", () => json({ entities: [] })),
      http.get("/api/dnd5e/sources", () => json({ sources: [] })),
    );
    localStorage.setItem("test-user-gm", "true");
    renderWithProviders(
      <>
        <Compendium />
        <RouterProbe />
      </>,
      { route: "/compendium", user: testUser({ isGm: true }), campaigns: [testCampaign()] },
    );
    const libraryButton = await screen.findByRole("button", { name: /^Library/ });
    const before = currentUrl();
    await user.click(libraryButton);
    const dialog = await screen.findByRole("dialog", { name: "Library" });
    expect(await within(dialog).findByText("No sources match.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Custom lists" }));
    expect(await within(dialog).findByRole("list", { name: "Damage types" })).toBeVisible();
    expect(currentUrl()).toBe(before);
  });
});
