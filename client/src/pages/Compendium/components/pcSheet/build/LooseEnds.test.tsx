import { screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { LooseEnds } from "./LooseEnds.js";

const ENTERTAINER = 741;
const CLASS_ID = "class-1" as PcClassId;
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
  test("a background's packages list its items, counted in the plural, and the gear that names no item, one line per package (P5-U10)", async () => {
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [], build: { ...emptyCaster.build, background: { name: "Entertainer", catalogId: ENTERTAINER, catalogRevision: 1, choices: [] } },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [entertainer] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("A: Musical instrument, 2 Costumes, Mirror, Traveler's Clothes, 11 GP")).toBeInTheDocument();
    expect(looseEnds.getByText("B: 50 GP")).toBeInTheDocument();
  });

  test("a counted item takes -ves only where its word does, so a knife is not \"Knifes\" and a handkerchief is not \"Handkerchieves\" (P5c-R2)", async () => {
    const packed: PcCatalogOptionDetail = { ...entertainer, metadata: { equipmentSuggestions: [
      { name: "knife", source: "xphb", quantity: 2, group: "A" }, { name: "handkerchief", source: "xphb", quantity: 3, group: "A" },
      { name: "torch", source: "xphb", quantity: 10, group: "A" }, { name: "flask of oil", source: "xphb", quantity: 2, group: "A" },
    ] } };
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [], build: { ...emptyCaster.build, background: { name: "Entertainer", catalogId: ENTERTAINER, catalogRevision: 1, choices: [] } },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [packed] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("A: 2 Knives, 3 Handkerchiefs, 10 Torches, 2 Flasks of oil")).toBeInTheDocument();
  });

  test("authored displayName on an item suggestion renders beside its linked identity without duplicating an embedded count", async () => {
    const acolyte: PcCatalogOptionDetail = {
      id: 742, kind: "background", name: "Acolyte", source: "XPHB", origin: "imported", revision: 1, sections: [], choices: [], references: [],
      metadata: { equipmentSuggestions: [
        { name: "book", source: "xphb", displayName: "Book (Prayers)", group: "A" },
        { name: "rations", source: "xphb", quantity: 3, displayName: "Rations (3 days' worth)", group: "A" },
        { name: "torch", source: "xphb", quantity: 5, displayName: "Torches", group: "A" },
        { kind: "text", label: "8 GP", group: "A" },
        { kind: "text", label: "50 GP", group: "B" },
      ] },
    };
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [], build: { ...emptyCaster.build, background: { name: "Acolyte", catalogId: acolyte.id, catalogRevision: 1, choices: [] } },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [acolyte] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("A: Book (Prayers), Rations (3 days' worth), 5 Torches, 8 GP")).toBeInTheDocument();
    expect(looseEnds.getByText("B: 50 GP")).toBeInTheDocument();
  });

  test("repeated a/b packs with an intervening common row stay separate in authored order", async () => {
    const phbClass: PcCatalogOptionDetail = {
      id: 743, kind: "class", name: "Veteran", source: "PHB", origin: "imported", revision: 1, sections: [], choices: [], references: [],
      metadata: { equipmentSuggestions: [
        { name: "chain mail", source: "phb", group: "a", pack: 0 },
        { name: "leather armor", source: "phb", group: "b", pack: 0 },
        { name: "longbow", source: "phb", group: "b", pack: 0 },
        { name: "explorer's pack", source: "phb", pack: 1 },
        { name: "pouch", source: "phb", pack: 1 },
        { kind: "text", label: "15 GP", pack: 1 },
        { kind: "text", label: "Martial weapon", group: "a", pack: 2 },
        { name: "shield", source: "phb", group: "a", pack: 2 },
        { name: "handaxe", source: "phb", quantity: 2, group: "b", pack: 2 },
      ] },
    };
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [],
      build: {
        ...emptyCaster.build,
        startingClassId: CLASS_ID,
        classes: [{ id: CLASS_ID, level: 1, hitDie: 10, origin: { name: "Veteran", catalogId: phbClass.id, catalogRevision: 1, choices: [] } }],
      },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [phbClass] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const region = await screen.findByRole("region", { name: "Loose ends" });
    const lines = [
      "a: Chain mail; or b: Leather armor, Longbow",
      "Explorer's pack, Pouch, 15 GP",
      "a: Martial weapon, Shield; or b: 2 Handaxes",
    ].map(text => within(region).getByText(text));
    expect(lines[0].compareDocumentPosition(lines[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lines[1].compareDocumentPosition(lines[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("Mystic and Athlete keep every repeated choice separate, show rollLabel as a suggestion and never modify inventory", async () => {
    const mystic: PcCatalogOptionDetail = {
      id: 744, kind: "class", name: "Mystic", source: "UATheMysticClass", origin: "imported", revision: 1, sections: [], choices: [], references: [],
      metadata: { equipmentSuggestions: [
        { name: "spear", source: "phb", group: "a", pack: 0 },
        { name: "mace", source: "phb", group: "b", pack: 0 },
        { name: "leather armor", source: "phb", group: "a", pack: 1 },
        { name: "studded leather armor", source: "phb", group: "b", pack: 1 },
        { name: "light crossbow", source: "phb", group: "a", pack: 2 },
        { name: "crossbow bolts (20)", source: "phb", group: "a", pack: 2 },
        { kind: "text", label: "Simple weapon", group: "b", pack: 2 },
        { name: "scholar's pack", source: "phb", group: "a", pack: 3 },
        { name: "explorer's pack", source: "phb", group: "b", pack: 3 },
        { kind: "text", label: "Or roll starting gold", rollLabel: "5d4 × 10 GP", pack: 4 },
      ] },
    };
    const athlete: PcCatalogOptionDetail = {
      id: 745, kind: "background", name: "Athlete", source: "MOT", origin: "imported", revision: 1, sections: [], choices: [], references: [],
      metadata: { equipmentSuggestions: [
        { kind: "text", label: "bronze discus", group: "a", pack: 0 },
        { kind: "text", label: "leather ball", group: "b", pack: 0 },
        { kind: "text", label: "lucky charm", group: "a", pack: 1 },
        { kind: "text", label: "past trophy", group: "b", pack: 1 },
        { name: "traveler's clothes", source: "phb", pack: 2 },
        { name: "pouch", source: "phb", pack: 2 },
        { kind: "text", label: "10 GP", pack: 2 },
      ] },
    };
    const sheet = reprojectSheet(emptyCaster, {
      inventory: [],
      build: {
        ...emptyCaster.build,
        startingClassId: CLASS_ID,
        classes: [{ id: CLASS_ID, level: 1, hitDie: 8, origin: { name: "Mystic", catalogId: mystic.id, catalogRevision: 1, choices: [] } }],
        background: { name: "Athlete", catalogId: athlete.id, catalogRevision: 1, choices: [] },
      },
    });
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [mystic, athlete] }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const looseEnds = within(await screen.findByRole("region", { name: "Loose ends" }));
    expect(looseEnds.getByText("a: Spear; or b: Mace")).toBeInTheDocument();
    expect(looseEnds.getByText("a: Leather armor; or b: Studded leather armor")).toBeInTheDocument();
    expect(looseEnds.getByText("a: Light crossbow, Crossbow bolts (20); or b: Simple weapon")).toBeInTheDocument();
    expect(looseEnds.getByText("a: Scholar's pack; or b: Explorer's pack")).toBeInTheDocument();
    expect(looseEnds.getByText("Or roll starting gold (5d4 × 10 GP)")).toBeInTheDocument();
    expect(looseEnds.getByText("a: bronze discus; or b: leather ball")).toBeInTheDocument();
    expect(looseEnds.getByText("a: lucky charm; or b: past trophy")).toBeInTheDocument();
    expect(looseEnds.getByText("Traveler's clothes, Pouch, 10 GP")).toBeInTheDocument();
    expect(sheet.inventory.items).toEqual([]);
  });
});

test("a cantrip another option granted leaves the class's cantrip still to pick", async () => {
  const spell = (id: string) => ({ id: id as PcSpellId, name: id, source: "TST", level: 0, availability: "learned" as const });
  const sheet = reprojectSheet(emptyCaster, { build: { ...emptyCaster.build, background: undefined, classes: [{
    id: CLASS_ID, level: 1, hitDie: 8,
    rules: { spellcasting: { ability: "wis", progression: "full", preparation: "prepared", cantripsByLevel: [2], countByLevel: [0] } },
    origin: { name: "Caster" },
    subclass: { name: "Path", applied: [pcSpellMark("granted" as PcSpellId, "a", 1, "classLevel", "extra")] },
  }], spellSources: [{
    id: "source" as PcSpellSourceId, classId: CLASS_ID, origin: { name: "Caster" }, spells: [spell("own"), spell("granted")],
  }] } });
  renderSheet(<LooseEnds />, { sheet });
  expect(await screen.findByText(/1 cantrip to pick/)).toBeInTheDocument();
});

describe("loose ends: a known caster's unanswered class choices keep their places (C3-R1)", () => {
  const BARD = 746;
  const BARD_ID = "class-2" as PcClassId;
  const secrets = [1, 2].map(n => ({
    kind: "spell" as const, key: `magical-secrets-10-${n}`, label: "Magical Secrets", count: 1, level: 10, mode: "known" as const, filter: {},
  }));
  const bard: PcCatalogOptionDetail = {
    id: BARD, kind: "class", name: "Bard", source: "PHB", origin: "imported", revision: 1, sections: [], choices: secrets, references: [], metadata: {},
  };
  const spell = (id: string, level: number) => ({ id: id as PcSpellId, name: id, source: "TST", level, availability: "learned" as const });
  const spells = (count: number, level: number, prefix: string) => Array.from({ length: count }, (_, index) => spell(`${prefix}-${index}`, level));

  /** A Fighter who took Bard afterwards, with 4 cantrips, `ordinary` picked spells and `answered` Magical Secrets. */
  function bardSheet(level: number, ordinary: number, answered: number) {
    const picks = spells(answered, 3, "secret");
    return reprojectSheet(emptyCaster, { build: { ...emptyCaster.build, background: undefined, startingClassId: CLASS_ID, classes: [
      { id: CLASS_ID, level: 1, hitDie: 10, origin: { name: "Fighter" } },
      { id: BARD_ID, level, hitDie: 8, rules: { spellcasting: {
        ability: "cha", progression: "full", preparation: "known",
        cantripsByLevel: [2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4], countByLevel: [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15],
      } }, origin: {
        name: "Bard", catalogId: BARD, catalogRevision: 1,
        applied: picks.map((row, index) => pcSpellMark(row.id, `line-${index}`, 10, "classLevel", secrets[index].key)),
        choices: picks.map((row, index) => ({ key: secrets[index].key, selections: [{ key: row.id, label: row.name }] })),
      } },
    ], spellSources: [{
      id: "source" as PcSpellSourceId, classId: BARD_ID, origin: { name: "Bard", catalogId: BARD },
      spells: [...spells(4, 0, "trick"), ...spells(ordinary, 1, "own"), ...picks],
    }] } });
  }

  test.each([
    { state: "open at 10", level: 10, ordinary: 12, answered: 0, options: [bard], known: undefined },
    { state: "partly answered at 10", level: 10, ordinary: 12, answered: 1, options: [bard], known: undefined },
    { state: "answered at 10", level: 10, ordinary: 12, answered: 2, options: [bard], known: undefined },
    { state: "open at 11, one ordinary spell short", level: 11, ordinary: 12, answered: 0, options: [bard], known: "1 known to pick" },
    { state: "open with the class option unavailable", level: 10, ordinary: 12, answered: 0, options: [], known: "2 known to pick" },
  ])("$state", ({ level, ordinary, answered, options, known }) => {
    const sheet = bardSheet(level, ordinary, answered);
    renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    expect(screen.queryByText(/known to pick/)?.textContent).toBe(known === undefined ? undefined : `Spells · ${known}`);
    // The sheet's own count stays the spells actually learned.
    expect(sheet.calculated.spellPreparation[0].count).toBe(ordinary + answered);
  });
});
