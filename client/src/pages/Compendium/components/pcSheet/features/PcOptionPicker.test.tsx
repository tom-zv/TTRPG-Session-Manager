import { useRef, useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_IDS, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import type { PcOptionFilter } from "./OptionLibrary.js";
import { PcOptionPicker } from "./PcOptionPicker.js";

beforeEach(installLayoutApis);

function renderPicker(filter: PcOptionFilter, { nested = false, modal = false } = {}) {
  const catalog = createFakeCatalog({ gm: true });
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
          anchorRef={modal ? undefined : anchor}
          onClose={() => setOpen(false)}
          onPick={option => { onPick(option); setOpen(false); }}
        />
      </>
    );
    return nested ? <Dialog isOpen title="Edit build" onClose={() => {}}>{trigger}</Dialog> : trigger;
  }

  renderWithProviders(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Harness /></PcCatalogAdapterContext.Provider>);
  return { catalog, onPick };
}

const palette = () => within(screen.getByRole("dialog", { name: "Pick an option" }));
const search = () => palette().getByRole("combobox", { name: "Search options" });

describe("Choosing a PC catalog option", () => {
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

  test("the anchored picker focuses search, previews a highlighted background, and selects with Enter", async () => {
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

    await user.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: CATALOG_IDS.acolyte, choices: expect.any(Array) }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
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
});
