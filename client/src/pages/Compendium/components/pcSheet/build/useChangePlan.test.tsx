import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import type { PcClassId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { droppedNames, useChangePlan } from "./useChangePlan.js";

const WZ = "wizard" as PcClassId;
const id = (n: number) => `book-${n}` as PcSpellId;

/** A homebrew Wizard 2 (limit 5, 4 at level 1) with six book spells, five prepared in the order 3, 1, 5, 2, 4. */
function wizardTwo(prepared = [3, 1, 5, 2, 4]): PcSheet {
  const entry = emptyCaster.build.classes[0];
  return reprojectSheet(emptyCaster, {
    build: {
      ...emptyCaster.build,
      classes: [{ ...entry, level: 2, rules: { spellcasting: { ability: "int", progression: "full", preparation: "prepared", countByLevel: [4, 5] } } }],
      levels: [1, 2].map(level => ({ level, classId: WZ, spells: [], hp: { method: "max", value: 6 } })),
      spellSources: [{ id: "book" as PcSpellSourceId, classId: WZ, origin: entry.origin, ritualFromSpellbook: true,
        spells: [1, 2, 3, 4, 5, 6].map(n => ({ id: id(n), name: `Book ${n}`, level: 1, availability: "preparable", inSpellbook: true })) }],
    },
    play: { ...emptyCaster.play, preparedSpellIds: prepared.map(id) },
  });
}

function Probe({ change }: { change: PcChange }) {
  const { save, plan } = useChangePlan(change);
  return <output aria-label="probe">{JSON.stringify({
    unprepared: save?.unprepared ?? null, drops: plan?.drops.preparedSpellIds ?? null, acquire: save?.acquire?.length ?? 0,
    removes: plan?.removes.filter(row => row.what === "spell").map(row => row.label) ?? null,
  })}</output>;
}
type Probed = { unprepared: PcSpellId[] | null; drops: PcSpellId[] | null; acquire: number; removes: string[] | null };
const probe = () => JSON.parse(screen.getByLabelText("probe").textContent) as Probed;

test("19-R3: an Undo's save names the preparations its preview unprepares, and none when it unprepares none", () => {
  const undo: PcChange = { kind: "removeLevels", fromLevel: 2 };
  const view = renderSheet(<Probe change={undo} />, { sheet: wizardTwo() });
  expect(probe()).toMatchObject({ unprepared: [id(4)], drops: [id(4)] });
  view.unmount();
  renderSheet(<Probe change={undo} />, { sheet: wizardTwo([1, 2]) });
  expect(probe()).toMatchObject({ unprepared: [], drops: [] });
});

test("19-R4: the message after a save names a spell unprepared but kept in the book, and not one still prepared", () => {
  const before = wizardTwo();
  const after = reprojectSheet(before, { play: { ...before.play, preparedSpellIds: [3, 1, 5, 2].map(id) } });
  expect(droppedNames(before, after, { preparedSpellIds: [id(4)], spentPoolIds: [] })).toBe("No longer prepared: Book 4.");
  // The save under lock kept it prepared after all: nothing is reported.
  expect(droppedNames(before, before, { preparedSpellIds: [id(4)], spentPoolIds: [] })).toBe("");
});

describe("19-R3 fix round 2: a moved level that acquires its new class level", () => {
  const FT = "fighter" as PcClassId;
  const identity = ({ id, kind, name, source, origin, level }: PcCatalogOptionDetail): PcCatalogOptionIdentity => ({ id, kind, name, source, origin, level });
  const detail = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail =>
    ({ id, kind, name, source: "HB", origin: "homebrew", revision: 1, sections: [{ text: `${name}.` }], metadata: {}, choices: [], references: [], ...patch });
  const surge = detail(951, "classFeature", "Action Surge", { level: 2 });
  /** Fighter 2's feature that raises INT by 2 as the level is taken: the Wizard's limit rises with it. */
  const keen = detail(952, "classFeature", "Keen Drill", { level: 2, metadata: { abilityIncreases: [{ ability: "int", amount: 2 }] } });
  const fighter = (raises: boolean) => detail(950, "class", "Fighter", {
    references: [surge, ...(raises ? [keen] : [])].map(target => ({ relation: "progression" as const, option: identity(target), level: 2 })) });

  /** Wizard 1 / Fighter 1 / Wizard 2 in that order, INT 16, a formula Wizard (INT modifier + level), book 1–5 prepared. */
  function wizardFighterWizard(): PcSheet {
    const sheet = wizardTwo([1, 2, 3, 4, 5]);
    const wizard = { ...sheet.build.classes[0], rules: { spellcasting: {
      ability: "int" as const, progression: "full" as const, preparation: "prepared" as const, countFormula: { ability: "int" as const, levelFactor: 1 } } } };
    const hp = { method: "max" as const, value: 6 };
    return reprojectSheet(sheet, { build: { ...sheet.build,
      classes: [wizard, { id: FT, origin: { name: "Fighter", catalogId: 950, catalogRevision: 1, choices: [] }, level: 1, hitDie: 10 }],
      levels: [{ level: 1, classId: WZ, spells: [], hp }, { level: 2, classId: FT, spells: [], hp }, { level: 3, classId: WZ, spells: [], hp }],
    } });
  }
  const move: PcChange = { kind: "class", level: 3, toClassId: FT };
  const render = (raises: boolean) => renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [fighter(raises), surge, keen] }).adapter}><Probe change={move} /></PcCatalogAdapterContext.Provider>,
    { sheet: wizardFighterWizard() });

  test("the save confirms the trim its Removes lines show, after an acquisition that leaves the limit alone", async () => {
    render(false);
    await waitFor(() => expect(probe().acquire).toBeGreaterThan(0));
    // INT 16 at Wizard 1: 3 + 1, so the newest of the five goes.
    expect(probe()).toMatchObject({ unprepared: [id(5)], drops: [id(5)], removes: ["Book 5 (no longer prepared)"] });
  });

  test("an acquisition that raises the limit unprepares nothing, and the save confirms that empty list", async () => {
    render(true);
    await waitFor(() => expect(probe().acquire).toBeGreaterThan(0));
    // INT 18 from Keen Drill: 4 + 1, so the five stay prepared.
    expect(probe()).toMatchObject({ unprepared: [], drops: [], removes: [] });
  });
});
