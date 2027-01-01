import { useState } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogSpellcasting, PcCatalogSpellcastingRules } from "shared/DTO/pcCatalog/types.js";
import type { PcClassId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { newPc, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally, type RenderSheetOptions } from "../testSupport/renderSheet.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { BuildChip } from "./BuildChip.js";
import { LooseEnds } from "./LooseEnds.js";
import { BuildView } from "./BuildView.js";
import { planLevelPreparation } from "shared/domain/encounters/dnd5e/pcLevelPreparation.js";
import { classSpellAsk, ClassSpellsPanel, NO_CLASS_SPELLS, withClassSpells } from "./classSpells.js";
import { SpellsTab } from "../spells/SpellsTab.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// A full caster that prepares, like the 2024 Bard: 2 cantrips and 4 prepared spells at level 1, 5 at level 2.
const SONG = 601;
const songCasting: PcCatalogSpellcasting = {
  ability: "cha", progression: "full", preparation: "prepared", countByLevel: [4, 5, 6, 7, 9], cantripsByLevel: [2, 2, 2, 3, 3],
};
const songweaver: PcCatalogOptionDetail = {
  id: SONG, kind: "class", name: "Songweaver", source: "IRONVALE", origin: "homebrew", revision: 1,
  sections: [{ text: "Magic through music." }], metadata: { hitDie: { count: 1, faces: 8 }, spellcasting: songCasting }, choices: [], references: [],
};
const SPELLS = [
  spellSummary(701, "Vicious Mockery", 0, ["Songweaver"], { school: "enchantment" }),
  spellSummary(702, "Minor Illusion", 0, ["Songweaver"], { school: "illusion" }),
  spellSummary(703, "Light", 0, ["Songweaver"]),
  spellSummary(711, "Healing Word", 1, ["Songweaver"], { school: "abjuration" }),
  spellSummary(712, "Charm Person", 1, ["Songweaver"], { school: "enchantment" }),
  spellSummary(713, "Sleep", 1, ["Songweaver"], { school: "enchantment", ritual: true }),
  spellSummary(714, "Thunderwave", 1, ["Songweaver"]),
  spellSummary(721, "Shatter", 2, ["Songweaver"]),
  // Not on the Songweaver's list.
  spellSummary(731, "Fire Bolt", 0, ["Wizard"]),
];

let nextId = 6100;

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderBuild(sheet: PcSheet, options: Partial<RenderSheetOptions> = {}, catalogOptions: PcCatalogOptionDetail[] = [songweaver]) {
  const catalog = createFakeCatalog({ options: catalogOptions, spells: SPELLS, spellLists: { [SONG]: [701, 702, 703, 711, 712, 713, 714, 721] } });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet, ...options });
}

type User = ReturnType<typeof userEvent.setup>;

/** Old Bram without a class. */
const classless = () => reprojectSheet(newPc, { entity: { ...newPc.entity, templateId: ++nextId, hp: 10 } });

const songId = "songweaver" as PcClassId;
const sourceId = "songweaver-spells" as PcSpellSourceId;
const spell = (id: number, name: string, level: number, availability: PcSpell["availability"]): PcSpell =>
  ({ id: `spell-${id}` as PcSpellId, name, source: "XPHB", spellId: id, level, availability });

/** A Songweaver 1 with level 2 granted: two cantrips, and three of its four prepared spells, all prepared. */
function songweaverOne(): PcSheet {
  const origin = { name: "Songweaver", book: "IRONVALE", catalogId: SONG, catalogRevision: 1, choices: [] };
  const base = reprojectSheet(newPc, {
    entity: { ...newPc.entity, templateId: ++nextId },
    build: {
      ...newPc.build,
      classes: [{ id: songId, origin, level: 1, hitDie: 8, rules: { spellcasting: songCasting } }],
      startingClassId: songId,
      levels: [{ level: 1, classId: songId, hp: { method: "max", value: 8 }, spells: [] }],
      spellSources: [{
        id: sourceId, origin, classId: songId,
        spells: [spell(701, "Vicious Mockery", 0, "learned"), spell(702, "Minor Illusion", 0, "learned"),
          spell(711, "Healing Word", 1, "preparable"), spell(712, "Charm Person", 1, "preparable"), spell(713, "Sleep", 1, "preparable")],
      }],
    },
  });
  return withGrantedLevel(reprojectSheet(base, { play: { ...base.play, preparedSpellIds: ["spell-711", "spell-712", "spell-713"] as PcSpellId[] } }), 2);
}

async function openLevelStop(user: User, level: number) {
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  return within(await screen.findByRole("form", { name: `Level ${level}` }));
}

describe("O11: a spellcasting class's level asks for its spells", () => {
  test("N9: a cantrip the character knows from another source is not offered again", async () => {
    const user = userEvent.setup();
    const base = classless();
    const initiate = { id: "initiate-spells" as PcSpellSourceId, origin: { name: "Magic Initiate" }, ability: "cha" as const, spells: [spell(702, "Minor Illusion", 0, "learned")] };
    renderBuild(reprojectSheet(base, { build: { ...base.build, spellSources: [...base.build.spellSources, initiate] } }));
    await user.click(screen.getByRole("button", { name: /^Start at Origin\b/ }));
    await screen.findByRole("form", { name: "Origin" });
    await user.click(screen.getByRole("button", { name: "Level 1" }));
    const stop = within(await screen.findByRole("form", { name: "Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await picker.findByRole("option", { name: /^Songweaver\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Songweaver" }));
    await user.click(await stop.findByRole("button", { name: "Spells" }));
    const cantrips = within(stop.getByRole("group", { name: "Cantrips" }));
    expect(cantrips.getByRole("checkbox", { name: "Vicious Mockery" })).toBeVisible();
    expect(cantrips.queryByRole("checkbox", { name: "Minor Illusion" })).not.toBeInTheDocument();
  });

  test("a new class waits for the whole plan before showing spell counts or accepting confirmation", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ options: [songweaver], spells: SPELLS });
    const catalog = { ...adapter, useDetails: (ids: readonly number[]) => ({ ...adapter.useDetails(ids), loading: ids.includes(SONG) }) };
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet: classless() });
    await user.click(screen.getByRole("button", { name: /^Start at Origin/ }));
    await user.click(await screen.findByRole("button", { name: "Level 1" }));
    const stop = within(await screen.findByRole("form", { name: "Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await picker.findByRole("option", { name: /^Songweaver/ }));
    await user.click(await picker.findByRole("button", { name: "Select Songweaver" }));
    expect(stop.getByRole("button", { name: "Confirm Level 1" })).toBeDisabled();
    expect(stop.queryByRole("button", { name: "Spells" })).not.toBeInTheDocument();
  });

  test("Level 1 offers the class's list with its limits; the picks go into the class's one source in the save, and the levelled one is prepared in the same save", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(classless(), {
      saveBuild: (change, current) => saveLocally(current, { ...change, build: { ...change.build,
        classes: change.build.classes.map(row => ({ ...row, rules: { spellcasting: songCasting } })) } }),
    });
    await user.click(screen.getByRole("button", { name: /^Start at Origin\b/ }));
    await screen.findByRole("form", { name: "Origin" });
    await user.click(screen.getByRole("button", { name: "Level 1" }));
    const stop = within(await screen.findByRole("form", { name: "Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await picker.findByRole("option", { name: /^Songweaver\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Songweaver" }));

    const row = await stop.findByRole("button", { name: "Spells" });
    expect(row).toHaveAccessibleDescription("To choose Not chosen");
    await user.click(row);
    const cantrips = within(stop.getByRole("group", { name: "Cantrips" }));
    const prepared = within(stop.getByRole("group", { name: /^Level 1.*spells$/ }));
    expect(cantrips.getByText("Cantrips · 0 of 2 chosen")).toBeVisible();
    expect(prepared.getByText("Level 1 spells · 0 of 4 chosen")).toBeVisible();
    // Only the class's list, and nothing above the level the class can cast.
    expect(cantrips.queryByRole("checkbox", { name: "Fire Bolt" })).not.toBeInTheDocument();
    expect(prepared.queryByRole("checkbox", { name: "Shatter" })).not.toBeInTheDocument();
    await user.click(cantrips.getByRole("checkbox", { name: "Vicious Mockery" }));
    await user.click(cantrips.getByRole("checkbox", { name: "Minor Illusion" }));
    await user.click(prepared.getByRole("checkbox", { name: "Healing Word" }));
    expect(row).toHaveAccessibleDescription("To choose Vicious Mockery, Minor Illusion, Healing Word · 3 of 6");
    // Left short of the limit it still confirms: the row is not a required one, and the foot counts it as open, as its row says (p4-U5).
    expect(stop.getByText("1 choice left blank: it stays open on this stop")).toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const [taken] = save.build.classes;
    const sources = save.build.spellSources.filter(source => source.classId === taken.id);
    expect(sources).toHaveLength(1);
    expect(sources[0].origin).toMatchObject({ name: "Songweaver", catalogId: SONG });
    expect(sources[0].spells).toEqual([
      expect.objectContaining({ name: "Vicious Mockery", spellId: 701, level: 0, availability: "learned" }),
      expect.objectContaining({ name: "Minor Illusion", spellId: 702, level: 0, availability: "learned" }),
      expect.objectContaining({ name: "Healing Word", spellId: 711, level: 1, availability: "preparable" }),
    ]);
    // The class is acquired in the same save; its acquire finds this source instead of making one.
    expect(save.acquire).toEqual([expect.objectContaining({ optionId: SONG, classId: taken.id })]);
    expect(save.levelPreparation).toMatchObject({ classId: taken.id, spellIds: [711] });
    expect(recorder.runs).toEqual([]);
  });

  test("at a later level the spells join the class's source, are prepared, and the loose ends no longer ask for them", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(songweaverOne());
    const stop = await openLevelStop(user, 2);
    // Five prepared at level 2, three held: two to pick; no cantrip to add. Held spells are not offered.
    await user.click(stop.getByRole("button", { name: "Spells" }));
    expect(stop.queryByRole("group", { name: "Cantrips" })).not.toBeInTheDocument();
    const prepared = within(stop.getByRole("group", { name: /^Level 1.*spells$/ }));
    expect(prepared.getByText(/spells · 0 of 2 chosen/)).toBeVisible();
    expect(prepared.queryByRole("checkbox", { name: "Healing Word" })).not.toBeInTheDocument();
    // Level 2 still casts only level 1 spells.
    expect(prepared.queryByRole("checkbox", { name: "Shatter" })).not.toBeInTheDocument();
    await user.click(prepared.getByRole("checkbox", { name: "Thunderwave" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [source] = recorder.saves[0].build.spellSources;
    expect(recorder.saves[0].build.spellSources).toHaveLength(1);
    expect(source.id).toBe(sourceId);
    const thunderwave = source.spells.find(entry => entry.spellId === 714);
    expect(thunderwave).toMatchObject({ level: 1, availability: "preparable" });
    expect(recorder.saves[0].levelPreparation).toMatchObject({ classId: songId, spellIds: [714] });
    expect(recorder.runs).toEqual([]);
    // One left to pick: said by the loose ends now that the stop is confirmed.
    expect(await screen.findByText(/1 prepared to pick/)).toBeVisible();
    expect(screen.queryByText(/could not be prepared/)).not.toBeInTheDocument();
  });

  test("a newly granted spell releases an ordinary pick and both its printings stay out of the replacements", () => {
    const base = songweaverOne();
    const before = structuredClone(base.build);
    const [source] = before.spellSources;
    const old = source.spells.find(row => row.name === "Healing Word")!;
    old.magic = { school: "abjuration", castingUnit: "bonus action", damage: [] };
    const entry = { ...before.classes[0], level: 2 };
    const award: PcSpell = { id: "pending" as PcSpellId, name: "healing word", level: 1, availability: "alwaysPrepared" };
    const preview = { ...before, classes: [entry], spellSources: [{ ...source, spells: [...source.spells, award] }] };
    const ask = classSpellAsk(entry, preview, before, { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 3 }, base.play.preparedSpellIds)!;
    expect(ask.spells).toBe(3);
    const printings = ["PHB", "XPHB"].map((book, i) => spellSummary(801 + i, "Healing Word", 1, ["Songweaver"], { origin: "imported", source: book }));
    const catalog = createFakeCatalog({ options: [songweaver], spells: [...SPELLS, ...printings], spellLists: { [SONG]: [711, 712, 713, 714, 801, 802] } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <ClassSpellsPanel ask={ask} picks={NO_CLASS_SPELLS} onPicks={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet: base });
    expect(screen.queryByRole("checkbox", { name: /Healing Word/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Thunderwave" })).toBeEnabled();
  });

  test.each(["known", "prepared"] as const)("a cantrip the level grants is not offered as a pick (%s spells)", preparation => {
    const base = songweaverOne();
    const before = structuredClone(base.build);
    const [source] = before.spellSources;
    const entry = { ...before.classes[0], level: 2 };
    entry.rules = { ...entry.rules, spellcasting: { ...entry.rules!.spellcasting!, cantripsByLevel: [2, 5], preparation } };
    const award: PcSpell = { id: "pending" as PcSpellId, name: "Mage Hand", level: 0, availability: "learned" };
    const preview = { ...before, classes: [entry], spellSources: [{ ...source, spells: [...source.spells, award] }] };
    const ask = classSpellAsk(entry, preview, before, { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 3 }, base.play.preparedSpellIds)!;
    const printings = ["PHB", "XPHB"].map((book, i) => spellSummary(801 + i, "Mage Hand", 0, ["Songweaver"], { origin: "imported", source: book }));
    const free = spellSummary(803, "Light", 0, ["Songweaver"], { origin: "imported", source: "XPHB" });
    const catalog = createFakeCatalog({ options: [songweaver], spells: [...SPELLS, ...printings, free], spellLists: { [SONG]: [801, 802, 803] } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <ClassSpellsPanel ask={ask} picks={NO_CLASS_SPELLS} onPicks={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet: base });
    expect(screen.getByRole("checkbox", { name: /Light/ })).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: /Mage Hand/ })).toBeNull();
  });

  test("after a swap, fill the open places with one retained spell and one new spell from this list only", async () => {
    const user = userEvent.setup();
    const base = songweaverOne();
    const build = structuredClone(base.build);
    const [source] = build.spellSources;
    // Five ordinary rows including two not prepared plus an automatic grant would hide the entire task.
    const grant = spell(831, "Gift", 1, "alwaysPrepared");
    const old = { ...spell(712, "Charm Person", 1, "preparable"), id: "previous-charm" as PcSpellId };
    source.spells = source.spells.filter(row => row.spellId !== 712);
    source.spells.push(old, spell(801, "Other", 1, "preparable"), spell(802, "Earlier", 1, "preparable"), grant);
    const other = { ...spell(714, "Thunderwave", 1, "preparable"), id: "other-thunder" as PcSpellId };
    build.spellSources.push({ origin: { name: "Other class" }, id: "other" as PcSpellSourceId, spells: [other] });
    const preparedSpellIds = [source.spells[2].id, source.spells[3].id, "spell-801" as PcSpellId, other.id];
    const { recorder } = renderBuild(reprojectSheet(base, { build, play: { ...base.play, preparedSpellIds } }));
    const stop = await openLevelStop(user, 2);
    await user.click(stop.getByRole("button", { name: "Spells" }));
    const list = within(stop.getByRole("group", { name: /^Level 1.*spells$/ }));
    expect(list.getByText(/spells · 0 of 2 chosen/)).toBeVisible();
    expect(list.queryByRole("checkbox", { name: "Sleep" })).toBeNull();
    await user.click(list.getByRole("checkbox", { name: "Charm Person" }));
    await user.click(list.getByRole("checkbox", { name: "Thunderwave" }));
    expect(stop.getByRole("button", { name: "Spells" })).toHaveAccessibleDescription(/Done.*2 of 2/);
    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const saved = recorder.saves[0].build;
    expect(saved.levels?.at(-1)?.spells).toEqual([714]);
    expect(saved.spellSources[0].spells.filter(row => row.spellId === 712)).toEqual([old]);
    expect(saved.spellSources[1]).toEqual(build.spellSources[1]);
    const fresh = saved.spellSources[0].spells.find(row => row.spellId === 714)!;
    expect(recorder.saves[0].levelPreparation).toMatchObject({ classId: songId, spellIds: [712, 714] });
    expect(recorder.runs).toEqual([]);
    const result = saveLocally(reprojectSheet(base, { build, play: { ...base.play, preparedSpellIds } }), recorder.saves[0]);
    expect(result).toMatchObject({ kind: "ok", sheet: { play: { preparedSpellIds: [...preparedSpellIds, old.id, fresh.id] } } });
  });

  // C9-1: what the class may replace, from its catalog record, beside the spells the level asks for.
  test("the level's spell ask says what the class may replace", async () => {
    const user = userEvent.setup();
    const changes = "When you gain a Songweaver level, you can replace one cantrip and one prepared spell.";
    renderBuild(songweaverOne(), {}, [{ ...songweaver, metadata: { ...songweaver.metadata, spellChanges: [{ text: changes }] } }]);
    const level = await openLevelStop(user, 2);
    await user.click(level.getByRole("button", { name: "Spells" }));
    expect(await level.findByText(changes)).toBeInTheDocument();
  });

  test("a blank row confirms; the loose ends do not repeat the open row, and after Confirm they say what is left", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(songweaverOne());
    // Before the stop the sheet has one spell to prepare at level 1.
    await user.click(screen.getByRole("button", { name: "Build" }));
    const stop = within(await screen.findByRole("form", { name: "Level 2" }));
    expect(stop.getByRole("button", { name: "Spells" })).toHaveAccessibleDescription("To choose Not chosen");
    expect(screen.queryByText(/prepared to pick/)).not.toBeInTheDocument();
    // A blank Spells row stays open, and the foot counts it with the other blanks.
    expect(stop.getByText("1 choice left blank: it stays open on this stop")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.spellSources[0].spells).toHaveLength(5);
    expect(recorder.runs).toEqual([]);
    expect(await screen.findByText(/2 prepared to pick/)).toBeVisible();
  });

  test("a refused preparation leaves the level open with the selection ready to correct and retry", async () => {
    const user = userEvent.setup();
    let refused = true;
    const { recorder } = renderBuild(songweaverOne(), { saveBuild: (change, sheet) => refused
      ? { kind: "invalid", issues: [{ path: "levelPreparation.spellIds", message: "The limit is reached." }] }
      : saveLocally(sheet, change) });
    const stop = await openLevelStop(user, 2);
    await user.click(stop.getByRole("button", { name: "Spells" }));
    await user.click(within(stop.getByRole("group", { name: /^Level 1.*spells$/ })).getByRole("checkbox", { name: "Thunderwave" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(await screen.findByText(/The limit is reached/)).toBeVisible();
    expect(stop.getByRole("checkbox", { name: "Thunderwave" })).toBeChecked();
    refused = false;
    await user.click(stop.getByRole("button", { name: "Confirm Level 2" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].levelPreparation).toEqual(recorder.saves[0].levelPreparation);
    expect(recorder.runs).toEqual([]);
    expect(recorder.saves[0].build.spellSources[0].spells.find(entry => entry.spellId === 714)?.availability).toBe("preparable");
  });

  test("a class without spell counts has no Spells row", async () => {
    const user = userEvent.setup();
    renderBuild(reprojectSheet(withGrantedLevel(runeguardTamsin, 4), { entity: { ...runeguardTamsin.entity, templateId: ++nextId } }), {}, runeguardCatalog());
    const stop = await openLevelStop(user, 4);
    await stop.findByText(/^What this level adds/);
    expect(stop.queryByRole("button", { name: "Spells" })).not.toBeInTheDocument();
  });
});

describe("the 2014 Eldritch Knight's schools (PHB p74)", () => {
  const FIGHTER = 610;
  const KNIGHT = 611;
  const casting: PcCatalogSpellcastingRules = {
    ability: "int", progression: "third", preparation: "known", countByLevel: [0, 0, 3, 4], cantripsByLevel: [0, 0, 2, 2],
  };
  const fighter: PcCatalogOptionDetail = {
    id: FIGHTER, kind: "class", name: "Fighter", source: "PHB", origin: "imported", revision: 1,
    sections: [], metadata: { hitDie: { count: 1, faces: 10 } }, choices: [], references: [],
  };
  const knight: PcCatalogOptionDetail = {
    ...fighter, id: KNIGHT, kind: "subclass", name: "Eldritch Knight", metadata: { spellcasting: casting }, parent: fighter,
  };
  const spells = [
    spellSummary(801, "Shield", 1, ["Wizard"], { school: "abjuration" }),
    spellSummary(802, "Magic Missile", 1, ["Wizard"]),
    spellSummary(803, "False Life", 1, ["Wizard"], { school: "necromancy" }),
    spellSummary(804, "Ray of Sickness", 1, ["Wizard"], { school: "necromancy" }),
    spellSummary(805, "Burning Hands", 1, ["Wizard"]),
  ];
  const knightId = "fighter" as PcClassId;

  function eldritchKnight(): PcSheet {
    const origin = { name: "Fighter", book: "PHB", catalogId: FIGHTER, catalogRevision: 1, choices: [] };
    const subclass = { name: "Eldritch Knight", book: "PHB", catalogId: KNIGHT, catalogRevision: 1, choices: [] };
    return reprojectSheet(newPc, {
      entity: { ...newPc.entity, templateId: ++nextId },
      build: {
        ...newPc.build,
        classes: [{ id: knightId, origin, subclass, level: 3, hitDie: 10, rules: { subclassSpellcasting: casting } }],
        startingClassId: knightId,
        levels: [1, 2, 3].map(level => ({ level, classId: knightId, hp: { method: "max" as const, value: 10 }, spells: [] })),
        spellSources: [{
          id: "knight-spells" as PcSpellSourceId, origin, classId: knightId,
          spells: [spell(801, "Shield", 1, "learned"), spell(802, "Magic Missile", 1, "learned"), spell(803, "False Life", 1, "learned")],
        }],
      },
    });
  }

  test("the Level stop marks the second spell from another school and clears it when it is exchanged", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({
      options: [fighter, knight], spells, spellLists: { [FIGHTER]: [801, 802, 803, 804, 805], [KNIGHT]: [801, 802, 803, 804, 805] },
    });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet: withGrantedLevel(eldritchKnight(), 4) });
    const stop = await openLevelStop(user, 4);
    await user.click(stop.getByRole("button", { name: "Spells" }));
    const row = stop.getByRole("button", { name: "Spells" });
    const list = within(stop.getByRole("group", { name: /^Level 1.*spells$/ }));
    expect(row).not.toHaveAccessibleDescription(/Abjuration or Evocation/);
    await user.click(list.getByRole("checkbox", { name: "Ray of Sickness" }));
    expect(row).toHaveAccessibleDescription(/2 leveled spells are not Abjuration or Evocation, but Fighter level 4 allows 1/);
    await user.click(list.getByRole("checkbox", { name: "Ray of Sickness" }));
    await user.click(list.getByRole("checkbox", { name: "Burning Hands" }));
    expect(row).not.toHaveAccessibleDescription(/Abjuration or Evocation/);
  });

  test("the spell editor marks a held excess and clears it when one of them is removed", async () => {
    const user = userEvent.setup();
    const base = eldritchKnight();
    const [source] = base.build.spellSources;
    const sheet = reprojectSheet(base, {
      build: { ...base.build, spellSources: [{ ...source, spells: [...source.spells, spell(804, "Ray of Sickness", 1, "learned")] }] },
    });
    const catalog = createFakeCatalog({ options: [fighter, knight], spells });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: /^Edit spells/ }));
    const editor = within(screen.getByRole("region", { name: "Edit spell list" }));
    const add = editor.getByRole("button", { name: "Add custom spell to Fighter" });
    expect(add).toHaveAccessibleDescription(/2 leveled spells are not Abjuration or Evocation, but Fighter level 3 allows 1/);
    await user.click(editor.getByRole("button", { name: "Remove Ray of Sickness" }));
    expect(add).toHaveAccessibleDescription("");
  });

  test("the spell editor marks a second off-school spell as soon as it is added from the catalog", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options: [fighter, knight], spells, spellLists: { [FIGHTER]: spells.map(({ id }) => id), [KNIGHT]: spells.map(({ id }) => id) } });
    renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><SpellsTab layout="wide" /></PcCatalogAdapterContext.Provider>, { sheet: eldritchKnight() });
    await user.click(screen.getByRole("button", { name: /^Edit spells/ }));
    const editor = within(screen.getByRole("region", { name: "Edit spell list" }));
    const add = editor.getByRole("button", { name: "Add catalog spell to Fighter" });
    expect(add).toHaveAccessibleDescription("");
    await user.click(add);
    await user.type(editor.getByRole("combobox", { name: "Find a catalog spell" }), "sickness");
    await user.click(await editor.findByRole("option", { name: /Ray of Sickness/ }));
    await user.click(editor.getByRole("button", { name: "Add to list" }));
    expect(editor.getByRole("button", { name: "Add custom spell to Fighter" }))
      .toHaveAccessibleDescription(/2 leveled spells are not Abjuration or Evocation, but Fighter level 3 allows 1/);
  });
});

// 2014 Spell Mastery puts a second row of the spell on the class's source, before or after the book's own entry.
describe.each([["first", true], ["last", false]])("a granted row of the same spell, stored %s", (_, first) => {
  const mastered = () => {
    const base = songweaverOne();
    const [source] = base.build.spellSources;
    const row: PcSpell = { ...spell(711, "Healing Word", 1, "preparable"), id: "granted" as PcSpellId, withSlot: false, binding: { kind: "atWill", whilePrepared: true, withSlot: false } };
    const spells = first ? [row, ...source.spells] : [...source.spells, row];
    return reprojectSheet(base, { build: { ...base.build, spellSources: [{ ...source, spells }] }, play: { ...base.play, preparedSpellIds: [] } });
  };
  test("a grant bound to preparation cannot displace the ordinary row", () => {
    const before = mastered();
    const advanced = reprojectSheet(before, { build: { ...before.build,
      classes: before.build.classes.map(row => ({ ...row, level: 2 })),
      levels: [...before.build.levels!, { level: 2, classId: songId, spells: [] }],
    } });
    expect(planLevelPreparation(before.build, advanced, { classId: songId, spellIds: [711], expectedPlay: before.revisions.play }))
      .toMatchObject({ play: { preparedSpellIds: ["spell-711"] } });
  });
});

describe("withClassSpells", () => {
  test("a class that knows its spells learns the levelled ones too", () => {
    const sheet = songweaverOne();
    const picks = { cantrips: [], spells: [{ key: "new-spell-721", label: "Shatter", spellId: 721, spell: { level: 2, source: "XPHB" } }] };
    const ask = { classId: songId, className: "Songweaver", listOptionId: SONG, cantrips: 0, spells: 1, maxLevel: 1, knows: true, held: [] };
    const build = withClassSpells(sheet.build, ask, picks);
    expect(build.spellSources[0].spells.at(-1)).toMatchObject({ name: "Shatter", availability: "learned", level: 2 });
    expect(withClassSpells(sheet.build, { ...ask, knows: false }, picks).spellSources[0].spells.at(-1)).toMatchObject({ availability: "preparable" });
  });

  test("a source that keeps a spellbook gets the levelled picks in its book (L2)", () => {
    const sheet = songweaverOne();
    const book = { ...sheet.build, spellSources: [{ ...sheet.build.spellSources[0], ritualFromSpellbook: true }] };
    const picks = { cantrips: [{ key: "new-703", label: "Light", spellId: 703, spell: { level: 0, source: "XPHB" } }], spells: [{ key: "new-714", label: "Thunderwave", spellId: 714, spell: { level: 1, source: "XPHB" } }] };
    const ask = { classId: songId, className: "Songweaver", listOptionId: SONG, cantrips: 1, spells: 1, maxLevel: 1, knows: false, held: [] };
    const spells = withClassSpells(book, ask, picks).spellSources[0].spells.slice(-2);
    expect(spells[0]).not.toHaveProperty("inSpellbook");
    expect(spells[1]).toMatchObject({ availability: "preparable", inSpellbook: true });
    expect(withClassSpells(sheet.build, ask, picks).spellSources[0].spells.at(-1)).not.toHaveProperty("inSpellbook");
  });
});

const wizardCasting: PcCatalogSpellcastingRules = {
  ability: "int", progression: "full", preparation: "prepared", countByLevel: [4, 5, 6],
  cantripsByLevel: [3], bookByLevel: [6, 2], allowLowerBookLevels: true,
};
const wizard = { ...songweaver, id: 801, name: "Wizard", source: "XPHB", metadata: { ...songweaver.metadata, spellcasting: wizardCasting } };
const cantrips = ["Light", "Fire Bolt", "Mage Hand"];
const book = ["Alarm", "Detect Magic", "Shield", "Sleep", "Grease", "Identify"];
const wizardSpells = [...cantrips, ...book, "Mage Armor", "Jump", "Feather Fall"].map((name, index) =>
  spellSummary(900 + index, name, index < 3 ? 0 : 1, ["Wizard"], { ritual: name === "Alarm" }));

function renderCaster(sheet: PcSheet, option: PcCatalogOptionDetail, spells = wizardSpells, options: Partial<RenderSheetOptions> = {}) {
  const ids = spells.map(row => row.id);
  const catalog = createFakeCatalog({ options: [option], spells, spellLists: { [option.id]: ids } });
  const view = <PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>;
  return { ids, ...renderSheet(view, {
    sheet,
    ...options,
    saveBuild: (change, current) => {
      // The class snapshot normally comes back from the server's acquire.
      // It also marks each awarded local copy on its class (`pcReconcileSpellGrants`), which the reminder counts.
      const classes = change.build.classes.map(entry => {
        const held = change.build.spellSources.find(source => source.classId === entry.id && !source.featureId)?.spells ?? [];
        const awards = (change.build.levels ?? []).filter(record => record.classId === entry.id).flatMap(record => record.spells
          .flatMap(spellId => held.filter(row => row.spellId === spellId && row.inSpellbook).slice(0, 1).map(row => pcSpellMark(row.id, "level", record.level, "classLevel"))));
        const applied = [...new Set([...entry.origin.applied ?? [], ...awards])];
        return { ...entry, origin: { ...entry.origin, ...(applied.length ? { applied } : {}) }, rules: { spellcasting: option.metadata.spellcasting } };
      });
      const resolved = { ...change, build: { ...change.build, classes } };
      return options.saveBuild?.(resolved, current) ?? saveLocally(current, resolved);
    },
  }) };
}

async function startWizard(user: User) {
  await user.click(screen.getByRole("button", { name: /^Start at Origin/ }));
  await screen.findByRole("form", { name: "Origin" });
  await user.click(screen.getByRole("button", { name: "Level 1" }));
  const stop = within(await screen.findByRole("form", { name: "Level 1" }));
  await user.click(stop.getByRole("button", { name: "Choose a class…" }));
  const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
  await user.click(await picker.findByRole("option", { name: /^Wizard\b/ }));
  await user.click(await picker.findByRole("button", { name: "Select Wizard" }));
  await user.click(await stop.findByRole("button", { name: "Spells" }));
  return stop;
}

async function choose(user: User, group: string, names: string[]) {
  const list = within(screen.getByRole("group", { name: group }));
  for (const name of names) await user.click(list.getByRole("checkbox", { name }));
}

test("Wizard learns 3 cantrips and 6 book spells, prepares only 4, then adds 2 independently of copies and undoes just those 2", async () => {
  const user = userEvent.setup();
  const empty = classless();
  const feat = { id: sourceId, origin: { name: "Magic Initiate" }, spells: [spell(904, "Detect Magic", 1, "alwaysPrepared")] };
  let saved = reprojectSheet(empty, { build: { ...empty.build, spellSources: [feat] } });
  const first = renderCaster(saved, wizard, wizardSpells, {
    saveBuild: (change, current) => {
      const result = saveLocally(current, change);
      if (result.kind === "ok") saved = result.sheet;
      return result;
    },
  });
  const one = await startWizard(user);
  await choose(user, "Cantrips", cantrips);
  await choose(user, "Add to spellbook", book);
  await choose(user, "Prepare from spellbook", book.slice(0, 4));
  expect(one.getByRole("button", { name: "Spells" })).toHaveAccessibleDescription(/^Done/);
  await user.click(one.getByRole("button", { name: "Confirm Level 1" }));
  await waitFor(() => expect(saved.play.preparedSpellIds).toHaveLength(4));
  const [other, source] = saved.build.spellSources;
  expect(other).toEqual(feat);
  expect(source).toMatchObject({ classId: saved.build.classes[0].id, ritualFromSpellbook: true });
  expect(source.spells.filter(row => row.inSpellbook).map(row => row.name)).toEqual(book);
  expect(source.spells.filter(row => row.availability === "learned").map(row => row.name)).toEqual(cantrips);
  expect(source.spells.filter(row => saved.play.preparedSpellIds.includes(row.id)).map(row => row.name)).toEqual(book.slice(0, 4));
  expect(saved.build.levels?.[0].spells).toEqual([900, 901, 902, 903, 904, 905, 906, 907, 908]);
  first.unmount();

  const copy = { ...spell(911, "Feather Fall", 1, "preparable"), inSpellbook: true };
  const spellSources = [other, { ...source, spells: [...source.spells, copy] }];
  const second = renderCaster(withGrantedLevel(reprojectSheet(saved, { build: { ...saved.build, spellSources } }), 2), wizard);
  const two = await openLevelStop(user, 2);
  await user.click(await two.findByRole("button", { name: "Spells" }));
  await choose(user, "Add to spellbook", ["Mage Armor", "Jump"]);
  await choose(user, "Prepare from spellbook", ["Grease"]);
  expect(two.getByRole("button", { name: "Spells" })).toHaveAccessibleDescription(/^Done/);
  await user.click(two.getByRole("button", { name: "Confirm Level 2" }));
  await waitFor(() => expect(second.recorder.saves[0]?.levelPreparation).toMatchObject({ spellIds: [907] }));
  expect(second.recorder.runs).toEqual([]);
  const levelled = second.recorder.saves[0].build;
  expect(levelled.levels?.[1].spells).toEqual([909, 910]);
  expect(levelled.spellSources).toHaveLength(2);
  expect(levelled.spellSources[1].spells.filter(row => row.inSpellbook)).toHaveLength(9);
  await user.click(within(screen.getByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Level 2" }));
  await user.click(await screen.findByRole("button", { name: "Undo this level" }));
  await user.click(await screen.findByRole("button", { name: "Confirm change" }));
  await waitFor(() => expect(second.recorder.saves[1]?.build.spellSources).toEqual(spellSources));
});

test("a book pick lost from the visible class list blocks Confirm, and clearing it clears its preparation", async () => {
  const user = userEvent.setup();
  const { ids, recorder } = renderCaster(classless(), wizard);
  const stop = await startWizard(user);
  await choose(user, "Add to spellbook", ["Shield"]);
  await choose(user, "Prepare from spellbook", ["Shield"]);
  ids.splice(ids.indexOf(905), 1);
  await choose(user, "Cantrips", ["Light"]);
  await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
  expect(await stop.findByText(/Shield could not be read/)).toBeVisible();
  expect(recorder.saves).toEqual([]);
  await choose(user, "Add to spellbook", ["Shield"]);
  expect(stop.getByRole("group", { name: "Prepare from spellbook" })).toHaveTextContent("0 of 4");
  await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
  expect(recorder.saves[0].build.spellSources[0]).toMatchObject({ ritualFromSpellbook: true, spells: [{ name: "Light" }] });
  expect(recorder.runs).toEqual([]);
});

test("PHB Wizard uses Intelligence for preparation and keeps the whole draft on a stale play revision", async () => {
  const user = userEvent.setup();
  const base = classless();
  const sheet = reprojectSheet(base, { entity: { ...base.entity, abilityScores: { ...base.entity.abilityScores, int: 14 } } });
  const spellcasting = { ...wizardCasting, countByLevel: undefined, countFormula: { ability: "int" as const, levelFactor: 1 } };
  const phb = { ...wizard, source: "PHB", metadata: { ...wizard.metadata, spellcasting } };
  const { recorder } = renderCaster(sheet, phb, wizardSpells, {
    saveBuild: (change, current) => change.levelPreparation?.expectedPlay === sheet.revisions.play
      ? { kind: "conflict", sheet: reprojectSheet(current, { revisions: { ...current.revisions, play: current.revisions.play + 1 } }),
        reason: "Review your spell choices." }
      : saveLocally(current, change),
  });
  const stop = await startWizard(user);
  await choose(user, "Add to spellbook", book.slice(0, 4));
  expect(stop.getByRole("group", { name: "Prepare from spellbook" })).toHaveTextContent("0 of 3");
  await choose(user, "Prepare from spellbook", ["Alarm", "Shield", "Sleep"]);
  await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
  expect(await screen.findByText(/Review your spell choices/)).toBeVisible();
  expect(stop.getByRole("group", { name: "Prepare from spellbook" })).toHaveTextContent("3 of 3");
  await user.click(stop.getByRole("button", { name: "Confirm Level 1" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[0].build.spellSources[0].spells.map(row => row.name)).toEqual(book.slice(0, 4));
  expect(recorder.saves.map(row => row.levelPreparation?.expectedPlay)).toEqual([sheet.revisions.play, sheet.revisions.play + 1]);
  expect(recorder.saves[1].levelPreparation?.spellIds).toEqual([903, 905, 906]);
  expect(recorder.runs).toEqual([]);
});

test("WoW Warlock 11 offers one sixth-level spell on its own list independently of pact spells", async () => {
  const user = userEvent.setup();
  const spellcasting: PcCatalogSpellcastingRules = {
    ability: "cha", progression: "pact", preparation: "known", countByLevel: [1],
    fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }, { level: 13, spellLevel: 7, count: 1 }],
  };
  const warlock = { ...wizard, id: 802, name: "Warlock", source: "WoW", metadata: { ...wizard.metadata, spellcasting } };
  const origin = { name: warlock.name, book: warlock.source, catalogId: warlock.id, catalogRevision: 1, choices: [] };
  const base = classless();
  const sheet = withGrantedLevel(reprojectSheet(base, {
    build: {
      ...base.build, classes: [{ id: songId, origin, level: 10, hitDie: 8, rules: { spellcasting } }], startingClassId: songId,
      levels: Array.from({ length: 10 }, (_, index) => ({ level: index + 1, classId: songId, spells: [] })),
      spellSources: [{ id: sourceId, origin, classId: songId, spells: [] }],
    },
  }), 11);
  const catalog = createFakeCatalog({
    options: [warlock], spellLists: { [warlock.id]: [952, 953] },
    expandedSpells: query => query.listOwners?.some(owner => owner.optionId === warlock.id && owner.classLevel === 11) ? [951, 954] : [],
    spells: [
      spellSummary(951, "Hold Monster", 5, ["Wizard"]), spellSummary(952, "Eyebite", 6, ["Warlock"]),
      spellSummary(953, "Forcecage", 7, ["Warlock"]), spellSummary(954, "Heal", 6, ["Cleric"]),
    ],
  });
  const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
  const stop = await openLevelStop(user, 11);
  await user.click(await stop.findByRole("button", { name: "Spells" }));
  const fixed = within(stop.getByRole("group", { name: /Level 6 spells/ }));
  expect(fixed.getAllByRole("checkbox").map(row => row.getAttribute("aria-label"))).toEqual(["Eyebite"]);
  expect(stop.queryByRole("group", { name: /Level 7 spells/ })).not.toBeInTheDocument();
  await user.click(fixed.getByRole("checkbox", { name: "Eyebite" }));
  await choose(user, "Level 1–5 spells", ["Hold Monster"]);
  await user.click(stop.getByRole("button", { name: "Confirm Level 11" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  const { build } = recorder.saves[0];
  expect(build.levels?.at(-1)).toMatchObject({ classId: songId, level: 11, spells: [951, 952] });
  expect(build.spellSources).toMatchObject([{ id: sourceId, classId: songId, spells: [
    { spellId: 951, availability: "learned" }, { spellId: 952, level: 6, availability: "alwaysPrepared", withSlot: false },
  ] }]);
  expect(recorder.runs).toEqual([]);
});

test.each([true, false])("Mage 3 uses its own list and respects lower-level permission (%s)", async allowLowerBookLevels => {
  const user = userEvent.setup();
  const spellcasting = { ...wizardCasting, allowLowerBookLevels };
  const mage = { ...wizard, id: 803, name: "Mage", source: "WoW", metadata: { ...wizard.metadata, spellcasting } };
  const origin = { name: mage.name, book: mage.source, catalogId: mage.id, catalogRevision: 1, choices: [] };
  const base = classless();
  const sheet = withGrantedLevel(reprojectSheet(base, {
    build: {
      ...base.build, classes: [{ id: songId, origin, level: 2, hitDie: 8, rules: { spellcasting } }], startingClassId: songId,
      levels: [1, 2].map(level => ({ level, classId: songId, spells: [] })),
    },
  }), 3);
  const { recorder } = renderCaster(sheet, mage, [...wizardSpells, spellSummary(912, "Shatter", 2, ["Mage"])]);
  const stop = await openLevelStop(user, 3);
  await user.click(await stop.findByRole("button", { name: "Spells" }));
  const list = within(stop.getByRole("group", { name: "Add to spellbook" }));
  expect(list.queryByRole("checkbox", { name: "Shield" }) !== null).toBe(allowLowerBookLevels);
  await choose(user, "Add to spellbook", ["Shatter"]);
  await user.click(stop.getByRole("button", { name: "Confirm Level 3" }));
  expect(recorder.saves[0].build.spellSources).toMatchObject([{
    classId: songId, origin: { catalogId: mage.id, name: "Mage" }, spells: [{ spellId: 912, level: 2, inSpellbook: true }],
  }]);
});

// ─── 11-R1, 11-R2: the reminder counts the awards the class gave, not copies or manual spells ──────────────

function renderReminder(sheet: PcSheet) {
  const catalog = createFakeCatalog({ options: [] });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><LooseEnds /></PcCatalogAdapterContext.Provider>, { sheet });
}

describe("loose ends count only the class's own awards (11-R1, 11-R2)", () => {
  const origin = { name: "Wizard", book: "XPHB", catalogId: 801, catalogRevision: 1, choices: [] };
  const book = (id: number, name: string): PcSpell => ({ ...spell(id, name, 1, "preparable"), inSpellbook: true });
  /**
   * Wizard 2 (book 6 then 2 more): six level 1 awards and `second` awards at level 2, each with the level mark its local copy
   * carries, and a copied spell no record names. `copies` are further local copies of a printing; `removed` awarded copies are gone.
   */
  function wizardTwo(second: number[], { copies = [], removed = [] }: { copies?: PcSpell[]; removed?: number[] } = {}): PcSheet {
    const base = classless();
    const ids = [900, 901, 902, 903, 904, 905];
    const awarded = [...ids, ...second].filter(id => !removed.includes(id));
    const spells = [...awarded, 911].map(id => book(id, `Spell ${id}`)).concat(copies);
    const marks = [...ids, ...second].map(id => pcSpellMark(`spell-${id}` as PcSpellId, "level", id < 909 ? 1 : 2, "classLevel"));
    return reprojectSheet(base, {
      build: {
        ...base.build, startingClassId: songId,
        classes: [{ id: songId, origin: { ...origin, applied: marks }, level: 2, hitDie: 6, rules: { spellcasting: wizardCasting } }],
        levels: [{ level: 1, classId: songId, spells: ids }, { level: 2, classId: songId, spells: second }],
        spellSources: [{ id: sourceId, origin, classId: songId, ritualFromSpellbook: true, spells }],
      },
      play: { ...base.play, preparedSpellIds: spells.slice(0, 5).map(row => row.id) },
    });
  }

  test("the draft releases prepared book spells that Spell Breaker grants by name on this stop", () => {
    const base = wizardTwo([909, 910]);
    const before = base.build;
    const entry = { ...before.classes[0], level: 10, origin: { ...origin, applied: ["effect.wizard=wizard"] },
      rules: { spellcasting: { ...wizardCasting, countByLevel: Array<number>(10).fill(15), bookByLevel: Array<number>(10).fill(2) } } };
    const source = before.spellSources[0];
    const spells = Array.from({ length: 15 }, (_, i): PcSpell => ({
      ...book(i + 900, i === 0 ? "Counterspell" : i === 1 ? "Dispel Magic" : "Spell " + i),
      level: 3, magic: { school: "abjuration", castingUnit: "action", damage: [] },
    }));
    const grants = ["counterspell", "dispel magic"].map((name, i): PcSpell => ({
      id: ("preview-" + i) as PcSpellId, name, level: 1, availability: "alwaysPrepared",
    }));
    const saved = { ...before, classes: [{ ...entry, level: 9 }], spellSources: [{ ...source, spells }] };
    const preview = { ...before, classes: [entry], spellSources: [{ ...source, spells: [...spells, ...grants] }] };
    const ask = classSpellAsk(entry, preview, saved, { str: 0, dex: 0, con: 2, int: 5, wis: 0, cha: 0 }, spells.slice(0, 14).map(row => row.id));
    expect(ask?.book?.prepare).toBe(3);
    expect(ask?.book?.available.map(row => row.label)).toEqual(["Spell 14"]);
  });

  test("a copied spell does not stand in for a missing award: one new award of two leaves one book entry", async () => {
    renderReminder(wizardTwo([909]));
    expect(await screen.findByText(/1 spellbook entry to pick/)).toBeVisible();
  });

  test("both awards held, the copy is extra and the reminder clears", async () => {
    renderReminder(wizardTwo([909, 910]));
    await waitFor(() => expect(screen.queryByText(/spellbook entr/)).not.toBeInTheDocument());
  });

  test("a manual copy of an awarded printing is not a second award (12-R6)", async () => {
    // Seven awards held, the eighth missing, and a hand-copied duplicate of the level 2 printing under its own local ID.
    const copy: PcSpell = { ...book(909, "Spell 909"), id: "spell-copy-909" as PcSpellId };
    renderReminder(wizardTwo([909], { copies: [copy] }));
    expect(await screen.findByText(/1 spellbook entry to pick/)).toBeVisible();
  });

  test("removing the awarded copy reopens the award although a manual copy of the printing stays", async () => {
    const copy: PcSpell = { ...book(910, "Spell 910"), id: "spell-copy-910" as PcSpellId };
    renderReminder(wizardTwo([909, 910], { copies: [copy], removed: [910] }));
    expect(await screen.findByText(/1 spellbook entry to pick/)).toBeVisible();
  });

  describe("a Warlock's fixed-level award", () => {
    const warlockOrigin = { name: "Warlock", book: "WoW", catalogId: 802, catalogRevision: 1, choices: [] };
    const spellcasting: PcCatalogSpellcastingRules = {
      ability: "cha", progression: "pact", preparation: "known", countByLevel: [1], fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }],
    };
    const slotless = (): PcSpell => ({ ...spell(952, "Eyebite", 6, "alwaysPrepared"), withSlot: false });
    function warlock(marks: string[], recordedIds: number[]): PcSheet {
      const base = classless();
      return reprojectSheet(base, {
        build: {
          ...base.build, startingClassId: songId,
          classes: [{ id: songId, origin: { ...warlockOrigin, ...(marks.length ? { applied: marks } : {}) }, level: 11, hitDie: 8, rules: { spellcasting } }],
          levels: Array.from({ length: 11 }, (_, index) => ({ level: index + 1, classId: songId, spells: index === 10 ? recordedIds : [] })),
          spellSources: [{ id: sourceId, origin: warlockOrigin, classId: songId, spells: [slotless()] }],
        },
      });
    }

    test("a manual slotless spell of that rank leaves the reminder open", async () => {
      renderReminder(warlock([], []));
      expect(await screen.findByText(/1 fixed-level spell\b/)).toBeVisible();
    });

    test("an award its mark and unlock name clears it, even when added after the level", async () => {
      renderReminder(warlock([pcSpellMark("spell-952" as PcSpellId, "fixed", 11, "classLevel")], [952]));
      await waitFor(() => expect(screen.queryByText(/fixed-level/)).not.toBeInTheDocument());
    });
  });
});

test("Level follows a replaced lineage and still limits Warding spells to the class's rank", async () => {
  const user = userEvent.setup();
  const base = songweaverOne();
  const sheet = (catalogId: number) => reprojectSheet(base, { build: {
    ...base.build, species: { name: "Dwarf", catalogId: 801, choices: [
      { key: "lineage", selections: [{ key: "pick", label: catalogId === 802 ? "Mark of Warding" : "Hill", catalogId }] },
    ] },
  } });
  const catalog = createFakeCatalog({
    options: [songweaver], spellLists: { [SONG]: [714] },
    spells: [...SPELLS, spellSummary(811, "Armor of Agathys", 1, ["Warlock"]), spellSummary(812, "Knock", 2, ["Wizard"])],
    expandedSpells: query => query.listOwners?.some(owner => owner.kind === "lineage" && owner.speciesId === 801 && owner.optionId === 802) ? [811, 812] : [],
  });
  let refresh!: () => Promise<void>;
  renderSheet(adapter => {
    refresh = adapter.refresh;
    return <PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>;
  }, { sheet: sheet(802), refresh: () => sheet(803) });
  const stop = await openLevelStop(user, 2);
  await user.click(await stop.findByRole("button", { name: "Spells" }));
  expect(stop.getByRole("checkbox", { name: "Armor of Agathys" })).toBeVisible();
  expect(stop.queryByRole("checkbox", { name: "Knock" })).toBeNull();
  await act(refresh);
  expect(stop.queryByRole("checkbox", { name: "Armor of Agathys" })).toBeNull();
  expect(stop.getByRole("checkbox", { name: "Thunderwave" })).toBeVisible();
  expect(catalog.calls.spellSearches.findLast(query => query.listOwners)?.listOwners).toContainEqual(
    { kind: "lineage", speciesId: 801, optionId: 803, classLevel: 2 },
  );
});
