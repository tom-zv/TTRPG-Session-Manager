import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcBuild, PcClassId, PcLevelRecord, PcSheet, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { realCatalog, realOption, realSheet } from "../testSupport/realShapes.js";
import { renderSheet, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// Step 10-r7: a level record names the class spells picked at that level, written by the Level stop's save, so a finished
// stop lists its own spells (P5-U4's "What this level added"). A record without them says nothing about its spells.

const BARD = realOption("class", "Bard").id;
const CLASS = "class-1" as PcClassId;
const SPELLS = [
  spellSummary(801, "Vicious Mockery", 0, ["Bard"]), spellSummary(802, "Minor Illusion", 0, ["Bard"]), spellSummary(803, "Light", 0, ["Bard"]),
  spellSummary(811, "Healing Word", 1, ["Bard"]), spellSummary(812, "Charm Person", 1, ["Bard"]), spellSummary(813, "Sleep", 1, ["Bard"]),
  spellSummary(814, "Thunderwave", 1, ["Bard"]), spellSummary(815, "Dissonant Whispers", 1, ["Bard"]), spellSummary(816, "Faerie Fire", 1, ["Bard"]),
  spellSummary(821, "Shatter", 2, ["Bard"]),
];
const spell = (id: number, availability: PcSpell["availability"]): PcSpell => {
  const summary = SPELLS.find(entry => entry.id === id)!;
  return { id: `spell-${id}` as PcSpellId, name: summary.name, source: "XPHB", spellId: id, level: summary.level, availability };
};

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderBuild(sheet: PcSheet, options: Partial<RenderSheetOptions> = {}) {
  const catalog = createFakeCatalog({ options: realCatalog(), spells: SPELLS, spellLists: { [BARD]: SPELLS.map(entry => entry.id) } });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet, ...options });
}

/** The real Human Entertainer Bard at Bard 3: its class spells, and a record for each level with only the given spells named. */
function bardThree(records: Record<number, number[] | undefined>): PcSheet {
  const sheet = realSheet("humanBard");
  const held = [801, 802, 811, 812, 813, 814, 815, 821];
  const levels: PcLevelRecord[] = [1, 2, 3].map(level => ({
    level, classId: CLASS, hp: { method: "average", value: 5 }, ...(records[level] ? { spells: records[level] } : {}),
  }));
  const build: PcBuild = {
    ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, level: 3 })), levels,
    spellSources: sheet.build.spellSources.map(source => source.classId === CLASS
      ? { ...source, spells: held.map(id => spell(id, SPELLS.find(entry => entry.id === id)!.level === 0 ? "learned" : "preparable")) } : source),
  };
  return reprojectSheet(sheet, { build });
}

type User = ReturnType<typeof userEvent.setup>;
async function finishedLevel(user: User, level: number) {
  await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: `Level ${level}` }));
  return screen.findByRole("form", { name: `Finished Level ${level}` });
}

describe("a finished Bard's level lists the spells picked at it", () => {
  test("Level 1 lists its two cantrips and four spells, Level 2 its own, and Level 3, with no record of its spells, none", async () => {
    const user = userEvent.setup();
    renderBuild(bardThree({ 1: [801, 802, 811, 812, 813, 814], 2: [815] }));
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });

    const one = await finishedLevel(user, 1);
    const summaryOne = within(one).getByText(/^What this level added/);
    expect(summaryOne).toHaveTextContent("6 spells");
    await user.click(summaryOne);
    const listOne = within(summaryOne.closest("details")!).getByText("Spells").closest("li")!;
    expect(listOne).toHaveTextContent("Vicious Mockery, Minor Illusion, Healing Word, Charm Person, Sleep, Thunderwave");

    const two = await finishedLevel(user, 2);
    const summaryTwo = within(two).getByText(/^What this level added/);
    expect(summaryTwo).toHaveTextContent("1 spell");
    await user.click(summaryTwo);
    expect(within(summaryTwo.closest("details")!).getByText("Spells").closest("li")).toHaveTextContent("Dissonant Whispers");

    // Shatter was picked at some level before records named their spells: no level claims it.
    const three = await finishedLevel(user, 3);
    const summaryThree = within(three).queryByText(/^What this level added/);
    expect(summaryThree?.textContent ?? "").not.toMatch(/spell/);
    const addedThree = summaryThree?.closest("details");
    if (addedThree) expect(within(addedThree as HTMLElement).queryByText("Spells")).not.toBeInTheDocument();
    expect(within(three).queryByText(/Shatter/)).not.toBeInTheDocument();
  });
});

describe("the Level stop's save names the spells it picked", () => {
  test("Level 2 of the real Bard: the cantrip and spell picked go into its record, and the earlier record is left as saved", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(withGrantedLevel(realSheet("humanBard"), 2), { run: (_command, current) => ({ kind: "ok", sheet: current }) });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    await user.click(await stop.findByRole("button", { name: "Spells" }));
    const cantrips = within(stop.getByRole("group", { name: "Cantrips" }));
    const prepared = within(stop.getByRole("group", { name: /^Level 1.*spells$/ }));
    await user.click(cantrips.getByRole("checkbox", { name: "Light" }));
    await user.click(prepared.getByRole("checkbox", { name: "Faerie Fire" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const { build } = recorder.saves[0];
    expect(build.levels?.find(record => record.level === 2)?.spells).toEqual([803, 816]);
    // The earlier record is left as it was saved.
    expect(build.levels?.find(record => record.level === 1)?.spells).toBeUndefined();
  });
});
