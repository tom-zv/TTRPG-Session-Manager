import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import type { PcOptionFilter } from "./OptionLibrary.js";
import { PcOptionPicker } from "./PcOptionPicker.js";

beforeEach(installLayoutApis);

function createDeferredDetailCatalog() {
  const base = createFakeCatalog({ gm: true });
  const pendingIds = new Set<number>();
  const listeners = new Set<() => void>();
  let version = 0;
  const notify = () => {
    version += 1;
    listeners.forEach(listener => listener());
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const adapter: PcCatalogAdapter = {
    ...base.adapter,
    useDetail(id) {
      useSyncExternalStore(subscribe, () => version);
      const result = base.adapter.useDetail(id);
      if (id !== null && pendingIds.has(id)) {
        return { data: undefined, status: "loading", retry: () => {} };
      }
      return result;
    },
  };
  return {
    adapter,
    holdDetail(id: number) {
      pendingIds.add(id);
      notify();
    },
    releaseDetail(id: number) {
      pendingIds.delete(id);
      notify();
    },
  };
}

function renderPicker(filter: PcOptionFilter, { nested = false, modal = false, assign, adapter, onCustom, footer }: {
  nested?: boolean;
  assign?: boolean;
  modal?: boolean;
  adapter?: PcCatalogAdapter;
  onCustom?: (name: string) => void;
  footer?: ReactNode;
} = {}) {
  const catalog = createFakeCatalog({ gm: true });
  const activeAdapter = adapter ?? catalog.adapter;
  const onPick = vi.fn();
  function Harness() {
    const [isOpen, setOpen] = useState(false);
    const anchor = useRef<HTMLButtonElement>(null);
    const trigger = (
      <>
        <button type="button" ref={anchor} onClick={() => setOpen(true)}>Open picker</button>
        <PcOptionPicker
          isOpen={isOpen}
          title="Pick an option"
          filter={filter}
          assignment={assign ? { classes: [] } : undefined}
          anchorRef={modal ? undefined : anchor}
          onClose={() => setOpen(false)}
          onPick={option => { onPick(option); setOpen(false); }}
          onCustom={onCustom && (name => { onCustom(name); setOpen(false); })}
          footer={footer}
        />
      </>
    );
    return nested ? <Dialog isOpen title="Edit build" onClose={() => {}}>{trigger}</Dialog> : trigger;
  }

  renderWithProviders(<PcCatalogAdapterContext.Provider value={activeAdapter}><Harness /></PcCatalogAdapterContext.Provider>);
  return { catalog, onPick };
}

const palette = () => within(screen.getByRole("dialog", { name: "Pick an option" }));
const search = () => palette().getByRole("combobox", { name: "Search options" });

describe("Choosing a PC catalog option", () => {
  test("assignment checks a linked detail by ID and allows a searched unmet option by keyboard", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ gm: true });
    const options = catalogOptions();
    const source = options.find(row => row.id === CATALOG_IDS.acolyte)!;
    const target = options.find(row => row.id === CATALOG_IDS.initiateCleric)!;
    adapter.useEligible = ({ ids, includeUnmet, q }) => {
      const [failed, setFailed] = useState(true);
      const linked = ids?.includes(target.id);
      if (linked && failed) return { data: undefined, status: "error", retry: () => setFailed(false) };
      const rows = includeUnmet && (linked || q) ? [target] : [source];
      return { status: "ready", retry: () => {}, data: {
        rows, offset: 0, limit: 25, total: 1, unmetHidden: !includeUnmet, unmetIds: rows.includes(target) ? [target.id] : [],
      } };
    };
    const { onPick } = renderPicker({}, { adapter, assign: true });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(palette().getByText(/Some options need prerequisites/)).toBeVisible();
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(palette().getByRole("button", { name: target.name }));
    expect(palette().queryByRole("button", { name: /^Select/ })).not.toBeInTheDocument();
    await user.click(palette().getByRole("button", { name: "Retry" }));
    expect(palette().getByText("Prerequisite not met")).toBeVisible();
    expect(palette().getByRole("button", { name: `Select ${target.name}` })).toBeEnabled();
    await user.click(palette().getByRole("button", { name: "Back to Acolyte" }));
    await user.type(search(), "cleric");
    expect(await palette().findByRole("option", { name: /Cleric.*Prerequisite not met/ })).toBeVisible();
    await user.keyboard("{ArrowDown}{Enter}{Enter}");
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: target.id }));
  });

  test("Enter cannot confirm an option no longer returned by the assignment detail check", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog();
    const row = catalogOptions()[0];
    adapter.useEligible = ({ ids }) => ({
      status: "ready", retry: () => {},
      data: { rows: ids ? [] : [row], limit: 25, offset: 0, total: ids ? 0 : 1, unmetIds: [], unmetHidden: false },
    });
    const { onPick } = renderPicker({}, { adapter, assign: true });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    await user.keyboard("{ArrowDown}{Enter}{Enter}");
    expect(palette().getByRole("alert")).toHaveTextContent(/not available/);
    expect(onPick).not.toHaveBeenCalled();
  });

  test.each(["background", "species", "class", "subclass", "lineage"] as const)(
    "%s shows only search, edition, and source",
    async kind => {
      const user = userEvent.setup();
      renderPicker({ kind });
      await user.click(screen.getByRole("button", { name: "Open picker" }));
      expect(search()).toBeInTheDocument();
      expect(palette().getByRole("group", { name: "Edition" })).toBeInTheDocument();
      expect(palette().getByRole("textbox", { name: "Source" })).toBeInTheDocument();
      expect(palette().queryByRole("combobox", { name: /^(Level|Kind|Find parent)$/ })).not.toBeInTheDocument();
      expect(palette().queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
    },
  );

  test("the anchored picker focuses search, previews a highlighted background, opens it with Enter and selects with Enter again", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker({ kind: "background" });
    const trigger = screen.getByRole("button", { name: "Open picker" });
    await user.click(trigger);
    await waitFor(() => expect(search()).toHaveFocus());
    await user.type(search(), "aco");
    await user.keyboard("{ArrowDown}");

    const active = palette().getByRole("option", { name: /^Acolyte XPHB/ });
    expect(active).toHaveAttribute("aria-selected", "true");
    expect(palette().getByRole("article", { name: "Acolyte" })).toHaveTextContent("service in a temple");
    expect(palette().getByRole("region", { name: "Choices" })).toHaveTextContent("Ability Scores");
    expect(palette().getByRole("button", { name: "Select Acolyte" })).toBeEnabled();
    expect(palette().queryByRole("button", { name: /^(Copy|Edit|Hide)/ })).not.toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();

    // Enter on the row opens its detail (in place of the list when the picker is narrow); Enter again picks.
    await user.keyboard("{Enter}");
    expect(palette().getByRole("button", { name: "Back to results" })).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: CATALOG_IDS.acolyte, choices: expect.any(Array) }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  test("a failed parent read offers Retry and keeps the option unavailable until it succeeds", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ gm: true, options: catalogOptions().filter(row => [Number(CATALOG_IDS.fighter), CATALOG_IDS.champion].includes(row.id)) });
    const useDetails = adapter.useDetails;
    renderPicker({ kind: "subclass" }, { adapter: { ...adapter, useDetails(ids) {
      const [failed, setFailed] = useState(true);
      const details = useDetails(ids);
      return failed && ids.length ? { ...details, failed: new Set(ids), options: new Map(), refresh: () => setFailed(false) } : details;
    } } });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(await palette().findByRole("alert")).toHaveTextContent(/could not load/i);
    expect(palette().queryByText("No options match.")).toBeNull();
    expect(palette().queryByRole("option", { name: /^Champion/ })).toBeNull();
    await user.click(palette().getByRole("button", { name: "Retry" }));
    expect(await palette().findByRole("option", { name: /^Champion/ })).toBeVisible();
  });

  test("a GM cannot choose Silent Path under hidden Cloud Sage, but can choose a visible class's subclass", async () => {
    const user = userEvent.setup();
    const options = catalogOptions().map(row => row.id === CATALOG_IDS.fighter
      ? { ...row, name: "Cloud Sage", placement: { campaignId: 1, hidden: true } }
      : row.id === CATALOG_IDS.champion ? { ...row, name: "Silent Path", placement: { campaignId: 1, hidden: false } } : row);
    const { adapter } = createFakeCatalog({ gm: true, options });
    const { onPick } = renderPicker({ kind: "subclass" }, { adapter });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(palette().queryByRole("option", { name: /^Silent Path/ })).not.toBeInTheDocument();
    await user.click(await palette().findByRole("option", { name: /^Evoker/ }));
    await user.click(palette().getByRole("button", { name: "Select Evoker" }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: CATALOG_IDS.evoker }));
  });

  test("a GM's catalog picker follows hidden ancestors through a subclass feature's parent", async () => {
    const user = userEvent.setup();
    const options = catalogOptions();
    const fighter = options.find(row => row.id === CATALOG_IDS.fighter)!;
    const champion = options.find(row => row.id === CATALOG_IDS.champion)!;
    const critical = { ...champion, id: 101, name: "Improved Critical", kind: "subclassFeature" as const, parent: champion };
    const { adapter } = createFakeCatalog({ gm: true, options: [
      { ...fighter, placement: { campaignId: 1, hidden: true } }, champion, critical,
    ] });
    renderPicker({ kind: "subclassFeature" }, { adapter });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(await palette().findByText("No options match.")).toBeVisible();
    expect(palette().queryByRole("option", { name: /^Improved Critical/ })).not.toBeInTheDocument();
  });

  test("a GM sees an option hidden from players marked and read, but cannot pick it for a character (P5-U6)", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker({ kind: "feat" });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    // Homebrew without an edition is under All.
    await user.click(palette().getByRole("button", { name: "All" }));
    await user.type(search(), "Sealed");
    const row = await palette().findByRole("option", { name: /^Sealed Rite/ });
    expect(row).toHaveTextContent("Hidden from players");
    await user.click(row);
    expect(await palette().findByRole("note")).toHaveTextContent(/Hidden from players, so a character cannot take it/);
    expect(palette().queryByRole("button", { name: "Select Sealed Rite" })).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(onPick).not.toHaveBeenCalled();

    await user.clear(search());
    await user.type(search(), "Cinder");
    await user.click(await palette().findByRole("option", { name: /^Cinder Ward/ }));
    expect(await palette().findByRole("button", { name: "Select Cinder Ward" })).toBeEnabled();
    expect(palette().queryByRole("note")).not.toBeInTheDocument();
  });

  test("See also opens a linked option in the same detail; Escape goes back to it, then to the list, then closes", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker({ kind: "background" });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    await waitFor(() => expect(search()).toHaveFocus());
    await user.keyboard("{ArrowDown}{Enter}");
    const references = within(palette().getByRole("region", { name: "References" }));
    await user.click(references.getByRole("button", { name: "Magic Initiate (Cleric)" }));

    expect(await palette().findByRole("article", { name: "Magic Initiate (Cleric)" })).toHaveTextContent("two cantrips");
    // A linked option is read, not picked: the way back has focus.
    expect(palette().queryByRole("button", { name: /^Select/ })).not.toBeInTheDocument();
    expect(palette().getByRole("button", { name: "Back to Acolyte" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(await palette().findByRole("article", { name: "Acolyte" })).toBeVisible();
    expect(palette().getByRole("button", { name: "Select Acolyte" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(palette().queryByRole("button", { name: "Back to results" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Pick an option" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pick an option" })).not.toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  test("Escape closes the nested picker without choosing or dismissing the build dialog", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker({ kind: "background" }, { nested: true });
    const trigger = screen.getByRole("button", { name: "Open picker" });
    await user.click(trigger);
    await waitFor(() => expect(search()).toHaveFocus());
    await user.keyboard("{ArrowUp}{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pick an option" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit build" })).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(onPick).not.toHaveBeenCalled();
  });

  test("N16: a chooser starts on the 2024 edition with All one press away; a list under one parent starts on All", async () => {
    const user = userEvent.setup();
    const { catalog } = renderPicker({ kind: "background" }, { modal: true });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(palette().getByRole("button", { name: "2024" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(catalog.calls.searches.filter(query => query.kind === "background").at(-1)).toMatchObject({ edition: "2024" }));
    await user.click(palette().getByRole("button", { name: "All" }));
    expect(catalog.calls.searches.filter(query => query.kind === "background").at(-1)?.edition).toBeUndefined();
  });

  test("N16: the subclasses of one class start on All", async () => {
    const user = userEvent.setup();
    renderPicker({ kind: "subclass", parentId: CATALOG_IDS.wizard }, { modal: true });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(palette().getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  });

  test("the modal class feature picker offers Level and Parent and applies the selected edition", async () => {
    const user = userEvent.setup();
    const { catalog } = renderPicker({ kind: "classFeature" }, { modal: true });
    await user.click(screen.getByRole("button", { name: "Open picker" }));

    expect(palette().getByRole("combobox", { name: "Level" })).toBeInTheDocument();
    expect(palette().getByRole("combobox", { name: "Find parent" })).toBeInTheDocument();
    expect(palette().queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
    await user.click(palette().getByRole("button", { name: "2014" }));
    expect(palette().getByRole("button", { name: "2014" })).toHaveAttribute("aria-pressed", "true");
    expect(catalog.calls.searches.filter(query => query.kind === "classFeature").at(-1)).toMatchObject({ edition: "2014" });
  });

  test("a pinned subclass parent stays in scope and a click previews before choosing", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker({ kind: "subclass", parentId: CATALOG_IDS.wizard });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(palette().queryByRole("option", { name: /^Champion/ })).not.toBeInTheDocument();
    await user.click(palette().getByRole("option", { name: /^Evoker/ }));
    expect(palette().getByRole("listbox", { name: "Options" })).toBeInTheDocument();
    expect(palette().getByRole("region", { name: "Option preview" })).toHaveTextContent("Sculpt evocation spells.");
    expect(onPick).not.toHaveBeenCalled();
    await user.click(palette().getByRole("button", { name: "Select Evoker" }));
    expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: CATALOG_IDS.evoker }));
  });

  test("02-R1: pressing Enter while a highlighted option detail is loading picks it once when details arrive", async () => {
    const user = userEvent.setup();
    const deferredCatalog = createDeferredDetailCatalog();
    deferredCatalog.holdDetail(CATALOG_IDS.acolyte);
    const { onPick } = renderPicker({ kind: "background" }, { adapter: deferredCatalog.adapter });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    await waitFor(() => expect(search()).toHaveFocus());

    await user.keyboard("{ArrowDown}");
    expect(palette().getByRole("option", { name: /^Acolyte\b/ })).toHaveAttribute("aria-selected", "true");
    expect(palette().getByRole("region", { name: "Option preview" })).toHaveTextContent("Loading option…");

    // The first Enter opens the detail, the second asks to pick it.
    await user.keyboard("{Enter}{Enter}");
    expect(onPick).not.toHaveBeenCalled();

    act(() => deferredCatalog.releaseDetail(CATALOG_IDS.acolyte));
    await waitFor(() => {
      expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: CATALOG_IDS.acolyte }));
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("02-R1: changing highlight before a deferred option detail resolves cancels the pending Enter pick", async () => {
    const user = userEvent.setup();
    const deferredCatalog = createDeferredDetailCatalog();
    deferredCatalog.holdDetail(CATALOG_IDS.fighter);
    deferredCatalog.holdDetail(CATALOG_IDS.wizard);
    const { onPick } = renderPicker({ kind: "class" }, { adapter: deferredCatalog.adapter });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    await waitFor(() => expect(search()).toHaveFocus());

    await user.keyboard("{ArrowDown}");
    expect(palette().getByRole("option", { name: /^Fighter\b/ })).toHaveAttribute("aria-selected", "true");
    expect(palette().getByRole("region", { name: "Option preview" })).toHaveTextContent("Loading option…");

    await user.keyboard("{Enter}{Enter}");
    expect(onPick).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}");
    expect(palette().getByRole("option", { name: /^Wizard\b/ })).toHaveAttribute("aria-selected", "true");
    expect(onPick).not.toHaveBeenCalled();

    act(() => deferredCatalog.releaseDetail(CATALOG_IDS.fighter));
    await user.keyboard("{ArrowUp}");
    expect(palette().getByRole("article", { name: "Fighter" })).toBeVisible();
    expect(onPick).not.toHaveBeenCalled();
  });

  test("a caller that passes only onCustom gets Custom: \"name\" in the Custom foot, as before", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    renderPicker({ kind: "class" }, { onCustom });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    const foot = palette().getByRole("region", { name: "Custom" });
    expect(within(foot).getByRole("button", { name: "Custom…" })).toBeInTheDocument();
    await user.type(search(), "Homebrew Knight");
    await user.click(within(foot).getByRole("button", { name: "Custom: “Homebrew Knight”" }));
    expect(onCustom).toHaveBeenCalledWith("Homebrew Knight");
  });

  test("Custom… opens a name field in place, and Enter or the button uses the name", async () => {
    const user = userEvent.setup();
    const onCustom = vi.fn();
    renderPicker({ kind: "class" }, { onCustom });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    const foot = palette().getByRole("region", { name: "Custom" });
    await user.click(within(foot).getByRole("button", { name: "Custom…" }));
    const name = within(foot).getByRole("textbox", { name: "Custom name" });
    expect(name).toHaveFocus();
    expect(within(foot).getByRole("button", { name: "Use this name" })).toBeDisabled();
    await user.type(name, "Homebrew Knight{Enter}");
    expect(onCustom).toHaveBeenCalledWith("Homebrew Knight");
  });

  test("the search runs once typing pauses, not on each key", async () => {
    const user = userEvent.setup();
    const { catalog } = renderPicker({ kind: "class" });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    await user.type(search(), "wizard");
    await waitFor(() => expect(catalog.calls.searches.at(-1)).toMatchObject({ q: "wizard" }));
    expect(catalog.calls.searches.filter(query => query.q !== undefined)).toHaveLength(1);
  });

  test("the footer slot sits in the Custom foot of the list", async () => {
    const user = userEvent.setup();
    renderPicker({ kind: "class" }, { footer: <button type="button">Show all</button> });
    await user.click(screen.getByRole("button", { name: "Open picker" }));
    expect(within(palette().getByRole("region", { name: "Custom" })).getByRole("button", { name: "Show all" })).toBeInTheDocument();
  });
});
