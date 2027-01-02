import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, test } from "vitest";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { PcCatalogOptionAuthoring, PcCatalogOptionDetail, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { useCompendiumUrl } from "../../../hooks/useCompendiumUrl.js";
import { PcCatalogAdapterContext, type PcCatalogLifecycle } from "../../pcSheet/catalogAdapter.js";
import { OptionLibrary } from "../../pcSheet/features/OptionLibrary.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog, spellSummary, type FakeCatalogOptions } from "../../pcSheet/testSupport/catalogFixtures.js";
import { runeWarden } from "./model/optionDraft.fixtures.js";
import { dropOptionSlot } from "./optionDraftStore.js";

const WARDEN = 90;

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  dropOptionSlot();
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [] })));
});

/** The Compendium's side: the URL owns the selection, and the section shows only on its tab. */
function Host() {
  const { section, selection, select, showSection } = useCompendiumUrl(true);
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="URL">{location.search}</output>
      <button type="button" onClick={() => showSection("spells")}>Spells tab</button>
      <button type="button" onClick={() => showSection("options")}>Options tab</button>
      <button type="button" onClick={() => void navigate(-1)}>Back in history</button>
      {section === "options" && <OptionLibrary mode="library" layout="wide" selectedId={selection.options} onSelect={id => select("options", id)} />}
    </>
  );
}

const stored = (authoring: PcCatalogOptionAuthoring): PcCatalogOptionDetail => {
  const { kind, name, source, sections } = authoring;
  return { id: WARDEN, revision: 1, kind, name, source, origin: "edited", metadata: {}, choices: [], references: [], sections, authoring };
};

async function open(
  route: string, options: FakeCatalogOptions = {}, authoring: PcCatalogOptionAuthoring = runeWarden(), lifecycle?: PcCatalogLifecycle,
) {
  const catalog = createFakeCatalog({
    gm: true,
    options: [...catalogOptions(), stored(authoring)],
    ...options,
  });
  catalog.adapter.lifecycle = lifecycle;
  const user = userEvent.setup();
  renderWithProviders(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Host /></PcCatalogAdapterContext.Provider>,
    { user: testUser(), campaigns: [testCampaign()], route },
  );
  await screen.findByRole("textbox", { name: "Name" });
  return { catalog, user };
}

const field = (name: string | RegExp) => screen.getByRole("textbox", { name });
const pick = (name: string | RegExp) => screen.getByRole("combobox", { name });
const group = (name: string) => within(screen.getByRole("group", { name }));
const save = (user: UserEvent) => user.click(screen.getByRole("button", { name: "Save" }));
const retype = async (user: UserEvent, control: HTMLElement, text: string) => {
  await user.clear(control);
  await user.type(control, `${text}{Enter}`);
};
const url = () => screen.getByRole("status", { name: "URL" }).textContent;

describe("Option editor", () => {
  const cost = { resourceKey: "superiority-dice", amount: 1 };
  const maneuver = (consumes: typeof cost[]): PcCatalogOptionAuthoring => ({
    kind: "optionalFeature", name: "Ambush", source: "XPHB", sections: [{ text: "Roll a die." }],
    choices: [], references: [], metadata: { consumes },
  });
  const shortcut = () => screen.getByRole("button", { name: "Costs one Superiority Die" });

  test("a new maneuver saves the imported one-die cost", async () => {
    const { user, catalog } = await open("/compendium?option=new");
    await user.selectOptions(group("Identity").getByRole("combobox", { name: "Kind" }), "optionalFeature");
    await user.type(field("Name"), "Feint");
    await user.type(field("Section 1 text"), "Roll a die.");
    await user.click(shortcut());
    await save(user);
    expect(catalog.calls.creates[0]?.metadata).toEqual({ consumes: [cost] });
  });

  test("renaming an imported maneuver keeps its one-die cost until explicitly removed", async () => {
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, maneuver([cost]));
    expect(shortcut()).toHaveAttribute("aria-pressed", "true");
    await user.click(shortcut());
    expect(shortcut()).toHaveAttribute("aria-pressed", "false");
    await user.click(shortcut());
    await retype(user, field("Name"), "Feint");
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata).toEqual({ consumes: [cost] });
  });

  test("removing the one-die cost leaves a differently keyed pool with the same label alone", async () => {
    const authoring = maneuver([cost]);
    const resources = [{ key: "legacy", label: "Superiority Dice", capacity: { kind: "fixed" as const, amount: 2 }, recovery: [] }];
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      ...authoring, metadata: { ...authoring.metadata, resources },
    });
    await user.click(shortcut());
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata).toStrictEqual({ resources });
  });

  test.each([
    [{ resourceKey: "focus", amount: 1 }], [{ ...cost, amount: 2 }], [cost, { resourceKey: "focus", amount: 1 }],
  ])("an existing incompatible cost cannot be overwritten (%#)", async (...consumes) => {
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, maneuver(consumes));
    expect(shortcut()).toBeDisabled();
    await retype(user, field("Name"), "Feint");
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata).toEqual({ consumes });
  });

  test("a feature's use is built with the parts of a spell's cast, its own price and the printed dice", async () => {
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "classFeature", name: "Inner Breath", source: "TEST", sections: [{ text: "Breathe." }], choices: [], references: [],
      metadata: { resources: [{ key: "breath", label: "Breath", capacity: { kind: "fixed", amount: 2 }, recovery: [] }] },
    });
    await user.type(field("Add a use"), "Mend{Enter}");
    const mend = group("Mend");
    await user.type(mend.getByRole("textbox", { name: "Mend requires feature" }), "Training");
    await user.selectOptions(mend.getByRole("combobox", { name: "Mend takes" }), "bonus action");
    await retype(user, mend.getByRole("combobox", { name: "Mend counter" }), "breath");
    await retype(user, mend.getByRole("textbox", { name: "Mend price" }), "2");
    await user.click(mend.getByRole("button", { name: "+ healing" }));
    const step = within(screen.getByRole("dialog"));
    await user.selectOptions(step.getByRole("combobox", { name: "Targets" }), "Self");
    await user.type(step.getByRole("combobox", { name: "Healing" }), "2d8 + modifier");
    // A feature has no slots to grow with, and no modifier of its own.
    expect(step.queryByText(/per slot level|at levels/)).toBeNull();
    await user.click(step.getByRole("button", { name: "Done" }));
    expect(step.getByRole("combobox", { name: "Healing" })).toBeInvalid();
    await user.clear(step.getByRole("combobox", { name: "Healing" }));
    await user.type(step.getByRole("combobox", { name: "Healing" }), "printed");
    await user.click(step.getByRole("button", { name: "Done" }));
    expect(mend.getByText("Self · Heals printed amount Hit Points")).toBeVisible();
    expect(mend.getByRole("note")).toHaveTextContent("The card prints no dice. Enter them under Feature dice.");
    await user.click(mend.getByRole("button", { name: "+ what it leaves" }));
    const effect = within(screen.getByRole("dialog"));
    await user.click(effect.getByRole("checkbox", { name: /dice of the feature’s card/ }));
    expect(effect.queryByRole("heading", { name: "Higher slots" })).toBeNull();
    await user.click(effect.getByRole("button", { name: "Done" }));
    await user.type(mend.getByRole("textbox", { name: "Mend is one at a time as" }), "mend");
    await user.click(mend.getByRole("button", { name: "+ note for the table" }));
    await user.type(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Note" }), "Once.");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.uses).toEqual([{ key: "mend", name: "Mend", requiresFeature: "Training", timing: "bonus action", cost: { pool: "breath", amount: 2 },
      steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }],
      effect: { duration: { kind: "manual" }, shows: "printed" }, single: "mend", note: "Once." }]);
  });

  test("a use can be priced by what it does, allowed once per turn, and reach whom the use it goes with landed on", async () => {
    const steps: FeatureUse["steps"] = [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions: ["poisoned"] }] }];
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "classFeature", name: "Warm Hands", source: "TEST", sections: [{ text: "Touch." }], choices: [], references: [],
      metadata: { resources: [{ key: "warmth", label: "Warmth", capacity: { kind: "fixed", amount: 9 }, recovery: [] }],
        uses: [{ key: "touch", name: "Touch", cost: { pool: "warmth", amount: 1 }, steps }] },
    });
    const touch = group("Touch");
    await user.selectOptions(touch.getByRole("combobox", { name: "Touch is priced" }), "by what it does");
    await retype(user, touch.getByRole("textbox", { name: "Touch price for each condition ended" }), "5");
    await user.click(touch.getByRole("button", { name: "Touch can be used once per turn" }));
    await user.type(field("Add a use"), "Glow{Enter}");
    const glow = group("Glow");
    await retype(user, glow.getByRole("combobox", { name: "Glow goes with" }), "touch");
    await user.click(glow.getByRole("button", { name: "+ healing" }));
    const step = within(screen.getByRole("dialog"));
    await user.selectOptions(step.getByRole("combobox", { name: "Targets" }), "Those the main use lands on");
    await user.type(step.getByRole("combobox", { name: "Healing" }), "3");
    await user.click(step.getByRole("button", { name: "Done" }));
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.uses).toEqual([{ key: "touch", name: "Touch", limit: "turn", cost: { pool: "warmth", per: { hp: 1, condition: 5 } }, steps },
      { key: "glow", name: "Glow", with: "touch", steps: [{ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "heal", amount: { flat: { base: 3 } } }] }] }]);
  });

  test("a use that takes a spell slot says so, and keeps it through an edit", async () => {
    const smite = { key: "smite", name: "Smite", slot: { kind: "pact" }, steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null,
      results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 2, sides: 8, perLevel: 1 } } }] }] } as const;
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "classFeature", name: "Warm Hands", source: "TEST", sections: [{ text: "Touch." }], choices: [], references: [], metadata: { uses: [structuredClone(smite) as never] },
    });
    expect(group("Smite").getByText("Takes a Pact Magic slot.")).toBeVisible();
    await user.click(group("Smite").getByRole("button", { name: "Smite takes concentration" }));
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.uses).toEqual([{ ...smite, concentration: true }]);
  });

  test("a homebrew amount follows the level of the class and a modifier", async () => {
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "classFeature", name: "Warm Hands", source: "TEST", sections: [{ text: "Touch." }], choices: [], references: [], metadata: { uses: [{ key: "glow", name: "Glow", steps: [] }] },
    });
    await user.click(group("Glow").getByRole("button", { name: "+ healing" }));
    const step = within(screen.getByRole("dialog")), healing = step.getByRole("combobox", { name: "Healing" });
    await user.type(healing, "1d6 + half levels");
    await user.click(step.getByRole("button", { name: "Done" }));
    expect(healing).toBeInvalid();
    await user.type(healing, "{Backspace} + wis");
    await user.click(step.getByRole("button", { name: "Done" }));
    expect(group("Glow").getByText("1 creature · Heals 1d6 + half class level + Wisdom modifier Hit Points")).toBeVisible();
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.uses).toEqual([{ key: "glow", name: "Glow", steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null,
      results: [{ on: "always", kind: "heal", amount: { dice: { base: 1, sides: 6 }, plus: [{ of: "classLevel", times: 0.5 }, { of: "wis" }] } }] }] }]);
  });

  test("a use with a save lacks its DC until the feature has an ability for it, and the card's other numbers stay", async () => {
    const steps: FeatureUse["steps"] = [{ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "damage", amount: { flat: { base: 5 } }, damageTypes: ["psychic"] }] }];
    const number = { kind: "number" as const, by: "classLevel" as const, steps: [{ level: 1, value: 2 }] };
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "classFeature", name: "Dread Word", source: "TEST", sections: [{ text: "Speak." }], choices: [], references: [],
      metadata: { featureValues: [number], uses: [{ key: "word", name: "Word", steps }] },
    });
    expect(group("Word").getByRole("note")).toHaveTextContent(/no DC/);
    await user.click(screen.getByRole("button", { name: "Wisdom Save DC" }));
    expect(group("Word").queryByRole("note")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save DC is the class’s spell save DC" }));
    await user.click(screen.getByRole("button", { name: "Strength Attack bonus" }));
    await user.click(screen.getByRole("button", { name: "Dexterity Attack bonus" }));
    await user.click(screen.getByRole("button", { name: "Strength Attack bonus" }));
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.featureValues).toEqual([number, { kind: "dc", spell: true, abilities: ["wis"] }, { kind: "attack", abilities: ["dex"] }]);
  });

  test("a DC whose last ability is taken off keeps its other fields for the next one, and is left out on save", async () => {
    const shroud = { kind: "dc" as const, label: "Necrotic Shroud", from: 3, answeredBy: "ability", abilities: ["cha" as const] };
    const breath = { kind: "dc" as const, label: "Breath", abilities: ["con" as const] };
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      kind: "species", name: "Revelation", source: "TEST", sections: [{ text: "Reveal." }], choices: [], references: [],
      metadata: { featureValues: [shroud, breath] },
    });
    const toggle = (ability: string) => screen.getByRole("button", { name: `${ability} Necrotic Shroud Save DC` });
    await user.click(toggle("Charisma"));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(toggle("Charisma")).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle("Charisma"));
    await user.click(toggle("Wisdom"));
    await user.click(screen.getByRole("button", { name: "Constitution Breath Save DC" }));
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.featureValues).toEqual([{ ...shroud, abilities: ["wis"] }]);
  });

  test("renaming the preset retains its key and refuses a second copy", async () => {
    const { user, catalog } = await open("/compendium?option=new");
    await user.type(field("Name"), "Tactics");
    await user.type(field("Section 1 text"), "Gain dice.");
    await user.selectOptions(pick("Resource preset"), "Superiority Dice");
    await retype(user, field("Resource name"), "Tactic dice");
    await user.selectOptions(pick("Resource preset"), "Superiority Dice");
    expect(screen.getByText("This option already has a Superiority Dice resource.")).toBeInTheDocument();
    await user.type(field("Add a resource"), "Superiority Dice{Enter}");
    expect(screen.getByText("This option already has a Superiority Dice resource.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await save(user);
    expect(catalog.calls.creates[0]?.metadata?.resources).toEqual([
      expect.objectContaining({ key: "superiority-dice", label: "Tactic dice" }),
    ]);
  });

  test("the Source field lists every registered source when it gets focus, also while it holds text", async () => {
    const source = (code: string, name: string) => ({ code, name, kind: code === "homebrew" ? "homebrew" : "official", edition: null, createdAt: "2026-01-01T00:00:00Z" });
    server.use(http.get("/api/dnd5e/sources", () => json({ sources: [source("homebrew", "homebrew"), source("XPHB", "Player's Handbook (2024)")] })));
    const { user } = await open("/compendium?option=new");
    const sourceBox = pick("Source");
    expect(sourceBox).toHaveValue("homebrew");
    await waitFor(() => {
      sourceBox.blur();
      sourceBox.focus();
      expect(screen.getByRole("option", { name: "Player's Handbook (2024) (XPHB)" })).toBeVisible();
    });
    expect(screen.getByRole("option", { name: "homebrew" })).toBeVisible();
    await user.keyboard("{Escape}");
  });

  test("a d12 half caster with a formula resource sends the rules as entered", async () => {
    const { catalog, user } = await open("/compendium?option=new");
    await user.selectOptions(group("Identity").getByRole("combobox", { name: "Kind" }), "Class");
    await user.type(field("Name"), "Runeguard");
    await user.type(field("Section 1 text"), "Carves runes.");
    await user.selectOptions(pick("Hit die"), "d12");
    await user.click(screen.getByRole("button", { name: "Strength saving throw" }));
    await user.click(screen.getByRole("button", { name: "Constitution saving throw" }));
    await user.type(pick("Add a starting armor proficiency"), "Shields{Enter}");
    await user.selectOptions(pick("Spellcasting progression"), "half caster");
    await user.selectOptions(pick("Spellcasting ability"), "Wisdom");
    await user.click(screen.getByRole("button", { name: "Fill Prepared spells from formula" }));
    await user.click(screen.getByRole("button", { name: "Fill 20 levels" }));

    await user.type(field("Add a resource"), "Rune Power{Enter}");
    const power = group("Rune Power");
    await user.selectOptions(power.getByRole("combobox", { name: "Rune Power uses from" }), "a formula");
    await retype(user, power.getByRole("combobox", { name: "Rune Power factor" }), "0.33");
    await retype(user, power.getByRole("textbox", { name: "Rune Power minimum" }), "1");
    await user.selectOptions(power.getByRole("combobox", { name: "Rune Power preview level" }), "9");
    expect(power.getByRole("status")).toHaveTextContent("3");
    await save(user);

    expect(catalog.calls.creates).toEqual([{
      kind: "class", name: "Runeguard", source: "homebrew", sections: [{ text: "Carves runes." }], choices: [], references: [],
      placement: { campaignIds: [1], hidden: true },
      metadata: {
        hitDie: { count: 1, faces: 12 },
        savingThrows: ["str", "con"],
        startingProficiencies: [{ kind: "armor", value: "shields", label: "Shields" }],
        spellcasting: {
          progression: "half", ability: "wis", preparation: "prepared",
          countByLevel: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10],
        },
        resources: [{ key: "rune-power", label: "Rune Power", capacity: { kind: "formula", by: "classLevel", factor: 1 / 3, minimum: 1 }, recovery: [{ on: "long", kind: "all" }] }],
      },
    }]);
  });

  test("a GM can author optional recoveries at combat start and on a short rest", async () => {
    const { catalog, user } = await open("/compendium?option=new");
    await user.type(field("Name"), "Tactics");
    await user.type(field("Section 1 text"), "Gain dice.");
    await user.selectOptions(pick("Resource preset"), "Superiority Dice");
    await user.selectOptions(pick("Add Superiority Dice recovery"), "initiative-optional");
    await retype(user, field("Superiority Dice recovery 2 allowance key"), "resolve");
    await user.click(screen.getByRole("button", { name: "Superiority Dice recovery 2 heals" }));
    await user.selectOptions(pick("Add Superiority Dice recovery"), "short-optional");
    await retype(user, field("Superiority Dice recovery 3 allowance key"), "restoration");
    await retype(user, pick("Superiority Dice recovery 3 share of level"), "1/2");
    await retype(user, field("Superiority Dice recovery 3 from class level"), "5");
    await save(user);
    expect(catalog.calls.creates[0]?.metadata?.resources).toEqual([{
      key: "superiority-dice", label: "Superiority Dice", capacity: { kind: "fixed", amount: 1 },
      recovery: [
        { on: "long", kind: "all" },
        { on: "initiative", kind: "optional", allowance: "resolve", healsLevelPlusDie: true },
        { on: "short", kind: "optional", allowance: "restoration", levelFactor: 0.5, fromLevel: 5 },
      ],
    }]);
  });

  test.each([false, true])("stored optional rules and the one-die price survive saving (change capacity %s)", async changeCapacity => {
    const resource: PcCatalogResource = {
      key: "superiority-dice", label: "Dice", capacity: { kind: "fixed", amount: 4 },
      recovery: [
        { on: "initiative", kind: "optional", allowance: "resolve", healsLevelPlusDie: true },
        { on: "short", kind: "optional", allowance: "restoration", levelFactor: 0.5, fromLevel: 5 },
      ],
    };
    const authoring = maneuver([cost]);
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, {
      ...authoring, metadata: { ...authoring.metadata, resources: [resource] },
    });
    expect(pick("Dice recovery 2 share of level")).toHaveValue("½");
    await retype(user, changeCapacity ? field("Dice uses") : field("Name"), changeCapacity ? "6" : "Feint");
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata).toEqual({
      consumes: [cost], resources: [{ ...resource, capacity: { kind: "fixed", amount: changeCapacity ? 6 : 4 } }],
    });
  });

  test("an ability counted twice says so, and clearing the ability drops the count with it", async () => {
    const recovery: PcCatalogResource["recovery"] = [{ on: "long", kind: "all" }];
    const authoring: PcCatalogOptionAuthoring = {
      ...runeWarden(), metadata: { resources: [{
        key: "stored-spell", label: "Stored", capacity: { kind: "formula", by: "classLevel", factor: 0, ability: "int", abilityTimes: 2, minimum: 2 }, recovery,
      }] },
    };
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, authoring);
    expect(group("Stored").getByText("2 ×")).toBeInTheDocument();
    await user.selectOptions(pick("Stored ability modifier"), "no modifier");
    expect(group("Stored").queryByText("2 ×")).not.toBeInTheDocument();
    await save(user);
    expect(catalog.calls.updates[0]?.input.metadata?.resources?.[0].capacity).toStrictEqual({ kind: "formula", by: "classLevel", factor: 0, minimum: 2 });
  });

  test("changing the kind of uses keeps class level bonuses separate from base uses", async () => {
    const resource: PcCatalogResource = { key: "fragments", label: "Fragments",
      capacity: { kind: "formula", by: "proficiency", factor: 1, fromClassLevel: 3, bonusByClassLevel: [0, 0, 1] }, recovery: [{ on: "long", kind: "all" }] };
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...runeWarden(), metadata: { resources: [resource] } });
    const kind = pick("Fragments uses from");
    expect(group("Fragments").getByText(/plus 1 at class level 3\+/i)).toBeVisible();
    await user.selectOptions(kind, "a table by level");
    expect(group("Fragments").getByRole("status")).toHaveTextContent("4");
    await user.selectOptions(kind, "a formula");
    await user.selectOptions(kind, "a fixed number");
    await retype(user, field("Fragments uses"), "2");
    expect(group("Fragments").getByRole("status")).toHaveTextContent("3");
    await save(user);
    expect(catalog.calls.updates[0].input.metadata?.resources?.[0].capacity).toEqual({ kind: "fixed", amount: 2, fromClassLevel: 3, bonusByClassLevel: [0, 0, 1] });
  });

  test("the counter preview waits for the starting class level", async () => {
    const resource: PcCatalogResource = { key: "fragments", label: "Fragments",
      capacity: { kind: "formula", by: "proficiency", factor: 1, fromClassLevel: 3 }, recovery: [] };
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...runeWarden(), metadata: { resources: [resource] } });
    const counter = group("Fragments");
    const level = pick("Fragments preview level");
    await user.selectOptions(level, "2");
    expect(counter.getByRole("status")).toHaveTextContent("—");
    await user.selectOptions(level, "3");
    expect(counter.getByRole("status")).toHaveTextContent("2");
    await user.selectOptions(pick("Fragments uses from"), "a fixed number");
    expect(counter.getByText(/from class level 3/i)).toBeVisible();
  });

  test("a table of uses says Unlimited from the level that has no limit", async () => {
    const authoring: PcCatalogOptionAuthoring = {
      ...runeWarden(), metadata: { resources: [{
        key: "rage", label: "Rage", capacity: { kind: "table", by: "classLevel", table: Array.from({ length: 20 }, () => 6), unlimitedFrom: 20 },
        recovery: [{ on: "long", kind: "all" }],
      }] },
    };
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, authoring);
    const rage = group("Rage");
    const level = rage.getByRole("combobox", { name: "Rage preview level" });
    await user.selectOptions(level, "19");
    expect(rage.getByRole("status")).toHaveTextContent("6");
    await user.selectOptions(level, "20");
    expect(rage.getByRole("status")).toHaveTextContent("Unlimited");
  });

  test("the level with no limit is set beside the level source, and its stored numbers come back with never", async () => {
    const table = [2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6];
    const rage = { key: "rage", label: "Rage", capacity: { kind: "table" as const, by: "classLevel" as const, table }, recovery: [{ on: "long" as const, kind: "all" as const }] };
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...runeWarden(), metadata: { resources: [rage] } });
    const limit = () => pick("Rage no limit from");
    expect(limit()).toHaveDisplayValue("never");
    expect(within(limit()).getAllByRole("option")).toHaveLength(21);
    await user.selectOptions(limit(), "19");
    for (const level of [19, 20]) {
      expect(field(`Rage uses, level ${level}`)).toHaveValue("Unlimited");
      expect(field(`Rage uses, level ${level}`)).toBeDisabled();
    }
    expect(field("Rage uses, level 18")).toHaveValue("6");
    await user.selectOptions(limit(), "");
    expect(field("Rage uses, level 20")).toHaveValue("6");
    // Another capacity kind drops the level with no limit.
    await user.selectOptions(limit(), "1");
    await user.selectOptions(pick("Rage uses from"), "a formula");
    await user.selectOptions(pick("Rage uses from"), "a table by level");
    expect(limit()).toHaveDisplayValue("never");
    await user.selectOptions(limit(), "20");
    await save(user);
    const saved = catalog.calls.updates[0].input.metadata?.resources?.[0].capacity;
    expect(saved).toMatchObject({ kind: "table", unlimitedFrom: 20 });
  });

  test("a stored combat floor survives editing another rule and a GM can add empty-only combat recovery", async () => {
    const authoring: PcCatalogOptionAuthoring = {
      ...runeWarden(), metadata: { resources: [{
        key: "power", label: "Power", capacity: { kind: "fixed", amount: 5 },
        recovery: [{ on: "initiative", kind: "floor", amount: 4, fromLevel: 15 }, { on: "long", kind: "all" }],
      }] },
    };
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, authoring);
    expect(field("Power recovery 1 from class level")).toHaveValue("15");
    expect(field("Power recovery 1 amount")).toHaveValue("4");
    expect(group("Power recovery 1").queryByRole("button", { name: /only when empty/ })).toBeNull();
    await retype(user, field("Power recovery 2 from class level"), "2");
    await user.selectOptions(pick("Add Power recovery"), "initiative-fixed");
    await user.click(screen.getByRole("button", { name: "Power recovery 3 only when empty" }));
    await retype(user, field("Power recovery 3 amount"), "2");
    await retype(user, field("Power recovery 3 from class level"), "20");
    await user.selectOptions(pick("Add Power recovery"), "initiative-floor");
    await retype(user, field("Power recovery 4 amount"), "3");
    await save(user);
    expect(catalog.calls.updates[0].input.metadata?.resources?.[0].recovery).toEqual([
      { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 }, { on: "long", kind: "all", fromLevel: 2 },
      { on: "initiative", kind: "fixed", amount: 2, fromLevel: 20, whenEmpty: true }, { on: "initiative", kind: "floor", amount: 3 },
    ]);
  });

  test("only classes, subclasses and feats offer mastery, and typed kinds use the imported weapon keys", async () => {
    const { user, catalog } = await open("/compendium?option=new");
    const kind = group("Identity").getByRole("combobox", { name: "Kind" });
    const mastery = () => within(pick("Add a choice")).queryByRole("option", { name: "Weapon mastery" });
    for (const value of ["species", "classFeature"]) {
      await user.selectOptions(kind, value);
      expect(mastery()).toBeNull();
    }
    for (const value of ["class", "subclass", "feat"]) {
      await user.selectOptions(kind, value);
      expect(mastery()).toBeInTheDocument();
    }
    await user.type(field("Name"), "Blade lore");
    await user.type(field("Section 1 text"), "Choose weapons.");
    await user.selectOptions(pick("Add a choice"), "Weapon mastery");
    await user.type(field("Add a value for Weapon mastery"), "Longsword{Enter}Hand Crossbow{Enter}");
    await retype(user, field("Weapon mastery picks"), "2");
    await retype(user, field("Weapon mastery level"), "4");
    await retype(user, field("Choice name"), "Weapons of choice");
    await save(user);
    expect(catalog.calls.creates[0]?.choices).toEqual([{
      key: "weapon-mastery", kind: "proficiency", mastery: true, label: "Weapons of choice", count: 2, level: 4,
      values: [{ label: "Longsword", value: "weapon:longsword" }, { label: "Hand Crossbow", value: "weapon:hand-crossbow" }],
    }]);
  });

  test("a feature starts with its first die even if entered late, and keeps it until the next change", async () => {
    const { user, catalog } = await open("/compendium?option=new");
    await user.selectOptions(group("Identity").getByRole("combobox", { name: "Kind" }), "subclassFeature");
    await user.type(field("Name"), "Strike");
    await user.type(field("Section 1 text"), "Roll extra dice.");
    await retype(user, field("Dice by class level, level 3"), "1d6");
    await retype(user, field("Dice by class level, level 5"), "2d6");
    await save(user);
    expect(catalog.calls.creates[0]?.metadata?.featureDice).toEqual([
      ...Array(4).fill({ count: 1, faces: 6 }), { count: 2, faces: 6 },
    ]);
  });

  test("a stored scale on another kind can be emptied and a book preview filters before truncating", async () => {
    const authoring: PcCatalogOptionAuthoring = {
      ...runeWarden(), kind: "subclass", metadata: { featureDice: [{ count: 20, faces: 20 }] },
      choices: [
        { key: "trained", kind: "proficiency", mastery: true, label: "Blades", count: 1, values: [{ label: "Longsword", value: "weapon:longsword" }] },
        { key: "book", kind: "spell", destination: "book", label: "Savant", level: 3, count: 1,
          filter: { classes: ["Wizard"], levels: [1, 2], schools: ["abjuration"] } },
      ],
    };
    const spells = [
      ...Array.from({ length: 6 }, (_, i) => spellSummary(i + 1, "Other " + i, 1, ["Wizard"])),
      spellSummary(7, "Shield", 1, ["Wizard"], { school: "abjuration" }),
    ];
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, { spells }, authoring);
    expect(group("Savant").getByRole("status")).toHaveTextContent(/^Matches Shield\.$/);
    expect(field("Add a value for Blades")).toBeVisible();
    const first = field("Dice by class level, level 1");
    expect(first).toHaveValue("20d20");
    await retype(user, first, "");
    await save(user);
    expect(catalog.calls.updates[0]?.input).toEqual({ ...authoring, expectedRevision: 1, metadata: {} });
  });

  test("a pasted table with 21 values is refused with a message and changes nothing", async () => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    const table = group("Cantrips");
    await user.click(table.getByRole("textbox", { name: "Cantrips, level 1" }));
    await user.paste(Array.from({ length: 21 }, () => "3").join("\t"));
    expect(table.getByRole("alert")).toHaveTextContent("A table has 20 levels.");
    expect(table.getByRole("textbox", { name: "Cantrips, level 1" })).toHaveValue("0");
    await user.paste(Array.from({ length: 20 }, () => "3").join("\t"));
    expect(table.queryByRole("alert")).not.toBeInTheDocument();
    expect(table.getByRole("textbox", { name: "Cantrips, level 20" })).toHaveValue("3");
  });

  test("11-R7: an unchanged draft follows a newer stored option, and a changed one keeps the GM's edits", async () => {
    const authoring = runeWarden();
    const repaired = (name: string) => ({
      ...authoring, sections: [{ text: `A warden of {@spell ${name}|XPHB}.` }, ...authoring.sections.slice(1)],
    });
    let revision = 1;
    let live = authoring;
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {
      options: [...catalogOptions(), { ...stored(authoring), revision }],
      answer: () => catalog.calls.updates.at(-1)?.input.expectedRevision === revision ? undefined : {
        kind: "failed", message: "Changed", conflict: { code: "stale-option", revision, authoring: live },
      },
    });
    const repair = (name: string) => {
      live = repaired(name);
      revision += 1;
      catalog.update(rows => rows.map(row => row.id === WARDEN ? { ...row, revision, authoring: live } : row));
    };
    repair("Aegis");
    await waitFor(() => expect(field("Section 1 text")).toHaveValue("A warden of {@spell Aegis|XPHB}."));
    await retype(user, field("Name"), "Glyph Warden");
    repair("Bulwark");
    await save(user);
    const sent = () => catalog.calls.updates.map(({ input }) => input.expectedRevision);
    expect(sent()).toEqual([2]);
    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("Aegis");
    expect(warning).toHaveTextContent("Bulwark");
    expect(warning).toHaveTextContent(/save again.*overwrite revision 3/i);
    expect(field("Section 1 text")).toHaveValue("A warden of {@spell Aegis|XPHB}.");
    expect(field("Name")).toHaveValue("Glyph Warden");

    // A further refresh cannot silently authorize an overwrite of a revision the GM hasn't seen.
    repair("Bastion");
    await save(user);
    expect(sent()).toEqual([2, 3]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Bastion");
    expect(field("Name")).toHaveValue("Glyph Warden");
    await save(user);
    expect(sent()).toEqual([2, 3, 4]);
    expect(catalog.calls.updates[2].input).toMatchObject({ name: "Glyph Warden", sections: repaired("Aegis").sections });
    expect(await screen.findByRole("article", { name: "Glyph Warden" })).toBeVisible();
  });

  test("a repaired starting spell is named even before this tab has refreshed", async () => {
    const option = (name: string): PcCatalogOptionAuthoring => ({
      ...maneuver([]), metadata: {}, choices: [{ kind: "spell", key: "start", label: "Starting spell", count: 1,
        startsAs: { name, source: "HB" }, filter: { names: [name] } }],
    });
    const { user, catalog } = await open(`/compendium?option=${WARDEN}&edit=1`, {
      answer: () => ({ kind: "failed", message: "Changed", conflict: { code: "stale-option", revision: 7, authoring: option("Glow") } }),
    }, option("Spark"));
    await retype(user, field("Name"), "My feat");
    await save(user);
    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("Spark");
    expect(warning).toHaveTextContent("Glow");
    expect(catalog.calls.updates).toHaveLength(1);
    expect(field("Name")).toHaveValue("My feat");
  });

  test("equipment that names no item opens as its text and saves back without a source", async () => {
    const authoring = runeWarden();
    const maul = { name: "Maul", source: "XPHB", quantity: 1, group: "A" };
    const gear = [maul, { kind: "text" as const, label: "Musical instrument", group: "A" }, { kind: "text" as const, label: "11 GP", group: "A" }];
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...authoring, metadata: { ...authoring.metadata, equipmentSuggestions: gear } });
    const instrument = group("Equipment 2");
    expect(instrument.getByRole("textbox", { name: "Equipment 2 text" })).toHaveValue("Musical instrument");
    expect(instrument.queryByRole("combobox", { name: "Equipment 2 source" })).not.toBeInTheDocument();
    expect(group("Equipment 1").getByRole("combobox", { name: "Equipment 1 source" })).toHaveValue("XPHB");
    await retype(user, instrument.getByRole("textbox", { name: "Equipment 2 quantity" }), "2");
    await save(user);
    expect(catalog.calls.updates.map(({ input }) => input.metadata?.equipmentSuggestions)).toEqual([[maul, { ...gear[1], quantity: 2 }, gear[2]]]);
  });

  test("Undo restores a removed choice", async () => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    await user.click(screen.getByRole("button", { name: "Remove choice Oath" }));
    expect(screen.queryByRole("group", { name: "Oath" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(group("Oath").getByRole("textbox", { name: "Oath instructions" })).toHaveValue("Name your oath.");
  });

  test("choices of each shape are edited in place and keep their keys", async () => {
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    const choices = runeWarden().choices;
    const byKey = (key: string) => choices.find(choice => choice.key === key)!;
    await user.type(field("Add a value for Tools"), "Lute{Enter}");
    await user.click(screen.getByRole("button", { name: "Strength in Scores" }));
    await retype(user, field("Scores splits"), "1/1/1 or 2/1");
    await user.click(group("Variant").getByRole("button", { name: "Remove option for Variant Option 23" }));
    await user.click(group("Catalog").getByRole("button", { name: "Add option for Catalog" }));
    await user.selectOptions(pick("Option for Catalog kind"), "Feat");
    await user.type(pick("Find option for catalog"), "cinder");
    await user.click(screen.getByRole("option", { name: /^Cinder Ward ·/ }));
    await user.click(screen.getByRole("button", { name: "Spell: cantrips" }));
    expect(group("Spell").getByRole("status")).toHaveTextContent("Matches Chromatic Orb.");
    await user.selectOptions(pick("Add a choice"), "Languages");
    await user.type(field("Add a value for Languages"), "Draconic{Enter}");
    await save(user);

    const sent = catalog.calls.updates[0].input.choices ?? [];
    const changed = sent.filter(choice => JSON.stringify(choice) !== JSON.stringify(choices.find(before => before.key === choice.key)));
    expect(changed).toEqual([
      { ...byKey("p"), values: [{ value: "smith's tools|xphb", label: "Smith's Tools" }, { value: "lute", label: "Lute" }] },
      { ...byKey("w"), values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "str", label: "Strength" }], distributions: [[1, 1, 1], [2, 1]] },
      { ...byKey("v"), optionIds: [22] },
      { ...byKey("c"), optionIds: [61, CATALOG_IDS.cinderWard] },
      { ...byKey("sp"), filter: { levels: [1], classes: ["Wizard"], sources: ["XPHB"], damageTypes: ["fire"], known: true } },
      { kind: "proficiency", key: "languages", label: "Languages", count: 1, values: [{ value: "draconic", label: "Draconic" }] },
    ]);
    expect(sent).toHaveLength(choices.length + 1);
  });

  test("taking an option out of a choice also drops its link, and Undo brings both back", async () => {
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    const references = runeWarden().references;
    await user.click(group("Variant").getByRole("button", { name: "Remove option for Variant Option 22" }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(group("Variant").getByRole("button", { name: "Remove option for Variant Option 22" })).toBeInTheDocument();
    await user.click(group("Variant").getByRole("button", { name: "Remove option for Variant Option 22" }));
    await retype(user, field("Variant picks"), "1");
    await save(user);
    expect(catalog.calls.updates[0].input.references).toEqual(references.filter(reference => !(reference.relation === "grant" && reference.optionId === 22)));
  });

  test("a lineage choice picker offers lineages only, and a variant's only kinds that can have a class as parent", async () => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    await user.click(group("Lineage").getByRole("button", { name: "Add option for Lineage" }));
    expect(screen.queryByRole("combobox", { name: "Option for Lineage kind" })).not.toBeInTheDocument();
    expect(pick("Find option for lineage")).toBeInTheDocument();
    await user.click(group("Variant").getByRole("button", { name: "Add option for Variant" }));
    expect(within(pick("Option for Variant kind")).getAllByRole("option").map(entry => entry.textContent)).toEqual(["Subclass", "Class feature"]);
  });

  test("a problem found before saving focuses its field and sends nothing", async () => {
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    await user.click(group("Variant").getByRole("button", { name: "Remove option for Variant Option 22" }));
    await retype(user, field("Variant picks"), "2");
    await save(user);
    expect(screen.getByRole("list", { name: "Issues" })).toHaveTextContent("Choice Variant: Supply enough distinct options");
    expect(group("Variant").getByRole("textbox", { name: "Choice name" })).toHaveFocus();
    expect(catalog.calls.updates).toEqual([]);
  });

  test.each([
    ["metadata.featureDice.1.faces", "Dice by class level, level 2"],
    ["choices.0.values.0.value", "Value for Blades 1"],
  ])("a refusal at %s focuses the affected field", async (path, label) => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {
      answer: () => ({ kind: "invalid", issues: [{ path, message: "Check this value." }] }),
    }, {
      ...runeWarden(), metadata: { featureDice: [{ count: 1, faces: 6 }, { count: 2, faces: 6 }] },
      choices: [{ key: "mastery", kind: "proficiency", mastery: true, label: "Blades", count: 1,
        values: [{ label: "Longsword", value: "weapon:longsword" }] }],
    });
    await retype(user, field("Section 1 text"), "Updated rules.");
    await save(user);
    await waitFor(() => expect(field(label)).toHaveFocus());
  });

  test("a server refusal keeps the draft and points at the row it names, past blank ones", async () => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {
      answer: () => ({ kind: "invalid", issues: [{ path: "sections.1.text", message: "Too secret." }] }),
    });
    await user.click(screen.getByRole("button", { name: "Add section" }));
    await user.click(screen.getByRole("button", { name: "Move section 3 up" }));
    await user.click(screen.getByRole("button", { name: "Move section 2 up" }));
    await save(user);
    expect(await screen.findByRole("list", { name: "Issues" })).toHaveTextContent("Too secret.");
    await waitFor(() => expect(field("Section 3 text")).toHaveFocus());
    expect(field("Section 3 title")).toHaveValue("Sealed Lore");
  });

  test("a save answered after the GM opened another option leaves that option open", async () => {
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    const { update } = catalog.adapter;
    let release = () => {};
    catalog.adapter.update = async (id, input) => {
      await new Promise<void>(resolve => { release = resolve; });
      return update(id, input);
    };
    await user.type(field("Name"), "!");
    await save(user);
    await user.click(screen.getByRole("button", { name: /^Fighter/ }));
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument());
    expect(screen.getByRole("article", { name: "Fighter" })).toBeInTheDocument();
    expect(url()).toBe(`?option=${CATALOG_IDS.fighter}`);
  });

  test("the reset diff names the linked options that differ", async () => {
    const authoring = runeWarden();
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, authoring, {
      officialKey: id => ["official", id], reset: async () => stored(authoring), duplicate: async () => stored(authoring), remove: async () => {},
      campaigns: async () => null, setCampaigns: async () => ({ inCampaign: true }),
      // The official version links Magic Initiate (Wizard) where the edited one links Agonizing Blast.
      official: async () => ({ ...authoring, references: authoring.references.map(reference => reference.optionId === CATALOG_IDS.agonizingBlast
        ? { ...reference, optionId: CATALOG_IDS.initiateWizard } : reference) }),
    });
    await user.click(screen.getByRole("button", { name: "Actions for Rune Warden" }));
    await user.click(screen.getByRole("menuitem", { name: /Reset/ }));
    const diff = within(await screen.findByRole("table"));
    expect(await diff.findByText("feature: Agonizing Blast")).toBeInTheDocument();
    expect(await diff.findByText("feature: Magic Initiate (Wizard)")).toBeInTheDocument();
  });

  test("a save and a reset that rename the option say what they repaired, above the page that lists its uses", async () => {
    const authoring = runeWarden();
    const answer = (name: string, entities: number) => ({
      ...stored(authoring), name, renamed: { entities, items: 0, spells: 0, options: 0, characters: 0, total: entities },
    });
    const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, { answer: () => ({ kind: "ok", detail: answer("Glyph Warden", 2) }) }, authoring, {
      officialKey: id => ["official", id], official: async () => ({ ...authoring, name: "Old Warden" }), reset: async () => answer("Old Warden", 1),
      duplicate: async () => stored(authoring), remove: async () => {}, campaigns: async () => null, setCampaigns: async () => ({ inCampaign: true }),
      useUsage: () => ({
        data: { entities: [{ id: 2, name: "Bandit" }], items: [], spells: [], options: [], characters: [] }, status: "ready", retry: () => {},
      }),
    });
    await retype(user, field("Name"), "Glyph Warden");
    await save(user);
    expect(await screen.findByText(/Saving Glyph Warden repaired 2 references: 2 creatures/)).toBeInTheDocument();
    expect(catalog.calls.updates).toHaveLength(1);
    // The notice commits at once; leaving edit mode is a router transition that can land a render later.
    expect(within(await screen.findByRole("list", { name: "Creatures" })).getByRole("link", { name: "Bandit" })).toBeInTheDocument();

    const reset = async () => {
      await user.click(screen.getByRole("button", { name: "Actions for Rune Warden" }));
      await user.click(screen.getByRole("menuitem", { name: /Reset/ }));
      await user.click(await within(screen.getByRole("dialog")).findByRole("button", { name: /^Reset/ }));
      expect(await screen.findByText(/Saving Old Warden repaired 1 reference: 1 creature/)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByText(/repaired/)).not.toBeInTheDocument();
    };
    await reset();
    await user.click(screen.getByRole("button", { name: "Edit Rune Warden" }));
    await screen.findByRole("textbox", { name: "Name" });
    await reset();
    await waitFor(() => expect(url()).toBe(`?option=${WARDEN}`));
  });

  test("a family the shared list does not know can be added to it", async () => {
    const created: unknown[] = [];
    server.use(http.post("/api/dnd5e/vocabulary/:kind/:code", async ({ params, request }) => {
      created.push(params.kind, params.code, await request.json());
      return json({ term: { kind: params.kind, code: params.code, label: "RUNE", builtIn: false, position: 99 } });
    }));
    const { user } = await open("/compendium?option=new");
    await user.type(pick("Add a family"), "RUNE{Enter}");
    await user.click(await screen.findByRole("button", { name: /Add .RUNE. to option families/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Add .RUNE. to option families/ })).not.toBeInTheDocument());
    expect(created).toEqual(["featureFamily", "RUNE", { label: "RUNE" }]);
  });
});

describe("Option editor URL", () => {
  test("New, Back, a tab switch and a save keep the URL and the draft together", async () => {
    const { user } = await open(`/compendium?option=${WARDEN}&edit=1`);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(url()).toBe(`?option=${WARDEN}`);

    await user.click(screen.getByRole("button", { name: "New option" }));
    expect(url()).toBe("?option=new");
    await user.type(field("Name"), "Wisp");
    await user.click(screen.getByRole("button", { name: "Back in history" }));
    expect(await screen.findByRole("article", { name: "Rune Warden" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(field("Name")).toHaveValue("Wisp");

    await user.click(screen.getByRole("button", { name: "Spells tab" }));
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Options tab" }));
    expect(url()).toBe("?option=new");
    expect(field("Name")).toHaveValue("Wisp");

    await user.type(field("Section 1 text"), "A light.");
    await save(user);
    expect(await screen.findByRole("article", { name: "Wisp" })).toBeInTheDocument();
    expect(url()).toBe(`?option=${WARDEN + 1}`);
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });
});

test("a conditional use names the tactic and the required cast in the editor", async () => {
  const warden = runeWarden();
  await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...warden, metadata: { ...warden.metadata,
    groups: [{ id: "style", label: "Style", alternatives: [{ id: "guard", label: "Guard" }, { id: "blade", label: "Blade" }] }],
    uses: [{ key: "defense", name: "Defense", branch: { groupId: "style", alternativeId: "guard" }, steps: [] },
      { key: "haunt", name: "Haunt", onCast: "huntersMark", steps: [] }],
  } });
  expect(group("Defense").getByText("Only with Guard")).toBeVisible();
  expect(group("Haunt").getByText("Only when casting Hunter's Mark")).toBeVisible();
});

test("a feature's own changes are read, edited with the answer they belong to, and added for both rolls", async () => {
  const changes = [{ row: { kind: "add", to: "ac", amount: 1, needs: "armor" }, branch: { groupId: "style", alternativeId: "guard" } }] as const;
  const warden = runeWarden();
  const { catalog, user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...warden, metadata: { ...warden.metadata, changes: [...changes],
    groups: [{ id: "style", label: "Style", alternatives: [{ id: "guard", label: "Guard" }, { id: "blade", label: "Blade" }] }] } });
  const own = group("Changes to its owner's numbers");
  await user.click(own.getByRole("button", { name: "Edit Change, AC +1 while wearing armor (with Guard)" }));
  const amount = screen.getByRole("textbox", { name: "Number" });
  await user.clear(amount);
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(amount).toHaveAccessibleDescription(/whole number/);
  await user.type(amount, "2");
  await user.click(screen.getByRole("button", { name: "Done" }));

  await user.click(own.getByRole("button", { name: "+ change" }));
  expect(screen.queryByRole("spinbutton", { name: /Also for others/ })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Attack rolls");
  await user.selectOptions(screen.getByRole("combobox", { name: "Only with" }), "Unarmed Strikes");
  await user.click(screen.getByRole("checkbox", { name: "The same for its damage" }));
  await user.click(screen.getByRole("button", { name: "Done" }));
  await save(user);
  await waitFor(() => expect(catalog.calls.updates).toHaveLength(1));
  expect(catalog.calls.updates[0].input.metadata?.changes).toEqual([
    { row: { ...changes[0].row, amount: 2 }, branch: changes[0].branch },
    { row: { kind: "add", to: "attack", amount: 1, only: { with: ["unarmed"] } } }, { row: { kind: "add", to: "damage", amount: 1, only: { with: ["unarmed"] } } },
  ]);
});

test.each([["classFeature", true], ["optionalFeature", true], ["feat", false], ["species", false]] as const)("the class level is offered to what a class can own: %s", async (kind, offered) => {
  const { user } = await open(`/compendium?option=${WARDEN}&edit=1`, {}, { ...runeWarden(), kind });
  await user.click(group("Changes to its owner's numbers").getByRole("button", { name: "+ change" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "What changes" }), "Saving throws");
  const kinds = within(screen.getByRole("combobox", { name: "How much" })).getAllByRole("option").map(option => option.textContent);
  expect(kinds.filter(text => text!.includes("class level"))).toEqual(offered ? ["the class level", "grows with the class level"] : []);
  expect(kinds).not.toContain("grows with the slot");
});
