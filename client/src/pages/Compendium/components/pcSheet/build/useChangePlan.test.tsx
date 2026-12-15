import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import type { PcClassId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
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
  return <output aria-label="probe">{JSON.stringify({ unprepared: save?.unprepared ?? null, drops: plan?.drops.preparedSpellIds ?? null })}</output>;
}
const probe = () => JSON.parse(screen.getByLabelText("probe").textContent) as { unprepared: PcSpellId[] | null; drops: PcSpellId[] | null };

test("19-R3: an Undo's save names the preparations its preview unprepares, and none when it unprepares none", () => {
  const undo: PcChange = { kind: "removeLevels", fromLevel: 2 };
  const view = renderSheet(<Probe change={undo} />, { sheet: wizardTwo() });
  expect(probe()).toEqual({ unprepared: [id(4)], drops: [id(4)] });
  view.unmount();
  renderSheet(<Probe change={undo} />, { sheet: wizardTwo([1, 2]) });
  expect(probe()).toEqual({ unprepared: [], drops: [] });
});

test("19-R4: the message after a save names a spell unprepared but kept in the book, and not one still prepared", () => {
  const before = wizardTwo();
  const after = reprojectSheet(before, { play: { ...before.play, preparedSpellIds: [3, 1, 5, 2].map(id) } });
  expect(droppedNames(before, after, { preparedSpellIds: [id(4)], spentPoolIds: [] })).toBe("No longer prepared: Book 4.");
  // The save under lock kept it prepared after all: nothing is reported.
  expect(droppedNames(before, before, { preparedSpellIds: [id(4)], spentPoolIds: [] })).toBe("");
});
