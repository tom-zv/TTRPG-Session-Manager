import { useState } from "react";
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import type { PcBuild, PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { PcSheetStatusContext } from "../useCommand.js";
import { OriginTextOffer } from "./OriginTextOffer.js";

// The server can add less than the client offered: it judges hidden lineages that the player's client never reads.

const options = [
  catalogOption({ id: 901, kind: "species", name: "Elf", source: "XPHB", origin: "imported", sections: [{ text: "Elves." }] }),
  catalogOption({ id: 902, kind: "background", name: "Sage", source: "XPHB", origin: "imported", sections: [{ text: "Sages." }] }),
];
const linked: PcSheet = reprojectSheet(nerisVoss, { build: {
  ...nerisVoss.build, species: { name: "Elf", catalogId: 901, choices: [] }, background: { name: "Sage", catalogId: 902, choices: [] },
} });
const added = (catalogId: number): PcFeature => ({ id: `text-${catalogId}` as PcFeatureId, name: "Text", source: { name: "Text", catalogId }, category: "species", choices: [], paragraphs: [] });

/** The offer on a sheet whose save adds the text of `gains` alone. `Toggle` closes and reopens its tab. */
function renderOffer(gains: number[]) {
  const announce = vi.fn();
  const catalog = createFakeCatalog({ options });
  function Tab() {
    const [open, setOpen] = useState(true);
    return <><button type="button" onClick={() => setOpen(value => !value)}>Switch tab</button>{open && <OriginTextOffer />}</>;
  }
  renderSheet(
    <PcSheetStatusContext.Provider value={{ announce, unavailable: () => {} }}>
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><Tab /></PcCatalogAdapterContext.Provider>
    </PcSheetStatusContext.Provider>,
    { sheet: linked, saveBuild: (_change, current): PcCommandOutcome => {
      const build: PcBuild = { ...current.build, features: [...current.build.features, ...gains.map(added)] };
      return { kind: "ok", sheet: reprojectSheet(current, { build, revisions: { ...current.revisions, build: current.revisions.build + 1 } }) };
    } },
  );
  return { announce };
}

const offer = () => screen.queryByRole("button", { name: /^Add the text/ });

describe("the offer of missing species and background text", () => {
  test("after a press that added nothing it says nothing and stays away while the sheet is open", async () => {
    const user = userEvent.setup();
    const { announce } = renderOffer([]);
    await user.click(await screen.findByRole("button", { name: "Add the text of your species and background" }));
    await waitFor(() => expect(offer()).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Switch tab" }));
    await user.click(screen.getByRole("button", { name: "Switch tab" }));
    expect(offer()).not.toBeInTheDocument();
    expect(announce).not.toHaveBeenCalled();
  });

  test("it names what the saved sheet gained", async () => {
    const user = userEvent.setup();
    const { announce } = renderOffer([902]);
    await user.click(await screen.findByRole("button", { name: "Add the text of your species and background" }));
    expect(await screen.findByRole("button", { name: "Add the text of your species" })).toBeInTheDocument();
    expect(announce).toHaveBeenCalledExactlyOnceWith("Added the text of your background.");
  });
});
