import { useState } from "react";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { reprojectSheet } from "../testSupport/fixtures.js";
import { realCatalog, realOption, realSheet } from "../testSupport/realShapes.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// F2-R4: a background's stored custom feat, replaced at Origin, leaves with the answers it holds: its answered rows are
// not shown while the replacement stands, and they come back once the stop's answers are cleared.

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

/** The real Human Entertainer Bard whose background feat is a custom one: Musician, its instrument answered "Lute". */
function customMusician(): PcSheet {
  const sheet = realSheet("humanBard");
  const musician = realOption("feat", "Musician");
  const feat: PcFeature = {
    id: "feature-custom-feat" as PcFeatureId, name: musician.name, source: { name: musician.name, book: "XPHB", catalogId: musician.id, catalogRevision: 1 },
    category: "feat", paragraphs: [], // Musician asks three instruments: an answer with fewer reopens the question (09-R6), so the stored one is whole.
    choices: [{ key: "tool-1-anyMusicalInstrument", selections: [{ key: "lute", label: "Lute" }, { key: "drum", label: "Drum" }, { key: "horn", label: "Horn" }] }],
  };
  // Acquiring it gave the typed instrument (a typed fallback is training in its destination, 02).
  return reprojectSheet(sheet, { build: {
    ...sheet.build, background: { ...sheet.build.background!, custom: { feat: feat.id } },
    training: { ...sheet.build.training, tools: [...sheet.build.training.tools, "Lute", "Drum", "Horn"] },
    features: [...sheet.build.features.filter(feature => feature.source.catalogId !== musician.id), feat],
  } });
}

type User = ReturnType<typeof userEvent.setup>;
async function openOrigin(user: User) {
  await user.click(screen.getByRole("button", { name: "Build" }));
  const track = within(await screen.findByRole("navigation", { name: "Build track" }));
  await user.click(track.getByRole("button", { name: /^Origin/ }));
  return within(await screen.findByRole("form", { name: "Origin" }));
}

describe("F2-R4: a stored custom feat being replaced", () => {
  test("its answered rows are hidden while another feat stands in its place, and back once its answers are cleared", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: realCatalog() });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet: customMusician() });
    const stop = await openOrigin(user);
    expect(stop.getByText(/Lute/)).toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Feat" }));
    const chooser = within(stop.getByRole("region", { name: "Feat" }));
    await user.click(await chooser.findByRole("checkbox", { name: /^Skilled\b/ }));
    expect(stop.queryByText(/Lute/)).not.toBeInTheDocument();

    // Clear answers drops the stop's draft: the stored feat is the background's again, with its answers.
    await user.click(stop.getByRole("button", { name: "Clear answers" }));
    expect(stop.getByRole("button", { name: "Feat" })).toHaveAccessibleDescription(/Musician/);
    expect(stop.getByText(/Lute/)).toBeInTheDocument();
  });
});
