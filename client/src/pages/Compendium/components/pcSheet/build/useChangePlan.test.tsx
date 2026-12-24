import { screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import type { PcClassId, PcFeatureId, PcSheet, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, emptyCaster, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { openDecisions } from "./buildStatus.js";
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
  const { save, plan } = useChangePlan(change) as ReturnType<typeof useChangePlan> & { plan?: { pending?: { label: string }[] } };
  return <output aria-label="probe">{JSON.stringify({
    pending: plan?.pending?.map(row => row.label) ?? [],
    unprepared: save?.unprepared ?? null, drops: plan?.drops.preparedSpellIds ?? null, acquire: save?.acquire?.length ?? 0,
    removes: plan?.removes.filter(row => row.what === "spell").map(row => row.label) ?? null,
  })}</output>;
}
type Probed = { pending: string[]; unprepared: PcSpellId[] | null; drops: PcSpellId[] | null; acquire: number; removes: string[] | null };
const probe = () => JSON.parse(screen.getByLabelText("probe").textContent) as Probed;

test("19-R3: an Undo's save names the preparations its preview unprepares, and none when it unprepares none", () => {
  const undo: PcChange = { kind: "removeLevels", fromLevel: 2 };
  const view = renderSheet(<Probe change={undo} />, { sheet: wizardTwo() });
  expect(probe()).toMatchObject({ unprepared: [id(4)], drops: [id(4)] });
  view.unmount();
  renderSheet(<Probe change={undo} />, { sheet: wizardTwo([1, 2]) });
  expect(probe()).toMatchObject({ unprepared: [], drops: [] });
});

test("an Undo that ends Spellcasting says a hidden feat's table spells go, without naming them", () => {
  const sheet = wizardTwo([]);
  const [wizard] = sheet.build.classes;
  const feature = { id: "potent" as PcFeatureId, name: "Dragonmark", category: "other" as const, choices: [], paragraphs: [],
    source: { name: "Dragonmark", applied: ["effect.slotPool=slot", `effect.slotSpell=${id(9)}`] } };
  const hidden = reprojectSheet(sheet, { build: { ...sheet.build,
    classes: [{ id: "fighter" as PcClassId, origin: { name: "Fighter" }, level: 1, hitDie: 10 }, { ...wizard, level: 1 }],
    levels: [{ level: 1, classId: "fighter" as PcClassId, spells: [] }, { level: 2, classId: WZ, spells: [] }],
    features: [...sheet.build.features, feature],
    spellSources: [...sheet.build.spellSources, { id: "mark" as PcSpellSourceId, featureId: feature.id, origin: feature.source,
      spells: [{ id: id(9), name: "Table spell", level: 1, availability: "alwaysPrepared" }] }],
  } });
  renderSheet(<Probe change={{ kind: "removeLevels", fromLevel: 2 }} />, { sheet: hidden });
  expect(probe().pending).toContain("Spells given by another feature the GM has not shown");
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

describe("the maximum HP a lowered Constitution modifier leaves", () => {
  const detail = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail =>
    ({ id, kind, name, source: "HB", origin: "homebrew", revision: 1, sections: [{ text: `${name}.` }], metadata: {}, choices: [], references: [], ...patch });
  const hardy = detail(961, "feat", "Hardy Improvement", { metadata: { abilityIncreases: [{ ability: "con", amount: 1 }] } });
  const increases = { metadata: { abilityIncreases: [{ ability: "con" as const, amount: 2 }] } };
  const stout = detail(962, "species", "Stout", increases);
  const sturdy = detail(963, "species", "Sturdy", increases);
  const frail = detail(964, "species", "Frail");
  const options = [hardy, stout, sturdy, frail];

  /** A d8 class at level 4 with a +1 per level (a Dwarf's) in its 39, three of the maximum being credit. */
  function hardyAtFour(patch: Partial<PcSheet["build"]> = {}): PcSheet {
    const sheet = wizardTwo([]);
    return reprojectSheet(sheet, {
      entity: { ...sheet.entity, hp: 39, abilityScores: { ...sheet.entity.abilityScores, con: 16 } },
      build: { ...sheet.build,
        classes: [{ ...sheet.build.classes[0], level: 4, hitDie: 8 }],
        levels: [8, 5, 5, 5].map((value, index) => ({ level: index + 1, classId: WZ, spells: [], hp: { method: "average" as const, value } })),
        species: { name: "Dwarf", applied: ["effect.hp=level:1"] }, hpCredit: 4, spellSources: [],
        features: [{ id: "feature-feat-at-level-4" as PcFeatureId, name: hardy.name, category: "feat", choices: [], paragraphs: [], acquiredAtLevel: 4,
          source: { name: hardy.name, catalogId: hardy.id, applied: ["fixed.con"] } }],
        ...patch },
    });
  }

  function HpProbe({ change }: { change: PcChange }) {
    const { save, vitals, loading, error } = useChangePlan(change);
    return <output aria-label="hp">{JSON.stringify(loading ? null : {
      sent: save?.entity?.hp ?? null, shown: vitals.maximum, confirmed: save?.confirmedMaximum ?? null, held: vitals.held, error: error ?? null,
    })}</output>;
  }
  const shown = async () => {
    await waitFor(() => expect(screen.getByLabelText("hp").textContent).not.toBe("null"));
    return JSON.parse(screen.getByLabelText("hp").textContent) as unknown;
  };
  const show = (change: PcChange, sheet: PcSheet) => renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}><HpProbe change={change} /></PcCatalogAdapterContext.Provider>,
    { sheet });

  test("an Undo shows and saves the levels that stay at the lower modifier, with the per-level credit settled once", async () => {
    show({ kind: "removeLevels", fromLevel: 4 }, hardyAtFour());
    // Sent: 39 − (5 + 3) = 31. The save takes 1 from each of three levels, and the Dwarf's 4th point goes with its level.
    expect(await shown()).toEqual({ sent: 31, shown: 27, confirmed: { maximum: 27, credit: 3 }, held: false, error: null });
  });

  test.each([
    // Either loses the Dwarf's 4 of credit.
    ["a species that grants the Constitution again takes only the Dwarf's points", sturdy, 35],
    // A modifier 1 lower at each of the four levels takes 4 more.
    ["a species without it also takes its modifier from every level", frail, 31],
  ])("%s", async (_, next, maximum) => {
    const sheet = hardyAtFour({ species: { name: stout.name, catalogId: stout.id, choices: [], applied: ["fixed.con", "effect.hp=level:1"] }, features: [] });
    show({ kind: "species", to: { name: next.name, catalogId: next.id, choices: [] } }, sheet);
    expect(await shown()).toMatchObject({ sent: null, shown: maximum, confirmed: { maximum }, error: null });
  });

  test("a swap during an encounter that lowers the modifier saves, leaving the maximum to the encounter", async () => {
    const sheet = hardyAtFour({ species: { name: stout.name, catalogId: stout.id, choices: [], applied: ["fixed.con", "effect.hp=level:1"] }, features: [] });
    show({ kind: "species", to: { name: frail.name, catalogId: frail.id, choices: [] } }, reprojectSheet(sheet, { context: boundNeris.context }));
    expect(await shown()).toEqual({ sent: null, shown: 39, confirmed: { maximum: 39, credit: 4 }, held: true, error: null });
  });

  test("a feat whose class level only moves to another record keeps its Constitution and is confirmed at that maximum", async () => {
    const other = "fighter" as PcClassId;
    const base = wizardTwo([]);
    // Wizard 1, Fighter 1, Wizard 2 to 4 and Fighter 2: the feat of Wizard 4 is on level 5.
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, hp: 51, abilityScores: { ...base.entity.abilityScores, con: 16 } },
      build: { ...base.build, spellSources: [],
        classes: [{ ...base.build.classes[0], level: 4, hitDie: 8 }, { id: other, origin: { name: "Fighter", choices: [] }, level: 2, hitDie: 8 }],
        levels: [8, 5, 5, 5, 5, 5].map((value, index) => ({ level: index + 1, classId: index === 1 || index === 5 ? other : WZ, spells: [], hp: { method: "average" as const, value } })),
        features: [{ id: "feature-feat-at-level-5" as PcFeatureId, name: hardy.name, category: "feat", choices: [], paragraphs: [], acquiredAtLevel: 5,
          source: { name: hardy.name, catalogId: hardy.id, applied: ["fixed.con"] } }] },
    });
    show({ kind: "class", level: 2, toClassId: WZ }, sheet);
    // Only the moved level's 5 + 3 come off.
    expect(await shown()).toEqual({ sent: 43, shown: 43, confirmed: { maximum: 43, credit: 0 }, held: false, error: null });
  });

  // B-R9. The five other levels gain 1 each from the +2 CON, exactly the 5 the moved level erases.
  test("a level moved during an encounter keeps its recorded roll, whatever Constitution the new class would give back", async () => {
    const fighterId = "fighter" as PcClassId;
    const drill = detail(965, "classFeature", "Iron Drill", { level: 2, ...increases });
    const { id: drillId, kind, name, source, origin, level } = drill;
    const fighter = detail(966, "class", "Fighter", { references: [{ relation: "progression", option: { id: drillId, kind, name, source, origin, level }, level: 2 }] });
    const base = wizardTwo([]);
    const free = reprojectSheet(base, {
      entity: { ...base.entity, hp: 33, abilityScores: { ...base.entity.abilityScores, con: 10 } },
      build: { ...base.build, spellSources: [],
        classes: [{ ...base.build.classes[0], level: 5, hitDie: 8 }, { id: fighterId, origin: { name: "Fighter", catalogId: 966, choices: [] }, level: 1, hitDie: 10 }],
        levels: [8, 5, 5, 5, 5, 5].map((value, index) => ({ level: index + 1, classId: index === 1 ? fighterId : WZ, spells: [], hp: { method: "roll" as const, value } })) },
    });
    const move: PcChange = { kind: "class", level: 6, toClassId: fighterId };
    const render = (sheet: PcSheet) => renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [fighter, drill] }).adapter}><HpProbe change={move} /></PcCatalogAdapterContext.Provider>, { sheet });

    const { unmount } = render(free);
    expect(await shown()).toMatchObject({ sent: 28, shown: 33, confirmed: { maximum: 33 }, error: null });
    unmount();
    render(reprojectSheet(free, { context: boundNeris.context }));
    expect(await shown()).toMatchObject({ sent: null, confirmed: null, error: "The encounter controls hit points. Change this level after the encounter." });
  });

  // Levels 2 to 5 lost 1 each since the total was typed, more than the 2 that level 6 holds: the move would raise the maximum.
  test("a typed total's level moved during an encounter is refused, whatever its owed levels lost", async () => {
    const base = wizardTwo([]);
    const other = "other" as PcClassId;
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, hp: 5, abilityScores: { ...base.entity.abilityScores, con: 8 } },
      build: { ...base.build, spellSources: [],
        classes: [{ ...base.build.classes[0], level: 5, hitDie: 8 }, { id: other, origin: { name: "Fighter", choices: [] }, level: 1, hitDie: 8 }],
        levels: [1, 2, 3, 4, 5, 6].map((level) => ({ level, classId: level === 2 ? other : WZ, spells: [],
          ...(level === 1 || level === 6 ? { hp: { method: "roll" as const, value: level === 1 ? 8 : 3 } } : { rollOwed: true as const, covered: { by: 6, modifier: 0 } }) })) },
    });
    const move: PcChange = { kind: "class", level: 6, toClassId: other };
    const { unmount } = show(move, sheet);
    expect(await shown()).toMatchObject({ sent: 7, confirmed: { maximum: 7 }, error: null });
    unmount();
    show(move, reprojectSheet(sheet, { context: boundNeris.context }));
    expect(await shown()).toMatchObject({ sent: null, confirmed: null, error: "The encounter controls hit points. Change this level after the encounter." });
  });
});

// The order of the levels: `f` a Fighter level, `w` a Wizard level, both with an improvement at 4 and Fighter another at 6.
test.each([
  ["a new improvement is open on the moved level", "fffw", undefined, 4, ["level:4"]],
  ["one that was open stays open beside a feat that follows its class level", "fffffwwww", 9, 6, ["level:4"]],
] as const)("Change class sends no improvement as a class feature: %s", async (_, order, feat, level, open) => {
  const identity = ({ id, kind, name, source, origin }: PcCatalogOptionDetail): PcCatalogOptionIdentity => ({ id, kind, name, source, origin });
  const detail = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail =>
    ({ id, kind, name, source: "HB", origin: "homebrew", revision: 1, sections: [{ text: `${name}.` }], metadata: {}, choices: [], references: [], ...patch });
  const improvement = detail(971, "feat", "Ability Score Improvement");
  const lucky = detail(972, "feat", "Lucky");
  const asi = detail(973, "classFeature", "Ability Score Improvement", { references: [{ relation: "mention", option: identity(improvement) }] });
  const drill = detail(974, "classFeature", "Sword Drill");
  const gives = (option: PcCatalogOptionDetail, at: number) => ({ relation: "progression" as const, option: identity(option), level: at });
  const classes = {
    f: detail(975, "class", "Fighter", { references: [gives(asi, 4), gives(drill, 4), gives(asi, 6)] }),
    w: detail(976, "class", "Wizard", { references: [gives(asi, 4)] }),
  };
  const options = [improvement, lucky, asi, drill, classes.f, classes.w];
  const letters = [...order] as (keyof typeof classes)[];
  const sheet = reprojectSheet(emptyCaster, { build: { ...emptyCaster.build, startingClassId: undefined, spellSources: [],
    classes: (["f", "w"] as const).map(letter => ({ id: letter as string as PcClassId, hitDie: 8, level: letters.filter(entry => entry === letter).length,
      origin: { name: classes[letter].name, catalogId: classes[letter].id, catalogRevision: 1, choices: [] } })),
    levels: letters.map((letter, index) => ({ level: index + 1, classId: letter as string as PcClassId, spells: [], hp: { method: "average", value: 5 } })),
    features: feat === undefined ? [] : [{ id: `feature-feat-at-level-${feat}` as PcFeatureId, name: lucky.name, category: "feat", choices: [], paragraphs: [],
      acquiredAtLevel: feat, source: { name: lucky.name, catalogId: lucky.id, catalogRevision: 1 } }],
  } });
  let saved: ReturnType<typeof useChangePlan>["save"];
  let added: string[] = [];
  function Change() {
    const { save, preview, loading } = useChangePlan({ kind: "class", level, toClassId: "f" as PcClassId });
    saved = loading ? undefined : save;
    added = preview.nodes.flatMap(node => node.lines.filter(view => view.state === "add" && view.ticked).map(view => view.line.label));
    return null;
  }
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}><Change /></PcCatalogAdapterContext.Provider>, { sheet });
  await waitFor(() => expect(saved).toBeDefined());
  expect(added).not.toContain("Ability Score Improvement");
  const catalog = { options: new Map(options.map(option => [option.id, option])), failed: new Set<number>(), loading: false };
  const after = acquireAsServer(saved!.build, sheet.entity, saved!.acquire ?? [], catalog.options, sheet.build);
  expect(after.features.map(feature => feature.name)).toEqual(feat === undefined ? ["Sword Drill"] : ["Lucky"]);
  expect(openDecisions(after, sheet.entity, catalog).decisions.filter(({ key }) => key.includes(`:feature:${asi.id}`)).map(({ stop }) => stop)).toEqual(open);
});
