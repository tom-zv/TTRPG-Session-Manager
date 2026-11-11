import { screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { LooseEnds } from "./LooseEnds.js";

const ENTERTAINER = 741;
/** The 2024 Entertainer's packages as the importer writes them: items, and text for what names no item. */
const entertainer: PcCatalogOptionDetail = {
  id: ENTERTAINER, kind: "background", name: "Entertainer", source: "XPHB", origin: "imported", revision: 1, sections: [], choices: [], references: [],
  metadata: { equipmentSuggestions: [
    { kind: "text", label: "Musical instrument", group: "A" }, { name: "costume", source: "xphb", quantity: 2, group: "A" },
    { name: "mirror", source: "xphb", group: "A" }, { name: "traveler's clothes", source: "xphb", label: "Traveler's Clothes", group: "A" },
    { kind: "text", label: "11 GP", group: "A" }, { kind: "text", label: "50 GP", group: "B" },
  ] },
};

describe("loose ends: starting gear", () => {
  test("a background's packages list its items and the gear that names no item, one line per package", async () => {
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [], build: { ...emptyCaster.build, background: { name: "Entertainer", catalogId: ENTERTAINER, catalogRevision: 1 } },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [entertainer] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("A: Musical instrument, 2 costume, mirror, Traveler's Clothes, 11 GP")).toBeInTheDocument();
    expect(looseEnds.getByText("B: 50 GP")).toBeInTheDocument();
  });
});
