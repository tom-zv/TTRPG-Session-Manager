import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcChange } from "shared/DTO/pcSheets/changePlan.js";
import type { PcBuildSave, PcFeature, PcFeatureId, PcLevelRecord, PcSheet } from "shared/DTO/pcSheets/types.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { NO_ANSWERS } from "../features/acquireDraft.js";
import { AcquireOptionForm } from "../features/AcquireOptionForm.js";
import { RemoveConfirm, useFeatureEditing } from "../features/FeatureEditing.js";
import { usePcSheetAdapter } from "../adapter.js";
import { RUNE_IDS, runeguard, runeguardTamsin, runeSight, runeWard } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, newPc, reprojectSheet, withFinishedOrigin, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { saveAsServer } from "../testSupport/saveAsServer.js";
import { BuildView } from "./BuildView.js";
import { openDecisions } from "./buildStatus.js";
import { outsideFeatureId } from "./marks.js";
import { useChangePlan, useLineageChange, type LineageTarget } from "./useChangePlan.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const identity = ({ id, kind, name, source, origin }: PcCatalogOptionDetail): PcCatalogOptionIdentity => ({ id, kind, name, source, origin });
const plain = { source: "IRONVALE", origin: "homebrew" as const, revision: 1, sections: [{ text: "Rules." }], metadata: {}, choices: [], references: [] };
const increase = { abilityIncreases: [{ ability: "con" as const, amount: 1 }] };
const improvement: PcCatalogOptionDetail = { ...plain, id: 970, kind: "feat", name: "Ability Score Improvement", families: ["G"], metadata: increase };
const improves: PcCatalogOptionDetail = { ...plain, id: 971, kind: "classFeature", name: "Ability Score Improvement", level: 4, references: [{ relation: "mention", option: identity(improvement) }] };
const warden: PcCatalogOptionDetail = { ...runeguard, references: [
  { relation: "progression", option: identity(runeSight), level: 1 }, { relation: "progression", option: identity(runeWard), level: 3 },
  { relation: "progression", option: identity(improves), level: 4 },
] };
const stoneblood: PcCatalogOptionDetail = { ...plain, id: 972, kind: "species", name: "Stoneblood", metadata: increase };
const options = [warden, runeSight, runeWard, improves, improvement, stoneblood];
const byId = new Map(options.map(option => [option.id, option]));

/** Tamsin, Runeguard 3 with CON 15 and a maximum of 31; level 4, when recorded, gives 7 + 2. */
function tamsin(level4?: PcLevelRecord["hp"] | "open"): PcSheet {
  const base = runeguardTamsin;
  const levels = [...base.build.levels!, ...(level4 ? [{ level: 4, classId: RUNE_IDS.classId, spells: [], ...(level4 === "open" ? {} : { hp: level4 }) }] : [])];
  const sheet = reprojectSheet(base, {
    entity: { ...base.entity, templateId: 5000 + levels.length + (level4 === "open" ? 1 : 0), hp: level4 && level4 !== "open" ? 40 : 31,
      abilityScores: { ...base.entity.abilityScores, con: 15 } },
    build: { ...base.build, levels, classes: [{ ...base.build.classes[0], level: levels.length }] },
  });
  return reprojectSheet(sheet, { build: withFinishedOrigin(sheet.build) });
}

const serverSave = (change: PcBuildSave, current: PcSheet) => saveAsServer(change, current, byId);

const catalogued = (ui: React.ReactNode) => <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options }).adapter}>{ui}</PcCatalogAdapterContext.Provider>;
const after = (sheet: PcSheet, change: PcBuildSave) => {
  const outcome = serverSave(change, sheet);
  if (outcome.kind !== "ok") throw new Error(outcome.kind);
  return outcome.sheet;
};
const undone = (sheet: PcSheet, change: PcChange) => {
  const { build, entity } = resolveChangePlan(sheet, change, byId);
  return after(sheet, { expectedRevision: sheet.revisions.build, build, entity }).entity;
};

function Build() {
  const [open, setOpen] = useState(false);
  return open ? <BuildView onClose={() => setOpen(false)} layout="wide" /> : <button type="button" onClick={() => setOpen(true)}>Build</button>;
}

describe("an increase answered on a finished stop", () => {
  test.each([
    ["with its hit points already recorded", { method: "average" as const, value: 7 }, undefined, 44],
    // Sent at the modifier held, 31 + (7 + 2). The save then adds 1 on each of the four levels.
    ["beside its open hit point roll", "open" as const, { hp: 40 }, 44],
  ])("%s raises every level and Undo returns the starting maximum", async (_, level4, sent, maximum) => {
    const user = userEvent.setup();
    const sheet = tamsin(level4);
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const track = within(await screen.findByRole("navigation", { name: "Build track" }));
    await user.click(track.getByRole("button", { name: "Level 4" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 4" }));
    if (level4 === "open") {
      await user.click(stop.getByRole("button", { name: /^Hit points/ }));
      await user.click(stop.getByRole("radio", { name: /^Average/ }));
    }
    await user.click(stop.getByRole("button", { name: /^Ability Score Improvement/ }));
    await user.click(stop.getByRole("button", { name: "Choose a feat" }));
    expect((await screen.findAllByText(new RegExp(`Max HP ${sheet.entity.hp} → ${maximum}`))).at(-1)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    expect(recorder.saves[0].entity).toEqual(sent);
    expect(recorder.saves[0].confirmedMaximum).toEqual({ maximum, credit: 0 });
    const saved = after(sheet, recorder.saves[0]);
    expect(undone(saved, { kind: "removeLevels", fromLevel: 4 })).toMatchObject({ hp: 31, abilityScores: { con: 15 } });
  });
});

describe("Constitution raised on a level during an encounter", () => {
  test.each([
    // Four recorded levels gain 1 each. A level taken now has no roll yet, so only the three before it gain.
    ["the improvement of a finished level", { method: "average" as const, value: 7 }, "Finished Level 4", "Save answers", 4],
    ["the improvement taken with the level", undefined, "Level 4", "Confirm Level 4", 3],
  ])("%s owes its points after it, as the save stores", async (_, level4, name, confirm, owed) => {
    const user = userEvent.setup();
    const sheet = withGrantedLevel(reprojectSheet(tamsin(level4), { context: boundNeris.context }), 4);
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name }));
    if (level4) {
      await user.click(stop.getByRole("button", { name: /^Ability Score Improvement/ }));
      await user.click(stop.getByRole("button", { name: "Choose a feat" }));
    }
    expect((await screen.findAllByText(`Max HP +${owed} pending after the encounter`)).at(-1)).toBeVisible();
    await user.click(stop.getByRole("button", { name: confirm }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity?.hp).toBeUndefined();
    expect(recorder.saves[0].confirmedMaximum).toEqual({ maximum: sheet.entity.hp, credit: -owed });
    const saved = after(sheet, recorder.saves[0]);
    expect([saved.entity.hp, saved.entity.abilityScores.con, saved.calculated.hp.owed]).toEqual([sheet.entity.hp, 16, owed]);
  });
});

describe("a level taken during an encounter owes its roll", () => {
  async function openStop(sheet: PcSheet, name: string) {
    const user = userEvent.setup();
    const { recorder, unmount } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const track = within(await screen.findByRole("navigation", { name: "Build track" }));
    await user.click(track.getByRole("button", { name: /^Level 4/ }));
    return { user, recorder, unmount, stop: within(await screen.findByRole("form", { name })) };
  }
  const free = (sheet: PcSheet) => reprojectSheet(sheet, { context: runeguardTamsin.context });

  test("the increase answered later shows and confirms 34, the roll after it 44, and Undo returns 31", async () => {
    const taking = await openStop(withGrantedLevel(reprojectSheet(tamsin(), { context: boundNeris.context }), 4), "Level 4");
    await taking.user.click(taking.stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(taking.recorder.saves).toHaveLength(1));
    const [taken] = taking.recorder.saves;
    expect(taken.entity?.hp).toBeUndefined();
    expect(taken.build.levels?.at(-1)).toMatchObject({ level: 4, rollOwed: true });
    expect(taken.build.levels?.at(-1)?.hp).toBeUndefined();
    taking.unmount();

    // The stop's own feat stays unanswered in this journey: the level stands with its improvement open.
    const open = tamsin("open");
    const waiting = reprojectSheet(open, { build: { ...open.build, levels: [...open.build.levels!.slice(0, 3), { level: 4, classId: RUNE_IDS.classId, spells: [], rollOwed: true }] } });
    const raising = await openStop(free(waiting), "Finished Level 4");
    await raising.user.click(raising.stop.getByRole("button", { name: /^Ability Score Improvement/ }));
    await raising.user.click(raising.stop.getByRole("button", { name: "Choose a feat" }));
    expect((await screen.findAllByText(/Max HP 31 → 34/)).at(-1)).toBeVisible();
    await raising.user.click(raising.stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(raising.recorder.saves).toHaveLength(1));
    expect(raising.recorder.saves[0].confirmedMaximum).toEqual({ maximum: 34, credit: 0 });
    const raised = after(waiting, raising.recorder.saves[0]);
    expect(raised.build.levels?.at(-1)?.rollOwed).toBe(true);
    raising.unmount();

    const rolling = await openStop(raised, "Finished Level 4");
    await rolling.user.click(rolling.stop.getByRole("button", { name: /^Hit points/ }));
    await rolling.user.click(rolling.stop.getByRole("radio", { name: /^Average/ }));
    expect((await screen.findAllByText(/Max HP 34 → 44/)).at(-1)).toBeVisible();
    await rolling.user.click(rolling.stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(rolling.recorder.saves).toHaveLength(1));
    expect(rolling.recorder.saves[0]).toMatchObject({ entity: { hp: 44 }, confirmedMaximum: { maximum: 44, credit: 0 } });
    expect(rolling.recorder.saves[0].build.levels?.at(-1)).toEqual({ level: 4, classId: RUNE_IDS.classId, spells: [], hp: { method: "average", value: 7 } });
    const rolled = after(raised, rolling.recorder.saves[0]);
    expect(undone(rolled, { kind: "removeLevels", fromLevel: 4 })).toMatchObject({ hp: 31, abilityScores: { con: 15 } });
  });
});

describe("a roll owed below a typed total", () => {
  // Tamsin's 31 at CON 15 with level 4 taken in an encounter. The Amulet of Health sets 19: +2 more on each recorded level.
  const amulet: PcSheet["inventory"]["items"] = [{
    rowId: "amulet", name: "Amulet of Health", quantity: 1, equipped: true,
    rules: { effects: [{ kind: "abilityScore", ability: "con", mode: "set", value: 19 }] },
  }];
  function waiting(worn: boolean): PcSheet {
    const base = tamsin("open");
    const levels = base.build.levels!.map((record): PcLevelRecord => record.level === 4 ? { ...record, rollOwed: true } : record);
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, templateId: worn ? 5301 : 5300, hp: worn ? 37 : 31 }, build: { ...base.build, levels, ...(worn ? { hpCredit: 6 } : {}) },
      ...(worn ? { inventory: amulet } : {}),
    });
    return withGrantedLevel(sheet, 5);
  }
  const track = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Build" }));
    return within(await screen.findByRole("navigation", { name: "Build track" }));
  };

  test.each([
    ["with nothing worn", false, "41", 0, 46], ["with the amulet worn", true, "51", 10, 51],
  ] as const)("%s, the total counts level 4 and its stop no longer asks; Constitution moves it, and Undo asks again", async (_, worn, typed, credit, raisedTo) => {
    const user = userEvent.setup();
    const sheet = waiting(worn);
    const taking = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click((await track(user)).getByRole("button", { name: /^Level 5/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 5" }));
    await user.click(stop.getByRole("button", { name: /^Hit points/ }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), typed);
    await user.click(stop.getByRole("button", { name: "Confirm Level 5" }));
    await waitFor(() => expect(taking.recorder.saves).toHaveLength(1));
    const [save] = taking.recorder.saves;
    expect(save).toMatchObject({ entity: { hp: Number(typed) }, confirmedMaximum: { maximum: Number(typed), credit } });
    expect(save.build.levels?.slice(3)).toMatchObject([{ level: 4, rollOwed: true, covered: { by: 5, modifier: 2 } }, { level: 5, hp: { method: "manual", value: 8 } }]);
    const total = after(sheet, save);
    taking.unmount();

    const finished = renderSheet(catalogued(<Build />), { sheet: total, saveBuild: serverSave });
    await user.click((await track(user)).getByRole("button", { name: /^Level 4/ }));
    const four = within(await screen.findByRole("form", { name: "Finished Level 4" }));
    expect(within(four.getByRole("listitem", { name: "Hit points" })).getByText("In the total typed at level 5")).toBeVisible();
    await user.click(four.getByRole("button", { name: "Hit points" }));
    expect(four.queryByRole("radio", { name: /^Average/ })).toBeNull();
    finished.unmount();

    // CON 16 outside a level: one on each of five levels, or nothing while the amulet sets 19.
    const boon: PcFeature = { id: "feature-boon" as PcFeatureId, name: improvement.name, category: "feat", choices: [], paragraphs: [], source: { name: improvement.name, catalogId: improvement.id } };
    const raised = after(total, { expectedRevision: total.revisions.build, build: { ...total.build, features: [...total.build.features, boon] },
      acquire: [{ optionId: improvement.id, featureId: boon.id, keys: [`${improvement.id}:abilityIncrease:fixed.con`] }] });
    expect(raised.entity).toMatchObject({ hp: raisedTo, abilityScores: { con: 16 } });
    const { build, entity } = resolveChangePlan(raised, { kind: "removeLevels", fromLevel: 5 }, byId);
    const back = after(raised, { expectedRevision: raised.revisions.build, build, entity });
    // Three levels at CON 16 are 34, and 37 at the amulet's 19.
    expect(back.entity.hp).toBe(worn ? 37 : 34);
    expect(back.build.levels?.at(-1)).toEqual({ level: 4, classId: RUNE_IDS.classId, spells: [], rollOwed: true });
  });

  test("a total typed on a level that raises Constitution counts the owed level at the raised modifier: Undo returns the start", async () => {
    const user = userEvent.setup();
    const base = tamsin();
    // Levels 1 and 2 hold 22 of the 31; level 3 owes its roll. At CON 16 the two give 24, and 40 leaves 13 + 3 for level 4.
    const sheet = withGrantedLevel(reprojectSheet(base, {
      entity: { ...base.entity, templateId: 5302, hp: 22 },
      build: { ...base.build, levels: [...base.build.levels!.slice(0, 2), { level: 3, classId: RUNE_IDS.classId, spells: [], rollOwed: true }] },
    }), 4);
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click((await track(user)).getByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    await user.click(stop.getByRole("button", { name: /^Hit points/ }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const saved = after(sheet, recorder.saves[0]);
    expect(saved.entity).toMatchObject({ hp: 40, abilityScores: { con: 16 } });
    expect(saved.build.levels?.slice(2)).toMatchObject([{ covered: { by: 4, modifier: 3 } }, { hp: { value: 13 } }]);
    expect(undone(saved, { kind: "removeLevels", fromLevel: 4 })).toMatchObject({ hp: 22, abilityScores: { con: 15 } });
  });
});

describe("an increase taken where a level sits at its floor of 1", () => {
  // d8 at CON 9: 7 + 1 + 4 = 12. At CON 10 the level that rolled 1 still gives 1.
  const frail = () => {
    const base = tamsin();
    const levels = [8, 1, 5].map((value, index) => ({ level: index + 1, classId: RUNE_IDS.classId, spells: [], hp: { method: "roll" as const, value } }));
    return withGrantedLevel(reprojectSheet(base, {
      entity: { ...base.entity, templateId: 5100, hp: 12, abilityScores: { ...base.entity.abilityScores, con: 9 } },
      build: { ...base.build, levels, classes: [{ ...base.build.classes[0], hitDie: 8 }] },
    }), 4);
  };

  test.each([
    ["the average", undefined, { hp: 16 }, 19, 5],
    ["a typed total, whose roll is what the earlier levels leave", "19", { hp: 19 }, 19, 5],
  ])("the Level stop with %s ends at 19 and Undo returns 12", async (_, typed, sent, maximum, die) => {
    const user = userEvent.setup();
    const sheet = frail();
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const track = within(await screen.findByRole("navigation", { name: "Build track" }));
    await user.click(track.getByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    await user.click(stop.getByRole("button", { name: /^Hit points/ }));
    await user.click(stop.getByRole("radio", { name: typed ? "Type a total" : /^Average/ }));
    if (typed) await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), typed);
    expect((await stop.findAllByText(new RegExp(`Max HP 12 → ${maximum}`)))[0]).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save).toMatchObject({ entity: sent, confirmedMaximum: { maximum, credit: 0 } });
    expect(save.build.levels?.at(-1)?.hp?.value).toBe(die);
    const saved = after(sheet, save);
    expect(undone(saved, { kind: "removeLevels", fromLevel: 4 })).toMatchObject({ hp: 12, abilityScores: { con: 9 } });
  });
});

describe("wearing an item that sets Constitution to 19", () => {
  // 31 at CON 15, and two more on each of three levels.
  const wearer = () => {
    const base = tamsin();
    return withGrantedLevel(reprojectSheet(base, {
      entity: { ...base.entity, templateId: 5200, hp: 37 },
      build: { ...base.build, hpCredit: 6 },
      inventory: [{
        rowId: "amulet", name: "Amulet of Health", quantity: 1, equipped: true,
        rules: { effects: [{ kind: "abilityScore", ability: "con", mode: "set", value: 19 }] },
      }],
    }), 4);
  };

  test.each([
    ["the average", undefined, { hp: 46 }],
    ["a typed total", "48", { hp: 48 }],
  ])("a level with an increase and %s adds the roll and +4, and Undo returns 37", async (_, typed, sent) => {
    const user = userEvent.setup();
    const sheet = wearer();
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const track = within(await screen.findByRole("navigation", { name: "Build track" }));
    await user.click(track.getByRole("button", { name: /^Level 4/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 4" }));
    await user.click(stop.getByRole("button", { name: /^Hit points/ }));
    await user.click(stop.getByRole("radio", { name: typed ? "Type a total" : /^Average/ }));
    if (typed) await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), typed);
    expect((await stop.findAllByText(/Max HP 37 → 48/))[0]).toBeVisible();
    expect(stop.getAllByText(/Amulet of Health \+2/)[0]).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    // At CON 16 the amulet gives one a level: four of the 48 leave with it.
    expect(save).toMatchObject({ entity: sent, confirmedMaximum: { maximum: 48, credit: 4 } });
    expect(save.build.levels?.at(-1)?.hp?.value).toBe(7);
    const saved = after(sheet, save);
    expect(undone(saved, { kind: "removeLevels", fromLevel: 4 })).toMatchObject({ hp: 37, abilityScores: { con: 15 } });
  });
});

describe("a first level that gives Constitution, with the current maximum kept", () => {
  const hardy: PcCatalogOptionDetail = { ...runeguard, metadata: { ...runeguard.metadata, ...increase }, references: [] };
  // CON 15 becomes 16 with the class. The kept 31 stands before benefits: at 16 the amulet's 19 adds one on the one level.
  test.each([["with nothing worn", false, 31, 0], ["with an item that sets Constitution to 19", true, 32, 1]] as const)("%s: the save takes the maximum shown", async (_, worn, maximum, credit) => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(newPc, {
      entity: { ...newPc.entity, templateId: worn ? 5401 : 5400, hp: 31, abilityScores: { ...newPc.entity.abilityScores, con: 15 } },
      ...(worn ? { inventory: [{ rowId: "amulet", name: "Amulet of Health", quantity: 1, equipped: true, rules: { effects: [{ kind: "abilityScore" as const, ability: "con" as const, mode: "set" as const, value: 19 }] } }] } : {}),
    });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [hardy] }).adapter}><Build /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(await screen.findByRole("button", { name: "Level 1" }));
    const stop = within(await screen.findByRole("form", { name: "Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose a class…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose a class" }));
    await user.click(await picker.findByRole("option", { name: /^Runeguard\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Runeguard" }));
    const confirm = await stop.findByRole("button", { name: "Confirm Level 1" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.acquire?.flatMap(request => request.keys)).toContain(`${hardy.id}:abilityIncrease:fixed.con`);
    expect(save.confirmedMaximum).toEqual({ maximum, credit });
    const saved = saveAsServer(save, sheet, new Map([[hardy.id, hardy]]));
    expect(saved.kind === "ok" && saved.sheet.entity).toMatchObject({ hp: maximum, abilityScores: { con: 16 } });
  });
});

function RemoveFirstImprovement() {
  const { sheet } = usePcSheetAdapter();
  const feature = sheet.build.features.find(entry => entry.source.catalogId === improvement.id);
  return feature ? <RemoveConfirm feature={feature} onClose={() => {}} /> : <p>Gone</p>;
}

describe("Add feature", () => {
  async function add(sheet: PcSheet) {
    const user = userEvent.setup();
    const view = renderSheet(catalogued(<AcquireOptionForm detail={improvement} onDone={() => {}} onCancel={() => {}} />), { sheet, saveBuild: serverSave });
    await user.click(await screen.findByRole("checkbox", { name: /CON \+1/ }));
    return { user, ...view };
  }

  test("an increase raises every level in the same save, and removing the feature takes it back", async () => {
    const sheet = tamsin({ method: "average", value: 7 });
    const { user, recorder, unmount } = await add(sheet);
    expect(await screen.findByText("Max HP 40 → 44")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    expect(recorder.saves[0]).toMatchObject({ confirmedMaximum: { maximum: 44, credit: 0 } });
    expect(recorder.saves[0].entity).toBeUndefined();
    unmount();

    const removal = renderSheet(catalogued(<RemoveFirstImprovement />), { sheet: after(sheet, recorder.saves[0]) });
    expect(await screen.findByText("Max HP 44 → 40")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Remove Ability/ }));
    expect(removal.recorder.saves[0]).toMatchObject({ confirmedMaximum: { maximum: 40, credit: 0 } });
    expect(removal.recorder.saves[0].entity).toBeUndefined();
  });

  test("removing a feature with a fixed penalty gives its points back once: CON 14 to 16, 40 to 44", async () => {
    const user = userEvent.setup();
    const weary: PcCatalogOptionDetail = { ...plain, id: 990, kind: "feat", name: "Weary", metadata: { abilityIncreases: [{ ability: "con", amount: -2 }] } };
    const feature: PcFeature = { id: "feature-weary" as PcFeatureId, name: weary.name, category: "feat", choices: [], paragraphs: [], source: { name: weary.name, catalogId: weary.id, applied: ["fixed.con"] } };
    const base = tamsin({ method: "average", value: 7 });
    const sheet = reprojectSheet(base, { entity: { ...base.entity, abilityScores: { ...base.entity.abilityScores, con: 14 } }, build: { ...base.build, features: [...base.build.features, feature] } });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...options, weary] }).adapter}><RemoveConfirm feature={feature} onClose={() => {}} /></PcCatalogAdapterContext.Provider>, { sheet });
    expect(await screen.findByText("Max HP 40 → 44")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove Weary" }));
    const saved = saveAsServer(recorder.saves[0], sheet, new Map([...byId, [weary.id, weary]]));
    expect(saved.kind === "ok" && [saved.sheet.entity.hp, saved.sheet.entity.abilityScores.con]).toEqual([44, 16]);
  });

  test.each(["hidden from the player", "not read"])("removing a feature %s says the maximum may change and confirms no number", async why => {
    const user = userEvent.setup();
    const base = tamsin({ method: "average", value: 7 });
    const hidden = why === "hidden from the player";
    const feature: PcFeature = {
      id: "feature-boon" as PcFeatureId, name: "Stone Boon", category: "feat", choices: [], paragraphs: [],
      source: hidden ? { name: "Stone Boon", book: "IRONVALE" } : { name: "Stone Boon", catalogId: 999, applied: ["fixed.con"] },
    };
    const sheet = reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, feature] } });
    const { recorder } = renderSheet(catalogued(<RemoveConfirm feature={feature} onClose={() => {}} />),
      { sheet: hidden ? { ...sheet, catalogStates: { [`feature:${feature.id}` as const]: "current" as const } } : sheet });
    expect(await screen.findByText("Maximum HP may change when this is saved.")).toBeVisible();
    expect(screen.queryByText(/^Max HP /)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Remove Stone Boon" }));
    expect(recorder.saves[0].confirmedMaximum).toBeUndefined();
    expect(recorder.saves[0].entity).toBeUndefined();
  });

  test("during an encounter its points are owed after it, and removing the feature there leaves nothing owed", async () => {
    const sheet = reprojectSheet(tamsin({ method: "average", value: 7 }), { context: boundNeris.context });
    const { user, recorder, unmount } = await add(sheet);
    expect(await screen.findByText("Max HP +4 pending after the encounter")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Add to character" }));
    expect(recorder.saves[0]).toMatchObject({ confirmedMaximum: { maximum: 40, credit: -4 } });
    expect(recorder.saves[0].entity).toBeUndefined();
    const owing = after(sheet, recorder.saves[0]);
    expect(owing.calculated.hp).toEqual({ bonus: 0, owed: 4 });
    unmount();

    const removal = renderSheet(catalogued(<RemoveFirstImprovement />), { sheet: owing });
    expect(await screen.findByText("Current benefits: none. Pending: +4 HP from benefits or Constitution.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Remove Ability/ }));
    expect(removal.recorder.saves[0]).toMatchObject({ confirmedMaximum: { maximum: 40, credit: 0 } });
    const back = after(owing, removal.recorder.saves[0]);
    expect([back.entity.hp, back.entity.abilityScores.con, back.calculated.hp.owed, back.build.hpCredit]).toEqual([40, 15, 0, undefined]);
  });

  test("during an encounter, removing a feature hidden from the player confirms no number and says what is pending may change", async () => {
    const user = userEvent.setup();
    const base = tamsin({ method: "average", value: 7 });
    const feature: PcFeature = { id: "feature-boon" as PcFeatureId, name: "Stone Boon", category: "feat", choices: [], paragraphs: [], source: { name: "Stone Boon", book: "IRONVALE" } };
    const sheet = reprojectSheet(base, { context: boundNeris.context, build: { ...base.build, features: [...base.build.features, feature] } });
    const { recorder } = renderSheet(catalogued(<RemoveConfirm feature={feature} onClose={() => {}} />),
      { sheet: { ...sheet, catalogStates: { [`feature:${feature.id}` as const]: "current" as const } } });
    expect(await screen.findByText("What is pending after the encounter may change when this is saved.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Remove Stone Boon" }));
    expect(recorder.saves[0].confirmedMaximum).toBeUndefined();
  });
});

describe("a custom choice linked to the Compendium", () => {
  test("a species whose ticked increase raises Constitution moves the maximum, and changing it back returns it", async () => {
    const user = userEvent.setup();
    const base = tamsin();
    const sheet = reprojectSheet(base, { build: { ...base.build, species: { name: "Rockfolk" } } });
    const { recorder } = renderSheet(catalogued(<Build />), { sheet, saveBuild: serverSave });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const list = within(await screen.findByRole("region", { name: "Custom choices" }));
    await user.click(within(list.getByText(/Species: Rockfolk/).closest("li")!).getByRole("button", { name: /^Link to a Compendium entry/ }));
    const picker = within(await screen.findByRole("dialog", { name: "Link species to the Compendium" }));
    await user.click(await picker.findByRole("option", { name: /^Stoneblood\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Stoneblood" }));
    const plan = within(await screen.findByRole("dialog", { name: "Link species to the Compendium" }));
    await user.click(await plan.findByRole("checkbox", { name: /CON \+1/ }));
    expect(await plan.findByText("Max HP 31 → 34")).toBeVisible();
    await user.click(plan.getByRole("button", { name: "Link and confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const saved = after(sheet, recorder.saves[0]);
    expect(saved.entity.hp).toBe(34);
    expect(undone(saved, { kind: "species", to: { name: "Rockfolk" } })).toMatchObject({ hp: 31, abilityScores: { con: 15 } });
  });
});

describe("a held increase answered again", () => {
  const values = ["dex", "con"].map(value => ({ value, label: value.toUpperCase() }));
  const split: PcCatalogOptionDetail = { ...plain, id: 973, kind: "feat", name: "Tempered", families: ["G"], choices: [
    { key: "ability", label: "Ability Score Increase", kind: "weightedAbility", values, distributions: [[2], [1, 1]] },
  ] };
  const id = "feature-tempered" as PcFeatureId;
  const held = (ability: "dex" | "con"): PcSheet => {
    const base = tamsin({ method: "average", value: 7 });
    return reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, {
      id, name: split.name, category: "feat", paragraphs: [], source: { name: split.name, catalogId: split.id, applied: [`choice.ability.${ability}`] },
      choices: [{ key: "ability", distribution: [2], selections: [{ key: ability, label: ability.toUpperCase(), weight: 2 }] }],
    } as PcFeature] } });
  };

  function Editing() {
    const { sheet } = usePcSheetAdapter();
    const { edit, choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.id === id)!, () => {});
    return <>{edit}{choices}{panel}</>;
  }

  test.each([
    // CON 15 and 17 are a modifier apart on four levels.
    ["Edit choices", "dex", "CON", 44], ["Edit choices", "con", "DEX", 36],
    ["Edit feature", "dex", "CON", 44], ["Edit feature", "con", "DEX", 36],
  ] as const)("%s from %s to %s shows the maximum before saving", async (route, from, to, maximum) => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...options, split] }).adapter}><Editing /></PcCatalogAdapterContext.Provider>, { sheet: held(from) });
    await user.click(await screen.findByRole("button", { name: route }));
    const panel = route === "Edit feature" ? within(screen.getByRole("dialog")) : within(await screen.findByRole("form", { name: "Edit choices for Tempered" }));
    if (route === "Edit feature") await user.click(panel.getByRole("button", { name: "Edit choices" }));
    expect(panel.queryByText(/^Max HP /)).toBeNull();
    await user.click(panel.getByRole("button", { name: to }));
    expect(await panel.findByText(`Max HP 40 → ${maximum}`)).toBeVisible();
    await user.click(panel.getByRole("button", { name: route === "Edit feature" ? "Save changes" : "Save choices" }));
    expect(recorder.saves[0]).toMatchObject({ confirmedMaximum: { maximum, credit: 0 } });
    expect(recorder.saves[0].entity).toBeUndefined();
    expect(saveAsServer(recorder.saves[0], held(from), new Map([...byId, [split.id, split]])))
      .toMatchObject({ kind: "ok", sheet: { entity: { hp: maximum, abilityScores: { con: to === "CON" ? 17 : 13 } } } });
  });

  test.each(["Edit choices", "Edit feature"])("%s during an encounter shows the points owed after it", async route => {
    const user = userEvent.setup();
    const sheet = reprojectSheet(held("dex"), { context: boundNeris.context });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...options, split] }).adapter}><Editing /></PcCatalogAdapterContext.Provider>, { sheet });
    await user.click(await screen.findByRole("button", { name: route }));
    const panel = route === "Edit feature" ? within(screen.getByRole("dialog")) : within(await screen.findByRole("form", { name: "Edit choices for Tempered" }));
    if (route === "Edit feature") await user.click(panel.getByRole("button", { name: "Edit choices" }));
    await user.click(panel.getByRole("button", { name: "CON" }));
    expect(await panel.findByText("Max HP +4 pending after the encounter")).toBeVisible();
    await user.click(panel.getByRole("button", { name: route === "Edit feature" ? "Save changes" : "Save choices" }));
    expect(recorder.saves[0].confirmedMaximum).toEqual({ maximum: 40, credit: -4 });
    expect(saveAsServer(recorder.saves[0], sheet, new Map([...byId, [split.id, split]]))).toMatchObject({ kind: "ok", sheet: { calculated: { hp: { owed: 4 } } } });
  });
});

// The rule (fix round 2): on a fresh sheet of a visible character, the save a player confirms is never refused over its
// maximum. Each row is the body the real screen or hook builds, settled by the functions the server settles it with.
describe("a confirmed save is never refused over its maximum", () => {
  const LINEAGE_FEAT = "custom-lineage-feat";
  const lucky: PcCatalogOptionDetail = { ...plain, id: 980, kind: "feat", name: "Lucky" };
  const boon: PcCatalogOptionDetail = { ...plain, id: 981, kind: "feat", name: "Hardy Boon", metadata: increase };
  const lineage: PcCatalogOptionDetail = { ...plain, id: 982, kind: "species", name: "Custom Lineage", source: "TCE", origin: "imported", choices: [
    { key: LINEAGE_FEAT, kind: "feat", label: "Choose a feat", count: 1, filter: { families: [] } },
  ] };
  const harbor: PcCatalogOptionDetail = { ...plain, id: 983, kind: "background", name: "Harbor Hand" };
  /** Its own feat is a choice, so Customize… offers "Another feat". */
  const ferry: PcCatalogOptionDetail = { ...plain, id: 986, kind: "background", name: "Ferry Hand", choices: [
    { key: "feat", kind: "feat", label: "Choose a feat", count: 1, filter: { families: [] } },
  ] };
  /** A feat whose weighted choice the GM has since removed. */
  const emptied: PcCatalogOptionDetail = { ...plain, id: 984, kind: "feat", name: "Steeled" };
  const frail: PcCatalogOptionDetail = { ...plain, id: 985, kind: "species", name: "Glassborn", metadata: { abilityIncreases: [{ ability: "con", amount: -2 }] } };
  const catalog = [...options, lucky, boon, lineage, harbor, ferry, emptied, frail];
  const all = new Map(catalog.map(option => [option.id, option]));

  const feat = (option: PcCatalogOptionDetail, patch: Partial<PcFeature> = {}): PcFeature => ({
    id: `feature-${option.id}` as PcFeatureId, name: option.name, category: "feat", choices: [], paragraphs: [],
    source: { name: option.name, catalogId: option.id, applied: ["fixed.con"] }, ...patch,
  });
  const recorded = { method: "average" as const, value: 7 };
  function character(con: number, hp: number, build: Partial<PcSheet["build"]>, level4: PcLevelRecord["hp"] | undefined = recorded): PcSheet {
    const base = tamsin(level4);
    return reprojectSheet(base, { entity: { ...base.entity, hp, abilityScores: { ...base.entity.abilityScores, con } }, build: { ...base.build, ...build } });
  }

  function Plan({ change }: { change: PcChange }) {
    const { save, vitals, loading } = useChangePlan(change);
    return <output aria-label="body">{loading || !save ? "" : JSON.stringify({ save, shown: vitals.maximum, uncertain: vitals.uncertain })}</output>;
  }
  function Lineage({ target }: { target: LineageTarget }) {
    const { save, vitals, loading } = useLineageChange(target, { ...NO_ANSWERS, choices: { [String(lineage.id)]: { [LINEAGE_FEAT]: {
      picks: [{ key: String(lucky.id), label: lucky.name, catalogId: lucky.id }], dirty: true } } } });
    return <output aria-label="body">{loading || !save ? "" : JSON.stringify({ save, shown: vitals.maximum, uncertain: vitals.uncertain })}</output>;
  }
  type Body = { save: PcBuildSave; shown: number; uncertain: boolean };
  async function body(ui: React.ReactNode, sheet: PcSheet, held = catalog): Promise<Body> {
    renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: held }).adapter}>{ui}</PcCatalogAdapterContext.Provider>, { sheet });
    await waitFor(() => expect(screen.getByLabelText("body").textContent).not.toBe(""));
    return JSON.parse(screen.getByLabelText("body").textContent) as Body;
  }

  const lineageFeat = feat(boon, { from: { ref: "species", choice: LINEAGE_FEAT } });
  const lineageHeld = { species: { name: lineage.name, catalogId: lineage.id, choices: [
    { key: LINEAGE_FEAT, selections: [{ key: String(boon.id), label: boon.name, catalogId: boon.id }] }] } };
  const steeled = feat(emptied, {
    id: "feature-feat-at-level-4" as PcFeatureId, acquiredAtLevel: 4, source: { name: emptied.name, catalogId: emptied.id, applied: ["choice.ability.con"] },
    choices: [{ key: "ability", distribution: [2], selections: [{ key: "con", label: "CON", weight: 2 }] }],
  });
  const undo: PcChange = { kind: "removeLevels", fromLevel: 4 };
  const change = (value: PcChange) => <Plan change={value} />;

  test.each<{ name: string; ui: React.ReactNode; sheet: PcSheet; hp: number; con: number }>([
    // B-R6. 17 → 16 stays at +3. The feature this answer displaces is released once, by the acquisition.
    { name: "Change feat, the displaced feat's point leaving the modifier", ui: <Lineage target={{ optionId: lineage.id, featureId: lineageFeat.id, rowKey: "", key: LINEAGE_FEAT, kind: "feat", current: boon.name }} />,
      sheet: character(17, 44, { ...lineageHeld, features: [lineageFeat] }), hp: 44, con: 16 },
    { name: "Change feat, the displaced feat's point moving the modifier", ui: <Lineage target={{ optionId: lineage.id, featureId: lineageFeat.id, rowKey: "", key: LINEAGE_FEAT, kind: "feat", current: boon.name }} />,
      sheet: character(16, 44, { ...lineageHeld, features: [lineageFeat] }), hp: 40, con: 15 },
    // Level 4 takes 7 + 3; the other three lose 1 each.
    { name: "Undo", ui: change(undo), sheet: character(16, 44, { features: [feat(boon, { id: "feature-feat-at-level-4" as PcFeatureId, acquiredAtLevel: 4 })] }), hp: 31, con: 15 },
    // B-R8. The weight stored with the answer still gives its 2 points back: 17 → 15.
    { name: "Undo after a catalog edit removed the answered choice", ui: change(undo), sheet: character(17, 44, { features: [steeled] }), hp: 31, con: 15 },
    { name: "a species replaced by one that gives none", ui: change({ kind: "species", to: { name: lucky.name } }),
      sheet: character(16, 44, { species: { name: stoneblood.name, catalogId: stoneblood.id, choices: [], applied: ["fixed.con"] } }), hp: 40, con: 15 },
    { name: "a species replaced by one that gives the same", ui: change({ kind: "species", to: { name: stoneblood.name, catalogId: stoneblood.id, choices: [] } }),
      sheet: character(16, 44, { species: { name: "Custom", catalogId: stoneblood.id, choices: [], applied: ["fixed.con"] } }), hp: 44, con: 16 },
    // B-R10. A penalty given back: 14 → 16 on four levels.
    { name: "a species whose penalty goes", ui: change({ kind: "species", to: { name: lucky.name } }),
      sheet: character(14, 40, { species: { name: frail.name, catalogId: frail.id, choices: [], applied: ["fixed.con"] } }), hp: 44, con: 16 },
    // The plan gives the 2 points back itself: 14 → 16 on the three levels that stay, less level 4's 7 + 2.
    { name: "Undo of a feat with a fixed penalty", ui: change(undo),
      sheet: character(14, 40, { features: [feat(frail, { id: "feature-feat-at-level-4" as PcFeatureId, acquiredAtLevel: 4 })] }), hp: 34, con: 16 },
    { name: "a species that goes with a penalty feat it gave", ui: change({ kind: "species", to: { name: lucky.name } }),
      sheet: character(14, 40, { species: lineageHeld.species, features: [feat(frail, { from: { ref: "species", choice: LINEAGE_FEAT } })] }), hp: 44, con: 16 },
    // +1 and −2 leave together: 14 → 15.
    { name: "a species with an increase that goes with a penalty feat it gave", ui: change({ kind: "species", to: { name: lucky.name } }),
      sheet: character(14, 40, { species: { ...lineageHeld.species, catalogId: stoneblood.id, name: stoneblood.name, applied: ["fixed.con"] }, features: [feat(frail, { from: { ref: "species", choice: LINEAGE_FEAT } })] }), hp: 40, con: 15 },
    // One species point and one feat point, each paid once by the plan's own decrease of 2.
    { name: "a species that goes with the feat it gave", ui: change({ kind: "species", to: { name: lucky.name } }),
      sheet: character(17, 44, { species: { ...lineageHeld.species, catalogId: stoneblood.id, name: stoneblood.name, applied: ["fixed.con"] }, features: [lineageFeat] }), hp: 40, con: 15 },
  ])("$name: $hp HP at CON $con", async ({ ui, sheet, hp, con }) => {
    const { save, shown, uncertain } = await body(ui, sheet);
    expect({ shown, uncertain, confirmed: save.confirmedMaximum }).toEqual({ shown: hp, uncertain: false, confirmed: { maximum: hp, credit: 0 } });
    const outcome = saveAsServer(save, sheet, all);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect([outcome.sheet.entity.hp, outcome.sheet.entity.abilityScores.con]).toEqual([hp, con]);
  });

  test("Undo of a feature whose entry cannot be read confirms nothing and says the maximum may change", async () => {
    const sheet = character(17, 44, { features: [steeled] });
    const { save, uncertain } = await body(change(undo), sheet, catalog.filter(option => option !== emptied));
    expect({ uncertain, confirmed: save.confirmedMaximum }).toEqual({ uncertain: true, confirmed: undefined });
    expect(saveAsServer(save, sheet, all)).toMatchObject({ kind: "ok", sheet: { entity: { hp: 31, abilityScores: { con: 15 } } } });
  });

  test.each(["species", "background"] as const)("a %s this viewer cannot see, replaced, confirms nothing: only the save knows what it had given", async kind => {
    const sheet = { ...character(16, 44, { [kind]: { name: "Hidden past", book: "IRONVALE", choices: [] } }), catalogStates: { [kind]: "current" as const } };
    const { save, uncertain } = await body(change({ kind, to: { name: lucky.name } }), sheet);
    expect({ uncertain, confirmed: save.confirmedMaximum }).toEqual({ uncertain: true, confirmed: undefined });
  });

  // The save keeps the hidden link only while name, book and page are all as this viewer reads them.
  test.each((["species", "background"] as const).flatMap(kind => [
    { kind, to: { name: "Hidden past" }, uncertain: true },
    { kind, to: { name: "Hidden past", book: "IRONVALE" }, uncertain: true },
    { kind, to: { name: "Hidden past", book: "IRONVALE", page: 7 }, uncertain: false },
  ]))("a hidden $kind typed over as $to is given up: $uncertain", async ({ kind, to, uncertain: expected }) => {
    const sheet = { ...character(16, 44, { [kind]: { name: "Hidden past", book: "IRONVALE", page: 7, choices: [] } }), catalogStates: { [kind]: "current" as const } };
    const { save, uncertain } = await body(change({ kind, to }), sheet);
    expect({ uncertain, confirmed: save.confirmedMaximum }).toEqual({ uncertain: expected, confirmed: expected ? undefined : { maximum: 44, credit: 0 } });
  });

  /** A typed background with +1 CON of its own and a custom feat that gives another: 15 + 1 + 1. */
  const typedBackground = () => character(17, 44, {
    background: { name: "Quarry Hand", custom: { abilities: [{ ability: "con", amount: 1 }, { ability: "str", amount: 1 }, { ability: "wis", amount: 1 }], feat: feat(boon).id } }, features: [feat(boon)],
  });

  test.each([["readable", true], ["not readable", false]])("a typed background linked, its feat %s, takes both points off once: 44 to 40", async (_, readable) => {
    const user = userEvent.setup();
    const sheet = typedBackground();
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: catalog.filter(option => readable || option !== boon) }).adapter}><Build /></PcCatalogAdapterContext.Provider>,
      { sheet, saveBuild: (save, current) => saveAsServer(save, current, all) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    const list = within(await screen.findByRole("region", { name: "Custom choices" }));
    await user.click(within(list.getByText(/Background: Quarry Hand/).closest("li")!).getByRole("button", { name: /^Link to a Compendium entry/ }));
    const picker = within(await screen.findByRole("dialog", { name: "Link background to the Compendium" }));
    await user.click(await picker.findByRole("option", { name: /^Harbor Hand\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Harbor Hand" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Link background to the Compendium" }));
    expect(await dialog.findByText(readable ? "Max HP 44 → 40" : "Maximum HP may change when this is saved.")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Link and confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.confirmedMaximum).toEqual(readable ? { maximum: 40, credit: 0 } : undefined);
    // An unread feat's point is the server's to take: the split alone is off the score sent.
    expect(save.entity?.abilityScores?.con).toBe(readable ? 15 : 16);
    expect(saveAsServer(save, sheet, all)).toMatchObject({ kind: "ok", sheet: { entity: { hp: 40, abilityScores: { con: 15 } } } });
  });

  test("Origin: a base lowered beside a custom feat turned off pays for none of its point", async () => {
    const user = userEvent.setup();
    const base = { ...tamsin(recorded).entity.abilityScores, con: 15 };
    const sheet = character(16, 44, { background: { name: ferry.name, catalogId: ferry.id, choices: [], custom: { feat: feat(boon).id } }, features: [feat(boon)], originScores: { method: "manual", base } });
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: catalog }).adapter}><Build /></PcCatalogAdapterContext.Provider>,
      { sheet, saveBuild: (save, current) => saveAsServer(save, current, all) });
    await user.click(screen.getByRole("button", { name: "Build" }));
    await user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Origin" }));
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(stop.getByRole("button", { name: "Ability scores" }));
    const input = stop.getByRole("spinbutton", { name: "Constitution base" });
    await user.clear(input);
    await user.type(input, "13");
    await user.click(stop.getByRole("button", { name: "Background" }));
    await user.click(stop.getByRole("switch", { name: /Another feat/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    // 16 → 13: +3 → +1 on four levels. The base's own two points are in the request (44 → 40), the feat's is the save's.
    const [save] = recorder.saves;
    expect(save.entity).toMatchObject({ hp: 40, abilityScores: { con: 14 } });
    expect(save.confirmedMaximum).toEqual({ maximum: 36, credit: 0 });
    expect(saveAsServer(save, sheet, all)).toMatchObject({ kind: "ok", sheet: { entity: { hp: 36, abilityScores: { con: 13 } } } });
  });

  // B-R11. An answered Reset to standard drops the outside feat in the same save: the maximum shown leaves its point out.
  describe("Reset to standard of a feat picked outside its list", () => {
    const chance: PcCatalogOptionDetail = { ...plain, id: 987, kind: "feat", name: "Lucky Star", families: ["O"] };
    const grit: PcCatalogOptionDetail = { ...plain, id: 988, kind: "feat", name: "Grit", families: ["O"], metadata: increase };
    /** Its increase is the player's to place, which Origin takes with the answer. */
    const temper: PcCatalogOptionDetail = { ...plain, id: 990, kind: "feat", name: "Temper", families: ["O"], choices: [
      { key: "ability", kind: "weightedAbility", label: "Ability Score Increase", values: [{ value: "con", label: "CON" }, { value: "dex", label: "DEX" }], distributions: [[1]] },
    ] };
    const talent = { key: "talent", kind: "feat" as const, label: "Talent", count: 1, filter: { families: ["O"] } };
    const study = { key: "study", kind: "skill" as const, label: "Study", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] };
    const versa: PcCatalogOptionDetail = { ...plain, id: 989, kind: "species", name: "Versa", choices: [talent, study] };
    const gifted: PcCatalogOptionDetail = { ...warden, choices: [{ ...talent, level: 3 }, { ...study, level: 3 }] };
    const held = [...catalog.filter(option => option !== warden), chance, grit, temper, versa, gifted];
    const settled = new Map(held.map(option => [option.id, option]));

    /** Three levels, CON 15 with 31 HP, and Hardy Boon's +1 from outside the list: 16 with 34. */
    function picked(where: "Origin" | "Level 3") {
      const base = tamsin();
      const decision = where === "Origin" ? `origin:line:${versa.id}:feature:choice.talent` : `level:3:line:${gifted.id}:feature:choice.talent`;
      const outside = feat(boon, { id: outsideFeatureId(decision), ...(where === "Origin" ? {} : { acquiredAtLevel: 3 }) });
      const sheet = reprojectSheet(base, {
        entity: { ...base.entity, templateId: where === "Origin" ? 5201 : 5202, hp: 34, abilityScores: { ...base.entity.abilityScores, con: 16 } },
        build: { ...base.build, ...(where === "Origin" ? { species: { name: versa.name, catalogId: versa.id, choices: [] } } : {}),
          // An unrelated feat the player added stays whatever the reset does.
          features: [...base.build.features, outside, feat(improvement)],
          customNotes: [{ decision, kind: "outsideList", label: "Talent: Hardy Boon (outside the list)" }] },
      });
      return { sheet, outside };
    }

    async function reopen(where: "Origin" | "Level 3", readable = true) {
      const user = userEvent.setup();
      const { sheet, outside } = picked(where);
      const view = renderSheet(
        <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: held.filter(option => readable || option !== boon) }).adapter}><Build /></PcCatalogAdapterContext.Provider>,
        { sheet, saveBuild: (save, current) => saveAsServer(save, current, settled) });
      await user.click(screen.getByRole("button", { name: "Build" }));
      const list = within(await screen.findByRole("region", { name: "Custom choices" }));
      await user.click(list.getByRole("button", { name: /^Reset to standard for Talent/ }));
      const stop = within(await screen.findByRole("form", { name: where === "Origin" ? "Origin" : "Finished Level 3" }));
      await user.click(await stop.findByRole("button", { name: /^Talent/ }));
      const confirm = () => user.click(stop.getByRole("button", { name: where === "Origin" ? "Confirm Origin" : "Save answers" }));
      const saved = async () => {
        await waitFor(() => expect(view.recorder.saves).toHaveLength(1));
        const [save] = view.recorder.saves;
        const outcome = saveAsServer(save, sheet, settled);
        if (outcome.kind !== "ok") throw new Error(outcome.kind);
        return { save, sheet: outcome.sheet };
      };
      return { user, stop, outside, confirm, saved };
    }
    const names = (sheet: PcSheet) => sheet.build.features.map(feature => feature.name);

    test.each([
      ["Origin", "one that gives none", chance, 31, 15], ["Level 3", "one that gives none", chance, 31, 15],
      // The outgoing point goes and the new one comes: nothing moves.
      ["Origin", "one that gives the same", temper, 34, 16], ["Level 3", "one that gives the same", grit, 34, 16],
    ] as const)("%s: %s replaces it at the maximum shown", async (where, _, option, hp, con) => {
      const { user, stop, outside, confirm, saved } = await reopen(where);
      await user.click(await stop.findByRole("checkbox", { name: option.name }));
      if (option === temper) {
        await user.click(await stop.findByRole("button", { name: /^Ability score increases/i }));
        await user.click(await stop.findByRole("button", { name: /^CON/ }));
      }
      if (hp !== 34) expect((await screen.findAllByText(new RegExp(`Max HP 34 → ${hp}`)))[0]).toBeVisible();
      else expect(screen.queryByText(/Max HP 34 → /)).toBeNull();
      await confirm();
      const { save, sheet } = await saved();
      expect(save.confirmedMaximum).toEqual({ maximum: hp, credit: 0 });
      expect([sheet.entity.hp, sheet.entity.abilityScores.con]).toEqual([hp, con]);
      expect(sheet.build.features.some(feature => feature.id === outside.id)).toBe(false);
      expect(names(sheet)).toEqual(expect.arrayContaining([option.name, improvement.name]));
      expect(sheet.build.customNotes).toBeUndefined();
    });

    test.each(["Origin", "Level 3"] as const)("%s: a standard answer taken back leaves the outside feat, its point and its note", async where => {
      const { user, stop, outside, confirm, saved } = await reopen(where);
      await user.click(await stop.findByRole("checkbox", { name: chance.name }));
      await user.click(await stop.findByRole("checkbox", { name: chance.name }));
      expect(screen.queryByText(/Max HP 34 → /)).toBeNull();
      await user.click(stop.getByRole("button", { name: /^Study/ }));
      await user.click(await stop.findByRole("button", { name: /^Arcana/ }));
      await confirm();
      const { save, sheet } = await saved();
      expect(save.confirmedMaximum).toEqual({ maximum: 34, credit: 0 });
      expect([sheet.entity.hp, sheet.entity.abilityScores.con]).toEqual([34, 16]);
      expect(sheet.build.features.find(feature => feature.id === outside.id)?.name).toBe(boon.name);
      expect(sheet.build.customNotes).toHaveLength(1);
    });

    // B-R13. The row holds the player's last completed pick: the standard one, or the one from outside the list.
    describe("one answer for a species feat choice at Origin", () => {
      let fresh = 5300;
      /** A reopened choice as `picked` holds it, or a species not yet chosen: CON 15 with 31 HP. */
      async function open(row: "a reopened choice" | "a new species") {
        const user = userEvent.setup();
        const base = tamsin();
        const stored = picked("Origin").sheet;
        const { species: _none, ...unchosen } = base.build;
        const sheet = reprojectSheet(row === "a new species" ? base : stored, {
          entity: { ...(row === "a new species" ? base : stored).entity, templateId: ++fresh },
          ...(row === "a new species" ? { build: unchosen } : {}),
        });
        const view = renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: held }).adapter}><Build /></PcCatalogAdapterContext.Provider>,
          { sheet, saveBuild: (save, current) => saveAsServer(save, current, settled) });
        await user.click(screen.getByRole("button", { name: "Build" }));
        if (row === "a reopened choice") {
          const list = within(await screen.findByRole("region", { name: "Custom choices" }));
          await user.click(list.getByRole("button", { name: /^Reset to standard for Talent/ }));
        } else {
          await user.click(within(await screen.findByRole("navigation", { name: "Build track" })).getByRole("button", { name: "Origin" }));
        }
        const stop = within(await screen.findByRole("form", { name: "Origin" }));
        if (row === "a new species") {
          await user.click(stop.getByRole("button", { name: "Species" }));
          await user.click(within(stop.getByRole("listitem", { name: "Species" })).getByRole("button", { name: "Choose…" }));
          // At the wide layout the species list is drawn in the row's workspace.
          await user.click(await stop.findByRole("option", { name: /^Versa\b/ }));
          await user.click(await stop.findByRole("button", { name: "Select Versa" }));
        }
        const talentRow = async () => user.click(await stop.findByRole("button", { name: /^Talent/ }));
        const standard = async (name: string) => {
          await talentRow();
          await user.click(await stop.findByRole("checkbox", { name }));
        };
        const openOutside = async () => {
          await talentRow();
          await user.click(await stop.findByRole("button", { name: "Pick outside this list for Talent" }));
          return within(await screen.findByRole("dialog", { name: /^Pick outside this list/ }));
        };
        const outside = async (name: string) => {
          const picker = await openOutside();
          await user.click(await picker.findByRole("option", { name: new RegExp(`^${name}`) }));
          await user.click(await picker.findByRole("button", { name: `Select ${name}` }));
        };
        const study = async () => {
          await user.click(stop.getByRole("button", { name: /^Study/ }));
          await user.click(await stop.findByRole("button", { name: /^Arcana/ }));
        };
        const placeCon = async () => {
          await user.click(await stop.findByRole("button", { name: /^Ability score increases/i }));
          await user.click(await stop.findByRole("button", { name: /^CON/ }));
        };
        const confirm = async () => {
          await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
          await waitFor(() => expect(view.recorder.saves).toHaveLength(1));
          const [save] = view.recorder.saves;
          const outcome = saveAsServer(save, sheet, settled);
          if (outcome.kind !== "ok") throw new Error(outcome.kind);
          return { save, saved: outcome.sheet };
        };
        return { user, stop, sheet, standard, outside, openOutside, study, placeCon, confirm };
      }
      const outsideId = outsideFeatureId(`origin:line:${versa.id}:feature:choice.talent`);
      const feats = [chance, temper, boon].map(option => option.id);
      const requestedFeats = (save: PcBuildSave) => (save.acquire ?? []).map(request => request.optionId).filter(id => feats.includes(id));
      const talentSelections = (save: PcBuildSave) => (save.acquire ?? []).flatMap(request => request.selections ?? [])
        .filter(choice => choice.key === "talent").flatMap(choice => choice.selections.map(selection => selection.label));
      const shows = async (from: number, to: number) => {
        if (from === to) await waitFor(() => expect(screen.queryByText(new RegExp(`Max HP ${from} → `))).toBeNull());
        else expect((await screen.findAllByText(new RegExp(`Max HP ${from} → ${to}`)))[0]).toBeVisible();
      };

      test.each(["a reopened choice", "a new species"] as const)("%s: a standard answer, then one from outside, keeps the outside one", async row => {
        const { sheet, standard, outside, study, placeCon, confirm } = await open(row);
        await study();
        // A standard feat with a choice of its own.
        await standard(temper.name);
        await placeCon();
        const added = row === "a new species";
        if (added) await shows(31, 34);
        // An outside pick at Origin adds no increase of its own, so the standard feat's point just goes again.
        await outside(boon.name);
        const hp = sheet.entity.hp;
        await shows(hp, hp);
        const { save, saved } = await confirm();
        expect(save.build.features.filter(feature => feature.id === outsideId).map(feature => feature.name)).toEqual([boon.name]);
        expect(save.build.customNotes).toEqual([expect.objectContaining({ kind: "outsideList", label: `Talent: ${boon.name} (outside the list)` })]);
        expect(requestedFeats(save)).toEqual([]);
        expect(talentSelections(save)).toEqual([]);
        expect(save.confirmedMaximum).toEqual({ maximum: hp, credit: 0 });
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([hp, added ? 15 : 16]);
        expect(names(saved)).toContain(boon.name);
        expect(names(saved)).not.toContain(temper.name);
        expect(saved.build.skills.arcana?.rank).toBe("proficient");
        // The feat the player added to the reopened build stays.
        if (row === "a reopened choice") expect(names(saved)).toContain(improvement.name);
      });

      test.each(["a reopened choice", "a new species"] as const)("%s: one from outside, then a standard answer, keeps the standard one", async row => {
        const { sheet, standard, outside, study, confirm } = await open(row);
        await study();
        await outside(boon.name);
        await standard(chance.name);
        const hp = 31;
        await shows(sheet.entity.hp, hp);
        const { save, saved } = await confirm();
        expect(save.build.features.some(feature => feature.id === outsideId)).toBe(false);
        expect(save.build.customNotes).toBeUndefined();
        expect(requestedFeats(save)).toEqual([]);
        expect(talentSelections(save)).toEqual([chance.name]);
        expect(save.confirmedMaximum?.maximum ?? sheet.entity.hp).toBe(hp);
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([hp, 15]);
        expect(names(saved)).toContain(chance.name);
        expect(names(saved)).not.toContain(boon.name);
        expect(saved.build.skills.arcana?.rank).toBe("proficient");
        // The feat the player added to the reopened build stays.
        if (row === "a reopened choice") expect(names(saved)).toContain(improvement.name);
      });

      test("a feat from outside with a choice of its own asks it at once, and its answer is saved with it", async () => {
        const { outside, study, placeCon, confirm } = await open("a new species");
        await study();
        await outside(temper.name);
        await placeCon();
        await shows(31, 34);
        const { save, saved } = await confirm();
        expect(save.acquire).toContainEqual(expect.objectContaining({ optionId: temper.id, featureId: outsideId, keys: [`${temper.id}:abilityIncrease:choice.ability.con`] }));
        expect(talentSelections(save)).toEqual([]);
        expect(save.confirmedMaximum).toEqual({ maximum: 34, credit: 0 });
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([34, 16]);
        expect(saved.build.features.find(feature => feature.id === outsideId)?.source.applied).toContain("choice.ability.con");
      });

      test.each([["from outside the list", boon.name], ["from the list", grit.name]])("the fixed increase of a feat %s is left to tick, and stays open on Origin until it is", async (where, name) => {
        const { outside, standard, study, confirm } = await open("a new species");
        await study();
        await (where === "from the list" ? standard : outside)(name);
        const { saved } = await confirm();
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([31, 15]);
        const found = openDecisions(saved.build, saved.entity, { options: settled, failed: new Set() });
        expect(found.decisions.filter(decision => decision.stop === "origin").map(decision => decision.key))
          .toEqual([expect.stringMatching(/:abilityIncrease:fixed\.con$/)]);
      });

      test("the stored outside feat picked again keeps its increase and sends nothing for it", async () => {
        const { sheet, outside, confirm } = await open("a reopened choice");
        await outside(boon.name);
        await shows(34, 34);
        const { save, saved } = await confirm();
        const held = (from: PcSheet["build"]) => from.features.find(feature => feature.id === outsideId);
        expect(held(save.build)).toEqual(held(sheet.build));
        expect(save.acquire ?? []).toEqual([]);
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([34, 16]);
        expect(saved.build.customNotes).toHaveLength(1);
      });

      test("closing the outside picker keeps the standard answer and the feat's own", async () => {
        const { user, sheet, standard, openOutside, study, placeCon, confirm } = await open("a reopened choice");
        await study();
        await standard(temper.name);
        await placeCon();
        const picker = await openOutside();
        await user.click(picker.getByRole("button", { name: "Close" }));
        await shows(sheet.entity.hp, 34);
        const { save, saved } = await confirm();
        expect(requestedFeats(save)).toEqual([temper.id]);
        expect(talentSelections(save)).toEqual([temper.name]);
        expect([saved.entity.hp, saved.entity.abilityScores.con]).toEqual([34, 16]);
        expect(saved.build.customNotes).toBeUndefined();
      });
    });

test.each(["Origin", "Level 3"] as const)("%s: an outside feat that cannot be read confirms no number", async where => {
      const { user, stop, confirm, saved } = await reopen(where, false);
      await user.click(await stop.findByRole("checkbox", { name: chance.name }));
      expect((await screen.findAllByText("Maximum HP may change when this is saved."))[0]).toBeVisible();
      await confirm();
      const { save, sheet } = await saved();
      expect(save.confirmedMaximum).toBeUndefined();
      expect([sheet.entity.hp, sheet.entity.abilityScores.con]).toEqual([31, 15]);
    });
  });
});
