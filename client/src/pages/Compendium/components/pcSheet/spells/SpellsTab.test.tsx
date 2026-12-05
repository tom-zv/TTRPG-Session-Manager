import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { testCampaign, testUser } from "src/test/render.js";
import type { PcCommandOutcome } from "../adapter.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { NERIS_IDS, nerisVoss, reprojectSheet, SPELL_HEAVY_IDS, spellHeavyNeris } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { SpellsTab } from "./SpellsTab.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

function renderSpells(sheet: PcSheet = nerisVoss, options: Omit<RenderSheetOptions, "sheet"> = {}) {
  const catalog = createFakeCatalog();
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <SpellsTab layout="wide" />
    </PcCatalogAdapterContext.Provider>,
    { sheet, ...options },
  );
  return { ...result, catalog };
}

const block = (name: string) => screen.getByRole("region", { name });
const casting = (name: string) => within(block(name)).getAllByRole("definition").map(entry => entry.textContent);

describe("Spellcasting sources", () => {
  test("each source shows its own ability, save DC and spell attack", () => {
    renderSpells();
    expect(casting("Wizard")).toEqual(["INT", "15", "+7"]);
    expect(casting("Warlock")).toEqual(["CHA", "13", "+5"]);
  });

  test("slots and the Pact pool are counters with their current values", () => {
    renderSpells();
    const slots = screen.getByRole("region", { name: "Spell slots" });
    expect(within(slots).getByRole("status", { name: "Level 1 spell slots remaining" })).toHaveTextContent("3 / 4");
    expect(within(slots).getByRole("status", { name: "Level 2 spell slots remaining" })).toHaveTextContent("1 / 3");
    expect(within(slots).getByRole("status", { name: "Pact Magic (level 1) remaining" })).toHaveTextContent("1 / 2");
  });

  test("the Rituals filter keeps ritual spells only", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "Rituals");
    expect(within(block("Wizard")).getByRole("button", { name: "Detect Magic" })).toBeInTheDocument();
    expect(within(block("Wizard")).queryByRole("button", { name: "Shield" })).not.toBeInTheDocument();
    expect(within(block("Magic Initiate (Wizard)")).getByRole("button", { name: "Find Familiar" })).toBeInTheDocument();
  });

  test("a spell's name opens the catalog card when the index has it, else the sheet's text", async () => {
    const user = userEvent.setup();
    // The catalog card is the app's SpellCard, which reads the signed-in viewer.
    renderSpells(spellHeavyNeris, { providers: { user: testUser(), campaigns: [testCampaign()] } });
    await user.click(within(block("Wizard")).getByRole("button", { name: "Magic Missile" }));
    expect(await screen.findByText("Magic Missile: the catalog's rules text.")).toBeInTheDocument();
    await user.click(within(block("Wizard")).getByRole("button", { name: "Sleep" }));
    expect(screen.getByText("Creatures in a 5-foot sphere fall into a magical slumber.")).toBeInTheDocument();
  });
});

describe("Casting", () => {
  test("Misty Step offers only the level 2 slot with one left: no level 1, level 3 or Pact", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.click(screen.getByRole("button", { name: "Cast Misty Step" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Misty Step" });
    const choices = within(dialog).getAllByRole("radio").map(radio => radio.closest("label")?.textContent);
    expect(choices).toEqual(["Level 2 spell slots · 1 of 3 left"]);
  });

  test("paying with Pact Magic keeps the Pact level and the Wizard's DC, and sends one command", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    expect(dialog).toHaveTextContent("Save DC 15");
    const labels = within(dialog).getAllByRole("radio").map(radio => radio.closest("label")?.textContent);
    expect(labels).toEqual([
      "Level 1 spell slots · 3 of 4 left",
      "Level 2 spell slots · 1 of 3 left · cast at level 2",
      "Pact Magic (level 1) · 1 of 2 left",
    ]);
    await user.click(within(dialog).getByRole("radio", { name: /Pact Magic \(level 1\)/ }));
    await user.click(within(dialog).getByRole("button", { name: "Cast" }));
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.burningHands,
      payment: { kind: "slot", poolId: `pact:${NERIS_IDS.warlock}` },
      expected: { build: nerisVoss.revisions.build, play: nerisVoss.revisions.play },
    }]);
    expect(await screen.findByRole("status", { name: "Pact Magic (level 1) remaining" })).toHaveTextContent("0 / 2");
  });

  test("concentration and material cost show before confirming", async () => {
    const user = userEvent.setup();
    renderSpells(reprojectSheet(spellHeavyNeris, {
      play: { ...spellHeavyNeris.play, preparedSpellIds: [NERIS_IDS.shield, NERIS_IDS.burningHands, NERIS_IDS.detectMagic, SPELL_HEAVY_IDS.sleep] },
    }));
    await user.click(screen.getByRole("button", { name: "Cast Sleep" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Sleep" });
    expect(dialog).toHaveTextContent("Requires Concentration.");
    expect(dialog).toHaveTextContent("Material cost: a pinch of sand");
  });
});

describe("Preparation", () => {
  test("preparing past the source's limit is disabled with the limit text", () => {
    renderSpells(spellHeavyNeris);
    const toggle = screen.getByRole("checkbox", { name: "Prepare Magic Missile" });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription("Limit reached (4 / 4 prepared)");
    expect(within(block("Wizard")).getByText("4 / 4 prepared")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Prepare Shield" })).toBeEnabled();
  });

  test("unpreparing sends one setPrepared command with the build and play revisions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(spellHeavyNeris);
    await user.click(screen.getByRole("checkbox", { name: "Prepare Shield" }));
    expect(recorder.runs).toEqual([{
      kind: "setPrepared", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.shield, prepared: false,
      expected: { build: spellHeavyNeris.revisions.build, play: spellHeavyNeris.revisions.play },
    }]);
    expect(await screen.findByRole("checkbox", { name: "Prepare Magic Missile" })).toBeEnabled();
  });
});

describe("Editing the spell list", () => {
  async function addSpells(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Edit spell list" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    // A catalog spell under the Wizard source.
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Granted by" }), "Wizard");
    await user.type(within(editor).getByRole("searchbox", { name: "Find a catalog spell" }), "chromatic");
    await user.click(within(editor).getByRole("button", { name: /Use Chromatic Orb/ }));
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Availability" }), "Can be prepared");
    await user.click(within(editor).getByRole("checkbox", { name: "In spellbook" }));
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    // A manual spell under the Warlock source.
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Granted by" }), "Warlock");
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Ink Lash");
    await user.type(within(editor).getByRole("textbox", { name: /Rules text/ }), "A whip of ink strikes one creature.");
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    return editor;
  }

  test("adds a catalog spell and a manual spell under their sources in one build save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    const editor = await addSpells(user);
    expect(recorder.saves).toHaveLength(0);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(1);
    const { build, expectedRevision } = recorder.saves[0];
    expect(expectedRevision).toBe(nerisVoss.revisions.build);
    const source = (id: string) => build.spellSources.find(entry => entry.id === id);
    expect(source(NERIS_IDS.wizardSource)?.spells.at(-1)).toMatchObject({
      name: "Chromatic Orb", source: "XPHB", level: 1, availability: "preparable", inSpellbook: true,
    });
    expect(source(NERIS_IDS.warlockSource)?.spells.at(-1)).toMatchObject({
      name: "Ink Lash", level: 1, availability: "learned", details: { paragraphs: ["A whip of ink strikes one creature."] },
    });
    // The ok sheet replaces the displayed list.
    expect(await within(block("Wizard")).findByRole("button", { name: "Chromatic Orb" })).toBeInTheDocument();
    expect(within(block("Warlock")).getByRole("button", { name: "Ink Lash" })).toBeInTheDocument();
  });

  test("a conflict shows the returned state and keeps the draft", async () => {
    const user = userEvent.setup();
    const elsewhere = reprojectSheet(nerisVoss, { revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + 1 } });
    const { recorder } = renderSpells(nerisVoss, {
      saveBuild: (): PcCommandOutcome => ({ kind: "conflict", sheet: elsewhere, reason: "The character has changed." }),
    });
    const editor = await addSpells(user);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(await within(editor).findByText(/Changed elsewhere, so this was not applied/)).toBeInTheDocument();
    expect(within(editor).getByText("Chromatic Orb")).toBeInTheDocument();
    expect(within(editor).getByText("Ink Lash")).toBeInTheDocument();
    expect(within(block("Wizard")).queryByRole("button", { name: "Chromatic Orb" })).not.toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);

    // Saving again sends the kept draft against the returned revision.
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(recorder.saves).toHaveLength(2);
    expect(recorder.saves[1].expectedRevision).toBe(elsewhere.revisions.build);
  });

  test("a stale save made against the old revision is a conflict and sends nothing more", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(nerisVoss, { saveBuild: (change, current) => saveLocally(current, { ...change, expectedRevision: 0 }) });
    const editor = await addSpells(user);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(await within(editor).findByText(/Changed elsewhere/)).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
  });
});
