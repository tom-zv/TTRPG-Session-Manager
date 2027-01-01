import { PC_ARMOR_FORMULAS } from "shared/domain/encounters/dnd5e/pcVitals.js";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { act, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import type { ItemRef } from "shared/domain/dnd5e/item.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import type { PcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { runeguard, runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { saveAsServer } from "../testSupport/saveAsServer.js";
import { openDecisions, type OpenDecision } from "./buildStatus.js";
import { OriginStop } from "./OriginStop.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  // Rows are looked up in the library by name and source; nothing here is in it, so each ref answers null.
  server.use(http.post("/api/dnd5e/items/resolve", async ({ request }) => {
    const { refs } = (await request.json()) as { refs: ItemRef[] };
    return json({ results: refs.map(ref => ({ ref, item: null })) });
  }));
});

const GNOMELING = 81;
const gnomeling: PcCatalogOptionDetail = {
  id: GNOMELING, kind: "species", name: "Gnomeling", source: "IRONVALE", origin: "homebrew", sections: [{ text: "Small folk of the hills." }],
  metadata: { sizes: ["Small", "Medium"], speeds: { walk: 30 }, senses: { darkvision: 60 } }, choices: [], references: [],
};

// The stop keeps its answers per character, so every test gets a character of its own.
let nextId = 700;
const own = (sheet: PcSheet): PcSheet => reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: ++nextId } });
/** Tamsin, Runeguard 3 (CON 13, 7 HP), with no background, species or origin scores yet. */
const fresh = () => own(reprojectSheet(runeguardTamsin, {
  build: { ...runeguardTamsin.build, species: undefined, background: undefined, lineage: undefined, originScores: undefined },
}));

/** The catalog of these tests by ID; `extra` adds to it and replaces its own entries. */
const catalogMap = (extra: PcCatalogOptionDetail[]) => new Map([...runeguardCatalog(), ...catalogOptions(), gnomeling, ...extra].map(option => [option.id, option]));

function renderOrigin(options: Partial<Parameters<typeof renderSheet>[1]> = {}, wrap = (adapter: PcCatalogAdapter) => adapter, extra: PcCatalogOptionDetail[] = []) {
  const catalog = createFakeCatalog({ options: [...catalogMap(extra).values()] });
  const result = renderSheet(
    <PcCatalogAdapterContext.Provider value={wrap(catalog.adapter)}><OriginStop /></PcCatalogAdapterContext.Provider>,
    { sheet: fresh(), ...options },
  );
  return { ...result, catalog, stop: within(screen.getByRole("form", { name: "Origin" })) };
}

type User = ReturnType<typeof userEvent.setup>;
type Stop = ReturnType<typeof renderOrigin>["stop"];
/** A decision's row: its answer and its buttons (Choose…, Change…). */
const row = (stop: Stop, name: string) => within(stop.getByRole("listitem", { name }));
/** The workspace of the decision in focus: its chooser or editor. */
const decision = (stop: Stop, name: string) => within(stop.getByRole("region", { name }));
const focusOn = (user: User, stop: Stop, name: string) => user.click(stop.getByRole("button", { name }));
/** The row's own buttons, beside the one that brings it into focus. */
const ROW_ACTIONS = /Choose|Change|Clear/;

async function choose(user: User, stop: Stop, name: "Background" | "Species", option: string) {
  await user.click(row(stop, name).getByRole("button", { name: "Choose…" }));
  const picker = within(await screen.findByRole("dialog", { name: `Choose ${name.toLowerCase()}` }));
  await user.click(await picker.findByRole("option", { name: new RegExp(`^${option}\\b`) }));
  await user.click(await picker.findByRole("button", { name: `Select ${option}` }));
}

/** Acolyte with +2 Intelligence and +1 Wisdom, answered on the background's own row. */
async function chooseAcolyte(user: User, stop: Stop) {
  await choose(user, stop, "Background", "Acolyte");
  await focusOn(user, stop, "Ability score increases");
  const increases = decision(stop, "Ability score increases");
  // +2 / +1 is preselected: the first press places +2, the next +1.
  await user.click(increases.getByRole("button", { name: /^Intelligence/ }));
  await user.click(increases.getByRole("button", { name: /^Wisdom/ }));
}

async function placeArray(user: User, stop: Stop, scores: Record<string, number>) {
  await focusOn(user, stop, "Ability scores");
  const scoresDecision = decision(stop, "Ability scores");
  await user.click(scoresDecision.getByRole("button", { name: "Standard array" }));
  // The switch keeps the typed scores the array has (Tamsin's 12, 13 and 10): free them first.
  for (const name of Object.keys(ARRAY)) await user.selectOptions(scoresDecision.getByRole("combobox", { name: `${name} base` }), "");
  for (const [name, value] of Object.entries(scores)) {
    await user.selectOptions(scoresDecision.getByRole("combobox", { name: `${name} base` }), String(value));
  }
}

const ARRAY = { Strength: 8, Dexterity: 13, Constitution: 14, Intelligence: 15, Wisdom: 12, Charisma: 10 };
const ARRAY_BASE = { str: 8, dex: 13, con: 14, int: 15, wis: 12, cha: 10 };

describe("Confirm Origin is one build save", () => {
  test.each(["before", "after"])("a held Sage's increases send both keys when answered %s the base array", async order => {
    const user = userEvent.setup();
    const sage: PcCatalogOptionDetail = {
      id: 91, kind: "background", name: "Sage", source: "XPHB", origin: "imported", edition: "2024", sections: [], metadata: {}, references: [],
      choices: [{
        kind: "weightedAbility", key: "ability-1", label: "Ability Scores", distributions: [[2, 1], [1, 1, 1]],
        values: [{ value: "con", label: "Constitution" }, { value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }],
      }],
    };
    const base = fresh();
    const array = { ...ARRAY_BASE, dex: 14, con: 13 };
    const sheet = reprojectSheet(base, {
      build: { ...base.build, background: { name: sage.name, catalogId: sage.id, choices: [] },
        originScores: order === "after" ? { method: "array", base: array } : undefined },
      entity: { ...base.entity, abilityScores: order === "after" ? array : { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } },
    });
    const options = [...runeguardCatalog(), sage];
    const catalog = createFakeCatalog({ options });
    const { decisions } = openDecisions(sheet.build, sheet.entity, { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop open={decisions.filter(entry => entry.stop === "origin")} /></PcCatalogAdapterContext.Provider>,
      { sheet },
    );
    const stop = within(screen.getByRole("form", { name: "Origin" }));
    await focusOn(user, stop, "Ability score increases");
    const increases = decision(stop, "Ability score increases");
    await user.click(increases.getByRole("button", { name: /^Intelligence/ }));
    await user.click(increases.getByRole("button", { name: /^Constitution/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.acquire).toMatchObject([{ optionId: sage.id, selections: [{ key: "ability-1", distribution: [2, 1] }],
      keys: [`${sage.id}:abilityIncrease:choice.ability-1.int`, `${sage.id}:abilityIncrease:choice.ability-1.con`] }]);
    expect(save.entity?.abilityScores).toBeUndefined();
  });

  test("background with +2/+1, species with its size, and the standard array: origin scores, the scores before the increases, and the ticked lines' keys", async () => {
    const user = userEvent.setup();
    const hardy = { ...gnomeling, id: 985, name: "Hardy", metadata: { ...gnomeling.metadata, hitPointBonus: { by: "level" as const, amount: 1 } } };
    const { stop, recorder } = renderOrigin({}, undefined, [hardy]);
    await chooseAcolyte(user, stop);
    await choose(user, stop, "Species", "Hardy");
    await user.click(decision(stop, "Species").getByRole("radio", { name: "Small" }));
    await placeArray(user, stop, ARRAY);

    // The increases have their own column; the final scores follow.
    const scores = decision(stop, "Ability scores");
    expect(within(scores.getByRole("group", { name: "Intelligence" })).getByLabelText("Intelligence final 17")).toBeVisible();
    expect(within(scores.getByRole("group", { name: "Wisdom" })).getByLabelText("Wisdom final 13")).toBeVisible();
    // Constitution 13 → 14 raises its modifier: three levels gain a hit point each.
    expect(scores.getByText(/Maximum HP 7 → 10/)).toBeVisible();
    expect(stop.getByText("Max HP 7 → 13 (Hardy +3)")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background).toMatchObject({ name: "Acolyte", catalogId: CATALOG_IDS.acolyte });
    expect(save.build.species).toMatchObject({ name: "Hardy", catalogId: hardy.id });
    expect(save.confirmedMaximum).toEqual({ maximum: 13, credit: 3 });
    expect(save.build.originScores).toEqual({ method: "array", base: ARRAY_BASE });
    // The server applies the ticked increases on top, so the totals become 17 Intelligence and 13 Wisdom.
    expect(save.entity).toEqual({ abilityScores: ARRAY_BASE, size: "small", hp: 10 });
    const acolyte = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte);
    expect(acolyte?.keys).toEqual(expect.arrayContaining([
      `${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.int`,
      `${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.wis`,
    ]));
    expect(save.acquire?.some(request => request.optionId === hardy.id)).toBe(true);
    // The stop starts over from the saved build: background and species are answered, with no Change.
    await waitFor(() => expect(row(stop, "Background").queryByRole("button", { name: ROW_ACTIONS })).not.toBeInTheDocument());
    expect(row(stop, "Background").getByText("Acolyte")).toBeVisible();
  });

  test("a new background's chosen increases apply to the current scores and follow a new array in the same draft", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await chooseAcolyte(user, stop);
    await focusOn(user, stop, "Ability scores");
    expect(decision(stop, "Ability scores").getByLabelText("Intelligence final 18")).toBeVisible();
    await placeArray(user, stop, ARRAY);
    expect(decision(stop, "Ability scores").getByLabelText("Intelligence final 17")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const keys = recorder.saves[0].acquire?.find(request => request.optionId === CATALOG_IDS.acolyte)?.keys ?? [];
    expect(keys).toContain(`${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.wis`);
    expect(keys).toContain(`${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.int`);
  });

  test("C1: Species left blank: Confirm saves the rest, the foot names the blanks, and Species is still open", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    expect(row(stop, "Species").queryByRole("button", { name: /Skip/ })).not.toBeInTheDocument();
    expect(row(stop, "Species").getByText("Not chosen")).toBeVisible();
    expect(stop.getByText(/left blank: (it stays|they stay) open on this stop/)).toBeVisible();
    await placeArray(user, stop, ARRAY);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background).toMatchObject({ name: "Acolyte" });
    expect(recorder.saves[0].build.species).toBeUndefined();
    expect(recorder.saves[0].build.originScores).toEqual({ method: "array", base: ARRAY_BASE });
    await waitFor(() => expect(row(stop, "Species").getByText("Not chosen")).toBeVisible());
    expect(row(stop, "Species").getByRole("button", { name: "Choose…" })).toBeVisible();
  });

  test("an unplaced array score keeps Confirm from saving and says why", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    const { Charisma: _left, ...five } = ARRAY;
    await placeArray(user, stop, five);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    expect(await stop.findByText("Place all six standard array scores.")).toBeVisible();
    expect(recorder.saves).toHaveLength(0);
  });
});

test.each([false, true])("failed species details block score editing only with an increase (increase: %s)", async raised => {
  const user = userEvent.setup();
  const base = fresh();
  const applied = raised ? ["speed.walk.30", "fixed.dex"] : ["speed.walk.30"];
  const sheet = reprojectSheet(base, { build: {
    ...base.build, species: { name: "Gnomeling", catalogId: GNOMELING, choices: [], applied },
  } });
  const { stop, recorder } = renderOrigin({ sheet }, adapter => ({
    ...adapter, useDetails: () => ({ options: new Map(), failed: new Set([GNOMELING]), loading: false, refresh: () => {} }),
  }));
  await focusOn(user, stop, "Ability scores");
  const con = decision(stop, "Ability scores").getByRole("spinbutton", { name: "Constitution base" });
  if (raised) {
    expect(con).toBeDisabled();
    expect(stop.getByText(/increases this character already has cannot be read/)).toBeVisible();
    return;
  }
  await user.clear(con);
  await user.type(con, "14");
  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  expect(recorder.saves[0].entity?.abilityScores).toEqual({ ...sheet.entity.abilityScores, con: 14 });
});

test("an Origin draft moves only the foot's count; Clear answers restores it, and Confirm saves it (catalog-effects-gaps D2)", async () => {
  const user = userEvent.setup();
  const base = fresh();
  const sheet = own(reprojectSheet(base, {
    entity: { ...base.entity, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } },
    build: { ...base.build, classes: [], levels: [], startingClassId: undefined, features: [], pools: [], spellSources: [] },
  }));
  const catalog = { options: new Map<number, PcCatalogOptionDetail>(), failed: new Set<number>() };
  const saved = (held: PcSheet) => openDecisions(held.build, held.entity, catalog).decisions.length;
  const { stop, recorder } = renderOrigin({ sheet });
  const foot = () => stop.getByText(/choices left blank/);
  const languages = async () => {
    await focusOn(user, stop, "Languages");
    for (const name of [/^Dwarvish/, /^Elvish/]) await user.click(decision(stop, "Languages").getByRole("button", { name }));
  };
  expect(saved(sheet)).toBe(4);
  expect(foot()).toHaveTextContent("4 choices left blank");
  await languages();
  expect(foot()).toHaveTextContent("3 choices left blank");
  expect(recorder.saves).toHaveLength(0);
  await user.click(stop.getByRole("button", { name: "Clear answers" }));
  expect(foot()).toHaveTextContent("4 choices left blank");

  await languages();
  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  await waitFor(() => expect(foot()).toHaveTextContent("3 choices left blank"));
  expect(saved({ ...sheet, build: recorder.saves[0]!.build })).toBe(3);
});

describe("hit points follow Constitution", () => {
  test("raising Constitution's modifier on a level-3 character raises its maximum by 3", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    // Scores typed before the stop read as rolled or given, with the current scores as the base.
    await focusOn(user, stop, "Ability scores");
    const scores = decision(stop, "Ability scores");
    expect(scores.getByRole("button", { name: "Rolled or given" })).toHaveAttribute("aria-pressed", "true");
    const con = scores.getByRole("spinbutton", { name: "Constitution base" });
    expect(con).toHaveValue(13);
    await user.clear(con);
    await user.type(con, "14");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ abilityScores: { ...runeguardTamsin.entity.abilityScores, con: 14 }, hp: 10 });
    expect(recorder.saves[0].build.originScores).toEqual({ method: "manual", base: { ...runeguardTamsin.entity.abilityScores, con: 14 } });
  });

  test("raising Constitution over a level that sits at 1 gives that level nothing: 12 to 14 (B-R4)", async () => {
    const user = userEvent.setup();
    const base = fresh();
    // d8 at CON 9: 7 + 1 + 4. At CON 10 the level that rolled 1 still gives 1.
    const levels = base.build.levels!.map((record, index) => ({ ...record, hp: { method: "roll" as const, value: [8, 1, 5][index] } }));
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, hp: 12, abilityScores: { ...base.entity.abilityScores, con: 9 } }, build: { ...base.build, levels },
    });
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Ability scores");
    const con = decision(stop, "Ability scores").getByRole("spinbutton", { name: "Constitution base" });
    await user.clear(con);
    await user.type(con, "10");
    expect(stop.getByText("Max HP 12 → 14")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0]).toMatchObject({ entity: { hp: 14 }, confirmedMaximum: { maximum: 14, credit: 0 } });
  });

  test("a Constitution raised under an item that sets it to 19 leaves the maximum, and the item gives that much less", async () => {
    const user = userEvent.setup();
    const base = fresh();
    // CON 13 is +1 and 19 is +4: three more on each of three levels.
    const sheet = reprojectSheet(base, {
      entity: { ...base.entity, hp: 40 }, build: { ...base.build, hpCredit: 9 },
      inventory: [{ rowId: "amulet", name: "Amulet of Health", quantity: 1, equipped: true, rules: { effects: [{ kind: "abilityScore", ability: "con", mode: "set", value: 19 }] } }],
    });
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Ability scores");
    const con = decision(stop, "Ability scores").getByRole("spinbutton", { name: "Constitution base" });
    await user.clear(con);
    await user.type(con, "14");
    expect(stop.queryByText(/Max(imum)? HP 40 →/)).toBeNull();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    // The unchanged maximum is sent too: it counts the scores beside it.
    expect(recorder.saves[0]).toMatchObject({ entity: { hp: 40 }, scoresCountForMaximum: true, confirmedMaximum: { maximum: 40, credit: 6 } });
  });

  test("in a live encounter the scores are saved and what they are worth is owed after it, as the stop says", async () => {
    const user = userEvent.setup();
    const sheet = own(boundNeris);
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Ability scores");
    const scores = decision(stop, "Ability scores");
    const con = scores.getByRole("spinbutton", { name: "Constitution base" });
    const raised = sheet.entity.abilityScores.con + 2;
    await user.clear(con);
    await user.type(con, String(raised));
    const levels = sheet.build.classes.reduce((sum, entry) => sum + entry.level, 0);
    expect(scores.getByText(`Maximum HP +${levels} after the encounter (Constitution modifier +1 at ${levels} levels).`)).toBeVisible();
    expect(stop.getByText(`Max HP +${levels} pending after the encounter`)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity?.hp).toBeUndefined();
    expect(recorder.saves[0].entity?.abilityScores?.con).toBe(raised);
    expect(recorder.saves[0]).toMatchObject({ scoresCountForMaximum: true, confirmedMaximum: { maximum: sheet.entity.hp, credit: -levels } });
    expect(saveAsServer(recorder.saves[0], sheet, new Map())).toMatchObject({ kind: "ok", sheet: { calculated: { hp: { owed: levels } } } });
  });
});

test("a refused acquire line is marked, every other answer stays, and the next Confirm sends again", async () => {
  const user = userEvent.setup();
  let first = true;
  const { stop, recorder } = renderOrigin({
    saveBuild: (change, current) => {
      if (!first) return saveLocally(current, change);
      first = false;
      const index = change.acquire?.findIndex(request => request.optionId === CATALOG_IDS.acolyte) ?? -1;
      return { kind: "invalid", issues: [{ path: `acquire.${index}.keys.0`, message: "This option is no longer available." }] };
    },
  });
  await chooseAcolyte(user, stop);
  await placeArray(user, stop, ARRAY);
  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));

  expect(await stop.findByText(/The Compendium changed since this opened/)).toBeVisible();
  expect(decision(stop, "Ability scores").getByRole("combobox", { name: "Intelligence base" })).toHaveValue("15");
  // The refused line is named under the rows; every answer stays.
  expect(stop.getByText(/^.+: This option is no longer available\.$/)).toBeVisible();
  expect(row(stop, "Background").getByRole("button", { name: "Change…" })).toBeVisible();
  expect(row(stop, "Ability score increases").getByText("Intelligence +2, Wisdom +1")).toBeVisible();

  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(2));
  expect(recorder.saves[1].build.originScores).toEqual({ method: "array", base: ARRAY_BASE });
});

test("a background whose printed feat is not available says so in its row, answered and asking nothing, until the feat is held", async () => {
  const user = userEvent.setup();
  const NOTICE = "Choose a feat: none of its options is available here";
  const spacer: PcCatalogOptionDetail = {
    id: 94, kind: "background", name: "Wildspacer", source: "AAG", origin: "imported", edition: "2014", sections: [{ text: "You know the void." }],
    metadata: {}, choices: [], references: [], unavailableFeat: true,
  };
  const held = own(reprojectSheet(runeguardTamsin, {
    build: { ...runeguardTamsin.build, background: { name: spacer.name, catalogId: spacer.id, choices: [] }, species: undefined },
  }));
  const shown = renderOrigin({ sheet: held }, undefined, [spacer]);
  expect(row(shown.stop, "Background").getByText(NOTICE)).toBeVisible();
  expect(shown.stop.getByRole("button", { name: "Background" })).toHaveAccessibleDescription(`Done Wildspacer ${NOTICE}`);
  expect(shown.stop.getAllByText(NOTICE)).toHaveLength(1);
  shown.unmount();

  const linked = renderOrigin({ sheet: { ...held, featureCatalog: { [spacer.id]: { kind: "background", origin: "imported", revision: 1, grantedFeatsHeld: true } } } }, undefined, [spacer]);
  expect(row(linked.stop, "Background").getByText("Wildspacer")).toBeVisible();
  expect(linked.stop.queryByText(NOTICE)).not.toBeInTheDocument();
  linked.unmount();

  const { stop } = renderOrigin({}, undefined, [spacer]);
  await choose(user, stop, "Background", "Wildspacer");
  expect(row(stop, "Background").getByText(NOTICE)).toBeVisible();
});

test("a character's background and species are answered without a Change button; only an open decision has a chooser", async () => {
  const sheet = own(reprojectSheet(runeguardTamsin, {
    build: { ...runeguardTamsin.build, background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte, choices: [] }, species: undefined },
  }));
  const { stop } = renderOrigin({ sheet });
  expect(row(stop, "Background").getByText("Acolyte")).toBeVisible();
  expect(row(stop, "Background").queryByRole("button", { name: ROW_ACTIONS })).not.toBeInTheDocument();
  expect(row(stop, "Species").getByRole("button", { name: "Choose…" })).toBeVisible();
});

test("with increases applied but no origin scores, the scores wait for the background's details before they can change", async () => {
  const user = userEvent.setup();
  const scores = runeguardTamsin.entity.abilityScores;
  const sheet = own(reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, abilityScores: { ...scores, int: scores.int + 2, wis: scores.wis + 1 } },
    build: {
      ...runeguardTamsin.build, originScores: undefined,
      background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte, applied: ["choice.abilities.int", "choice.abilities.wis"], choices: [] },
    },
  }));
  // The Acolyte's details are held back until released.
  let held = true;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const wrap = (adapter: PcCatalogAdapter): PcCatalogAdapter => ({
    ...adapter,
    useDetails: ids => {
      const holding = useSyncExternalStore(subscribe, () => held);
      const details = adapter.useDetails(ids);
      if (!holding || !ids.includes(CATALOG_IDS.acolyte)) return details;
      return { ...details, options: new Map([...details.options].filter(([id]) => id !== CATALOG_IDS.acolyte)), loading: true };
    },
  });
  const { stop } = renderOrigin({ sheet }, wrap);
  await focusOn(user, stop, "Ability scores");
  const scoresDecision = decision(stop, "Ability scores");
  expect(scoresDecision.getByRole("spinbutton", { name: "Intelligence base" })).toBeDisabled();
  expect(scoresDecision.getByText(/Reading the increases this character already has/)).toBeVisible();

  act(() => {
    held = false;
    listeners.forEach(listener => listener());
  });
  const int = scoresDecision.getByRole("spinbutton", { name: "Intelligence base" });
  await waitFor(() => expect(int).toBeEnabled());
  // The base is the score before the Acolyte's +2.
  expect(int).toHaveValue(scores.int);
  expect(scoresDecision.queryByText(/Reading the increases/)).not.toBeInTheDocument();
  await user.clear(int);
  await user.type(int, String(scores.int + 1));
  expect(scoresDecision.getByLabelText(`Intelligence final ${scores.int + 3}`)).toBeVisible();
});

test("answering the decision in focus from its workspace keeps that workspace; the next open one waits for the player", async () => {
  const user = userEvent.setup();
  const sheet = own(reprojectSheet(runeguardTamsin, {
    build: {
      ...runeguardTamsin.build, background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte, choices: [] }, species: { name: "Elf" }, originScores: undefined,
      training: { ...runeguardTamsin.build.training, languages: [] },
    },
  }));
  const { stop } = renderOrigin({ sheet });
  // Languages is the first open decision, so its editor is in the workspace.
  const languages = decision(stop, "Languages");
  await user.click(languages.getByRole("button", { name: /^Dwarvish/ }));
  expect(row(stop, "Languages").getByText(/Dwarvish/)).toBeVisible();
  expect(decision(stop, "Languages").getByRole("button", { name: /^Dwarvish/ })).toHaveAttribute("aria-pressed", "true");
  expect(stop.queryByRole("region", { name: "Ability scores" })).not.toBeInTheDocument();
});

test("X27: a species that gives languages fills Languages before Confirm, and Confirm sends no typed list for them", async () => {
  const user = userEvent.setup();
  const speaking: PcCatalogOptionDetail = {
    ...gnomeling, metadata: { ...gnomeling.metadata, sizes: ["Small"], proficiencies: [{ kind: "language", value: "common", label: "Common" }, { kind: "language", value: "gnomish", label: "Gnomish" }] },
  };
  const catalog = createFakeCatalog({ options: [...runeguardCatalog(), ...catalogOptions(), speaking] });
  const sheet = own(reprojectSheet(fresh(), { build: { ...fresh().build, training: { ...fresh().build.training, languages: [] } } }));
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop /></PcCatalogAdapterContext.Provider>, { sheet },
  );
  const stop = within(screen.getByRole("form", { name: "Origin" }));
  // Common is held under the 2024 rules; a species that gives its own languages asks no more (N11).
  expect(stop.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription("To choose Common · 0 of 2 to choose");
  await choose(user, stop, "Species", "Gnomeling");
  await waitFor(() => expect(row(stop, "Languages").getByText("Common, Gnomish")).toBeVisible());
  expect(stop.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription("Done Common, Gnomish");

  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  await waitFor(() => expect(recorder.saves).toHaveLength(1));
  // The languages come from the species' own lines, which the server applies.
  expect(recorder.saves[0].build.training.languages).toEqual([]);
  expect(recorder.saves[0].acquire?.[0].keys).toEqual(expect.arrayContaining([`${GNOMELING}:training:language.common`, `${GNOMELING}:training:language.gnomish`]));
});

describe("a species' own choices (09-R3, 09-R6)", () => {
  const species = (id: number, name: string, choices: PcCatalogOptionDetail["choices"]): PcCatalogOptionDetail => ({
    ...gnomeling, id, name, metadata: { ...gnomeling.metadata, sizes: ["Small"] }, choices,
  });
  const skillfolk = species(82, "Skillfolk", [{ kind: "skill", key: "craft", label: "Species skill", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] }]);
  const toolfolk = species(83, "Toolfolk", [{ kind: "manual", key: "tool", label: "Artisan's tool", text: "Any artisan's tool" }]);
  const gearfolk = species(84, "Gearfolk", [{ kind: "manual", key: "tool", label: "Gear", text: "Any gear" }]);
  const render = () => {
    const catalog = createFakeCatalog({ options: [...runeguardCatalog(), ...catalogOptions(), skillfolk, toolfolk, gearfolk] });
    const result = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop /></PcCatalogAdapterContext.Provider>, { sheet: fresh() });
    return { ...result, stop: within(screen.getByRole("form", { name: "Origin" })) };
  };

  test("O2: a choice of a new species offers no set-aside control; left blank, Confirm stores no note and it stays open", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = render();
    await choose(user, stop, "Species", "Skillfolk");
    expect(stop.queryByRole("button", { name: /aside/ })).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.customNotes).toBeUndefined();
  });

  test("a typed choice of a new species is asked, kept as a mark on the species, and sent to the server as nothing", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = render();
    await choose(user, stop, "Species", "Toolfolk");
    await focusOn(user, stop, "Artisan's tool");
    await user.type(await stop.findByRole("textbox", { name: "Any artisan's tool" }), "Smith's tools");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.species?.applied).toEqual(["choice.tool.Smith's tools"]);
    expect(recorder.saves[0].acquire?.some(request => request.selections !== undefined && JSON.stringify(request.selections).includes("Smith"))).not.toBe(true);
  });

  test("changing the species before Confirm drops the typed answer of the first", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = render();
    await choose(user, stop, "Species", "Toolfolk");
    await focusOn(user, stop, "Artisan's tool");
    await user.type(await stop.findByRole("textbox", { name: "Any artisan's tool" }), "Smith's tools");
    await user.click(row(stop, "Species").getByRole("button", { name: "Change…" }));
    const picker = within(await screen.findByRole("dialog", { name: "Choose species" }));
    await user.click(await picker.findByRole("option", { name: /^Gearfolk\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Gearfolk" }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.species?.name).toBe("Gearfolk");
    expect(recorder.saves[0].build.species?.applied ?? []).toEqual([]);
  });
});

describe("a background's rows (O5, O9)", () => {
  test("O9: each choice of a new background is one row with its chooser; what the origin adds waits, folded, under the rows", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    expect(await stop.findByRole("listitem", { name: "Ability score increases" })).toBeVisible();
    // No list of what the background adds beside its choices: the summary holds it, closed until opened.
    expect(stop.queryByRole("region", { name: /What Acolyte adds/ })).not.toBeInTheDocument();
    const summary = await stop.findByText(/^What your origin adds/);
    expect(stop.getByText("Insight")).not.toBeVisible();
    await user.click(summary);
    expect(stop.getByText("Insight")).toBeVisible();
  });

  test("O5: the increases offer the background's three abilities; a fourth cannot be pressed", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await focusOn(user, stop, "Ability score increases");
    const increases = decision(stop, "Ability score increases");
    const strength = increases.getByRole("button", { name: /^Strength/ });
    expect(strength).toHaveAttribute("aria-disabled", "true");
    await user.click(strength);
    expect(row(stop, "Ability score increases").getByText("Not chosen")).toBeVisible();
    await user.click(increases.getByRole("button", { name: /^Charisma/ }));
    expect(row(stop, "Ability score increases").getByText(/Charisma \+2/)).toBeVisible();
  });
});

describe("Customize… on a Compendium background (O6)", () => {
  async function customize(user: User, stop: Stop, part: "Any ability" | "Another feat" | "Other proficiencies") {
    await focusOn(user, stop, "Background");
    const panel = decision(stop, "Background");
    if (!panel.queryByRole("switch", { name: new RegExp(part) })) await user.click(panel.getByRole("button", { name: "Customize…" }));
    await user.click(panel.getByRole("switch", { name: new RegExp(part) }));
  }

  test("every switch starts off", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await focusOn(user, stop, "Background");
    const panel = decision(stop, "Background");
    await user.click(panel.getByRole("button", { name: "Customize…" }));
    for (const name of [/Any ability/, /Another feat/, /Other proficiencies/]) expect(panel.getByRole("switch", { name })).not.toBeChecked();
  });

  test("Any ability: the increases may go anywhere, are kept on the background, and the background's own are not acquired", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Any ability");
    // One row of increases, now marked custom, with all six abilities offered.
    expect(stop.getAllByRole("listitem", { name: "Ability score increases" })).toHaveLength(1);
    await focusOn(user, stop, "Ability score increases");
    const increases = decision(stop, "Ability score increases");
    await user.click(increases.getByRole("button", { name: /^Strength/ }));
    await user.click(increases.getByRole("button", { name: /^Dexterity/ }));
    await placeArray(user, stop, ARRAY);
    expect(decision(stop, "Ability scores").getByLabelText("Strength final 10")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toEqual({ abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] });
    // The base goes as it is: the server adds the custom increases once.
    expect(save.entity?.abilityScores).toEqual(ARRAY_BASE);
    const keys = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte)?.keys ?? [];
    expect(keys.some(key => key.includes(":abilityIncrease:"))).toBe(false);
    expect(keys).toContain(`${CATALOG_IDS.acolyte}:skill:insight`);
  });

  test("p4-U6: switching Any ability on keeps the increases already placed on the background's own row", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await chooseAcolyte(user, stop);
    await customize(user, stop, "Any ability");
    expect(stop.getByRole("button", { name: "Ability score increases" })).toHaveAccessibleDescription(/^Done Intelligence \+2, Wisdom \+1/);
    await placeArray(user, stop, ARRAY);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background?.custom).toEqual({ abilities: [{ ability: "int", amount: 2 }, { ability: "wis", amount: 1 }] });
  });

  test("N7: the tiles of stored Any ability increases preview from the score without them", async () => {
    const user = userEvent.setup();
    const base = fresh();
    const sheet = own(reprojectSheet(base, {
      build: { ...base.build, background: { name: "Acolyte", book: "XPHB", catalogId: CATALOG_IDS.acolyte, custom: { abilities: [{ ability: "int", amount: 2 }, { ability: "dex", amount: 1 }] }, choices: [] } },
      entity: { ...base.entity, abilityScores: { str: 10, dex: 14, con: 12, int: 17, wis: 10, cha: 8 } },
    }));
    const { stop } = renderOrigin({ sheet });
    await focusOn(user, stop, "Ability score increases");
    const increases = decision(stop, "Ability score increases");
    expect(increases.getByRole("button", { name: "Intelligence, +2, score 15 becomes 17" })).toBeVisible();
    expect(increases.getByRole("button", { name: "Dexterity, +1, score 13 becomes 14" })).toBeVisible();
  });

  test("an increase left unplaced with Any ability on keeps Confirm from saving and says why", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Any ability");
    await focusOn(user, stop, "Ability score increases");
    await user.click(decision(stop, "Ability score increases").getByRole("button", { name: /^Strength/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    expect(await stop.findByText("Place every ability score increase, or clear them.")).toBeVisible();
    expect(recorder.saves).toHaveLength(0);
  });

  test("p4e-R2: a part switched on and left short is not saved: the background's own stay, and the row says what is missing", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Other proficiencies");
    await focusOn(user, stop, "Skill proficiencies");
    await user.click(decision(stop, "Skill proficiencies").getByRole("button", { name: /^Athletics/ }));
    expect(row(stop, "Skill proficiencies").getByText(/Choose 2 skills; until then the background's own stay/)).toBeVisible();
    await customize(user, stop, "Another feat");
    expect(row(stop, "Feat").getByText(/Choose a feat; until then the background's own stays/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toBeUndefined();
    const keys = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte)?.keys ?? [];
    expect(keys).toContain(`${CATALOG_IDS.acolyte}:skill:insight`);
  });

  test("p4e-R5: turning a stored part's switch off is Reset to standard in the same save: the custom part goes and the standard lines come back", async () => {
    const user = userEvent.setup();
    const base = fresh();
    const sheet = reprojectSheet(base, { build: {
      ...base.build, background: { name: "Acolyte", book: "XPHB", catalogId: CATALOG_IDS.acolyte, custom: { skills: ["athletics", "stealth"] }, choices: [] },
      skills: { athletics: { rank: "proficient" }, stealth: { rank: "proficient" } },
    } });
    const { stop, recorder } = renderOrigin({ sheet });
    await customize(user, stop, "Other proficiencies");
    expect(stop.queryByRole("listitem", { name: "Skill proficiencies" })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toBeUndefined();
    expect(save.acquire).toEqual([{ optionId: CATALOG_IDS.acolyte, keys: expect.arrayContaining([`${CATALOG_IDS.acolyte}:skill:insight`, `${CATALOG_IDS.acolyte}:skill:religion`]) }]);
  });

  test("Another feat: the picked feat is held with its own choices as rows, and the background's feat is not acquired", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Another feat");
    await focusOn(user, stop, "Feat");
    await user.click(await decision(stop, "Feat").findByRole("checkbox", { name: /^Cinder Ward\b/ }));
    // The new feat's own choice is a row of its own.
    await focusOn(user, stop, "Ward effect");
    await user.click(decision(stop, "Ward effect").getByRole("button", { name: /^Frost shell/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const feat = save.build.features.find(feature => feature.id === save.build.background?.custom?.feat);
    expect(feat).toMatchObject({ name: "Cinder Ward", category: "feat", source: { catalogId: CATALOG_IDS.cinderWard } });
    expect(save.acquire).toEqual(expect.arrayContaining([expect.objectContaining({ optionId: CATALOG_IDS.cinderWard, featureId: feat?.id })]));
    const keys = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte)?.keys ?? [];
    expect(keys.some(key => key.includes(":feature:"))).toBe(false);
  });

  test("Another feat that a pick holds already asks for no second copy", async () => {
    const user = userEvent.setup();
    const base = fresh();
    const cinder: PcFeature = { id: "feature-cinder" as PcFeatureId, name: "Cinder Ward", category: "feat", source: { name: "Cinder Ward", catalogId: CATALOG_IDS.cinderWard },
      choices: [{ key: "effect", selections: [{ key: "ember", label: "Ember shell" }] }], paragraphs: [], from: { ref: "species", choice: "feat" } };
    const { stop, recorder } = renderOrigin({ sheet: reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, cinder],
      species: { name: "Human", choices: [{ key: "feat", selections: [{ key: "pick", label: "Cinder Ward", catalogId: CATALOG_IDS.cinderWard }] }] } } }) });
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Another feat");
    await focusOn(user, stop, "Feat");
    await user.click(await decision(stop, "Feat").findByRole("checkbox", { name: /^Cinder Ward\b/ }));
    expect(stop.queryByRole("button", { name: "Ward effect" })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.some(request => request.optionId === CATALOG_IDS.cinderWard)).toBe(false);
  });

  test("Other proficiencies: as many skills as the background grants, from all eighteen, in place of its own", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Background", "Acolyte");
    await customize(user, stop, "Other proficiencies");
    await focusOn(user, stop, "Skill proficiencies");
    const skills = decision(stop, "Skill proficiencies");
    await user.click(skills.getByRole("button", { name: /^Athletics/ }));
    await user.click(skills.getByRole("button", { name: /^Stealth/ }));
    // Two are granted, so a third waits.
    expect(skills.getByRole("button", { name: /^Arcana/ })).toBeDisabled();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toEqual({ skills: ["athletics", "stealth"] });
    const keys = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte)?.keys ?? [];
    expect(keys.some(key => key.includes(":skill:"))).toBe(false);
  });
});

describe("a background that prints no increases or feat", () => {
  const plain = { source: "IRONVALE", origin: "homebrew" as const, revision: 1, sections: [{ text: "Rules." }], choices: [], references: [] };
  const HERMIT = 901, SOLDIER = 902, STONEBLOOD = 903, STURDY = 904;
  const hermit: PcCatalogOptionDetail = { ...plain, id: HERMIT, kind: "background", name: "Hermit", edition: "2014", metadata: { owes: ["abilities", "feat"] } };
  const soldier: PcCatalogOptionDetail = { ...plain, id: SOLDIER, kind: "background", name: "Soldier", edition: "2024", metadata: { abilityIncreases: [{ ability: "str", amount: 2 }] } };
  const stoneblood: PcCatalogOptionDetail = { ...plain, id: STONEBLOOD, kind: "species", name: "Stoneblood", edition: "2014", metadata: { abilityIncreases: [{ ability: "con", amount: 1 }] } };
  const sturdy: PcCatalogOptionDetail = { ...plain, id: STURDY, kind: "feat", name: "Sturdy", edition: "2024", families: ["O"], metadata: {} };
  const extra = [hermit, soldier, stoneblood, sturdy];
  const modern: PcCatalogOptionDetail = { ...runeguard, edition: "2024" };
  const asServer = (options: PcCatalogOptionDetail[]): Partial<Parameters<typeof renderSheet>[1]> => ({ saveBuild: (change, current) => saveAsServer(change, current, catalogMap(options)) });
  const place = async (user: User, stop: Stop, ...abilities: string[]) => {
    await focusOn(user, stop, "Ability score increases");
    const panel = decision(stop, "Ability score increases");
    for (const ability of abilities) await user.click(panel.getByRole("button", { name: new RegExp(`^${ability}`) }));
  };
  const held = (build: Partial<PcSheet["build"]>, con = 15): PcSheet => {
    const base = fresh();
    return reprojectSheet(base, { build: { ...base.build, ...build }, entity: { ...base.entity, hp: 31, abilityScores: { ...base.entity.abilityScores, con } } });
  };
  const stonebloodHeld = { name: "Stoneblood", book: "IRONVALE", catalogId: STONEBLOOD, catalogRevision: 1, applied: ["fixed.con"], choices: [] };

  test("beside a species that prints none, it asks the increases as its own row and stores them as no customization", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin(asServer(extra), adapter => adapter, extra);
    await choose(user, stop, "Background", "Hermit");
    await choose(user, stop, "Species", "Gnomeling");
    const increases = await stop.findByRole("listitem", { name: "Ability score increases" });
    expect(within(increases).getByText("Not chosen")).toBeVisible();
    expect(within(increases).getByText("This background gives none of its own")).toBeVisible();
    expect(stop.queryByRole("listitem", { name: "Origin feat" })).not.toBeInTheDocument();
    await place(user, stop, "Constitution", "Wisdom");
    expect(within(increases).queryByText("Custom")).not.toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background?.custom).toEqual({ abilities: [{ ability: "con", amount: 2 }, { ability: "wis", amount: 1 }] });
  });

  test("under the 2024 rules it asks an Origin feat too, and an older species' increases are not offered", async () => {
    const user = userEvent.setup();
    const options = [...extra, modern];
    const { stop, recorder } = renderOrigin(asServer(options), adapter => adapter, options);
    await choose(user, stop, "Background", "Hermit");
    await choose(user, stop, "Species", "Stoneblood");
    await stop.findByRole("listitem", { name: "Origin feat" });
    await place(user, stop, "Strength", "Wisdom");
    await focusOn(user, stop, "Origin feat");
    await user.click(await stop.findByRole("checkbox", { name: /^Sturdy\b/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const feat = save.build.features.find(feature => feature.id === save.build.background?.custom?.feat);
    expect(feat).toMatchObject({ name: "Sturdy", source: { catalogId: STURDY } });
    expect((save.acquire ?? []).flatMap(request => request.keys).filter(key => key.includes(":abilityIncrease:"))).toEqual([]);
  });

  test("with an older class and species, the species gives its increases and Customize… can place the background's instead", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin({}, adapter => adapter, extra);
    await choose(user, stop, "Background", "Hermit");
    await choose(user, stop, "Species", "Stoneblood");
    expect(stop.queryByRole("listitem", { name: "Ability score increases" })).not.toBeInTheDocument();
    await focusOn(user, stop, "Background");
    await user.click(decision(stop, "Background").getByRole("button", { name: "Customize…" }));
    expect(decision(stop, "Background").getByRole("switch", { name: /Any ability/ })).not.toBeChecked();
    expect(decision(stop, "Background").getByRole("switch", { name: /A feat/ })).not.toBeChecked();
    await user.click(decision(stop, "Background").getByRole("switch", { name: /Any ability/ }));
    expect(await stop.findByRole("listitem", { name: "Ability score increases" })).toBeVisible();
  });

  test("taking a background with increases shows and saves the maximum without the held species' Constitution", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin({ sheet: held({ species: stonebloodHeld }, 14), ...asServer(extra) }, adapter => adapter, extra);
    await choose(user, stop, "Background", "Soldier");
    // 14 with the species' point, 13 without it: one less on each of the three levels.
    expect(await stop.findByText(/Max HP 31 → 28/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].confirmedMaximum).toEqual({ maximum: 28, credit: 0 });
    await waitFor(() => expect(stop.queryByText(/Max HP 31 → 28/)).not.toBeInTheDocument());
  });

  test("the tiles of the asked increases preview from the scores without the species' the answer gives back", async () => {
    const user = userEvent.setup();
    const options = [...extra, modern];
    const { stop } = renderOrigin({ sheet: held({ species: stonebloodHeld }, 20) }, adapter => adapter, options);
    await choose(user, stop, "Background", "Hermit");
    await focusOn(user, stop, "Ability score increases");
    expect(decision(stop, "Ability score increases").getByRole("button", { name: "Constitution, score 19" })).toBeVisible();
  });

  test("a held answer is a choice of the build, not a customization, and clearing it opens the question", async () => {
    const user = userEvent.setup();
    const background = { name: "Hermit", book: "IRONVALE", catalogId: HERMIT, catalogRevision: 1, choices: [], custom: { abilities: [{ ability: "con" as const, amount: 2 as const }, { ability: "wis" as const, amount: 1 as const }] } };
    const { stop, recorder } = renderOrigin({
      sheet: held({ background, species: { name: "Gnomeling", catalogId: GNOMELING, choices: [] } }), ...asServer(extra),
    }, adapter => adapter, extra);
    const increases = await stop.findByRole("listitem", { name: "Ability score increases" });
    expect(within(increases).queryByText("Custom")).not.toBeInTheDocument();
    await place(user, stop, "Constitution", "Wisdom");
    expect(within(increases).getByText("Not chosen")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background?.custom).toBeUndefined();
  });

  test("a stored feat this viewer cannot read stays when another part is answered", async () => {
    const user = userEvent.setup();
    const feat = { id: "feature-secret" as PcFeatureId, name: "Secret feat", category: "feat" as const, paragraphs: [], choices: [], source: { name: "Secret feat" } };
    const background = { name: "Hermit", book: "IRONVALE", catalogId: HERMIT, catalogRevision: 1, choices: [], custom: { feat: feat.id } };
    const options = [...extra, modern];
    const base = held({ background, species: { name: "Gnomeling", catalogId: GNOMELING, choices: [] } });
    const sheet = reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, feat] } });
    const { stop, recorder } = renderOrigin({ sheet, ...asServer(options) }, adapter => adapter, options);
    expect(within(await stop.findByRole("listitem", { name: "Origin feat" })).getByText("Secret feat")).toBeVisible();
    await place(user, stop, "Strength", "Wisdom");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background?.custom).toEqual({ abilities: [{ ability: "str", amount: 2 }, { ability: "wis", amount: 1 }], feat: feat.id });
    expect(recorder.saves[0].build.features).toContainEqual(expect.objectContaining({ id: feat.id }));
  });

  test("beside a background this viewer cannot see, a new species' maximum is left to the save", async () => {
    const user = userEvent.setup();
    const sheet = held({ background: { name: "Hidden past", book: "IRONVALE", choices: [] } });
    const { stop, recorder } = renderOrigin({ sheet: { ...sheet, catalogStates: { background: "current" } } }, adapter => adapter, extra);
    await choose(user, stop, "Species", "Stoneblood");
    expect(await stop.findByText("Maximum HP may change when this is saved.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].confirmedMaximum).toBeUndefined();
  });

  test.each([["hidden from the player", true], ["readable", false]])("a held species' increase ticked beside a background %s confirms a maximum only when the rule can be read", async (_, hidden) => {
    const user = userEvent.setup();
    const background = hidden ? { name: "Hidden past", book: "IRONVALE", choices: [] } : { name: "Hermit", book: "IRONVALE", catalogId: HERMIT, catalogRevision: 1, choices: [] };
    const base = held({ background, species: { ...stonebloodHeld, applied: [] } });
    const sheet: PcSheet = hidden ? { ...base, catalogStates: { background: "current" } } : base;
    const open = openDecisions(sheet.build, sheet.entity, { options: catalogMap(extra), failed: new Set() }).decisions.filter(entry => entry.stop === "origin");
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [...catalogMap(extra).values()] }).adapter}><OriginStop open={open} /></PcCatalogAdapterContext.Provider>, { sheet });
    const stop = within(screen.getByRole("form", { name: "Origin" }));
    await focusOn(user, stop, "CON +1");
    await user.click(await stop.findByRole("checkbox", { name: /CON \+1/ }));
    await user.click(stop.getByRole("button", { name: "Languages" }));
    if (hidden) expect(await stop.findByText("Maximum HP may change when this is saved.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.acquire).toEqual([{ optionId: STONEBLOOD, keys: [`${STONEBLOOD}:abilityIncrease:fixed.con`] }]);
    expect(save.confirmedMaximum).toEqual(hidden ? undefined : { maximum: 34, credit: 0 });
  });

  describe("the tiles start from the scores the choice leaves", () => {
    const anyThree = ["str", "dex", "con"].map(value => ({ value, label: { str: "Strength", dex: "Dexterity", con: "Constitution" }[value]! }));
    const drill: PcCatalogOptionDetail = { ...soldier, metadata: {}, choices: [{ kind: "weightedAbility", key: "ability-1", label: "Increases", values: anyThree, distributions: [[2, 1], [1, 1, 1]], ceiling: 20 }] };
    const orc: PcCatalogOptionDetail = { ...stoneblood, id: 905, name: "Orc", metadata: { abilityIncreases: [{ ability: "str", amount: 2 }] } };
    const orcHeld = (applied = ["fixed.str"]) => ({ name: "Orc", book: "IRONVALE", catalogId: 905, catalogRevision: 1, applied, choices: [] });
    const strong = (build: Partial<PcSheet["build"]>) => {
      const sheet = held(build);
      return reprojectSheet(sheet, { entity: { ...sheet.entity, abilityScores: { ...sheet.entity.abilityScores, str: 20 } } });
    };
    const options = [hermit, drill, orc];

    test.each([["printed", ["fixed.str"], 18], ["capped at one", ["fixed.str", "capped.str=1"], 19]] as const)(
      "a new background's +2 on Strength fits when the held Orc's increase, %s, goes", async (_, applied, base) => {
        const user = userEvent.setup();
        const { stop, recorder } = renderOrigin({ sheet: strong({ species: orcHeld([...applied]) }), ...asServer(options) }, adapter => adapter, options);
        await choose(user, stop, "Background", "Soldier");
        await focusOn(user, stop, "Ability score increases");
        const tile = await decision(stop, "Ability score increases").findByRole("button", { name: `Strength, score ${base}` });
        expect(tile.getAttribute("aria-disabled")).toBe(base === 18 ? null : "true");
        if (base !== 18) return;
        await place(user, stop, "Strength", "Dexterity");
        await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
        await waitFor(() => expect(recorder.saves).toHaveLength(1));
        const outcome = saveAsServer(recorder.saves[0], strong({ species: orcHeld() }), catalogMap(options));
        expect(outcome).toMatchObject({ kind: "ok", sheet: { entity: { abilityScores: { str: 20 } } } });
      });

    test("Any ability on a held older background may put +2 where the Orc's goes", async () => {
      const user = userEvent.setup();
      const background = { name: "Hermit", book: "IRONVALE", catalogId: HERMIT, catalogRevision: 1, choices: [] };
      const { stop, recorder } = renderOrigin({ sheet: strong({ species: orcHeld(), background }), ...asServer(options) }, adapter => adapter, options);
      await focusOn(user, stop, "Background");
      await user.click(decision(stop, "Background").getByRole("button", { name: "Customize…" }));
      await user.click(decision(stop, "Background").getByRole("switch", { name: /Any ability/ }));
      await place(user, stop, "Strength", "Dexterity");
      expect(decision(stop, "Ability score increases").getByRole("button", { name: "Strength, +2, score 18 becomes 20" })).toBeVisible();
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      const outcome = saveAsServer(recorder.saves[0], strong({ species: orcHeld(), background }), catalogMap(options));
      expect(outcome).toMatchObject({ kind: "ok", sheet: { entity: { abilityScores: { str: 20 } } } });
    });
  });

});

describe("a typed background's own parts (O7)", () => {
  async function typeBackground(user: User, stop: Stop, name: string) {
    await user.click(row(stop, "Background").getByRole("button", { name: "Choose…" }));
    const picker = within(await screen.findByRole("dialog", { name: "Choose background" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), name);
    await user.click(within(picker.getByRole("region", { name: "Custom" })).getByRole("button", { name: `Custom: “${name}”` }));
  }

  test("increases to any ability, a feat, two skills and a tool are rows, saved on the background", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await typeBackground(user, stop, "Lamplighter");
    for (const name of ["Ability score increases", "Feat", "Skill proficiencies", "Tool proficiency"]) {
      expect(stop.getByRole("listitem", { name })).toBeVisible();
    }
    // A typed background has no Customize: its parts are its own.
    await focusOn(user, stop, "Background");
    expect(decision(stop, "Background").queryByRole("button", { name: "Customize…" })).not.toBeInTheDocument();

    await focusOn(user, stop, "Ability score increases");
    const increases = decision(stop, "Ability score increases");
    await user.click(increases.getByRole("button", { name: "+1 / +1 / +1" }));
    for (const ability of [/^Strength/, /^Constitution/, /^Charisma/]) await user.click(increases.getByRole("button", { name: ability }));
    await focusOn(user, stop, "Feat");
    await user.click(await decision(stop, "Feat").findByRole("checkbox", { name: /^Magic Initiate \(Wizard\)/ }));
    await focusOn(user, stop, "Skill proficiencies");
    await user.click(decision(stop, "Skill proficiencies").getByRole("button", { name: /^History/ }));
    await user.click(decision(stop, "Skill proficiencies").getByRole("button", { name: /^Insight/ }));
    await focusOn(user, stop, "Tool proficiency");
    const tools = decision(stop, "Tool proficiency");
    await user.type(tools.getByRole("textbox", { name: "Not listed" }), "Lamp oil kit");
    await user.click(tools.getByRole("button", { name: "Add" }));
    await placeArray(user, stop, ARRAY);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    const feat = save.build.features.find(feature => feature.source.catalogId === CATALOG_IDS.initiateWizard);
    expect(save.build.background).toEqual({
      name: "Lamplighter",
      custom: {
        abilities: [{ ability: "str", amount: 1 }, { ability: "con", amount: 1 }, { ability: "cha", amount: 1 }],
        feat: feat?.id, skills: ["history", "insight"], tools: ["Lamp oil kit"],
      },
    });
    expect(save.entity?.abilityScores).toEqual(ARRAY_BASE);
  });

  test("without Compendium tools to offer, the tool row falls back to the rules' tools, then a typed name", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin();
    await typeBackground(user, stop, "Lamplighter");
    await focusOn(user, stop, "Tool proficiency");
    const tools = decision(stop, "Tool proficiency");
    expect(tools.getByRole("button", { name: /^Smith's Tools/ })).toBeVisible();
    expect(tools.getByRole("textbox", { name: "Not listed" })).toBeVisible();
  });

  test("the feat may stay blank: the rest saves", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await typeBackground(user, stop, "Lamplighter");
    await focusOn(user, stop, "Skill proficiencies");
    await user.click(decision(stop, "Skill proficiencies").getByRole("button", { name: /^History/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.background).toEqual({ name: "Lamplighter", custom: { skills: ["history"] } });
  });
});

describe("Ability scores say when they are chosen (F2)", () => {
  /** A new character whose scores were never set: every score the default 10, and no class yet. */
  const unset = () => own(reprojectSheet(fresh(), {
    entity: { ...fresh().entity, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } },
    build: { ...fresh().build, classes: [], levels: [], startingClassId: undefined, features: [], pools: [], spellSources: [] },
  }));

  test("D17: a character with class levels from before origin scores keeps its scores: the row is done with them, and nothing is saved for it", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    expect(stop.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("Done STR 9 · DEX 12 · CON 13 · INT 16 · WIS 11 · CHA 10");
    // Background, Species and Languages are what the foot counts, as the track does.
    expect(stop.getByText("3 choices left blank: they stay open on this stop")).toBeVisible();
    await focusOn(user, stop, "Languages");
    await user.click(decision(stop, "Languages").getByRole("button", { name: /^Dwarvish/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.originScores).toBeUndefined();
    expect(recorder.saves[0].entity?.abilityScores).toBeUndefined();
  });

  test("N16, N5: scores never set start on the standard array with nothing placed; the row stays to choose, with no placeholder 10s, until all six are placed", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin({ sheet: unset() });
    const scoresRow = () => stop.getByRole("button", { name: "Ability scores" });
    expect(scoresRow()).toHaveAccessibleDescription("To choose Not chosen");
    await focusOn(user, stop, "Ability scores");
    const scores = decision(stop, "Ability scores");
    expect(scores.getByRole("button", { name: "Standard array" })).toHaveAttribute("aria-pressed", "true");
    expect(scores.getByRole("combobox", { name: "Strength base" })).toHaveValue("");

    await user.selectOptions(scores.getByRole("combobox", { name: "Strength base" }), "15");
    await user.selectOptions(scores.getByRole("combobox", { name: "Dexterity base" }), "14");
    expect(scoresRow()).toHaveAccessibleDescription("To choose 2 of 6 placed: place all six to confirm");
    // It cannot be saved half placed, so the foot does not count it as left blank.
    expect(stop.getByText(/left blank/)).toHaveTextContent("3 choices left blank: they stay open on this stop");

    for (const [name, value] of [["Constitution", 13], ["Intelligence", 12], ["Wisdom", 10], ["Charisma", 8]] as const) {
      await user.selectOptions(scores.getByRole("combobox", { name: `${name} base` }), String(value));
    }
    expect(scoresRow()).toHaveAccessibleDescription("Done STR 15 · DEX 14 · CON 13 · INT 12 · WIS 10 · CHA 8");
  });

  test("N5: point buy with points unspent stays open with the count, and is done once they are spent", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin({ sheet: unset() });
    await focusOn(user, stop, "Ability scores");
    const scores = decision(stop, "Ability scores");
    await user.click(scores.getByRole("button", { name: "Point buy" }));
    expect(stop.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("To choose 27 points left");
    for (const name of ["Strength", "Dexterity", "Constitution"]) await user.selectOptions(scores.getByRole("combobox", { name: `${name} base` }), "15");
    expect(stop.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("Done STR 15 · DEX 15 · CON 15 · INT 8 · WIS 8 · CHA 8");
    // Unspent points are the player's to leave: the scores save, and the row says what is left.
    await user.selectOptions(scores.getByRole("combobox", { name: "Constitution base" }), "14");
    expect(stop.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("To choose 2 points left");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.originScores).toEqual({ method: "pointBuy", base: { str: 15, dex: 15, con: 14, int: 8, wis: 8, cha: 8 } });
  });
});

describe("a Customize switch takes effect at once (F2)", () => {
  const STREET_MUSICIAN = 86;
  const streetMusician: PcCatalogOptionDetail = {
    id: STREET_MUSICIAN, kind: "feat", name: "Street Musician", source: "IRONVALE", origin: "homebrew", edition: "2024", families: ["O"],
    sections: [{ text: "You play for coin." }], metadata: {}, references: [],
    choices: [{ kind: "proficiency", key: "instrument", label: "Street instrument", count: 1, values: [{ value: "lute", label: "Lute" }, { value: "flute", label: "Flute" }] }],
  };
  const busker: PcCatalogOptionDetail = {
    id: 85, kind: "background", name: "Busker", source: "IRONVALE", origin: "homebrew", edition: "2024", sections: [{ text: "You sang in the square." }],
    metadata: { proficiencies: [{ kind: "skill", value: "performance", label: "Performance" }] },
    choices: [{
      kind: "weightedAbility", key: "abilities", label: "Ability Scores",
      values: [{ value: "dex", label: "Dexterity" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }], distributions: [[2, 1], [1, 1, 1]],
    }],
    references: [{ relation: "grant", option: { id: STREET_MUSICIAN, kind: "feat", name: "Street Musician", source: "IRONVALE", origin: "homebrew" } }],
  };
  const switchOn = async (user: User, stop: Stop, part: RegExp) => {
    await focusOn(user, stop, "Background");
    const panel = decision(stop, "Background");
    if (!panel.queryByRole("switch", { name: part })) await user.click(panel.getByRole("button", { name: "Customize…" }));
    await user.click(panel.getByRole("switch", { name: part }));
  };

  test("N8: Another feat and Other proficiencies take the standard feat, its rows and the skills out of the rows and the summary before they are answered; Confirm says the background's own stay", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin({}, undefined, [busker, streetMusician]);
    await choose(user, stop, "Background", "Busker");
    expect(await stop.findByRole("listitem", { name: "Street instrument" })).toBeVisible();
    await user.click(await stop.findByText(/^What your origin adds/));
    expect(within(stop.getByRole("region", { name: "Features" })).getByText("Street Musician")).toBeVisible();
    expect(within(stop.getByRole("region", { name: "Proficiencies" })).getByText("Performance")).toBeVisible();

    await switchOn(user, stop, /Another feat/);
    expect(stop.queryByRole("listitem", { name: "Street instrument" })).not.toBeInTheDocument();
    expect(stop.queryByRole("region", { name: "Features" })).not.toBeInTheDocument();
    await switchOn(user, stop, /Other proficiencies/);
    expect(stop.queryByRole("region", { name: "Proficiencies" })).not.toBeInTheDocument();
    expect(stop.getByText("Another feat and Other proficiencies are not complete, so they are not saved: the background's own stay.")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toBeUndefined();
    expect(save.acquire?.find(request => request.optionId === 85)?.keys).toEqual(expect.arrayContaining(["85:skill:performance", `85:feature:${STREET_MUSICIAN}`]));
  });

  function featPackage() {
    const feat = (id: number, name: string): PcCatalogOptionDetail => ({
      id, kind: "feat", name, source: "PHB", origin: "imported", sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [],
    });
    const [lucky, skilled] = [feat(87, "Lucky"), feat(88, "Skilled")];
    const identity = (target: PcCatalogOptionDetail) => ({ id: target.id, kind: target.kind, name: target.name, source: target.source, origin: target.origin });
    const rewarded: PcCatalogOptionDetail = {
      id: 89, kind: "background", name: "Rewarded", source: "BMT", origin: "imported", edition: "2024", sections: [{ text: "Fortune smiled." }],
      metadata: { proficiencies: [{ kind: "skill", value: "insight", label: "Insight" }],
        groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }, { id: "feats-2", label: "Feat 2" }] }] },
      choices: [lucky, skilled].map((target, at) => ({ kind: "catalog" as const, key: `feats-${at + 1}`, label: "Feat", count: 1, options: [identity(target)],
        branch: { groupId: "feats", alternativeId: `feats-${at + 1}` } })),
      references: [lucky, skilled].map(target => ({ relation: "grant" as const, option: identity(target) })),
    };
    return { rewarded, lucky, skilled };
  }

  test("turning off Another feat previews exactly the stored package feat that Confirm restores", async () => {
    const user = userEvent.setup();
    const { rewarded, lucky, skilled } = featPackage();
    const base = fresh();
    const id = "custom-feat" as PcFeatureId;
    const sheet = reprojectSheet(base, { build: {
      ...base.build,
      features: [...base.build.features, { id, name: streetMusician.name, category: "feat", source: { name: streetMusician.name, catalogId: STREET_MUSICIAN }, choices: [], paragraphs: [] }],
      background: { name: rewarded.name, catalogId: rewarded.id, custom: { feat: id },
        choices: [{ key: "branch.feats", selections: [{ key: "feats-2", label: "Skilled" }] }] },
    } });
    const { stop, recorder } = renderOrigin({ sheet }, undefined, [rewarded, lucky, { ...skilled, metadata: { hitPointBonus: { by: "level", amount: 2 } } }, streetMusician]);
    await switchOn(user, stop, /Another feat/);
    expect(await stop.findByText("Max HP 7 → 13 (Skilled +6)")).toBeVisible();
    await user.click(await stop.findByText(/^What your origin adds/));
    const features = within(stop.getByRole("region", { name: "Features" }));
    expect(features.getAllByRole("listitem").map(item => item.textContent)).toEqual(["Skilled"]);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.confirmedMaximum).toEqual({ maximum: 13, credit: 6 });
    expect(save.build.background?.custom).toBeUndefined();
    expect(save.build.features.some(feature => feature.id === id)).toBe(false);
    expect(save.acquire?.flatMap(request => request.keys)).toEqual(["89:feature:choice.feats-2.88"]);
  });

  test("13-F002: Another feat in place of a partly completed Lucky sends no line of the displaced Lucky; a retained feat's open line still goes", async () => {
    const user = userEvent.setup();
    const { rewarded, lucky: plain, skilled } = featPackage();
    const pool = (key: string, label: string) => ({ key, label, capacity: { kind: "fixed" as const, amount: 3 }, recovery: [{ on: "long" as const, kind: "all" as const }] });
    const lucky: PcCatalogOptionDetail = { ...plain, metadata: { resources: [pool("luck-points", "Luck Points")] } };
    const keen: PcCatalogOptionDetail = { ...plain, id: 90, name: "Keen Mind", metadata: { resources: [pool("keen-focus", "Keen Focus")] } };
    const base = fresh();
    const [luckyId, keenId] = ["feature-lucky" as PcFeatureId, "feature-keen" as PcFeatureId];
    const held = (id: PcFeatureId, option: PcCatalogOptionDetail, from?: PcFeature["from"]): PcFeature => ({
      id, name: option.name, category: "feat", source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [], ...from ? { from } : {},
    });
    const sheet = reprojectSheet(base, { build: {
      ...base.build,
      features: [...base.build.features, held(luckyId, lucky, { ref: "background", choice: "feats-1" }), held(keenId, keen)],
      background: { name: rewarded.name, catalogId: rewarded.id, choices: [{ key: "branch.feats", selections: [{ key: "feats-1", label: "Lucky" }] }] },
    } });
    // Each held feat's counter is left open, as the build status finds it.
    const openLine = (option: PcCatalogOptionDetail, featureId: PcFeatureId): OpenDecision => {
      const item = { optionId: option.id, featureId, answered: true };
      const line = resolveAcquirePlan(option, { build: sheet.build, featureId, characterLevel: 3 }).lines.find(entry => entry.kind === "pool")!;
      return { kind: "line", key: `${featureId}:${line.key}`, stop: "origin", label: line.label, source: option.name, item, line };
    };
    const open = [openLine(lucky, luckyId), openLine(keen, keenId)];
    const answered = [
      { key: "lucky-pick", stop: "origin" as const, label: "Lucky choice", source: lucky.name, values: ["Wisdom"], featureId: luckyId },
      { key: "keen-pick", stop: "origin" as const, label: "Keen choice", source: keen.name, values: ["Intelligence"], featureId: keenId },
    ];
    const catalog = createFakeCatalog({ options: [...runeguardCatalog(), ...catalogOptions(), rewarded, lucky, skilled, keen] });
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop open={open} answered={answered} /></PcCatalogAdapterContext.Provider>, { sheet },
    );
    const stop = within(screen.getByRole("form", { name: "Origin" }));
    expect(await stop.findByRole("listitem", { name: "Luck Points" })).toBeVisible();
    // Both counters are ticked to be added, as a player who left Luck Points open would find them.
    for (const [label, from] of [["Luck Points", "Lucky"], ["Keen Focus", "Keen Mind"]]) {
      await focusOn(user, stop, label);
      await user.click(await decision(stop, label).findByRole("checkbox", { name: `Add ${label} from ${from}` }));
      expect(row(stop, label).getByText("Added on Confirm")).toBeVisible();
    }
    await switchOn(user, stop, /Another feat/);
    expect(row(stop, "Lucky choice").getByText("Wisdom")).toBeVisible();
    await focusOn(user, stop, "Feat");
    await user.click(await decision(stop, "Feat").findByRole("checkbox", { name: /^Cinder Ward\b/ }));
    await focusOn(user, stop, "Ward effect");
    await user.click(decision(stop, "Ward effect").getByRole("button", { name: /^Frost shell/ }));
    await waitFor(() => expect(stop.queryByRole("listitem", { name: "Luck Points" })).not.toBeInTheDocument());
    expect(stop.queryByRole("listitem", { name: "Lucky choice" })).not.toBeInTheDocument();
    expect(row(stop, "Keen choice").getByText("Intelligence")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    // The build is sent as the client holds it; the server takes the package's Lucky with the custom part.
    expect(save.build.background?.custom?.feat).toBeDefined();
    expect(save.acquire?.some(request => request.featureId === luckyId || request.keys.some(key => key.includes("luck-points")))).toBe(false);
    expect(save.acquire?.find(request => request.featureId === keenId)?.keys).toEqual([`${keen.id}:pool:keen-focus`]);
  });

  test("14b-R6: Another feat takes the place of a background's whole feat package: its question leaves the rows and Confirm acquires no package feat", async () => {
    const user = userEvent.setup();
    const { rewarded, lucky, skilled } = featPackage();
    const { stop, recorder } = renderOrigin({}, undefined, [rewarded, lucky, skilled]);
    await choose(user, stop, "Background", "Rewarded");
    expect(await stop.findByRole("listitem", { name: "Choose a feat" })).toBeVisible();
    await switchOn(user, stop, /Another feat/);
    expect(stop.queryByRole("listitem", { name: "Choose a feat" })).not.toBeInTheDocument();
    await focusOn(user, stop, "Feat");
    await user.click(await decision(stop, "Feat").findByRole("checkbox", { name: /^Cinder Ward\b/ }));
    await focusOn(user, stop, "Ward effect");
    await user.click(decision(stop, "Ward effect").getByRole("button", { name: /^Frost shell/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom?.feat).toBeDefined();
    const request = save.acquire?.find(entry => entry.optionId === rewarded.id);
    expect(request?.selections ?? []).toEqual([]);
    expect(request?.keys.some(key => key.includes(":feature:"))).toBe(false);
  });

  test("14b-R5: a house drafted before the first save sets Other proficiencies' quota: Cannith's two tools save, and the house is still asked and sent", async () => {
    const user = userEvent.setup();
    const tool = (label: string, house: string) => ({ kind: "tool" as const, value: label.toLowerCase(), label, branch: { groupId: "house", alternativeId: house } });
    const agent: PcCatalogOptionDetail = {
      id: 90, kind: "background", name: "House Agent", source: "ERLW", origin: "imported", edition: "2014", sections: [{ text: "A house's agent." }],
      metadata: {
        groups: [{ id: "house", label: "Your house", alternatives: [{ id: "cannith", label: "Cannith" }, { id: "lyrandar", label: "Lyrandar" }] }],
        proficiencies: [{ kind: "skill", value: "investigation", label: "Investigation" }, tool("Alchemist's Supplies", "cannith"), tool("Tinker's Tools", "cannith"),
          tool("Navigator's Tools", "lyrandar"), tool("Vehicles (Air)", "lyrandar"), tool("Vehicles (Water)", "lyrandar")],
      },
      choices: [], references: [],
    };
    const { stop, recorder } = renderOrigin({}, undefined, [agent]);
    await choose(user, stop, "Background", "House Agent");
    await focusOn(user, stop, "Your house");
    await user.click(decision(stop, "Your house").getByRole("button", { name: /^Cannith/ }));
    await switchOn(user, stop, /Other proficiencies/);
    expect(stop.getByRole("listitem", { name: "Your house" })).toBeVisible();
    await focusOn(user, stop, "Skill proficiencies");
    await user.click(decision(stop, "Skill proficiencies").getByRole("button", { name: /^Athletics/ }));
    await focusOn(user, stop, "Tool proficiencies");
    const tools = decision(stop, "Tool proficiencies");
    for (const name of ["Forgery Kit", "Lute"]) {
      await user.type(tools.getByRole("textbox", { name: "Not listed" }), name);
      await user.click(tools.getByRole("button", { name: "Add" }));
    }
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background?.custom).toEqual({ skills: ["athletics"], tools: ["Forgery Kit", "Lute"] });
    const request = save.acquire?.find(entry => entry.optionId === agent.id);
    expect(request?.selections).toEqual([{ key: "branch.house", selections: [expect.objectContaining({ key: "cannith" })] }]);
    expect(request?.keys.some(key => key.includes(":training:"))).toBe(false);
  });

  test("p4-U6: Any ability takes the place of the background's own increases row", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin({}, undefined, [busker, streetMusician]);
    await choose(user, stop, "Background", "Busker");
    // The increases come before the granted feat's row, and stay there once they are custom.
    const increasesFirst = async () => {
      const increases = await stop.findByRole("listitem", { name: "Ability score increases" });
      return Boolean(increases.compareDocumentPosition(stop.getByRole("listitem", { name: "Street instrument" })) & Node.DOCUMENT_POSITION_FOLLOWING);
    };
    expect(await increasesFirst()).toBe(true);
    await switchOn(user, stop, /Any ability/);
    expect(await increasesFirst()).toBe(true);
  });

  test("N9: a species' skill chooser marks the background's skill as held and does not let it be picked", async () => {
    const user = userEvent.setup();
    const keenfolk: PcCatalogOptionDetail = {
      id: 87, kind: "species", name: "Keenfolk", source: "IRONVALE", origin: "homebrew", edition: "2024", sections: [{ text: "Sharp of ear." }],
      metadata: { sizes: ["Medium"], speeds: { walk: 30 } }, references: [],
      choices: [{ kind: "skill", key: "skill", label: "Keen sense", count: 1, values: ["perception", "performance", "survival"].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) })) }],
    };
    const { stop } = renderOrigin({}, undefined, [busker, streetMusician, keenfolk]);
    await choose(user, stop, "Background", "Busker");
    await choose(user, stop, "Species", "Keenfolk");
    await focusOn(user, stop, "Keen sense");
    const chooser = decision(stop, "Keen sense");
    expect(chooser.getByRole("button", { name: /^Performance.*Already proficient/ })).toBeDisabled();
    await user.click(chooser.getByRole("button", { name: /^Perception/ }));
    expect(chooser.getByRole("button", { name: /^Perception/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("R8: a custom tool offers the Compendium's tool items, not the rules' list", async () => {
    const user = userEvent.setup();
    const tools = (adapter: PcCatalogAdapter): PcCatalogAdapter => ({
      ...adapter, useToolItems: () => ({ data: [{ name: "Glassblower's Tools", source: "XPHB" }, { name: "Lyre", source: "XPHB" }], status: "ready", retry: () => {} }),
    });
    const { stop } = renderOrigin({ providers: { user: { id: 1, username: "gm", isGm: true, createdAt: "", lastLogin: "" } } }, tools);
    await user.click(row(stop, "Background").getByRole("button", { name: "Choose…" }));
    const picker = within(await screen.findByRole("dialog", { name: "Choose background" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Lamplighter");
    await user.click(within(picker.getByRole("region", { name: "Custom" })).getByRole("button", { name: "Custom: “Lamplighter”" }));
    await focusOn(user, stop, "Tool proficiency");
    const chooser = decision(stop, "Tool proficiency");
    expect(chooser.getByRole("button", { name: /^Glassblower's Tools/ })).toBeVisible();
    expect(chooser.queryByRole("button", { name: /^Smith's Tools/ })).not.toBeInTheDocument();
  });
});

describe("Languages and species follow the rules (F2)", () => {
  const speechless = () => own(reprojectSheet(fresh(), { build: { ...fresh().build, training: { ...fresh().build.training, languages: [] } } }));

  test("an older sheet keeps its languages when switching to Horde and explains how to remove them", async () => {
    const user = userEvent.setup();
    const base = speechless();
    const old = ["Common", "Dwarvish", "Elvish"];
    const sheet = own(reprojectSheet(base, { build: { ...base.build, originLanguages: undefined,
      training: { ...base.build.training, languages: old },
    } }));
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Languages");
    const chooser = decision(stop, "Languages");
    expect(chooser.queryByText(/Proficiencies and languages/)).not.toBeInTheDocument();
    await user.selectOptions(chooser.getByLabelText("Language table"), "horde");
    expect(chooser.getByText(/Proficiencies and languages/)).toHaveTextContent("Common, Dwarvish, Elvish");
    expect(stop.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription(/0 of 2 to choose/);
    for (const name of [/^Taur-ahe/, /^Zandali/]) await user.click(chooser.getByRole("button", { name }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Orcish", ...old, "Taur-ahe", "Zandali"]);
    expect(recorder.saves[0].build.originLanguages).toEqual({ table: "horde", learned: ["Orcish", "Taur-ahe", "Zandali"] });
  });

  test("Horde rolls use the printed weights, preserve a manual language and Druidic, and save without Common", async () => {
    const user = userEvent.setup();
    const base = speechless();
    const sheet = own(reprojectSheet(base, { build: { ...base.build,
      training: { ...base.build.training, languages: ["Druidic", "Cant of Bells"] },
      features: [{ id: "druidic" as PcFeatureId, name: "Druidic", category: "class", choices: [], paragraphs: [],
        source: { name: "Druidic", applied: ["own.training:language.druidic"] } }],
    } }));
    const rolls = [8, 9, 12];
    const { stop, recorder } = renderOrigin({ sheet, rollDie: faces => { expect(faces).toBe(12); return rolls.shift()!; } });
    await focusOn(user, stop, "Languages");
    const chooser = decision(stop, "Languages");
    await user.selectOptions(chooser.getByLabelText("Language table"), "horde");
    expect(chooser.getByText(/Proficiencies and languages/)).not.toHaveTextContent("Druidic");
    expect(chooser.queryByRole("button", { name: /^Common/ })).not.toBeInTheDocument();
    expect(chooser.getByRole("button", { name: /^Orcish.*Known/ })).toBeDisabled();
    expect(stop.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription(/0 of 2 to choose/);
    const roll = chooser.getByRole("button", { name: "Roll d12" });
    await user.click(roll);
    await user.click(roll);
    expect(chooser.getByText(/9 · Taur-ahe already known/)).toBeVisible();
    expect(stop.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription(/1 of 2 to choose/);
    await user.click(roll);
    expect(roll).toBeDisabled();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const build = recorder.saves[0].build;
    expect(build.training.languages).toEqual(["Orcish", "Druidic", "Cant of Bells", "Taur-ahe", "Zandali"]);
    expect(build.originLanguages).toEqual({ table: "horde", learned: ["Orcish", "Taur-ahe", "Zandali"] });
  });

  test("switching from a saved Alliance origin keeps independent training and takes three unaffiliated picks from either list", async () => {
    const user = userEvent.setup();
    const base = speechless();
    const sheet = own(reprojectSheet(base, { build: { ...base.build, originLanguages: { table: "alliance", learned: ["Common", "Darnassian", "Hara'ni"] },
      training: { ...base.build.training, languages: ["Common", "Darnassian", "Hara'ni", "Sylvan"] },
    } }));
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Languages");
    const chooser = decision(stop, "Languages");
    const tables = chooser.getByLabelText("Language table");
    expect(tables).toHaveValue("alliance");
    await user.selectOptions(tables, "unaffiliated");
    expect(chooser.queryByText(/Proficiencies and languages/)).not.toBeInTheDocument();
    expect(chooser.getByRole("button", { name: "Common" })).toBeEnabled();
    expect(chooser.getByRole("button", { name: "Orcish" })).toBeEnabled();
    expect(chooser.getByRole("button", { name: "Roll Alliance d12" })).toBeEnabled();
    expect(chooser.getByRole("button", { name: "Roll Horde d12" })).toBeEnabled();
    expect(chooser.queryByRole("button", { name: "Kalimag" })).not.toBeInTheDocument();
    await user.click(chooser.getByRole("button", { name: "Vulpera" }));
    expect(chooser.getByRole("button", { name: "Roll Horde d12" })).toBeDisabled();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Darnassian", "Hara'ni", "Sylvan", "Vulpera"]);
    expect(recorder.saves[0].build.originLanguages).toEqual({ table: "unaffiliated", learned: ["Darnassian", "Hara'ni", "Vulpera"] });
  });

  test("N11: Common is held and two standard languages are chosen, a typed name last; the list saves with Common", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin({ sheet: speechless() });
    await choose(user, stop, "Background", "Acolyte");
    const languagesRow = () => stop.getByRole("button", { name: "Languages" });
    expect(languagesRow()).toHaveAccessibleDescription("To choose Common · 0 of 2 to choose");
    await focusOn(user, stop, "Languages");
    const languages = decision(stop, "Languages");
    expect(languages.getByRole("button", { name: /^Common.*Known/ })).toBeDisabled();
    await user.click(languages.getByRole("button", { name: /^Elvish/ }));
    expect(languagesRow()).toHaveAccessibleDescription("To choose Common, Elvish · 1 of 2 to choose");
    await user.type(languages.getByRole("textbox", { name: "Not listed" }), "Sylvan");
    await user.click(languages.getByRole("button", { name: "Add" }));
    expect(languagesRow()).toHaveAccessibleDescription("Done Common, Elvish, Sylvan");
    // Two are chosen: a third standard one waits until one is let go.
    expect(languages.getByRole("button", { name: /^Dwarvish/ })).toBeDisabled();

    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Common", "Elvish", "Sylvan"]);
  });

  test("languages held and picked here stay when a species that also gives them is taken and changed for one that does not", async () => {
    const user = userEvent.setup();
    const speaker: PcCatalogOptionDetail = { ...gnomeling, id: 97, name: "Hillfolk", metadata: { ...gnomeling.metadata, sizes: ["Small"],
      proficiencies: ["Common", "Dwarvish", "Orc"].map(label => ({ kind: "language", value: label.toLowerCase(), label })) } };
    const quiet: PcCatalogOptionDetail = { ...gnomeling, id: 98, name: "Mutefolk", metadata: { ...gnomeling.metadata, sizes: ["Small"] } };
    const catalog = createFakeCatalog({ options: [...catalogMap([speaker, quiet]).values()] });
    const base = speechless();
    const { recorder } = renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop /></PcCatalogAdapterContext.Provider>,
      { sheet: own(reprojectSheet(base, { build: { ...base.build, training: { ...base.build.training, languages: ["Common", "Orc"] } } })) });
    const stop = within(screen.getByRole("form", { name: "Origin" }));
    const pick = async (name: RegExp) => {
      await focusOn(user, stop, "Languages");
      await user.click(decision(stop, "Languages").getByRole("button", { name }));
    };
    await pick(/^Dwarvish/);
    await choose(user, stop, "Species", "Hillfolk");
    await pick(/^Elvish/);
    await user.click(row(stop, "Species").getByRole("button", { name: "Change…" }));
    const picker = within(await screen.findByRole("dialog", { name: "Choose species" }));
    await user.click(await picker.findByRole("option", { name: /^Mutefolk\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Mutefolk" }));
    await waitFor(() => expect(row(stop, "Languages").getByText("Common, Orc, Dwarvish, Elvish")).toBeVisible());
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Common", "Orc", "Dwarvish", "Elvish"]);
  });

  test("Common shown as held stays with the languages picked here when a 2014 background without it follows", async () => {
    const user = userEvent.setup();
    const wayfarer: PcCatalogOptionDetail = {
      id: 95, kind: "background", name: "Wayfarer", source: "IRONVALE", origin: "homebrew", edition: "2014", sections: [{ text: "You know the road." }],
      metadata: {}, choices: [], references: [],
    };
    const { stop, recorder } = renderOrigin({ sheet: speechless() }, undefined, [wayfarer]);
    await focusOn(user, stop, "Languages");
    await user.click(decision(stop, "Languages").getByRole("button", { name: /^Dwarvish/ }));
    await user.click(decision(stop, "Languages").getByRole("button", { name: /^Elvish/ }));
    await choose(user, stop, "Background", "Wayfarer");
    expect(row(stop, "Languages").getByText("Common, Dwarvish, Elvish")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Common", "Dwarvish", "Elvish"]);
  });

  test("a typed species can still name its own lineage", async () => {
    const user = userEvent.setup();
    const base = fresh();
    const { stop } = renderOrigin({ sheet: { ...base, build: { ...base.build, species: { name: "Wildkin" } } } });
    await focusOn(user, stop, "Species");
    await user.type(decision(stop, "Species").getByRole("textbox", { name: "Lineage" }), "Moonshadow");
    expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription(/Wildkin · Moonshadow/);
  });

  test("N18: a species without lineages asks none, and one with two sizes starts on Medium", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await choose(user, stop, "Species", "Gnomeling");
    expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription("Done Gnomeling · Medium");
    await focusOn(user, stop, "Species");
    expect(decision(stop, "Species").queryByRole("group", { name: "Lineage" })).not.toBeInTheDocument();
    expect(decision(stop, "Species").getByRole("radio", { name: "Medium" })).toBeChecked();
    await placeArray(user, stop, ARRAY);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity?.size).toBe("medium");
  });

  test("N18: a species with lineages offers them; one without a usual size stays open until its size is chosen", async () => {
    const user = userEvent.setup();
    const sprite: PcCatalogOptionDetail = { ...gnomeling, id: 88, name: "Sprite", metadata: { ...gnomeling.metadata, sizes: ["Tiny", "Small"] } };
    const glade: PcCatalogOptionDetail = {
      id: 89, kind: "lineage", name: "Glade Sprite", source: "IRONVALE", origin: "homebrew", sections: [{ text: "Of the glades." }], metadata: {}, choices: [], references: [],
      parent: { id: 88, kind: "species", name: "Sprite", source: "IRONVALE", origin: "homebrew" },
    };
    const { stop } = renderOrigin({}, undefined, [sprite, glade]);
    await choose(user, stop, "Species", "Sprite");
    expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription("To choose Sprite · Choose a size");
    await focusOn(user, stop, "Species");
    const panel = decision(stop, "Species");
    expect(panel.getByRole("group", { name: "Lineage" })).toBeVisible();
    await user.click(panel.getByRole("radio", { name: "Tiny" }));
    expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription("Done Sprite · Tiny");
  });

  test("P5-U5: a species whose lineage is one of its choices asks it once; the lineage picked is saved, its own choices follow its row", async () => {
    const user = userEvent.setup();
    const species = { id: 85, kind: "species" as const, name: "Fernfolk", source: "IRONVALE", origin: "homebrew" as const };
    const moss: PcCatalogOptionDetail = {
      ...species, id: 86, kind: "lineage", name: "Fernfolk – Moss Lineage", sections: [{ text: "Of the moss." }], metadata: {}, references: [], parent: species,
      choices: [{ kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "insight", label: "Insight" }, { value: "survival", label: "Survival" }] }],
    };
    const fernfolk: PcCatalogOptionDetail = {
      ...gnomeling, ...species, references: [{ relation: "variant", option: { id: 86, kind: "lineage", name: moss.name, source: "IRONVALE", origin: "homebrew" } }],
      choices: [
        { kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [{ id: 86, kind: "lineage", name: moss.name, source: "IRONVALE", origin: "homebrew" }] },
        { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "perception", label: "Perception" }, { value: "stealth", label: "Stealth" }] },
      ],
    };
    const { stop, recorder } = renderOrigin({}, undefined, [fernfolk, moss]);
    await choose(user, stop, "Species", "Fernfolk");
    const lineageRow = await stop.findByRole("button", { name: "Fernfolk · Lineage" });
    expect(lineageRow).toHaveAccessibleDescription(/To choose/);
    await focusOn(user, stop, "Species");
    expect(decision(stop, "Species").queryByRole("group", { name: "Lineage" })).not.toBeInTheDocument();
    expect(stop.queryByRole("button", { name: /Choose lineage/ })).not.toBeInTheDocument();

    await user.click(lineageRow);
    await user.click(decision(stop, "Fernfolk · Lineage").getByRole("button", { name: /^Fernfolk – Moss Lineage/ }));
    expect(lineageRow).toHaveAccessibleDescription(/Done Fernfolk – Moss Lineage/);
    // The lineage's own choice is the next row.
    const items = stop.getAllByRole("listitem");
    const lineageAt = items.indexOf(stop.getByRole("listitem", { name: "Fernfolk · Lineage" }));
    const skillAt = items.indexOf(stop.getByRole("listitem", { name: "Fernfolk – Moss Lineage · Skill proficiency" }));
    // Nothing but the lineage's own panel (drawn under its row at a narrow width) comes between.
    expect(items.slice(lineageAt + 1, skillAt).filter(item => item.hasAttribute("aria-labelledby"))).toEqual([]);
    expect(skillAt).toBeGreaterThan(lineageAt);
    // The Species row and panel leave the lineage to its row, picked or not.
    expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription("Done Fernfolk · Medium");
    await focusOn(user, stop, "Species");
    expect(decision(stop, "Species").queryByRole("group", { name: "Lineage" })).not.toBeInTheDocument();

    await placeArray(user, stop, ARRAY);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    // Held as the feature the choice gave, not named again as a string.
    expect(recorder.saves[0].build.lineage).toBeUndefined();
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys)).toContain("85:feature:choice.lineage.86");
  });

  test("P5-U13: a confirmed background or species with nothing to show in its panel has no panel", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin({ sheet: own(reprojectSheet(runeguardTamsin, {
      build: { ...runeguardTamsin.build, species: { name: "Gnomeling", catalogId: GNOMELING, book: "IRONVALE", choices: [] }, background: { name: "Wanderer" }, lineage: undefined },
    })) });
    await focusOn(user, stop, "Species");
    expect(stop.queryByRole("region", { name: "Species" })).not.toBeInTheDocument();
    await focusOn(user, stop, "Background");
    expect(stop.queryByRole("region", { name: "Background" })).not.toBeInTheDocument();
  });
});

describe("07-R1: an unmet feat taken from outside a species' list", () => {
  const VERSA = 83, LUCKY = 84;
  const versa: PcCatalogOptionDetail = {
    id: VERSA, kind: "species", name: "Versa", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], references: [],
    metadata: { sizes: ["Small"] }, choices: [{ kind: "feat", key: "versatile", label: "Choose a feat", count: 1, filter: { families: ["O"] } }],
  };
  const lucky: PcCatalogOptionDetail = {
    id: LUCKY, kind: "feat", name: "Lucky", source: "XPHB", origin: "imported", edition: "2024", families: ["G"], revision: 1,
    sections: [{ text: "Lucky." }], metadata: {}, choices: [], references: [],
  };

  test("the tag stays in the row's answer after another decision takes focus, and Reset clears it", async () => {
    const user = userEvent.setup();
    const { stop } = renderOrigin({}, adapter => ({
      ...adapter,
      useEligible: request => {
        const rows = [lucky].filter(option => !request.ids || request.ids.includes(option.id));
        return { status: "ready", retry: () => {}, data: {
          rows, offset: 0, limit: 25, total: rows.length, unmetHidden: false, unmetIds: request.ids?.includes(LUCKY) ? [LUCKY] : [],
        } };
      },
    }), [versa, lucky]);
    await choose(user, stop, "Species", "Versa");
    await focusOn(user, stop, "Choose a feat");
    await user.click(await stop.findByRole("button", { name: "Pick outside this list for Choose a feat" }));
    const picker = within(await screen.findByRole("dialog", { name: /^Pick outside this list/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    const featRow = () => row(stop, "Choose a feat");
    expect(await featRow().findByText(/Prerequisite not met/)).toBeVisible();
    await focusOn(user, stop, "Species");
    expect(stop.queryByRole("button", { name: "Reset to standard for Choose a feat" })).not.toBeInTheDocument();
    expect(await featRow().findByText(/Prerequisite not met/)).toBeVisible();
    await focusOn(user, stop, "Choose a feat");
    await user.click(stop.getByRole("button", { name: "Reset to standard for Choose a feat" }));
    expect(stop.queryByText(/Prerequisite not met/)).not.toBeInTheDocument();
  });
});

test("a species formula starts unchecked, includes the additive bonus once and saves only on request", async () => {
  const user = userEvent.setup();
  const sheet = fresh();
  const { stop, recorder } = renderOrigin({ sheet: reprojectSheet(sheet, {
    build: { ...sheet.build, armor: { options: [], manual: null } },
  }) }, adapter => adapter, [{
    ...gnomeling, id: 791, name: "Shellkin", metadata: {
      armorFormulas: [PC_ARMOR_FORMULAS.tortle], changes: [{ row: { kind: "add", to: "ac", amount: 1 } }],
      sizeByLevel: [{ level: 1, size: "medium" }],
    },
  }]);
  await choose(user, stop, "Species", "Shellkin");
  expect(await stop.findByText(/Armor Class 18 with Natural Armor/)).toBeVisible();
  expect(stop.getByText(/Size small → medium \(Shellkin\)/)).toBeVisible();
  const offer = stop.getByRole("checkbox", { name: "Use it" });
  expect(offer).not.toBeChecked();
  await user.click(offer);
  await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
  expect(recorder.saves[0].build.armor.selectedId).toBe("formula:tortle");
});

describe("scores this view did not type follow the saved sheet", () => {
  /** Another view saves `scores` over the sheet as this one holds it. */
  const elsewhere = (sheet: PcSheet, scores: Partial<PcSheet["entity"]["abilityScores"]>) => {
    const abilityScores = { ...sheet.entity.abilityScores, ...scores };
    return reprojectSheet(sheet, {
      entity: { ...sheet.entity, abilityScores },
      build: { ...sheet.build, originScores: { method: "manual", base: abilityScores } },
      revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 },
    });
  };

  function renderViews(options: Partial<Parameters<typeof renderSheet>[1]>) {
    const catalog = createFakeCatalog({ options: [...catalogMap([]).values()] });
    const sheet = fresh();
    let adapter: PcSheetAdapter | undefined;
    const result = renderSheet(current => {
      adapter = current;
      return <PcCatalogAdapterContext.Provider value={catalog.adapter}><OriginStop /></PcCatalogAdapterContext.Provider>;
    }, { sheet, ...options });
    return { ...result, sheet, refresh: () => act(() => adapter!.refresh()), stop: within(screen.getByRole("form", { name: "Origin" })) };
  }

  async function typeScore(user: User, stop: Stop, name: string, value: number) {
    await focusOn(user, stop, "Ability scores");
    const input = decision(stop, "Ability scores").getByRole("spinbutton", { name: `${name} base` });
    await user.clear(input);
    await user.type(input, String(value));
    return input;
  }

  test("a live change shows at once and is saved with the typed score", async () => {
    const user = userEvent.setup();
    const { stop, recorder, refresh } = renderViews({ refresh: current => elsewhere(current, { cha: 14 }) });
    await typeScore(user, stop, "Wisdom", 13);
    await refresh();
    const scores = decision(stop, "Ability scores");
    expect(scores.getByRole("spinbutton", { name: "Charisma base" })).toHaveValue(14);
    expect(scores.getByRole("spinbutton", { name: "Wisdom base" })).toHaveValue(13);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity?.abilityScores).toMatchObject({ cha: 14, wis: 13 });
  });

  /** The note and Confirm share the pinned foot, so on a phone it is read before Confirm is pressed. */
  const inFoot = (stop: Stop, note: HTMLElement) =>
    expect(stop.getByRole("button", { name: "Confirm Origin" }).parentElement!.parentElement).toContainElement(note);

  test("the note of a score changed on both sides stands beside Confirm", async () => {
    const user = userEvent.setup();
    const { stop, refresh } = renderViews({ refresh: current => elsewhere(current, { wis: 9 }) });
    await typeScore(user, stop, "Wisdom", 12);
    await refresh();
    inFoot(stop, stop.getByText(/scores changed while you were editing: WIS 9/));
  });

  test("another way to set the scores, chosen here, is no change from elsewhere", async () => {
    const user = userEvent.setup();
    const { stop } = renderViews({ sheet: elsewhere(fresh(), {}) });
    await focusOn(user, stop, "Ability scores");
    await user.click(decision(stop, "Ability scores").getByRole("button", { name: "Point buy" }));
    expect(decision(stop, "Ability scores").getByRole("button", { name: "Point buy" })).toHaveAttribute("aria-pressed", "true");
    expect(stop.queryByText(/changed while you were editing/)).not.toBeInTheDocument();
  });

  /** Another view saves `languages` over the sheet as this one holds it. */
  const speaking = (sheet: PcSheet, languages: string[]) => reprojectSheet(sheet, {
    build: { ...sheet.build, training: { ...sheet.build.training, languages } },
    revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 },
  });
  const pickLanguage = async (user: User, stop: Stop, name: RegExp) => {
    await focusOn(user, stop, "Languages");
    await user.click(decision(stop, "Languages").getByRole("button", { name }));
  };

  test("a language saved by another view is kept beside the one picked here, and named", async () => {
    const user = userEvent.setup();
    const { stop, sheet, recorder, refresh } = renderViews({ refresh: current => speaking(current, [...current.build.training.languages, "Giant"]) });
    await pickLanguage(user, stop, /^Dwarvish/);
    await refresh();
    expect(row(stop, "Languages").getByText(/Giant/)).toBeVisible();
    inFoot(stop, stop.getByText(/languages changed while you were editing: Giant added/));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(expect.arrayContaining([...sheet.build.training.languages, "Giant", "Dwarvish"]));
  });

  test("a language another view removed stays removed, and a change here that is undone follows the saved list", async () => {
    const user = userEvent.setup();
    const { stop, recorder, refresh } = renderViews({ refresh: current => speaking(current, ["Common", "Orc"]),
      sheet: speaking(fresh(), ["Common", "Elvish"]) });
    await pickLanguage(user, stop, /^Dwarvish/);
    await pickLanguage(user, stop, /^Dwarvish/);
    await refresh();
    expect(row(stop, "Languages").getByText(/Common, Orc/)).toBeVisible();
    expect(stop.queryByText(/changed while you were editing/)).not.toBeInTheDocument();
    expect(stop.getByRole("button", { name: "Confirm Origin" })).toBeDisabled();
    expect(recorder.saves).toHaveLength(0);
  });

  test("a language put in and taken out again here stays when another view adds it", async () => {
    const user = userEvent.setup();
    const { stop, refresh } = renderViews({ sheet: speaking(fresh(), ["Common", "Elvish"]), refresh: current => speaking(current, ["Common", "Elvish", "Dwarvish"]) });
    await pickLanguage(user, stop, /^Dwarvish/);
    await pickLanguage(user, stop, /^Dwarvish/);
    await refresh();
    expect(row(stop, "Languages").getByText("Common, Elvish, Dwarvish")).toBeVisible();
    expect(stop.queryByText(/languages changed while you were editing/)).not.toBeInTheDocument();
  });

  test("a language both views added, taken out and put in again here, goes with a note when the other view removes it", async () => {
    const user = userEvent.setup();
    const lists = [["Common", "Elvish", "Dwarvish"], ["Common", "Elvish"]];
    const { stop, refresh } = renderViews({ sheet: speaking(fresh(), ["Common", "Elvish"]), refresh: current => speaking(current, lists.shift()!) });
    await pickLanguage(user, stop, /^Dwarvish/);
    await refresh();
    await pickLanguage(user, stop, /^Dwarvish/);
    await pickLanguage(user, stop, /^Dwarvish/);
    expect(row(stop, "Languages").getByText("Common, Elvish, Dwarvish")).toBeVisible();
    expect(stop.queryByText(/languages changed while you were editing/)).not.toBeInTheDocument();
    await refresh();
    expect(row(stop, "Languages").getByText(/Common, Elvish(?!, Dwarvish)/)).toBeVisible();
    inFoot(stop, stop.getByText(/languages changed while you were editing: Dwarvish removed/));
    await pickLanguage(user, stop, /^Giant/);
    inFoot(stop, stop.getByText(/languages changed while you were editing: Dwarvish removed\. Confirm saves the languages shown here/));
    await pickLanguage(user, stop, /^Giant/);
    // Put in once more, it is this view's own again.
    await pickLanguage(user, stop, /^Dwarvish/);
    expect(row(stop, "Languages").getByText("Common, Elvish, Dwarvish")).toBeVisible();
    expect(stop.queryByText(/languages changed while you were editing/)).not.toBeInTheDocument();
  });

  test("after a missed change, the refused Confirm shows it, and a typed score changed on both sides stands on the next", async () => {
    const user = userEvent.setup();
    let missed = true;
    const { stop, recorder } = renderViews({
      saveBuild: (change, current) => {
        if (!missed) return saveLocally(current, change);
        missed = false;
        return { kind: "conflict", sheet: elsewhere(current, { cha: 14, wis: 9 }), reason: "The character has changed." };
      },
    });
    await typeScore(user, stop, "Wisdom", 12);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    const scores = decision(stop, "Ability scores");
    await waitFor(() => expect(scores.getByRole("spinbutton", { name: "Charisma base" })).toHaveValue(14));
    expect(scores.getByRole("spinbutton", { name: "Wisdom base" })).toHaveValue(12);
    expect(stop.getByText(/scores changed while you were editing: WIS 9\. Confirm saves/)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].entity?.abilityScores).toMatchObject({ cha: 14, wis: 12 });
  });
});
