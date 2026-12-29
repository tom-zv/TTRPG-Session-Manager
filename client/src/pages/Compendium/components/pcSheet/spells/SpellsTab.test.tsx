import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { actionEntries } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { SPELL_RECALL_MARK } from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import { favored, rangerFixture } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import { pcCastingFixture } from "shared/domain/encounters/dnd5e/pcCastingFixtures.testSupport.js";
import { auraKnight, growth, restorer } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { predictSheet } from "../predictSheet.js";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcBuild, PcClass, PcAttackId, PcPoolId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { CATALOG_SPELLS, catalogSpell, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, NERIS_IDS, readOnlyContext, nerisVoss, reprojectSheet, SPELL_HEAVY_IDS, spellHeavyNeris } from "../testSupport/fixtures.js";
import { deferred, renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { detailsFromCatalogSpell } from "./SpellListEditor.js";
import { castUnavailable } from "../play/CastPopover.js";
import { SpellsTab } from "./SpellsTab.js";
import { PlayerReaderContext } from "../ui/gmReader.js";
import { RUNE_IDS, runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";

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
/** The ways to cast, in order, offered by an open cast popup. */
const castChoices = (popup: HTMLElement) => within(within(popup).getByRole("group")).getAllByRole("button");
const casting = (name: string) => within(block(name)).getAllByRole("definition").map(entry => entry.textContent);

describe("Spellcasting sources", () => {
  test("each source shows its own ability, save DC and spell attack", () => {
    renderSpells();
    expect(casting("Wizard")).toEqual(["INT", "15", "+7"]);
    expect(casting("Warlock")).toEqual(["CHA", "13", "+5"]);
  });

  const withSaveDc = (link: { catalogId?: number }, sources = nerisVoss.build.spellSources, key = "save-dc-ability") => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build, species: { name: "Kender", ...link, choices: [{ key, selections: [{ key: "cha", label: "Charisma" }] }] },
    spellSources: [...sources, { id: "kender" as PcSpellSourceId, origin: { name: "Kender", ...link }, ability: "cha", spells: [] }],
  } });
  test.each([["linked", { catalogId: 9 }], ["hidden from the viewer", {}]])("a species' save DC without a spell shows its ability and DC, %s", (_, link) => {
    const kender = withSaveDc(link, []);
    const { proficiency, abilities } = kender.calculated;
    renderSpells(kender);
    expect(casting("Kender")).toEqual(["CHA", String(8 + proficiency + abilities.cha.modifier)]);
    expect(within(block("Kender")).getByText("No spells.")).toBeInTheDocument();
  });

  test("a species' spellcasting ability before its first spell is no save DC", () => {
    renderSpells(withSaveDc({ catalogId: 9 }, [], "spellcasting-ability"));
    expect(casting("Kender")).toEqual(["CHA"]);
  });

  test("a sole caster's numbers stay with the slots beside a species' save DC", () => {
    const [wizard] = nerisVoss.build.spellSources;
    const catalog = createFakeCatalog();
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><PlayerReaderContext.Provider value><SpellsTab layout="wide" /></PlayerReaderContext.Provider></PcCatalogAdapterContext.Provider>,
      { sheet: withSaveDc({ catalogId: 9 }, [wizard]) });
    expect(screen.getByRole("region", { name: "Spell slots" })).toHaveTextContent("Save DC 15");
    expect(block("Kender")).toHaveTextContent(/CHA · DC \d+/);
  });

  test("slots and the Pact pool are pip counters with their current values", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    const slots = screen.getByRole("region", { name: "Spell slots" });
    expect(within(slots).getByRole("status", { name: "Level 1 spell slots remaining" })).toHaveTextContent("3 / 4");
    expect(within(slots).getByRole("status", { name: "Level 2 spell slots remaining" })).toHaveTextContent("1 / 3");
    expect(within(slots).getByRole("status", { name: "Pact Magic (level 1) remaining" })).toHaveTextContent("1 / 2");
    // One pip per slot; spending the last Pact slot is one command.
    expect(within(within(slots).getByRole("group", { name: "Level 1 spell slots" })).getAllByRole("button")).toHaveLength(4);
    await user.click(within(slots).getByRole("button", { name: "Spend one Pact Magic (level 1) use (pip 1)" }));
    expect(recorder.runs).toHaveLength(1);
    expect(recorder.runs[0]).toMatchObject({ kind: "spendPool" });
  });

  test("a character with no slots has no Spell slots box", () => {
    const fighter = reprojectSheet(emptyCaster, {
      build: { ...emptyCaster.build, classes: [{ ...emptyCaster.build.classes[0], origin: { name: "Fighter" }, rulesClass: "fighter", hitDie: 10 }] },
    });
    expect(fighter.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact")).toEqual([]);
    renderSpells(fighter);
    expect(screen.queryByRole("region", { name: "Spell slots" })).not.toBeInTheDocument();
    expect(screen.queryByText("No spell slots.")).not.toBeInTheDocument();
    expect(screen.getByText("No spellcasting recorded.")).toBeInTheDocument();
  });

  test("the toolbar is one row: search, view/sort controls, and Edit spells (no filter chips)", () => {
    renderSpells();
    const toolbar = screen.getByRole("searchbox", { name: "Search spells" }).parentElement!;
    const views = within(screen.getByRole("group", { name: "Spell view" }));
    expect(views.getAllByRole("button").map(button => button.textContent)).toEqual(["By status", "By level"]);
    expect(views.getByRole("button", { name: "By status" })).toHaveAttribute("aria-pressed", "true");
    const sorts = within(screen.getByRole("group", { name: "Spell sort" }));
    expect(sorts.getAllByRole("button").map(button => button.textContent)).toEqual(["Level", "A–Z"]);
    expect(sorts.getByRole("button", { name: "Level" })).toHaveAttribute("aria-pressed", "true");
    expect(toolbar).toContainElement(screen.getByRole("button", { name: "Edit spells" }));
    expect(screen.queryByRole("group", { name: "Spell filters" })).not.toBeInTheDocument();
  });

  test("By status sorts by level (A–Z within) or strictly A–Z", async () => {
    const user = userEvent.setup();
    renderSpells();
    const preparedNames = () => within(block("Wizard"))
      .getByRole("heading", { name: "Prepared" })
      .nextElementSibling!
      .querySelectorAll("li[data-spell] button[aria-expanded]:not([aria-label])");
    // Default "Level": Level 1 (Burning Hands, Detect Magic, Shield), then Level 2 (Misty Step).
    expect([...preparedNames()].map(button => button.textContent)).toEqual(["Burning Hands", "Detect Magic", "Shield", "Misty Step"]);
    await user.click(screen.getByRole("button", { name: "A–Z" }));
    expect([...preparedNames()].map(button => button.textContent)).toEqual(["Burning Hands", "Detect Magic", "Misty Step", "Shield"]);
  });

  test("By level groups spells into collapsible level sections sorted A–Z", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.click(screen.getByRole("button", { name: "By level" }));
    expect(screen.queryByRole("group", { name: "Spell sort" })).not.toBeInTheDocument();
    const wizard = block("Wizard");
    const level1Toggle = within(wizard).getByRole("button", { name: /Level 1/ });
    expect(level1Toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(wizard).getByRole("button", { name: "Shield" })).toBeInTheDocument();
    await user.click(level1Toggle);
    expect(level1Toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(wizard).queryByRole("button", { name: "Shield" })).not.toBeInTheDocument();
  });

  test("unprepared ritual spells label their cast action Ritual while prepared spells use Cast", () => {
    const unpreparedRitual = reprojectSheet(spellHeavyNeris, {
      play: { ...spellHeavyNeris.play, preparedSpellIds: [NERIS_IDS.shield, NERIS_IDS.burningHands] },
    });
    renderSpells(unpreparedRitual);
    const wizard = block("Wizard");
    expect(within(wizard).getByRole("button", { name: "Cast Detect Magic as ritual" })).toHaveTextContent(/^Ritual$/);
    expect(within(wizard).getByRole("button", { name: "Cast Shield" })).toHaveTextContent(/^Cast$/);
  });

  test("the search box narrows across sources", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.type(screen.getByRole("searchbox", { name: "Search spells" }), "burn");
    expect(within(block("Wizard")).getByRole("button", { name: "Burning Hands" })).toBeInTheDocument();
    expect(within(block("Wizard")).queryByRole("button", { name: "Shield" })).not.toBeInTheDocument();
    expect(within(block("Warlock")).getByText("No spells in this view.")).toBeInTheDocument();
  });

  test("a row shows compact markers, with the full words available to assistive technology", () => {
    renderSpells();
    const row = within(block("Wizard")).getByRole("button", { name: "Detect Magic" }).closest("li")!;
    expect(within(row).getByTitle("Ritual")).toHaveTextContent("R");
    expect(within(row).getByTitle("Ritual")).toHaveTextContent("Ritual");
    expect(within(row).getByRole("button", { name: "Cast Detect Magic" })).toHaveTextContent(/^Cast$/);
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

describe("Spells from items", () => {
  test("an untrained wearer sees the cause for paid, at-will, ritual, free and item spells while preparation stays accessible", () => {
    const build = structuredClone(nerisVoss.build);
    for (const { origin } of build.classes) Object.assign(origin, { book: "XPHB", catalogRevision: 1 });
    build.training.armor = ["Light"];
    const sheet = reprojectSheet(nerisVoss, { build, play: {
      ...nerisVoss.play, preparedSpellIds: nerisVoss.play.preparedSpellIds.filter(id => id !== NERIS_IDS.detectMagic),
    }, inventory: [
      { rowId: "r-suit", name: "Plate Armor", equipped: true, quantity: 1, rules: { category: "heavy armor" } },
      { rowId: "r-ring", name: "Ring of Embers", equipped: true, quantity: 1,
        rules: { effects: [{ kind: "spell", name: "Burning Hands", cost: { kind: "perRest", uses: 2, rest: "dawn" } }] } },
    ] });
    renderSpells(sheet);
    expect(screen.getByText(/lack training with heavy armor/)).toBeVisible();
    for (const name of ["Fire Bolt", "Shield", "Hex", "Find Familiar", "Detect Magic as ritual", "Burning Hands from Ring of Embers"]) {
      const cast = screen.getByRole("button", { name: "Cast " + name });
      expect(cast).toBeDisabled();
      expect(cast).toHaveAccessibleDescription(/armor/);
    }
    expect(screen.getByRole("checkbox", { name: /Prepare Shield/ })).toBeEnabled();
    expect(screen.queryByText("No slots")).toBeNull();
  });

  test("a carried item's spells are listed under its name with their cost, and Cast pays it", async () => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(nerisVoss, {
      inventory: [{
        rowId: "r-ring", name: "Ring of Embers", quantity: 1, equipped: true,
        rules: { effects: [{ kind: "spell", name: "Burning Hands", cost: { kind: "perRest", uses: 2, rest: "dawn" } }] },
      }],
    });
    const { recorder } = renderSpells(sheet);
    const items = screen.getByRole("region", { name: "From items" });
    const ring = within(items).getByRole("region", { name: "Spells from Ring of Embers" });
    expect(ring).toHaveTextContent("Ring of Embers");
    expect(ring).toHaveTextContent("Burning Hands");
    expect(ring).toHaveTextContent("2 times per day (at dawn) · 2 / 2 left");
    await user.click(within(ring).getByRole("button", { name: "Cast Burning Hands from Ring of Embers" }));
    await waitFor(() => expect(recorder.runs).toEqual([{
      kind: "castItem", rowId: "r-ring", name: "Burning Hands",
      payment: { kind: "perRest", poolId: sheet.calculated.itemSpells[0].spells[0].poolId }, expected: sheet.revisions,
    }]));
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
    await user.click(screen.getByRole("button", { name: "By level" }));
    await user.click(within(block("Wizard")).getByRole("button", { name: /Level 1/ }));
    await user.type(screen.getByRole("searchbox", { name: "Search spells" }), "detect");
    expect(within(block("Wizard")).queryByRole("button", { name: "Shield" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Go to Shield" }));
    expect(screen.getByRole("searchbox", { name: "Search spells" })).toHaveValue("");
    const shield = within(block("Wizard")).getByRole("button", { name: "Shield" });
    expect(shield).toHaveAttribute("aria-expanded", "true");
    expect(scrolled).toEqual([shield.closest("li")]);
    scroll.mockRestore();
  });

  test("Edit spells swaps the read list for the editor, and closing it returns focus to Edit spells", async () => {
    const user = userEvent.setup();
    renderSpells();
    expect(within(block("Wizard")).getByRole("button", { name: "Shield" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    // The editor stands in for the read list rather than stacking under it.
    expect(screen.queryByRole("region", { name: "Wizard" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cast Shield" })).not.toBeInTheDocument();
    expect(within(editor).getByText("Shield")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close editor" }));
    expect(screen.getByRole("button", { name: "Edit spells" })).toHaveFocus();
    expect(within(block("Wizard")).getByRole("button", { name: "Shield" })).toBeInTheDocument();
  });

  test("a viewer who cannot edit the build gets no Edit spells", () => {
    renderSpells(reprojectSheet(nerisVoss, { context: readOnlyContext() }));
    expect(screen.queryByRole("button", { name: "Edit spells" })).not.toBeInTheDocument();
  });
});

describe("Casting", () => {
  test("Greater Restoration from Spells needs one effect and explicit confirmed diamond dust", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(restorer());
    await user.click(screen.getByRole("button", { name: "Cast Greater Restoration" }));
    const popup = within(screen.getByRole("dialog", { name: "Cast Greater Restoration" }));
    await user.selectOptions(popup.getByLabelText("One effect to end"), popup.getByRole("option", { name: /Exhaustion/ }));
    await user.selectOptions(popup.getByLabelText("Diamond dust · 100+ GP"), "table");
    const submit = popup.getByRole("button", { name: "Cast Greater Restoration · Action" });
    const input = popup.getByLabelText("Value supplied (GP)");
    const agree = popup.getByLabelText("Consume the supplied dust at the table");
    await user.type(input, "99");
    await user.click(agree);
    expect(submit).toBeDisabled();
    await user.clear(input);
    await user.type(input, "100");
    expect(agree).not.toBeChecked();
    expect(recorder.runs).toHaveLength(0);
    await user.click(agree);
    await user.click(submit);
    expect(recorder.runs).toMatchObject([{ kind: "paladin", action: {
      kind: "restore", effect: "Exhaustion", dust: { kind: "table", valueGp: 100, consumed: true },
    } }]);
  });

  test("an ordinary Paladin aura Cast opens the same focus confirmation and uses the selected slot", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(auraKnight());
    await user.click(screen.getByRole("button", { name: "Cast Aura of Life" }));
    const popup = within(screen.getByRole("dialog", { name: "Cast Aura of Life" }));
    const picker = popup.getByLabelText("Pay for Aura of Life");
    await user.selectOptions(picker, within(picker).getByRole("option", { name: /Level 5/ }));
    await user.click(popup.getByRole("button", { name: "Cast Aura of Life · Action" }));
    expect(await popup.findByLabelText("Restart this spell")).toBeVisible();
    expect(recorder.runs).toMatchObject([{
      kind: "paladin", action: { kind: "spellAura", cast: { spellId: "Aura of Life", payment: { kind: "slot", poolId: "slot:5" } } },
    }]);
  });

  test("Plant Growth chooses between an action and eight hours before pricing the same spell", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(growth());
    await user.click(screen.getByRole("button", { name: "Cast Plant Growth" }));
    const popup = screen.getByRole("dialog", { name: "Cast Plant Growth" });
    const mode = within(popup).getByRole("combobox", { name: /Casting time/ });
    expect(mode).toHaveValue("overgrowth");
    await user.selectOptions(mode, "enrichment");
    expect(popup).toHaveTextContent("Concentrate for 8 hours");
    expect(recorder.runs).toHaveLength(0);
    await user.click(castChoices(popup)[0]);
    expect(recorder.runs).toMatchObject([{
      kind: "cast", spellId: "growth", plantGrowth: "enrichment", payment: { kind: "slot", poolId: "slot:3" },
    }]);
  });

  test.each([4, 2])("the slot picker explains Recall and the sheet keeps the server roll of %i visible", async roll => {
    const user = userEvent.setup();
    const fixture = pcCastingFixture("rote");
    fixture.build.classes[0].level = 19;
    const grant = fixture.build.features[0];
    fixture.build.features.push({
      ...grant, name: "Boon of Spell Recall", category: "feat", id: "boon" as typeof grant.id,
      source: { name: "Boon of Spell Recall", applied: [SPELL_RECALL_MARK] },
    });
    const sheet = reprojectSheet(fixture, {});
    const rollDie = vi.fn((_sides: number) => roll);
    const { recorder } = renderSpells(sheet, { run: (command, current) => {
      const result = applyPcSheetCommand(current, command, { rollDie });
      if (!result.ok) throw new Error("Cast refused");
      return { kind: "ok", sheet: reprojectSheet(current, { play: result.change.play, revisions: result.revisions }) };
    } });
    await user.click(screen.getByRole("button", { name: "Cast Shield" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Shield" });
    expect(dialog).toHaveTextContent("Other costs still apply");
    expect(rollDie).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: /Level 4 slot/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/Last Spell Recall/)).toHaveTextContent(
      `d4 rolled ${roll} · level 4 slot ${roll === 4 ? "kept" : "spent"} · Shield`);
    expect(rollDie.mock.calls).toEqual([[4]]);
    expect(recorder.runs).toHaveLength(1);
  });

  test("Misty Step offers only the level 2 slot with one left: no level 1, level 3 or Pact", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.click(screen.getByRole("button", { name: "Cast Misty Step" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Misty Step" });
    const choices = castChoices(dialog).map(choice => choice.textContent?.trim());
    expect(choices).toEqual(["Level 2 slot 1 of 3 left"]);
  });

  test("paying with Pact Magic keeps the Pact level and the Wizard's DC, and sends one command", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    expect(dialog).toHaveTextContent("Save DC 15");
    const labels = castChoices(dialog).map(choice => choice.textContent?.trim());
    expect(labels).toEqual([
      "Level 1 slot 3 of 4 left",
      "Level 2 slot 1 of 3 left",
      "Pact Magic (level 1) 1 of 2 left",
    ]);
    await user.click(within(dialog).getByRole("button", { name: /Pact Magic \(level 1\)/ }));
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
    expect(castChoices(dialog).map(choice => choice.textContent?.trim())).toEqual(["At will"]);
    await user.click(within(dialog).getByRole("button", { name: "At will" }));
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.fireBolt, payment: { kind: "atWill" },
      expected: { build: nerisVoss.revisions.build, play: nerisVoss.revisions.play },
    }]);
  });

  const summonFeyDialog = async (level: 9 | 11) => {
    const user = userEvent.setup();
    const base = rangerFixture(level);
    const spell = base.build.spellSources[0].spells[0];
    spell.name = "Summon Fey";
    spell.level = 3;
    spell.details = { castingTime: "1 action", range: "90 feet", duration: "1 hour", concentration: true,
      components: "V, S, M", materialCost: "worth 300 GP", paragraphs: [] };
    if (level === 11) {
      base.build.pools[0].label = "Summon Fey";
      spell.freeUsePoolId = favored;
    }
    const sheet = reprojectSheet(base);
    if (level === 11) sheet.calculated.spells[0].rangerGrant = "reinforcements";
    renderSpells(sheet);
    await user.click(screen.getByRole("button", { name: "Cast Summon Fey" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Summon Fey" });
    expect(within(dialog).getByRole("button", { name: /Level 3 slot/ })).toBeEnabled();
    return dialog;
  };

  test("Summon Fey still needs its costly material before Fey Reinforcements", async () => {
    const dialog = await summonFeyDialog(9);
    expect(dialog).toHaveTextContent("300 GP");
    expect(dialog).toHaveTextContent("Concentration");
    expect(within(dialog).queryByRole("combobox", { name: /Duration/ })).toBeNull();
  });

  test("Fey Reinforcements waives the material and offers the shorter duration for either payment", async () => {
    const dialog = await summonFeyDialog(11);
    expect(within(within(dialog).getByRole("group")).getByRole("button", { name: /Summon Fey/ })).toBeEnabled();
    expect(dialog).not.toHaveTextContent("300 GP");
    expect(dialog).toHaveTextContent("Verbal and somatic only");
    const duration = within(dialog).getByRole("combobox", { name: /Duration/ });
    expect(within(duration).getAllByRole("option").map(option => option.textContent)).toEqual(["Up to 1 hour, concentration", "1 minute, no concentration"]);
  });

  test("concentration and material cost show before confirming", async () => {
    const user = userEvent.setup();
    renderSpells(reprojectSheet(spellHeavyNeris, {
      play: { ...spellHeavyNeris.play, preparedSpellIds: [NERIS_IDS.shield, NERIS_IDS.burningHands, NERIS_IDS.detectMagic, SPELL_HEAVY_IDS.sleep] },
    }));
    await user.click(screen.getByRole("button", { name: "Cast Sleep" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Sleep" });
    expect(dialog).toHaveTextContent("Concentration");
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

  test("non-spellbook preparable spells group under Unprepared rather than Spellbook", () => {
    const paladin = reprojectSheet(spellHeavyNeris, {
      build: {
        ...spellHeavyNeris.build,
        spellSources: spellHeavyNeris.build.spellSources.map(source => (source.id === NERIS_IDS.wizardSource
          ? { ...source, origin: { name: "Paladin" }, spells: source.spells.map(spell => ({ ...spell, inSpellbook: false })) }
          : source)),
      },
    });
    renderSpells(paladin);
    const paladinBlock = block("Paladin");
    expect(within(paladinBlock).getByRole("heading", { name: "Unprepared" })).toBeInTheDocument();
    expect(within(paladinBlock).queryByRole("heading", { name: "Spellbook" })).not.toBeInTheDocument();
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
  /** Picks a catalog spell in the quick search under the source that is open for adding. */
  async function pickCatalogSpell(user: ReturnType<typeof userEvent.setup>, editor: HTMLElement, query: string, name: RegExp) {
    const search = within(editor).getByRole("combobox", { name: "Find a catalog spell" });
    await user.type(search, query);
    await user.click(await within(editor).findByRole("option", { name }));
  }

  async function addSpells(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    // A catalog spell under the Wizard source (Wizard defaults to Can be prepared + In spellbook).
    await user.click(within(editor).getByRole("button", { name: "Add catalog spell to Wizard" }));
    await pickCatalogSpell(user, editor, "chromatic", /Chromatic Orb/);
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    // A custom spell under the Warlock source through the dedicated Custom flow.
    await user.click(within(editor).getByRole("button", { name: "Add custom spell to Warlock" }));
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Ink Lash");
    await user.type(within(editor).getByRole("textbox", { name: /Rules text/ }), "A whip of ink strikes one creature.");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell" }));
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
  const wizardSpells = (build: PcBuild, edit: (spells: PcSpell[]) => PcSpell[]): PcBuild => ({
    ...build,
    spellSources: build.spellSources.map(source => (source.id === NERIS_IDS.wizardSource ? { ...source, spells: edit(source.spells) } : source)),
  });
  const fogCloudId = "spell-fog-cloud" as PcSpellId;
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
      attacks: [...build.attacks, { id: "attack-fog" as PcAttackId, name: "Fog Cloud", timing: "action", roll: { kind: "spell", sourceId: NERIS_IDS.wizardSource, spellId: fogCloudId, roll: "save" }, damage: [] }],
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
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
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
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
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
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Add catalog spell to Wizard" }));
    await pickCatalogSpell(user, editor, "chromatic", /Chromatic Orb/);
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    await user.click(within(editor).getByRole("button", { name: "Edit Sleep" }));
    await user.click(within(editor).getAllByRole("checkbox", { name: "Ritual" }).at(-1)!);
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

  function pendingSave(answer: NonNullable<RenderSheetOptions["saveBuild"]> = (change, current) => saveLocally(current, change)) {
    const pending = deferred<void>();
    const { recorder } = renderSpells(nerisVoss, {
      saveBuild: async (change, current) => {
        await pending.promise;
        return answer(change, current);
      },
    });
    return { pending, recorder };
  }

  test("removing a just-submitted spell survives the server linking it to its book", async () => {
    const user = userEvent.setup();
    const { pending, recorder } = pendingSave((change, current) => {
      const build = wizardSpells(change.build, spells => spells.map(spell => spell.name === "Fog Cloud" ? { ...spell, spellId: 22 } : spell));
      return saveLocally(current, { ...change, build });
    });
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = within(block("Edit spell list"));
    await user.click(editor.getByRole("button", { name: "Add custom spell to Wizard" }));
    await user.type(editor.getByLabelText("Spell name"), "Fog Cloud");
    await user.type(editor.getByLabelText("Book"), "PHB");
    await user.click(editor.getByRole("button", { name: "Add custom spell" }));
    const save = editor.getByRole("button", { name: "Save spell list" });
    await user.click(save);
    await user.click(editor.getByRole("button", { name: "Remove Fog Cloud" }));
    await act(async () => pending.resolve());
    expect(editor.queryByRole("button", { name: "Remove Fog Cloud" })).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(recorder.saves).toHaveLength(1);
  });

  test("editing while Save is pending leaves a rejection visible in this opening", async () => {
    const user = userEvent.setup();
    const { pending, recorder } = pendingSave(() => ({ kind: "invalid", issues: [{ path: "build", message: "Spell unavailable." }] }));
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = within(block("Edit spell list"));
    await user.click(editor.getByRole("button", { name: "Remove Fire Bolt" }));
    await user.click(editor.getByRole("button", { name: "Save spell list" }));
    const filter = editor.getByLabelText("Filter spells in editor");
    await user.type(filter, "Shield");
    await act(async () => pending.resolve());
    expect(filter).toHaveFocus();
    expect(editor.getByText("Spell unavailable.")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
  });

  test("a late failure locks a reopened spell list without showing the previous editor's error", async () => {
    const user = userEvent.setup();
    const { pending, recorder } = pendingSave(() => ({ kind: "failed", message: "Lost connection", retryable: true }));
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    await user.click(screen.getByRole("button", { name: "Remove Fire Bolt" }));
    await user.click(screen.getByRole("button", { name: "Save spell list" }));
    await user.click(screen.getByRole("button", { name: "Close editor" }));
    await user.keyboard("{Enter}");
    const editor = within(block("Edit spell list"));
    await user.click(editor.getByRole("button", { name: "Remove Hex" }));
    await act(async () => pending.resolve());
    expect(editor.queryByText("Lost connection")).not.toBeInTheDocument();
    expect(editor.queryByText("Hex")).not.toBeInTheDocument();
    expect(editor.getByRole("button", { name: "Save spell list" })).toBeDisabled();
    expect(recorder.saves).toHaveLength(1);
  });

  test("undoing a submitted spell change before its reply keeps that undo for the next explicit save", async () => {
    const user = userEvent.setup();
    const { pending, recorder } = pendingSave();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = within(block("Edit spell list"));
    const toggle = async () => {
      await user.click(editor.getByRole("button", { name: "Edit Shield" }));
      await user.click(editor.getByRole("checkbox", { name: "Ritual" }));
      await user.click(editor.getByRole("button", { name: "Apply" }));
    };
    const save = editor.getByRole("button", { name: "Save spell list" });
    await toggle();
    await user.click(save);
    await toggle();
    await act(async () => pending.resolve());
    expect(recorder.saves).toHaveLength(1);
    await user.click(save);
    const shield = (build: PcBuild) => build.spellSources.flatMap(source => source.spells).find(spell => spell.id === NERIS_IDS.shield);
    expect(shield(recorder.saves[0].build)?.ritual).toBe(true);
    expect(shield(recorder.saves[1].build)).toEqual(shield(nerisVoss.build));
  });

  test.each(["reopened", "still open"])("an earlier removal rebases without closing the %s editor or losing a new spell", async opening => {
    const user = userEvent.setup();
    const { pending, recorder } = pendingSave();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    await user.click(screen.getByRole("button", { name: "Remove Fire Bolt" }));
    await user.click(screen.getByRole("button", { name: "Save spell list" }));
    if (opening === "reopened") {
      await user.click(screen.getByRole("button", { name: "Close editor" }));
      await user.keyboard("{Enter}");
    }
    expect(screen.queryByRole("button", { name: "Remove Fire Bolt" }) !== null).toBe(opening === "reopened");
    const editor = block("Edit spell list");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell to Warlock" }));
    const name = within(editor).getByRole("textbox", { name: "Spell name" });
    await user.type(name, "Ink Lash");
    const save = within(editor).getByRole("button", { name: "Save spell list" });
    expect(save).toBeDisabled();

    await act(async () => pending.resolve());
    expect(editor).toBeInTheDocument();
    expect(name).toHaveFocus();
    expect(name).toHaveValue("Ink Lash");
    expect(within(editor).queryByText("Fire Bolt")).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.attacks.map(attack => attack.name)).not.toContain("Fire Bolt");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell" }));
    await user.click(save);
    expect(recorder.saves[1].expectedRevision).toBe(nerisVoss.revisions.build + 1);
    expect(within(block("Warlock")).getByRole("button", { name: "Ink Lash" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit spells" })).toHaveFocus();
  });

  test("removing a spell in the same save drops the attack that casts it, and keeps the others", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    expect(nerisVoss.build.attacks.map(attack => attack.name)).toEqual(expect.arrayContaining(["Fire Bolt", "Eldritch Blast", "Burning Hands"]));
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Remove Fire Bolt" }));
    expect(within(editor).queryByText("Fire Bolt")).not.toBeInTheDocument();
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(1);
    const names = recorder.saves[0].build.attacks.map(attack => attack.name);
    expect(names).not.toContain("Fire Bolt");
    expect(names).toEqual(nerisVoss.build.attacks.map(attack => attack.name).filter(name => name !== "Fire Bolt"));
  });

  test("the catalog flow searches the catalog seam and shows the picked spell before adding", async () => {
    const user = userEvent.setup();
    const { catalog } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    expect(within(editor).queryByRole("combobox", { name: "Find a catalog spell" })).not.toBeInTheDocument();
    await user.click(within(editor).getByRole("button", { name: "Add catalog spell to Wizard" }));
    const search = within(editor).getByRole("combobox", { name: "Find a catalog spell" });
    expect(search).toHaveFocus();
    await user.type(search, "chromatic");
    await user.click(await within(editor).findByRole("option", { name: /Chromatic Orb/ }));
    expect(catalog.calls.spellSearches.length).toBeGreaterThan(0);
    expect(search).toHaveValue("");
    expect(within(editor).getByText("Chromatic Orb")).toBeInTheDocument();
    expect(within(editor).getByRole("combobox", { name: "Free casts from" })).toBeInTheDocument();
  });

  test("a new custom source with its first spell is one save, and its add panel moves under the new source", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "+ Add custom source" }));
    await user.type(within(editor).getByRole("textbox", { name: "Custom source name" }), "Ring of Sparks");
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Casting ability" }), "CHA");
    await user.click(within(within(editor).getByRole("group", { name: "Add mode" })).getByRole("button", { name: "Custom" }));
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Spark");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell" }));
    expect(within(editor).getByRole("heading", { name: "Ring of Sparks" })).toBeInTheDocument();
    expect(within(editor).getByRole("group", { name: "Add a custom spell to Ring of Sparks" })).toBeInTheDocument();
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(1);
    const added = recorder.saves[0].build.spellSources.at(-1);
    expect(added).toMatchObject({ origin: { name: "Ring of Sparks" }, ability: "cha", spells: [{ name: "Spark", level: 1, availability: "learned" }] });
  });

  test("a stale save made against the old revision is a conflict and sends nothing more", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(nerisVoss, { saveBuild: (change, current) => saveLocally(current, { ...change, expectedRevision: 0 }) });
    const editor = await addSpells(user);
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    expect(await within(editor).findByText(/Changed elsewhere/)).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
  });

  test("a custom spell saves its casting time into details", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Add custom spell to Warlock" }));
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Quick Ward");
    await user.type(within(editor).getByRole("textbox", { name: "Casting time" }), "1 reaction");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    const warlock = recorder.saves[0].build.spellSources.find(source => source.id === NERIS_IDS.warlockSource);
    expect(warlock?.spells.at(-1)).toMatchObject({ name: "Quick Ward", details: { castingTime: "1 reaction" } });
  });

  test("Done adding discards an abandoned custom draft, so a later catalog pick keeps its own rules text", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "Add custom spell to Wizard" }));
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Ink Lash");
    await user.type(within(editor).getByRole("textbox", { name: /Rules text/ }), "Abandoned homebrew text.");
    await user.click(within(editor).getByRole("button", { name: "Done adding" }));

    await user.click(within(editor).getByRole("button", { name: "Add catalog spell to Wizard" }));
    await pickCatalogSpell(user, editor, "chromatic", /Chromatic Orb/);
    await user.click(within(editor).getByRole("button", { name: "Add to list" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));
    const added = recorder.saves[0].build.spellSources.find(source => source.id === NERIS_IDS.wizardSource)?.spells.at(-1);
    expect(added?.name).toBe("Chromatic Orb");
    expect(JSON.stringify(added?.details ?? null)).not.toContain("Abandoned");
  });
});

describe("Quick add and editor organization", () => {
  test("Quick add (+) opens a non-modal search popover and adds a catalog spell in one save with spellbook defaults", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSpells();
    await user.click(within(block("Wizard")).getByRole("button", { name: "Quick add spell to Wizard" }));
    const popover = screen.getByRole("dialog", { name: "Add spell to Wizard" });
    const search = within(popover).getByRole("searchbox", { name: "Search catalog to add to Wizard" });
    await user.type(search, "chromatic");
    await user.click(await within(popover).findByRole("option", { name: /Chromatic Orb/ }));

    expect(await within(popover).findByText("Added Chromatic Orb")).toBeInTheDocument();
    expect(recorder.saves).toHaveLength(1);
    const wizard = recorder.saves[0].build.spellSources.find(source => source.id === NERIS_IDS.wizardSource);
    expect(wizard?.spells.at(-1)).toMatchObject({
      name: "Chromatic Orb", source: "XPHB", level: 1, availability: "preparable", inSpellbook: true,
    });
  });

  test("inside the modal sheet, Quick add's popover opens within the modal so its spells can be picked", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog();
    renderSheet(
      <Dialog isOpen onClose={() => {}} title="Neris Voss sheet">
        <PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="compact" /></PcCatalogAdapterContext.Provider>
      </Dialog>,
      { sheet: nerisVoss },
    );
    await user.click(within(block("Wizard")).getByRole("button", { name: "Quick add spell to Wizard" }));
    const modal = screen.getByRole("dialog", { name: "Neris Voss sheet" });
    expect(within(modal).getByRole("dialog", { name: "Add spell to Wizard" })).toBeInTheDocument();
  });

  test("Edit spells sections spells by level and filters them with its search input", async () => {
    const user = userEvent.setup();
    renderSpells();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    expect(within(editor).getAllByRole("heading", { name: "Cantrips" }).length).toBeGreaterThan(0);
    expect(within(editor).getAllByRole("heading", { name: "Level 1" }).length).toBeGreaterThan(0);
    await user.type(within(editor).getByRole("searchbox", { name: "Filter spells in editor" }), "misty");
    expect(within(editor).getByText("Misty Step")).toBeInTheDocument();
    expect(within(editor).queryByText("Shield")).not.toBeInTheDocument();
  });
});

describe("Class spell lists (design §6, §7)", () => {
  function renderRuneguard() {
    const catalog = createFakeCatalog({ spellLists: { [RUNE_IDS.runeguard]: [104] } });
    const result = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>,
      { sheet: runeguardTamsin },
    );
    return { ...result, catalog };
  }

  test("quick add on a class's source searches the class's list, and All spells leaves it", async () => {
    const user = userEvent.setup();
    const { catalog } = renderRuneguard();
    await user.click(within(block("Runeguard")).getByRole("button", { name: "Quick add spell to Runeguard" }));
    const popover = screen.getByRole("dialog", { name: "Add spell to Runeguard" });
    await user.type(within(popover).getByRole("searchbox", { name: "Search catalog to add to Runeguard" }), "s");
    expect(await within(popover).findByRole("option", { name: /Shield/ })).toBeInTheDocument();
    expect(within(popover).queryByRole("option", { name: /Misty Step/ })).not.toBeInTheDocument();
    expect(catalog.calls.spellSearches.at(-1)).toMatchObject({ q: "s", listOptionId: RUNE_IDS.runeguard });

    await user.click(within(popover).getByRole("checkbox", { name: "All spells" }));
    expect(await within(popover).findByRole("option", { name: /Misty Step/ })).toBeInTheDocument();
    expect(catalog.calls.spellSearches.at(-1)?.listOptionId).toBeUndefined();
    expect(catalog.calls.spellSearches.at(-1)?.listOwners).toBeUndefined();
  });

  test("both class searches use the casting subclass and current background", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const entry = build.classes[0];
    const sheet = reprojectSheet(runeguardTamsin, { build: {
      ...build, background: { name: "Lorehold", catalogId: 982, choices: [] },
      classes: [{ ...entry, subclass: { name: "Knight", catalogId: 981, choices: [] }, rules: { subclassSpellcasting: entry.rules!.spellcasting } }],
    } });
    const catalog = createFakeCatalog({
      spellLists: { [981]: [104] },
      expandedSpells: query => query.listOwners?.some(owner => owner.kind === "background" && owner.optionId === 982 && owner.classLevel === 3) ? [105] : [],
    });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: "Quick add spell to Runeguard" }));
    await user.type(screen.getByRole("searchbox", { name: /Search catalog to add/ }), "s");
    expect(await screen.findByRole("option", { name: /Misty Step/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Shield/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /Magic Missile/ })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    await user.click(screen.getByRole("button", { name: "+ Add custom source" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "For class" }), "Runeguard");
    await user.type(screen.getByRole("combobox", { name: "Find a catalog spell" }), "s");
    expect(await screen.findByRole("option", { name: /Misty Step/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Shield/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /Magic Missile/ })).toBeNull();
  });

  test("a spell quick-added to a class that prepares, before its source holds any, can be prepared", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRuneguard();
    await user.click(within(block("Runeguard")).getByRole("button", { name: "Quick add spell to Runeguard" }));
    const popover = screen.getByRole("dialog", { name: "Add spell to Runeguard" });
    await user.type(within(popover).getByRole("searchbox", { name: "Search catalog to add to Runeguard" }), "s");
    await user.click(await within(popover).findByRole("option", { name: /Shield/ }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.spellSources[0].spells).toEqual([expect.objectContaining({ name: "Shield", availability: "preparable" })]);
  });

  test("a spell quick-added to a class known by name that prepares, before its source holds any, can be prepared", async () => {
    const user = userEvent.setup();
    const cleric = "class-cleric" as PcBuild["classes"][number]["id"];
    const sourceId = "source-cleric" as PcBuild["spellSources"][number]["id"];
    const sheet = reprojectSheet(emptyCaster, { build: {
      ...emptyCaster.build, startingClassId: cleric,
      levels: [{ level: 1, classId: cleric, spells: [] }],
      classes: [{ id: cleric, origin: { name: "Cleric" }, level: 1, hitDie: 8, rulesClass: "cleric" }],
      spellSources: [{ id: sourceId, origin: { name: "Cleric" }, classId: cleric, spells: [] }],
    } });
    const { recorder } = renderSpells(sheet);
    await user.click(within(block("Cleric")).getByRole("button", { name: "Quick add spell to Cleric" }));
    const popover = screen.getByRole("dialog", { name: "Add spell to Cleric" });
    await user.type(within(popover).getByRole("searchbox", { name: "Search catalog to add to Cleric" }), "shield");
    await user.click(await within(popover).findByRole("option", { name: /Shield/ }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.spellSources[0].spells).toEqual([expect.objectContaining({ name: "Shield", availability: "preparable" })]);
  });

  test("a new source for a class carries the class's ID instead of an ability", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRuneguard();
    await user.click(screen.getByRole("button", { name: "Edit spells" }));
    const editor = screen.getByRole("region", { name: "Edit spell list" });
    await user.click(within(editor).getByRole("button", { name: "+ Add custom source" }));
    await user.type(within(editor).getByRole("textbox", { name: "Custom source name" }), "Rune Rites");
    await user.selectOptions(within(editor).getByRole("combobox", { name: "For class" }), "Runeguard");
    expect(within(editor).queryByRole("combobox", { name: "Casting ability" })).not.toBeInTheDocument();
    await user.click(within(within(editor).getByRole("group", { name: "Add mode" })).getByRole("button", { name: "Custom" }));
    await user.type(within(editor).getByRole("textbox", { name: "Spell name" }), "Stone Word");
    await user.click(within(editor).getByRole("button", { name: "Add custom spell" }));
    await user.click(within(editor).getByRole("button", { name: "Save spell list" }));

    expect(recorder.saves).toHaveLength(1);
    const added = recorder.saves[0].build.spellSources.at(-1);
    expect(added).toMatchObject({ origin: { name: "Rune Rites" }, classId: RUNE_IDS.classId, spells: [{ name: "Stone Word" }] });
    expect(added && "ability" in added).toBe(false);
  });
});

test("clearing the lineage removes its results from an open class search", async () => {
  const user = userEvent.setup();
  const { build } = runeguardTamsin;
  const species = { name: "Dwarf", catalogId: 801, choices: [
    { key: "lineage", selections: [{ key: "pick", label: "Mark of Warding", catalogId: 802 }] },
  ] };
  const catalog = createFakeCatalog({
    spellLists: { [RUNE_IDS.runeguard]: [104] },
    expandedSpells: query => query.listOwners?.some(owner => owner.kind === "lineage" && owner.speciesId === 801 && owner.optionId === 802) ? [105] : [],
  });
  let refresh!: () => Promise<void>;
  renderSheet(adapter => {
    refresh = adapter.refresh;
    return <PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>;
  }, {
    sheet: reprojectSheet(runeguardTamsin, { build: { ...build, species } }),
    refresh: () => reprojectSheet(runeguardTamsin, { build: { ...build, species: { ...species, choices: [] } } }),
  });
  await user.click(screen.getByRole("button", { name: "Quick add spell to Runeguard" }));
  await user.type(screen.getByRole("searchbox", { name: /Search catalog to add/ }), "s");
  expect(await screen.findByRole("option", { name: /Misty Step/ })).toBeVisible();
  await act(refresh);
  expect(screen.getByRole("option", { name: /Shield/ })).toBeVisible();
  expect(screen.queryByRole("option", { name: /Misty Step/ })).toBeNull();
  expect(catalog.calls.spellSearches.at(-1)?.listOwners).toEqual([{ kind: "class", optionId: RUNE_IDS.runeguard, classLevel: 3 }]);
});

describe("Casting from a protected grant", () => {
  test.each([
    ["shadow", "Sorcery Points × 3", "6 of 6 left"],
    ["monk", "Focus Points × 1", "3 of 3 left"],
  ] as const)("%s shows the full price and sends only the resource identity", async (key, price, balance) => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture(key);
    const { recorder } = renderSpells(sheet);
    const spell = sheet.calculated.spells[0];
    const trigger = screen.getByRole("button", { name: `Cast ${spell.name}` });
    trigger.focus();
    await user.keyboard("{Enter}");
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices).toHaveLength(1);
    expect(choices[0]).toHaveFocus();
    expect(choices[0]).toHaveTextContent(price);
    expect(choices[0]).toHaveTextContent(balance);
    await user.keyboard("{Enter}");
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "resource", poolId: "points" },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    }]);
    expect(trigger).toHaveFocus();
  });

  test("a spell that takes a Pact Magic slot and its use shows both, and says which one is missing", async () => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture("fates");
    const poolId = sheet.calculated.spells[0].rights!.poolId!;
    const { recorder } = renderSpells(sheet);
    expect(screen.queryByText("Free")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cast Bane" }));
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices.map(button => button.textContent)).toEqual(["Pact Magic (level 2) and 1 use 2 of 2 left · use 1 of 1 left · long rest"]);
    await user.click(choices[0]);
    expect(recorder.runs).toEqual([expect.objectContaining({ payment: { kind: "slot", poolId: "pact:caster" } })]);
    const unavailable = (spent: PcSheet["play"]["spent"]) => {
      const next = reprojectSheet(sheet, { play: { ...sheet.play, spent } });
      return castUnavailable(next, next.calculated.spells[0]);
    };
    expect(unavailable({ [poolId]: 1 })).toBe("Spent · long rest");
    expect(unavailable({ ["pact:caster" as PcPoolId]: 2 })).toBe("No slot left");
  });

  test("one ready copy offers the class's free and slot casts while another source keeps its own spell", async () => {
    const user = userEvent.setup();
    const fixture = pcCastingFixture("rote");
    const [source] = fixture.build.spellSources;
    const free = { ...source.spells[0], spellId: 41 };
    const plain: PcSpell = { id: "always" as PcSpellId, name: "Shield", level: 1, spellId: 41, availability: "alwaysPrepared" };
    const book: PcSpell = { ...plain, id: "book" as PcSpellId, availability: "preparable", inSpellbook: true };
    const separate = { ...book, id: "other-book" as PcSpellId };
    const sheet = reprojectSheet(fixture, {
      build: { ...fixture.build, spellSources: [
        { ...source, spells: [book, plain, free] },
        { id: "other" as PcSpellSourceId, origin: { name: "Independent" }, spells: [separate], ability: "cha" },
      ] },
      play: { ...fixture.play, preparedSpellIds: [book.id, separate.id] },
    });
    const entries = actionEntries(sheet, []).flatMap(row => row.kind === "spell" ? [row.spell.id] : []);
    expect(entries).toEqual([free.id, separate.id]);
    expect(sheet.calculated.spellPreparation.map(row => row.count)).toEqual([0, 1]);
    renderSpells(sheet);
    const own = within(block(source.origin.name));
    expect(own.getAllByText("Shield")).toHaveLength(1);
    expect(within(block("Independent")).getByText("Shield")).toBeVisible();
    await user.click(own.getByRole("button", { name: "Cast Shield" }));
    const payments = castChoices(screen.getByRole("dialog")).map(button => button.textContent);
    expect(payments.some(label => /at will/i.test(label))).toBe(true);
    expect(payments.some(label => /slot/i.test(label))).toBe(true);
  });

  test("a mastered 2014 spell says it needs preparing, and is cast at will once its book entry is prepared", async () => {
    const user = userEvent.setup();
    const fixture = pcCastingFixture("mastery");
    const [source] = fixture.build.spellSources;
    const entry = { id: "entry" as PcSpellId, name: "Shield", level: 1, spellId: 41, availability: "preparable" as const, inSpellbook: true };
    const sheet = reprojectSheet(fixture, { build: { ...fixture.build, spellSources: [{ ...source, spells: [{ ...source.spells[0], spellId: 41 }, entry] }] } });
    const { unmount } = renderSpells(sheet);
    expect(screen.getByText("At will while prepared")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cast Shield" })).toBeNull();
    unmount();

    const ready = reprojectSheet(sheet, { play: { ...sheet.play, preparedSpellIds: [entry.id] } });
    const { recorder } = renderSpells(ready);
    expect(screen.queryByText("At will while prepared")).toBeNull();
    for (const button of screen.getAllByRole("button", { name: "Cast Shield" })) {
      await user.click(button);
      const [first] = castChoices(screen.getByRole("dialog"));
      if (/at will/i.test(first.textContent)) await user.click(first);
      else await user.keyboard("{Escape}");
    }
    expect(recorder.runs).toEqual([expect.objectContaining({ kind: "cast", spellId: source.spells[0].id, payment: { kind: "atWill" } })]);
  });

  test("a counter the player made manual pays for no granted spell, and the row says so", () => {
    const sheet = pcCastingFixture("monk");
    const manual = { ...sheet.build.pools[0], capacity: 3 };
    delete manual.scaling;
    renderSpells(reprojectSheet(sheet, { build: { ...sheet.build, pools: [manual] } }));
    expect(screen.getByText("No linked counter pays for this")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cast Darkness/ })).toBeNull();
  });

  test("two points cannot pay three, even with slots available", () => {
    const sheet = pcCastingFixture("shadow");
    renderSpells(reprojectSheet(sheet, { play: { ...sheet.play, spent: { [sheet.calculated.spells[0].rights!.poolId!]: 4 } } }));
    expect(screen.getByText(/Needs 3 Sorcery Points.*2 left/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cast Summon Beast/ })).toBeNull();
  });

  test("Guardian's Augury cannot use ritual and exhausts Clairvoyance too", async () => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture("guardian");
    const { recorder } = renderSpells(sheet);
    expect(screen.getByRole("button", { name: "Cast Clairvoyance" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Cast Augury" }));
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices).toHaveLength(1);
    expect(choices[0]).toHaveTextContent(/1 of 1 left.*short or long rest/);
    await user.click(choices[0]);
    expect(recorder.runs[0]).toMatchObject({ payment: { kind: "freeUse", poolId: sheet.calculated.spells[0].rights!.poolId } });
    expect(screen.getAllByText(/Spent.*short or long rest/)).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Cast Clairvoyance" })).toBeNull();
  });

  test.each([
    ["wild", "Cast Beast Sense as ritual", ["Ritual, no slot"], 0, { kind: "ritual" }],
    ["chain", "Cast Find Familiar", ["Magic action, no slot", "Ritual, no slot"], 0, { kind: "atWill" }],
    ["chain", "Cast Find Familiar", ["Magic action, no slot", "Ritual, no slot"], 1, { kind: "ritual" }],
    ["shadows", "Cast Mage Armor", ["At will"], 0, { kind: "atWill" }],
  ] as const)("%s offers only its printed modes and pays choice $3", async (key, name, labels, index, payment) => {
    const user = userEvent.setup();
    const { recorder } = renderSpells(pcCastingFixture(key));
    await user.click(screen.getByRole("button", { name }));
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices.map(button => button.textContent?.trim())).toEqual(labels);
    await user.click(choices[index]);
    expect(recorder.runs).toEqual([expect.objectContaining({ payment })]);
  });

  test("a free use above the spell's own level names the level it casts at", async () => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture("gnome");
    sheet.build.spellSources[0].spells[0].castLevel = 2;
    renderSpells(sheet);
    await user.click(screen.getByRole("button", { name: "Cast Speak with Animals" }));
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices.map(button => button.textContent)).toEqual([
      expect.stringMatching(/^Ritual/), expect.stringMatching(/^Level 2 free use · Speak with Animals/), expect.stringMatching(/^Level 1 slot/), expect.stringMatching(/^Level 2 slot/),
    ]);
  });

  test("Forest Gnome can choose ritual, free use, a slot or an upcast independently", async () => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture("gnome");
    const { recorder } = renderSpells(sheet);
    for (const [index, label] of [/Ritual/, /Free use/, /Level 1 slot/, /Level 2 slot/].entries()) {
      await user.click(screen.getByRole("button", { name: "Cast Speak with Animals" }));
      const choices = castChoices(screen.getByRole("dialog"));
      expect(choices).toHaveLength(4);
      expect(choices[index]).toHaveTextContent(label);
      await user.click(choices[index]);
    }
    expect(recorder.runs.map(command => command.kind === "cast" && command.payment)).toEqual([
      { kind: "ritual" }, { kind: "freeUse", poolId: sheet.calculated.spells[0].rights!.poolId },
      { kind: "slot", poolId: "slot:1" }, { kind: "slot", poolId: "slot:2" },
    ]);
  });

  test("a hidden grant still offers its projected cast and predicts the last point", async () => {
    const user = userEvent.setup();
    const sheet = pcCastingFixture("monk");
    sheet.build.features[0].source = { name: "Shadow Arts" };
    sheet.build.spellSources[0].origin = { name: "Shadow Arts" };
    const spell = sheet.calculated.spells[0];
    const poolId = spell.rights!.poolId!;
    const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
    const last = predictSheet(sheet, [{ build: () => ({ kind: "correctPool", poolId, amount: 1, expected }) }]);
    const { recorder } = renderSpells(last);
    await user.click(screen.getByRole("button", { name: "Cast Darkness" }));
    const choices = castChoices(screen.getByRole("dialog"));
    expect(choices).toHaveLength(1);
    expect(choices[0]).toHaveTextContent(/Focus Points × 1.*1 of 3 left/);
    await user.click(choices[0]);
    const command = {
      kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "resource", poolId }, expected,
    } as const;
    expect(recorder.runs).toEqual([command]);
    const predicted = predictSheet(last, [{ build: () => command }]);
    expect(predicted.calculated.pools.find(pool => pool.id === poolId)?.current).toBe(0);
    expect(predictSheet(predicted, [{ build: () => command }])).toBe(predicted);
    expect(predicted.calculated.spells[0]).toMatchObject({ eligible: true, rights: spell.rights });
    expect(predicted.build.features[0].source).toEqual({ name: "Shadow Arts" });
  });
});

test("saving an independent copy leaves the granted spell and its payment intact", async () => {
  const user = userEvent.setup();
  const sheet = pcCastingFixture("monk");
  sheet.build.levels = [1, 2, 3].map(level => ({ level, classId: sheet.build.classes[0].id, spells: [] }));
  const { recorder } = renderSpells(sheet);
  await user.click(screen.getByRole("button", { name: "Edit spells" }));
  const editor = within(screen.getByRole("region", { name: "Edit spell list" }));
  expect(editor.queryByRole("button", { name: "Edit Darkness" })).toBeNull();
  await user.click(editor.getByRole("button", { name: "Add custom spell to Shadow Arts" }));
  await user.type(editor.getByRole("textbox", { name: "Spell name" }), "Darkness");
  await user.click(editor.getByRole("button", { name: "Add custom spell" }));
  await user.click(editor.getByRole("button", { name: "Save spell list" }));
  expect(screen.queryAllByRole("alert").map(entry => entry.textContent)).toEqual([]);
  const [grant, copy] = recorder.saves[0].build.spellSources[0].spells;
  expect(grant).toEqual(sheet.build.spellSources[0].spells[0]);
  expect(copy.name).toBe(grant.name);
  expect(copy.binding).toBeUndefined();
});

test("the player's encounter sheet leads with flat slot balances and keeps a disabled Cast once they are spent", () => {
  const spent = reprojectSheet(nerisVoss, {
    play: {
      ...nerisVoss.play,
      spent: Object.fromEntries(nerisVoss.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact").map(pool => [pool.id, pool.capacity])),
    },
  });
  renderSheet(
    <PlayerReaderContext.Provider value>
      <PcCatalogAdapterContext.Provider value={createFakeCatalog().adapter}>
        <SpellsTab layout="compact" />
      </PcCatalogAdapterContext.Provider>
    </PlayerReaderContext.Provider>,
    { sheet: spent },
  );
  const slots = screen.getByRole("region", { name: "Spell slots" });
  expect(within(slots).getAllByRole("status")[0]).toHaveTextContent(/^0 \/ \d+$/);
  expect(screen.getAllByText("No slots").length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: /^Cast / }).some(button => (button as HTMLButtonElement).disabled)).toBe(true);
});

// C9-1: the class's catalog record says what may be replaced, and a line with a level waits for it (XPHB p. 167).
describe("What may be replaced", () => {
  const changes = [{ text: "After a Long Rest, change any prepared spells and one cantrip." }, { text: "After a Short Rest, change one prepared spell.", level: 5 }];
  const [rest, shortRest] = changes.map(line => line.text);

  function renderAt(level: number, spellChanges?: typeof changes, patch: Partial<PcClass> = {}) {
    const catalog = createFakeCatalog({ options: runeguardCatalog().map(option => option.id === RUNE_IDS.runeguard
      ? { ...option, metadata: { ...option.metadata, spellChanges } } : option) });
    const { build } = runeguardTamsin;
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="compact" /></PcCatalogAdapterContext.Provider>,
      { sheet: reprojectSheet(runeguardTamsin, { build: { ...build, classes: [{ ...build.classes[0], level, ...patch }] } }) });
    return catalog;
  }

  test("shows the lines the class level has reached", async () => {
    renderAt(5, changes);
    expect(await within(block("Runeguard")).findByText(`${rest} ${shortRest}`)).toBeInTheDocument();
  });

  test("leaves out a later feature's line below its level", async () => {
    renderAt(4, changes);
    expect(await within(block("Runeguard")).findByText(rest)).toBeInTheDocument();
    expect(screen.queryByText(shortRest, { exact: false })).not.toBeInTheDocument();
  });

  test("reads the class's record where the class is saved without rules", async () => {
    renderAt(4, changes, { rules: undefined });
    expect(await within(block("Runeguard")).findByText(rest)).toBeInTheDocument();
  });

  test("shows nothing for a record without a line", async () => {
    const catalog = renderAt(5);
    await waitFor(() => expect(catalog.calls.details).toContain(RUNE_IDS.runeguard));
    expect(screen.queryByText(/Long Rest/)).not.toBeInTheDocument();
  });
});
