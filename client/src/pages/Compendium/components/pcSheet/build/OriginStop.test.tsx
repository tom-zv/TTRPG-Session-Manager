import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { act, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { runeguardCatalog, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { CATALOG_IDS, catalogOptions, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { OriginStop } from "./OriginStop.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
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

function renderOrigin(options: Partial<Parameters<typeof renderSheet>[1]> = {}, wrap = (adapter: PcCatalogAdapter) => adapter) {
  const catalog = createFakeCatalog({ options: [...runeguardCatalog(), ...catalogOptions(), gnomeling] });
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
  test("background with +2/+1, species with its size, and the standard array: origin scores, the scores before the increases, and the ticked lines' keys", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await chooseAcolyte(user, stop);
    await choose(user, stop, "Species", "Gnomeling");
    await user.click(decision(stop, "Species").getByRole("radio", { name: "Small" }));
    await placeArray(user, stop, ARRAY);

    // The increases have their own column; the final scores follow.
    const scores = decision(stop, "Ability scores");
    expect(within(scores.getByRole("group", { name: "Intelligence" })).getByLabelText("Intelligence final 17")).toBeVisible();
    expect(within(scores.getByRole("group", { name: "Wisdom" })).getByLabelText("Wisdom final 13")).toBeVisible();
    // Constitution 13 → 14 raises its modifier: three levels gain a hit point each.
    expect(scores.getByText(/Maximum HP 7 → 10/)).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.background).toMatchObject({ name: "Acolyte", catalogId: CATALOG_IDS.acolyte });
    expect(save.build.species).toMatchObject({ name: "Gnomeling", catalogId: GNOMELING });
    expect(save.build.originScores).toEqual({ method: "array", base: ARRAY_BASE });
    // The server applies the ticked increases on top, so the totals become 17 Intelligence and 13 Wisdom.
    expect(save.entity).toEqual({ abilityScores: ARRAY_BASE, size: "small", hp: 10 });
    const acolyte = save.acquire?.find(request => request.optionId === CATALOG_IDS.acolyte);
    expect(acolyte?.keys).toEqual(expect.arrayContaining([
      `${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.int`,
      `${CATALOG_IDS.acolyte}:abilityIncrease:choice.abilities.wis`,
    ]));
    expect(save.acquire?.some(request => request.optionId === GNOMELING)).toBe(true);
    // The stop starts over from the saved build: background and species are answered, with no Change.
    await waitFor(() => expect(row(stop, "Background").queryByRole("button", { name: ROW_ACTIONS })).not.toBeInTheDocument());
    expect(row(stop, "Background").getByText("Acolyte")).toBeVisible();
  });

  test("a new background's increases are added once the scores are set here; both are sent", async () => {
    const user = userEvent.setup();
    const { stop, recorder } = renderOrigin();
    await chooseAcolyte(user, stop);
    // A character with levels and no origin scores holds its increases already: they wait for the scores.
    expect(row(stop, "Ability score increases").getByText("Set the scores under Ability scores so these are added.")).toBeVisible();
    await placeArray(user, stop, ARRAY);
    expect(decision(stop, "Ability scores").getByLabelText("Intelligence final 17")).toBeVisible();
    expect(row(stop, "Ability score increases").queryByText(/Set the scores/)).not.toBeInTheDocument();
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

  test("in a live encounter the scores are saved and the maximum stays, as the stop says", async () => {
    const user = userEvent.setup();
    const sheet = own(boundNeris);
    const { stop, recorder } = renderOrigin({ sheet });
    await focusOn(user, stop, "Ability scores");
    const scores = decision(stop, "Ability scores");
    const con = scores.getByRole("spinbutton", { name: "Constitution base" });
    const raised = sheet.entity.abilityScores.con + 2;
    await user.clear(con);
    await user.type(con, String(raised));
    expect(scores.getByText(`The encounter controls hit points: maximum HP stays ${sheet.entity.hp}.`)).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity?.hp).toBeUndefined();
    expect(recorder.saves[0].entity?.abilityScores?.con).toBe(raised);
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

test("a character's background and species are answered without a Change button; only an open decision has a chooser", async () => {
  const sheet = own(reprojectSheet(runeguardTamsin, {
    build: { ...runeguardTamsin.build, background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte }, species: undefined },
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
      background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte, applied: ["choice.abilities.int", "choice.abilities.wis"] },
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
      ...runeguardTamsin.build, background: { name: "Acolyte", catalogId: CATALOG_IDS.acolyte }, species: { name: "Elf" }, originScores: undefined,
      training: { ...runeguardTamsin.build.training, languages: [] },
    },
  }));
  const { stop } = renderOrigin({ sheet });
  // Languages is the first open decision, so its editor is in the workspace.
  const languages = decision(stop, "Languages");
  await user.type(languages.getByPlaceholderText("Add language…"), "Dwarvish{Enter}");
  expect(row(stop, "Languages").getByText("Dwarvish")).toBeVisible();
  expect(decision(stop, "Languages").getByRole("button", { name: "Remove Dwarvish" })).toBeVisible();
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
  expect(row(stop, "Languages").getByText("Not chosen")).toBeVisible();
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
      ...base.build, background: { name: "Acolyte", book: "XPHB", catalogId: CATALOG_IDS.acolyte, custom: { skills: ["athletics", "stealth"] } },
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
