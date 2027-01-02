import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogSpellcastingRules } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureChoice, PcLevelRecord, PcPoolId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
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
function bardThree(records: Record<number, number[]>): PcSheet {
  const sheet = realSheet("humanBard");
  const held = [801, 802, 811, 812, 813, 814, 815, 821];
  const levels: PcLevelRecord[] = [1, 2, 3].map(level => ({
    level, classId: CLASS, hp: { method: "average", value: 5 }, spells: records[level] ?? [],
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
  test("Level 1 lists its two cantrips and four spells, Level 2 its own, and Level 3, which picked none, none", async () => {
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

    // Shatter was added later, outside a Level stop: no level claims it.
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
    expect(build.levels?.find(record => record.level === 1)?.spells).toEqual([]);
  });
});

// catalog-effects-gaps 09 (design §6, 08's contract): a school Savant's free book picks at their own stop. They come from the
// owning class's list (the Wizard's, or the Mage's for the WoW copy), in the school, up to the class's rank at the award, and
// never a spell the book holds or another pick of the stop takes. They are sent as the subclass's answer with one line each,
// and never as ordinary picks of the level's record.
describe("a Diviner's Savant picks (09)", () => {
  const WIZARD = "wizard" as PcClassId;
  const BOOK = "wizard-book" as PcSpellSourceId;
  const savant = (level: number, count: number, ranks: number, school: "divination" | "evocation" = "divination"): PcCatalogChoice => ({
    kind: "spell", destination: "book", key: `savant-${level}`, label: school === "divination" ? "Divination Savant" : "Evocation Savant", level, count,
    filter: { classes: ["Wizard"], schools: [school], levels: Array.from({ length: ranks }, (_, i) => i + 1) },
  });
  const base = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail =>
    ({ source: "XPHB", origin: "imported", revision: 1, sections: [{ text: `${detail.name}.` }], metadata: {}, choices: [], references: [], ...detail });
  const casting: PcCatalogSpellcastingRules = { progression: "full", preparation: "prepared", ability: "int", bookByLevel: [6, 2, 2, 2, 2], countByLevel: [4, 5, 6, 7, 9] };
  const wizard = base({ id: 970, kind: "class", name: "Wizard", metadata: { hitDie: { count: 1, faces: 6 }, spellcasting: casting, subclassEntryLevel: 3 } });
  const diviner = base({ id: 971, kind: "subclass", name: "Diviner", level: 3, parent: { id: wizard.id, kind: "class", name: "Wizard", source: "XPHB", origin: "imported" },
    choices: [savant(3, 2, 2), savant(5, 1, 3), savant(7, 1, 4)] });
  const divination = { school: "divination" as const };
  const SPELLS = [
    spellSummary(901, "Comprehend Languages", 1, ["Wizard"], divination), spellSummary(902, "Detect Thoughts", 2, ["Wizard"], divination),
    spellSummary(903, "Detect Magic", 1, ["Wizard"], divination), spellSummary(904, "Identify", 1, ["Wizard"], divination),
    spellSummary(905, "Clairvoyance", 3, ["Wizard"], divination), spellSummary(906, "Magic Missile", 1, ["Wizard"]),
    spellSummary(907, "Augury", 2, ["Cleric"], divination), spellSummary(908, "See Invisibility", 2, ["Wizard"], divination),
    spellSummary(909, "Fireball", 3, ["Wizard"]), spellSummary(910, "Locate Object", 2, ["Wizard"], divination),
    spellSummary(911, "Shield", 1, ["Wizard"], { school: "abjuration" }), spellSummary(912, "Counterspell", 3, ["Wizard"], { school: "abjuration" }),
    spellSummary(913, "Tongues", 3, ["Wizard"], divination),
  ];
  // Augury is on no Wizard list; See Invisibility is, but the list read leaves it out here to show the list is read.
  const LIST = [901, 902, 903, 904, 905, 906, 909, 910, 911, 912, 913];
  const held = (id: number): PcSpell => {
    const summary = SPELLS.find(entry => entry.id === id)!;
    return { id: `spell-${id}` as PcSpellId, name: summary.name, source: "XPHB", spellId: id, level: summary.level, availability: "preparable", inSpellbook: true };
  };

  // The WoW Mage copies the Wizard; its Evoker reads the Mage's list. This one's first award names rank 3, which a
  // Wizard 3 has not reached: the class's rank at the award caps it.
  const mage = { ...wizard, id: 972, name: "Mage", source: "WoW" };
  const evoker = base({ id: 973, kind: "subclass", name: "Evoker", source: "WoW", level: 3, parent: { id: mage.id, kind: "class", name: "Mage", source: "WoW", origin: "imported" },
    choices: [savant(3, 2, 3, "evocation")] });
  const MAGE_LIST = [906, 909, 914, 915];
  // A Mage borrowing the Wizard's subclasses: the school reads the Mage's list.
  const borrower: PcCatalogOptionDetail = { ...mage, id: 974, references: [{ relation: "mention", grantsSubclass: true,
    option: { id: wizard.id, kind: "class", name: "Wizard", source: "XPHB", origin: "imported" } }] };
  const EVOCATIONS = [spellSummary(914, "Burning Hands", 1, ["Wizard"]), spellSummary(915, "Shatter", 2, ["Wizard"]), spellSummary(916, "Thunderwave", 1, ["Wizard"])];

  /** Jonas: Wizard `level` · Diviner, with Detect Magic and Magic Missile in the book and `answers` on the subclass. */
  function jonas(level: number, answers: PcFeatureChoice[] = [], [cls, sub]: [PcCatalogOptionDetail, PcCatalogOptionDetail | null] = [wizard, diviner]): PcSheet {
    const sheet = realSheet("humanBard");
    const build: PcBuild = {
      ...sheet.build, startingClassId: WIZARD, features: [], pools: [],
      classes: [{ id: WIZARD, origin: pcBuildOrigin(cls), ...(sub ? { subclass: { ...pcBuildOrigin(sub), choices: answers } } : {}), level, hitDie: 6, rules: { spellcasting: casting } }],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: WIZARD, spells: [], hp: { method: "average" as const, value: 4 } })),
      spellSources: [{ id: BOOK, origin: { name: cls.name, catalogId: cls.id }, classId: WIZARD, ability: "int", ritualFromSpellbook: true, spells: [held(903), held(906)] }],
    };
    return reprojectSheet(sheet, { build });
  }
  function renderJonas(sheet: PcSheet, options: Partial<RenderSheetOptions> = {}) {
    const catalog = createFakeCatalog({ options: [wizard, diviner, mage, evoker, borrower], spells: [...SPELLS, ...EVOCATIONS],
      spellLists: { [wizard.id]: [...LIST, 914, 916], [mage.id]: MAGE_LIST, [borrower.id]: [901, 903, 914] } });
    return { ...renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet, ...options }), catalog };
  }
  const offered = (panel: ReturnType<typeof within>) => panel.getAllByRole("checkbox").map((box: HTMLElement) => box.getAttribute("aria-label") ?? box.closest("label")?.textContent);

  test("a school borrowed from the Wizard offers the borrowing class's own list", async () => {
    const user = userEvent.setup();
    renderJonas(jonas(3, [], [borrower, diviner]));
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });
    const stop = within(await finishedLevel(user, 3));
    await user.click(stop.getByRole("button", { name: /Divination Savant/ }));
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: /Comprehend Languages/ });
    expect(offered(panel)).toEqual(["Comprehend Languages"]);
  });

  test("the finished Level 3 stop asks one grouped question of two: the Wizard list's divinations of rank 1–2 the book lacks", async () => {
    const user = userEvent.setup();
    const { recorder } = renderJonas(jonas(3));
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });
    const stop = within(await finishedLevel(user, 3));
    const savantRows = stop.getAllByRole("button", { name: /Divination Savant/ });
    expect(savantRows).toHaveLength(1);
    await user.click(savantRows[0]);
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: /Comprehend Languages/ });
    // Not Detect Magic (in the book), Shield (abjuration), Clairvoyance (rank 3), Augury or See Invisibility (off the list).
    expect(offered(panel)).toEqual(["Comprehend Languages", "Identify", "Detect Thoughts", "Locate Object"]);
    await user.click(panel.getByRole("checkbox", { name: "Comprehend Languages" }));
    await user.click(panel.getByRole("checkbox", { name: "Detect Thoughts" }));
    expect(savantRows[0]).toHaveAccessibleDescription(/Done Comprehend Languages, Detect Thoughts/);
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.acquire).toEqual([{
      optionId: diviner.id, classId: WIZARD,
      selections: [{ key: "savant-3", selections: [expect.objectContaining({ spellId: 901, label: "Comprehend Languages" }), expect.objectContaining({ spellId: 902, label: "Detect Thoughts" })] }],
      keys: [`${diviner.id}:spell:choice.savant-3.901`, `${diviner.id}:spell:choice.savant-3.902`],
    }]);
    // Free picks are no ordinary picks of a level.
    expect(save.build.levels?.flatMap(record => record.spells)).toEqual([]);
  });

  // 09-R2: a book made before class links has no classId; the server finds it by its origin and refuses a spell it holds.
  test("a legacy book without a class link still keeps its spells out of the award, before any pick", async () => {
    const user = userEvent.setup();
    const sheet = jonas(3);
    renderJonas(reprojectSheet(sheet, { build: { ...sheet.build, spellSources: sheet.build.spellSources.map(({ classId: _classId, ...source }) => source) } }));
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });
    const stop = within(await finishedLevel(user, 3));
    await user.click(stop.getByRole("button", { name: /Divination Savant/ }));
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: /Comprehend Languages/ });
    expect(offered(panel)).toEqual(["Comprehend Languages", "Identify", "Detect Thoughts", "Locate Object"]);
  });

  test("a partial award reopens as one row with its held pick, is finished with the whole answer, and a refusal keeps the draft for a retry", async () => {
    const user = userEvent.setup();
    const stored = { key: "a", label: "Comprehend Languages", spellId: 901 };
    const sheet = jonas(3, [{ key: "savant-3", selections: [stored] }]);
    // As the server stores a held pick: its book row, marked on the subclass as this award's.
    const partial = reprojectSheet(sheet, { build: { ...sheet.build,
      classes: sheet.build.classes.map(entry => ({ ...entry, subclass: { ...entry.subclass!, applied: [pcSpellMark(held(901).id, "book", 3, "classLevel", "savant-3")] } })),
      spellSources: sheet.build.spellSources.map(source => ({ ...source, spells: [...source.spells, held(901)] })) } });
    let refuse = true;
    const { recorder } = renderJonas(partial, { saveBuild: (change, current) => refuse
      ? { kind: "invalid", issues: [{ path: "acquire.0.selections.0.selections.1.spellId", message: "The spell is not available for this class award." }] }
      : { kind: "ok", sheet: reprojectSheet(current, { build: change.build }) } });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const nav = within(await screen.findByRole("navigation", { name: "Build track" }));
    expect(nav.getByRole("button", { name: "Level 3" })).toHaveAccessibleDescription(/1 open/);
    const stop = within(await finishedLevel(user, 3));
    const savantRow = stop.getByRole("button", { name: /Divination Savant/ });
    expect(savantRow).toHaveAccessibleDescription(/Comprehend Languages · 1 of 2/);
    await user.click(savantRow);
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    // The held pick is this award's own: listed and pressed though the book holds it.
    expect(await panel.findByRole("checkbox", { name: "Comprehend Languages" })).toBeChecked();
    await user.click(panel.getByRole("checkbox", { name: "Detect Thoughts" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const request = recorder.saves[0].acquire?.find(entry => entry.optionId === diviner.id);
    // The whole answer goes, the held pick as stored; only the new pick has a line to confirm.
    expect(request?.selections).toEqual([{ key: "savant-3", selections: [stored, expect.objectContaining({ spellId: 902 })] }]);
    expect(request?.keys).toEqual([`${diviner.id}:spell:choice.savant-3.902`]);
    expect(await stop.findByText("Diviner: The spell is not available for this class award.")).toBeVisible();
    expect(stop.getByRole("button", { name: /Divination Savant/ })).toHaveAccessibleDescription(/Comprehend Languages, Detect Thoughts/);
    refuse = false;
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].acquire).toEqual(recorder.saves[0].acquire);
  });

  test("choosing Diviner at the open Level 3 stop asks its award there and sends it with the subclass", async () => {
    const user = userEvent.setup();
    const { recorder } = renderJonas(withGrantedLevel(jonas(2, [], [wizard, null]), 3), { run: (_command, current) => ({ kind: "ok", sheet: current }) });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 3" }));
    expect(stop.queryByRole("button", { name: /Divination Savant/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Wizard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Diviner\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Diviner" }));
    await user.click(await stop.findByRole("button", { name: /Divination Savant/ }));
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: "Comprehend Languages" });
    expect(offered(panel)).toEqual(["Comprehend Languages", "Identify", "Detect Thoughts", "Locate Object"]);
    await user.click(panel.getByRole("checkbox", { name: "Comprehend Languages" }));
    await user.click(panel.getByRole("checkbox", { name: "Detect Thoughts" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 3" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.classes[0].subclass?.catalogId).toBe(diviner.id);
    expect(save.acquire?.find(request => request.optionId === diviner.id)).toMatchObject({
      classId: WIZARD, selections: [{ key: "savant-3", selections: [expect.objectContaining({ spellId: 901 }), expect.objectContaining({ spellId: 902 })] }],
      keys: expect.arrayContaining([`${diviner.id}:spell:choice.savant-3.901`, `${diviner.id}:spell:choice.savant-3.902`]),
    });
    expect(save.build.levels?.find(record => record.level === 3)?.spells).toEqual([]);
  });

  // 09-R1: only the answers Confirm sends reserve a spell. A cleared subclass's or another class's drafts stay for a switch back.
  test("clearing the subclass or giving the level to another class frees its Savant picks for ordinary ones", async () => {
    const user = userEvent.setup();
    const MAGE = "mage" as PcClassId;
    const sheet = jonas(2, [], [wizard, null]);
    // A second caster with a book of its own, reading the same list. Its own entity: a stop's answers outlive the view.
    const twoBooks = reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: sheet.entity.templateId + 9001 }, build: { ...sheet.build,
      classes: [...sheet.build.classes, { ...sheet.build.classes[0], id: MAGE, origin: pcBuildOrigin(mage), level: 2 }],
      levels: [...sheet.build.levels ?? [], ...[3, 4].map(level => ({ level, classId: MAGE, spells: [], hp: { method: "average" as const, value: 4 } }))],
      spellSources: [...sheet.build.spellSources, { ...sheet.build.spellSources[0], id: "mage-book" as PcSpellSourceId, origin: { name: mage.name, catalogId: mage.id }, classId: MAGE }] } });
    const catalog = createFakeCatalog({ options: [wizard, diviner, mage, evoker], spells: [...SPELLS, ...EVOCATIONS], spellLists: { [wizard.id]: LIST, [mage.id]: LIST } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
      { sheet: withGrantedLevel(twoBooks, 5), run: (_command, current) => ({ kind: "ok", sheet: current }) });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 5" }));
    await user.click(stop.getByRole("radio", { name: "Wizard 2 → 3" }));
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Wizard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Diviner\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Diviner" }));
    await user.click(await stop.findByRole("button", { name: /Divination Savant/ }));
    const panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await user.click(await panel.findByRole("checkbox", { name: "Detect Thoughts" }));
    const bookOffers = async () => {
      await user.click(stop.getByRole("button", { name: "Spells" }));
      const ordinary = within(stop.getByRole("group", { name: /^Add to spellbook/ }));
      await ordinary.findByRole("checkbox", { name: "Locate Object" });
      return offered(ordinary);
    };
    expect(await bookOffers()).not.toContain("Detect Thoughts");

    // Cleared: the award and its request are gone, so the spell is an ordinary pick again.
    await user.click(stop.getByRole("button", { name: "Clear" }));
    expect(stop.queryByRole("button", { name: /Divination Savant/ })).toBeNull();
    expect(await bookOffers()).toContain("Detect Thoughts");

    // Back to Diviner: the kept draft answers the award again and reserves its spell.
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const again = within(await stop.findByRole("region", { name: "Choose Wizard subclass" }));
    await user.click(await again.findByRole("option", { name: /^Diviner\b/ }));
    await user.click(await again.findByRole("button", { name: "Select Diviner" }));
    expect(await stop.findByRole("button", { name: /Divination Savant/ })).toHaveAccessibleDescription(/Detect Thoughts/);
    expect(await bookOffers()).not.toContain("Detect Thoughts");

    // The Mage takes the level: the Wizard's subclass answer is not sent, so the Mage's book may add the spell.
    await user.click(stop.getByRole("button", { name: /^Class\b/ }));
    await user.click(stop.getByRole("radio", { name: "Mage 2 → 3" }));
    expect(await bookOffers()).toContain("Detect Thoughts");
    await user.click(within(stop.getByRole("group", { name: /^Add to spellbook/ })).getByRole("checkbox", { name: "Locate Object" }));

    // Back to the Wizard: the Mage's ordinary pick is not sent, so the Savant award may take it.
    await user.click(stop.getByRole("button", { name: /^Class\b/ }));
    await user.click(stop.getByRole("radio", { name: "Wizard 2 → 3" }));
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const last = within(await stop.findByRole("region", { name: "Choose Wizard subclass" }));
    await user.click(await last.findByRole("option", { name: /^Diviner\b/ }));
    await user.click(await last.findByRole("button", { name: "Select Diviner" }));
    await user.click(await stop.findByRole("button", { name: /Divination Savant/ }));
    expect(await within(stop.getByRole("region", { name: /Divination Savant/ })).findByRole("checkbox", { name: "Locate Object" })).toBeVisible();
  });

  test("the Mage's Evoker reads the Mage's list, capped at the rank a Wizard 3 casts", async () => {
    const user = userEvent.setup();
    renderJonas(jonas(3, [], [mage, evoker]));
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });
    const stop = within(await finishedLevel(user, 3));
    await user.click(stop.getByRole("button", { name: /Evocation Savant/ }));
    const panel = within(stop.getByRole("region", { name: /Evocation Savant/ }));
    await panel.findByRole("checkbox", { name: "Burning Hands" });
    // Not Thunderwave (the Wizard's list only), Magic Missile (in the book) or Fireball (rank 3).
    expect(offered(panel)).toEqual(["Burning Hands", "Shatter"]);
  });

  test("at the open Level 5 stop the award and the ordinary book picks leave out each other's, and only the ordinary ones are the level's", async () => {
    const user = userEvent.setup();
    const answered = [{ key: "savant-3", selections: [{ key: "a", label: "Comprehend Languages", spellId: 901 }, { key: "b", label: "Detect Thoughts", spellId: 902 }] }];
    const sheet = jonas(4, answered);
    const withPicks = reprojectSheet(sheet, { build: { ...sheet.build, spellSources: sheet.build.spellSources.map(source => ({ ...source, spells: [...source.spells, held(901), held(902)] })) } });
    const { recorder } = renderJonas(withGrantedLevel(withPicks, 5), { run: (_command, current) => ({ kind: "ok", sheet: current }) });
    await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 5" }));
    await user.click(await stop.findByRole("button", { name: /Divination Savant/ }));
    let panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: "Clairvoyance" });
    // Rank 3 is reached at Wizard 5; the book's four are not offered.
    expect(offered(panel)).toEqual(["Identify", "Locate Object", "Clairvoyance", "Tongues"]);
    await user.click(panel.getByRole("checkbox", { name: "Clairvoyance" }));

    // The book's ordinary additions at Wizard 5 are of rank 3; the free pick is not one of them.
    await user.click(stop.getByRole("button", { name: "Spells" }));
    const ordinary = within(stop.getByRole("group", { name: /^Add to spellbook/ }));
    await ordinary.findByRole("checkbox", { name: "Tongues" });
    // One rank is grouped by school: abjuration, divination, evocation. Clairvoyance is not offered.
    expect(offered(ordinary)).toEqual(["Counterspell", "Tongues", "Fireball"]);
    await user.click(ordinary.getByRole("checkbox", { name: "Tongues" }));
    await user.click(ordinary.getByRole("checkbox", { name: "Fireball" }));

    await user.click(stop.getByRole("button", { name: /Divination Savant/ }));
    panel = within(stop.getByRole("region", { name: /Divination Savant/ }));
    await panel.findByRole("checkbox", { name: "Clairvoyance" });
    expect(offered(panel)).toEqual(["Identify", "Locate Object", "Clairvoyance"]);

    await user.click(stop.getByRole("button", { name: "Confirm Level 5" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const subclass = save.acquire?.filter(request => request.optionId === diviner.id);
    expect(subclass).toEqual([expect.objectContaining({
      classId: WIZARD, selections: [{ key: "savant-5", selections: [expect.objectContaining({ spellId: 905, label: "Clairvoyance" })] }],
      keys: expect.arrayContaining([`${diviner.id}:spell:choice.savant-5.905`]),
    })]);
    expect(save.build.levels?.find(record => record.level === 5)?.spells).toEqual([913, 909]);
    // The ordinary picks go into the book in the save; the free one comes from its line.
    expect(save.build.spellSources[0].spells.map(spell => spell.spellId)).toEqual([903, 906, 901, 902, 913, 909]);
  });

  // XPHB p. 167: the book spells Mastery and Signature Spells take include those the same level writes in the book.
  describe("a pick from the spellbook at the stop that writes the spell", () => {
    const mastery = base({ id: 980, kind: "classFeature", name: "Spell Mastery", level: 18, metadata: { spellGroups: [{ id: "spells-1", label: "Spells" }] },
      choices: [{ kind: "spell", key: "spell-mastery-1", label: "Mastered level 1 spell", level: 18, count: 1, filter: { levels: [1], inSpellbook: true, castingUnit: "action" },
        mode: "prepared", spellGrant: { groupId: "spells-1", levelBasis: "classLevel", terms: { kind: "atWill" }, withSlot: true } }] });
    const signature = base({ id: 981, kind: "classFeature", name: "Signature Spells", level: 20, metadata: { spellGroups: [{ id: "spells-1", label: "Spells" }] },
      choices: [{ kind: "spell", key: "signature-spells", label: "Signature Spells picks", level: 20, count: 2, filter: { levels: [3], inSpellbook: true },
        mode: "prepared", spellGrant: { groupId: "spells-1", levelBasis: "classLevel", terms: { kind: "limited", capacity: { kind: "fixed", uses: 1 }, recovery: "short", per: "spell" }, withSlot: true } }] });
    const rules = { ...casting, allowLowerBookLevels: true, bookByLevel: [6, ...Array<number>(19).fill(2)], countByLevel: Array<number>(20).fill(5) };
    const caster = (from: PcCatalogOptionDetail): PcCatalogOptionDetail => ({ ...from, metadata: { ...from.metadata, spellcasting: rules },
      references: [mastery, signature].map(option => ({ relation: "progression", option, level: option.level! })) });

    async function atStop(user: User, cls: PcCatalogOptionDetail, level: number) {
      const sheet = jonas(level - 1, [], [cls, null]);
      const ready = reprojectSheet(sheet, { build: { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, rules: { spellcasting: rules } })) } });
      const catalog = createFakeCatalog({ options: [cls, mastery, signature], spells: SPELLS, spellLists: { [cls.id]: LIST } });
      const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
        { sheet: withGrantedLevel(ready, level), run: (_command, current) => ({ kind: "ok", sheet: current }) });
      await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
      const stop = within(await screen.findByRole("form", { name: `Level ${level}` }));
      const pick = async (row: string | RegExp, group: RegExp, names: string[]) => {
        await user.click(await stop.findByRole("button", { name: row }));
        for (const name of names) await user.click(await within(await stop.findByRole("group", { name: group })).findByRole("checkbox", { name }));
      };
      return { recorder, stop, pick };
    }

    test.each([
      ["Wizard 18", wizard, 18, ["Comprehend Languages", "Shield"], /^Mastered level 1 spell/, ["Comprehend Languages"], [901, 911]],
      ["Mage 18", mage, 18, ["Comprehend Languages", "Shield"], /^Mastered level 1 spell/, ["Comprehend Languages"], [901, 911]],
      ["Wizard 20", wizard, 20, ["Fireball", "Tongues"], /^Signature Spells picks/, ["Fireball", "Tongues"], [909, 913]],
    ])("%s confirms, writing the spell in the book and answering the choice", async (_, cls, level, written, row, picked, ids) => {
      const user = userEvent.setup();
      const { recorder, stop, pick } = await atStop(user, caster(cls), level);
      await pick("Spells", /^Add to spellbook/, written);
      await pick(row, row, picked);
      await user.click(stop.getByRole("button", { name: `Confirm Level ${level}` }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      const [{ build, acquire }] = recorder.saves;
      expect(build.levels?.at(-1)?.spells).toEqual(ids);
      expect(build.spellSources[0].spells.map(spell => [spell.spellId, spell.inSpellbook])).toEqual([903, 906, ...ids].map(id => [id, true]));
      expect(acquire?.flatMap(request => request.selections ?? []).flatMap(answer => answer.selections.map(selection => selection.label))).toEqual(picked);
    });

    test("a spell already in the book is not offered to it again once mastered", async () => {
      const user = userEvent.setup();
      const { stop, pick } = await atStop(user, caster(wizard), 18);
      await pick(/^Mastered level 1 spell/, /^Mastered level 1 spell/, ["Magic Missile"]);
      await user.click(stop.getByRole("button", { name: "Spells" }));
      const ordinary = within(stop.getByRole("group", { name: /^Add to spellbook/ }));
      await ordinary.findByRole("checkbox", { name: "Shield" });
      expect(ordinary.queryByRole("checkbox", { name: "Magic Missile" })).toBeNull();
    });
  });
});

describe("P8B-R4: a finished level omits spells already named by an answer of that level", () => {
  const WL = "warlock" as PcClassId;
  const PACT = "warlock-pact" as PcSpellSourceId;
  const warlock: PcCatalogOptionDetail = {
    id: 990, kind: "class", name: "Warlock", source: "XPHB", origin: "imported", revision: 1,
    sections: [{ text: "Warlock." }],
    metadata: {
      hitDie: { count: 1, faces: 8 },
      spellcasting: { ability: "cha", progression: "pact", preparation: "known" },
      spellGroups: [{ id: "mystic-arcanum", label: "Mystic Arcanum" }],
    },
    choices: [{
      kind: "spell", key: "mystic-arcanum-6", label: "Mystic Arcanum · Level 6 spell", count: 1, level: 11, mode: "innate",
      spellGrant: {
        groupId: "mystic-arcanum", levelBasis: "classLevel", withSlot: false,
        terms: { kind: "limited", per: "group", bucketId: "mystic-arcanum-6", recovery: "long", capacity: { kind: "fixed", uses: 1 } },
      },
      filter: { levels: [6] },
    }],
    references: [],
  };
  const WARLOCK_SPELLS = [
    spellSummary(851, "Synaptic Static", 5, ["Warlock"]),
    spellSummary(861, "Arcane Gate", 6, ["Warlock"]),
  ];

  function warlockEleven(recordSpells: number[]): PcSheet {
    const base = realSheet("humanBard");
    const levels: PcLevelRecord[] = Array.from({ length: 11 }, (_, index) => ({
      level: index + 1, classId: WL, hp: { method: "average", value: 5 }, spells: index + 1 === 11 ? recordSpells : [],
    }));
    const build: PcBuild = {
      ...base.build,
      startingClassId: WL,
      classes: [{
        id: WL, level: 11, hitDie: 8,
        origin: {
          ...pcBuildOrigin(warlock),
          choices: [{ key: "mystic-arcanum-6", selections: [{ key: "pick-1", label: "Arcane Gate", spellId: 861 }] }],
          applied: [pcSpellMark("spell-861" as PcSpellId, "pact", 11, "classLevel", "mystic-arcanum-6")],
        },
        rules: { spellcasting: warlock.metadata.spellcasting! },
      }],
      levels,
      features: [],
      pools: [],
      spellSources: [{
        id: PACT, classId: WL, origin: { name: "Warlock", catalogId: warlock.id },
        spells: [
          { id: "spell-851" as PcSpellId, name: "Synaptic Static", source: "XPHB", spellId: 851, level: 5, availability: "learned" },
          {
            id: "spell-861" as PcSpellId, name: "Arcane Gate", source: "XPHB", spellId: 861, level: 6, availability: "alwaysPrepared", withSlot: false,
            binding: { kind: "limited", per: "group", bucketId: "mystic-arcanum-6", recovery: "long", capacity: { kind: "fixed", uses: 1 }, poolId: "pool-ma-6" as PcPoolId, withSlot: false },
          },
        ],
      }],
    };
    return reprojectSheet(base, { build });
  }

  test("an adopted arcanum stays under its choice alone, while an ordinary spell of that level stays under Spells", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [warlock], spells: WARLOCK_SPELLS, spellLists: { [warlock.id]: [851, 861] } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
      { sheet: warlockEleven([851, 861]) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });

    const eleven = await finishedLevel(user, 11);
    const summary = within(eleven).getByText(/^What this level added/);
    expect(summary).toHaveTextContent("1 choice · 1 spell");
    await user.click(summary);
    const details = summary.closest("details")!;
    expect(within(details).getByText("Mystic Arcanum · Level 6 spell").closest("li")).toHaveTextContent("Arcane Gate");
    const spellsRow = within(details).getByText("Spells").closest("li")!;
    expect(spellsRow).toHaveTextContent("Synaptic Static");
    expect(spellsRow).not.toHaveTextContent("Arcane Gate");
  });

  test("when only the adopted arcanum is in the level record, What this level added shows no duplicate Spells row", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [warlock], spells: WARLOCK_SPELLS, spellLists: { [warlock.id]: [851, 861] } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>,
      { sheet: warlockEleven([861]) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await screen.findByRole("navigation", { name: "Build track" });

    const eleven = await finishedLevel(user, 11);
    const summary = within(eleven).getByText(/^What this level added/);
    expect(summary).toHaveTextContent("1 choice");
    expect(summary).not.toHaveTextContent(/spell/);
    await user.click(summary);
    const details = summary.closest("details")!;
    expect(within(details).getByText("Mystic Arcanum · Level 6 spell").closest("li")).toHaveTextContent("Arcane Gate");
    expect(within(details).queryByText("Spells")).toBeNull();
  });
});
