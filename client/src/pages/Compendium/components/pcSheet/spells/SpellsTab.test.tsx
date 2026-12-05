import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcBuild, PcGrantId, PcSheet, PcSpellGrant, PcSpellGrantId } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_SPELLS, catalogSpell, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { NERIS_IDS, nerisVoss, reprojectSheet, SPELL_HEAVY_IDS, spellHeavyNeris } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { detailsFromCatalogSpell } from "./SpellListEditor.js";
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

describe("Focus and deep links", () => {
  test("a deep link to a row hidden by the filter scrolls to it once it is shown", async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    function DeepLink() {
      const [focus, setFocus] = useState<{ spellKey: string }>();
      return (
        <>
          <button type="button" onClick={() => setFocus({ spellKey: `${NERIS_IDS.wizardSource}:${NERIS_IDS.shield}` })}>Go to Shield</button>
          <SpellsTab layout="wide" focus={focus} />
        </>
      );
    }
    const catalog = createFakeCatalog();
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><DeepLink /></PcCatalogAdapterContext.Provider>, {
      sheet: nerisVoss, providers: { user: testUser(), campaigns: [testCampaign()] },
    });
    await user.selectOptions(screen.getByRole("combobox", { name: "Show" }), "Rituals");
    expect(within(block("Wizard")).queryByRole("button", { name: "Shield" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Go to Shield" }));
    const shield = within(block("Wizard")).getByRole("button", { name: "Shield" });
    expect(shield).toHaveAttribute("aria-expanded", "true");
    expect(scrolled).toEqual([shield.closest("li")]);
    scroll.mockRestore();
  });

  test("closing the spell list editor returns focus to Edit spell list", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spell list" }));
    await user.click(screen.getByRole("button", { name: "Close editor" }));
    expect(screen.getByRole("button", { name: "Edit spell list" })).toHaveFocus();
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

  test("a cantrip offers Cast at will, as the shared planner allows", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(within(block("Wizard")).getByRole("button", { name: "Cast Fire Bolt" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Fire Bolt" });
    expect(within(dialog).getAllByRole("radio").map(radio => radio.closest("label")?.textContent)).toEqual(["At will"]);
    await user.click(within(dialog).getByRole("button", { name: "Cast" }));
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.fireBolt, payment: { kind: "atWill" },
      expected: { build: nerisVoss.revisions.build, play: nerisVoss.revisions.play },
    }]);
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

  /** Neris after another editor's save: `edit` changes the build, and the revision moves on. */
  const savedElsewhere = (edit: (build: PcBuild) => PcBuild) =>
    reprojectSheet(nerisVoss, { build: edit(nerisVoss.build), revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + 1 } });
  const wizardSpells = (build: PcBuild, edit: (spells: PcSpellGrant[]) => PcSpellGrant[]): PcBuild => ({
    ...build,
    spellSources: build.spellSources.map(source => (source.id === NERIS_IDS.wizardSource ? { ...source, spells: edit(source.spells) } : source)),
  });
  const fogCloudId = "spell-fog-cloud" as PcSpellGrantId;
  /** The first save conflicts with `elsewhere`; later saves apply against whatever the sheet is then. */
  const conflictOnce = (elsewhere: PcSheet): RenderSheetOptions["saveBuild"] => {
    let first = true;
    return (change, current) => {
      if (!first) return saveLocally(current, change);
      first = false;
      return { kind: "conflict", sheet: elsewhere, reason: "The character has changed." };
    };
  };

  test("after a conflict the draft is reapplied to the returned list, keeping the other editor's spell and its attack", async () => {
    const user = userEvent.setup();
    const elsewhere = savedElsewhere(build => ({
      ...wizardSpells(build, spells => [...spells, { id: fogCloudId, name: "Fog Cloud", level: 1, availability: "preparable", inSpellbook: true }]),
      attacks: [...build.attacks, { id: "attack-fog" as PcGrantId, name: "Fog Cloud", timing: "action", roll: { kind: "spell", sourceId: NERIS_IDS.wizardSource, spellId: fogCloudId, roll: "save" }, damage: [] }],
    }));
    const { recorder } = renderSpells(nerisVoss, { saveBuild: conflictOnce(elsewhere) });
    const editor = await addSpells(user);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(await within(editor).findByText(/Changed elsewhere, so this was not applied/)).toBeInTheDocument();
    expect(within(editor).getByText(/Your edits now apply to the latest list/)).toBeInTheDocument();
    expect(within(editor).getByText("Chromatic Orb")).toBeInTheDocument();
    expect(within(editor).getByText("Ink Lash")).toBeInTheDocument();
    expect(within(editor).getByText("Fog Cloud")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);

    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(recorder.saves).toHaveLength(2);
    const { build, expectedRevision } = recorder.saves[1];
    expect(expectedRevision).toBe(elsewhere.revisions.build);
    const names = (id: string) => build.spellSources.find(source => source.id === id)?.spells.map(spell => spell.name);
    expect(names(NERIS_IDS.wizardSource)).toEqual(["Fire Bolt", "Shield", "Burning Hands", "Detect Magic", "Misty Step", "Fog Cloud", "Chromatic Orb"]);
    expect(names(NERIS_IDS.warlockSource)).toEqual(["Eldritch Blast", "Hex", "Ink Lash"]);
    expect(build.attacks.map(attack => attack.name)).toContain("Fog Cloud");
  });

  test("an entry both editors changed waits for an explicit choice before anything is saved", async () => {
    const user = userEvent.setup();
    // The other editor removed Shield while this draft edits it.
    const elsewhere = savedElsewhere(build => wizardSpells(build, spells => spells.filter(spell => spell.id !== NERIS_IDS.shield)));
    const { recorder } = renderSpells(nerisVoss, { saveBuild: conflictOnce(elsewhere) });
    const editor = await addSpells(user);
    await user.click(within(editor).getByRole("button", { name: "Edit Shield" }));
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]);
    await user.click(within(editor).getByRole("button", { name: "Apply" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    const overlap = await within(editor).findByRole("radiogroup", { name: "Shield (Wizard)" });
    expect(overlap).toHaveTextContent("Keep my version (you changed it)");
    expect(overlap).toHaveTextContent("Keep the sheet's version (it removed it)");
    const saveButton = within(editor).getByRole("button", { name: "Save spell list" });
    expect(saveButton).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Apply these choices" })).toBeDisabled();
    expect(recorder.saves).toHaveLength(1);

    await user.click(within(overlap).getByRole("radio", { name: /Keep the sheet's version/ }));
    await user.click(within(editor).getByRole("button", { name: "Apply these choices" }));
    expect(saveButton).toBeEnabled();
    expect(saveButton).toHaveFocus();
    await user.click(saveButton);
    expect(recorder.saves).toHaveLength(2);
    const wizard = recorder.saves[1].build.spellSources.find(source => source.id === NERIS_IDS.wizardSource);
    expect(wizard?.spells.map(spell => spell.name)).toEqual(["Fire Bolt", "Burning Hands", "Detect Magic", "Misty Step", "Chromatic Orb"]);
  });

  test("a pending inline edit is part of the rebase: a rename elsewhere waits for a choice before Apply or Save", async () => {
    const user = userEvent.setup();
    const elsewhere = savedElsewhere(build => wizardSpells(build, spells => spells.map(spell => (spell.id === NERIS_IDS.shield ? { ...spell, name: "Other Editor's Shield" } : spell))));
    const { recorder } = renderSpells(nerisVoss, { saveBuild: conflictOnce(elsewhere) });
    await user.click(screen.getByRole("button", { name: "Edit spell list" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Edit Shield" }));
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]);
    // Saved while the inline form is still open: the other editor's rename comes back as a conflict.
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    const overlap = await within(editor).findByRole("radiogroup", { name: "Shield (Wizard)" });
    expect(overlap).toHaveTextContent("Keep my version (you changed it)");
    expect(overlap).toHaveTextContent("Keep the sheet's version (it changed it)");
    expect(within(editor).getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Save spell list" })).toBeDisabled();
    expect(recorder.saves).toHaveLength(1);

    await user.click(within(overlap).getByRole("radio", { name: /Keep the sheet's version/ }));
    await user.click(within(editor).getByRole("button", { name: "Apply these choices" }));
    expect(within(editor).getAllByRole("textbox", { name: "Spell name" })[0]).toHaveValue("Other Editor's Shield");
    expect(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]).not.toBeChecked();
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]);
    await user.click(within(editor).getByRole("button", { name: "Apply" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(2);
    expect(recorder.saves[1].expectedRevision).toBe(elsewhere.revisions.build);
    const shield = recorder.saves[1].build.spellSources.flatMap(source => source.spells).find(spell => spell.id === NERIS_IDS.shield);
    expect(shield).toMatchObject({ name: "Other Editor's Shield", ritual: true });
  });

  test("a pending inline edit of an entry removed elsewhere is kept until the user chooses", async () => {
    const user = userEvent.setup();
    const elsewhere = savedElsewhere(build => wizardSpells(build, spells => spells.filter(spell => spell.id !== NERIS_IDS.shield)));
    const { recorder } = renderSpells(nerisVoss, { saveBuild: conflictOnce(elsewhere) });
    await user.click(screen.getByRole("button", { name: "Edit spell list" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Edit Shield" }));
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    const overlap = await within(editor).findByRole("radiogroup", { name: "Shield (Wizard)" });
    expect(overlap).toHaveTextContent("Keep the sheet's version (it removed it)");
    expect(within(editor).getByRole("button", { name: "Save spell list" })).toBeDisabled();
    await user.click(within(overlap).getByRole("radio", { name: /Keep my version/ }));
    await user.click(within(editor).getByRole("button", { name: "Apply these choices" }));
    // The draft is back in its form, still edited.
    expect(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]).toBeChecked();
    await user.click(within(editor).getByRole("button", { name: "Apply" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(2);
    const wizard = recorder.saves[1].build.spellSources.find(source => source.id === NERIS_IDS.wizardSource);
    expect(wizard?.spells.map(spell => spell.name)).toEqual(["Fire Bolt", "Burning Hands", "Detect Magic", "Misty Step", "Shield"]);
    expect(wizard?.spells.at(-1)).toMatchObject({ id: NERIS_IDS.shield, ritual: true });
  });

  test("a catalog spell's structured material price is kept even when its material text is blank", () => {
    const orb = CATALOG_SPELLS.find(spell => spell.name === "Chromatic Orb")!;
    const base = catalogSpell({ ...orb, components: { v: true, s: true, m: true } });
    expect(detailsFromCatalogSpell({ ...base, materialCostCp: 30000, materialConsumed: true }).materialCost).toBe("worth 300 GP, consumed");
    expect(detailsFromCatalogSpell({ ...base, material: "a diamond", materialCostCp: 5000 }).materialCost).toBe("worth 50 GP — a diamond");
    expect(detailsFromCatalogSpell({ ...base, material: "a feather" }).materialCost).toBeUndefined();
  });

  test("a long material description is shortened so the price and consumed notice always survive", () => {
    const orb = CATALOG_SPELLS.find(spell => spell.name === "Chromatic Orb")!;
    const cost = detailsFromCatalogSpell({ ...catalogSpell(orb), material: "d".repeat(PC_LIMITS.label), materialCostCp: 30000, materialConsumed: true }).materialCost;
    expect(cost?.startsWith("worth 300 GP, consumed — d")).toBe(true);
    expect(cost).toHaveLength(PC_LIMITS.label);
  });

  test("a catalog spell keeps its casting details, and editing a spell keeps the details the form does not show", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(spellHeavyNeris);
    await user.click(screen.getByRole("button", { name: "Edit spell list" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Granted by" }), "Wizard");
    await user.type(within(editor).getByRole("searchbox", { name: "Find a catalog spell" }), "chromatic");
    await user.click(within(editor).getByRole("button", { name: /Use Chromatic Orb/ }));
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    await user.click(within(editor).getByRole("button", { name: "Edit Sleep" }));
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" })[0]);
    await user.click(within(editor).getByRole("button", { name: "Apply" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    const wizard = recorder.saves[0].build.spellSources.find(source => source.id === NERIS_IDS.wizardSource);
    expect(wizard?.spells.find(spell => spell.name === "Chromatic Orb")?.details).toEqual({
      castingTime: "1 action", range: "120 feet", duration: "Instantaneous", components: "V, S",
      paragraphs: ["Chromatic Orb: the catalog's rules text."],
    });
    const sleep = (sheet: PcSheet["build"]) => sheet.spellSources.flatMap(source => source.spells).find(spell => spell.id === SPELL_HEAVY_IDS.sleep);
    expect(sleep(recorder.saves[0].build)).toEqual({ ...sleep(spellHeavyNeris.build), ritual: true });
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
