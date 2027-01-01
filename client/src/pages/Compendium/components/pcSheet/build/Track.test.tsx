import { useState } from "react";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcBuildSave, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcLevelRecord, PcSheet, PcSpell, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcSheetTab } from "../adapter.js";
import { catalogDetailsFrom, PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet, withFinishedOrigin, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { acquireAsServer } from "../testSupport/realShapes.js";
import { BuildStatusScope } from "./BuildStatusScope.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

// The track's finished stops (design §4.1, the mock's "Finished stop"): a Runeguard 3 built through the
// stops, with a d10, a level-1 skill choice and Stonebound arriving at 3.
const SKILLS: PcCatalogChoice = {
  key: "skills", label: "Choose skill proficiencies", kind: "skill", count: 2,
  values: [{ value: "athletics", label: "Athletics" }, { value: "insight", label: "Insight" }, { value: "religion", label: "Religion" }],
};
const STONE_SKIN = 221;
const identity = ({ id, kind, name, source, origin, level }: PcCatalogOptionDetail): PcCatalogOptionIdentity =>
  ({ id, kind, name, source, origin, ...(level !== undefined ? { level } : {}) });
const stoneSkin: PcCatalogOptionDetail = { ...runeWard, id: STONE_SKIN, kind: "subclassFeature", name: "Stone Skin", level: 3 };
const stonebound: PcCatalogOptionDetail = {
  id: RUNE_IDS.stonebound, kind: "subclass", name: "Stonebound", source: "IRONVALE", origin: "homebrew", level: 3, revision: 1,
  parent: identity(runeguard), sections: [{ text: "Wardens bound to the mountain." }], metadata: {}, choices: [],
  references: [{ relation: "progression", option: identity(stoneSkin), level: 3 }],
};
const runeguardD10: PcCatalogOptionDetail = {
  ...runeguard, metadata: { ...runeguard.metadata, hitDie: { count: 1, faces: 10 }, subclassEntryLevel: 3 }, choices: [SKILLS],
};
const catalogOptions = () => [runeguardD10, runeSight, runeWard, runicSurge, stonebound, stoneSkin];

const classId = RUNE_IDS.classId;
const stoneOrigin = { name: "Stonebound", book: "IRONVALE", catalogId: RUNE_IDS.stonebound, catalogRevision: 1, choices: [] };
const record = (level: number, hp?: PcLevelRecord["hp"]): PcLevelRecord => ({ level, classId, spells: [], ...(hp ? { hp } : {}) });

let nextId = 1900;
/** Tamsin as Runeguard 3 · Stonebound with a record for each level; her skill choice was skipped. */
function tracked(levels: PcLevelRecord[] = [record(1, { method: "max", value: 10 }), record(2, { method: "average", value: 6 }), record(3, { method: "average", value: 6 })]): PcSheet {
  const { build } = runeguardTamsin;
  return reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, templateId: ++nextId },
    // Her Origin has nothing left to choose: what is open is her levels' (D17).
    build: {
      ...withFinishedOrigin(build),
      classes: [{ ...build.classes[0], hitDie: 10, subclass: stoneOrigin }],
      features: [
        { ...build.features[0], acquiredAtLevel: 1, classId },
        { ...build.features[1], acquiredAtLevel: 3, classId },
        {
          id: "feature-stone-skin" as PcFeatureId, name: "Stone Skin", source: { name: "Stone Skin", book: "IRONVALE", catalogId: STONE_SKIN, catalogRevision: 1 },
          category: "subclass", level: 3, acquiredAtLevel: 3, classId, choices: [], paragraphs: [],
        },
      ],
      levels,
    },
  });
}

/** The sheet with the class's stored answers (10-r7), as the save that gave them stored them. */
const withClassAnswers = (sheet: PcSheet, choices: PcFeatureChoice[], skills: PcSheet["build"]["skills"]) => reprojectSheet(sheet, { build: {
  ...sheet.build, skills, classes: sheet.build.classes.map(entry => entry.origin.catalogId === undefined ? entry : { ...entry, origin: { ...entry.origin, choices } }),
} });

/** Applies a save's acquire requests the way the server's resolver does (`acquireAsServer`), then stores the build. */
function serverSave(options: PcCatalogOptionDetail[]) {
  const byId = new Map(options.map(option => [option.id, option]));
  return (change: PcBuildSave, current: PcSheet) => saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], byId) });
}

function BuildHost({ onTab }: { onTab: (tab: PcSheetTab) => void }) {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" onOpenTab={onTab} />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderTrack(sheet: PcSheet, catalog: PcCatalogAdapter = createFakeCatalog({ options: catalogOptions() }).adapter, options = catalogOptions()) {
  const tabs: PcSheetTab[] = [];
  // The sheet as the last save stored it, as a reload reads it.
  const stored: { sheet?: PcSheet } = {};
  const save = serverSave(options);
  const result = renderSheet(
    <QueryClientProvider client={new QueryClient()}>
      <PcCatalogAdapterContext.Provider value={catalog}><BuildStatusScope><BuildHost onTab={tab => tabs.push(tab)} /></BuildStatusScope></PcCatalogAdapterContext.Provider>
    </QueryClientProvider>,
    { sheet, saveBuild: (change, current) => {
      const outcome = save(change, current);
      if (outcome.kind === "ok") stored.sheet = outcome.sheet;
      return outcome;
    } },
  );
  return { ...result, tabs, stored };
}

/**
 * A catalog whose details are read as the Compendium host reads them (`usePcCatalogDetails`): through
 * React Query with `staleTime: 0`, so each new reader of an option reads it again. `reads` counts them.
 */
function readingCatalog(options: PcCatalogOptionDetail[]) {
  const counter = { reads: 0 };
  const adapter: PcCatalogAdapter = {
    ...createFakeCatalog({ options }).adapter,
    useDetails: ids => {
      const unique = [...new Set(ids)].sort((a, b) => a - b);
      const results = useQueries({
        queries: unique.map(id => ({
          queryKey: ["pc-option", id],
          queryFn: async () => {
            counter.reads++;
            return options.find(option => option.id === id) ?? null;
          },
          staleTime: 0,
          retry: false,
        })),
      });
      return catalogDetailsFrom(unique, results, () => {});
    },
  };
  return { adapter, counter };
}

/** Waits a while and says whether `counter.reads` moved meanwhile. */
async function readsSettle(counter: { reads: number }) {
  const before = counter.reads;
  await new Promise(resolve => setTimeout(resolve, 300));
  return counter.reads - before;
}

type User = ReturnType<typeof userEvent.setup>;
const track = () => within(screen.getByRole("navigation", { name: "Build track" }));
async function openBuild(user: User) {
  await user.click(screen.getByRole("button", { name: "Build" }));
  return screen.findByRole("navigation", { name: "Build track" });
}
/** A decision row of a stop: its button carries the state and the answer as its description. */
const row = (stop: HTMLElement, name: string) => within(stop).getByRole("button", { name });

describe("a finished stop reads its level back", () => {
  test("Maneuvers lists only its chosen maneuvers, never unrelated class grants", async () => {
    const user = userEvent.setup();
    const sheet = tracked();
    const choice: PcCatalogChoice = { key: "moves", label: "Maneuvers", kind: "optionalFeature", level: 3, count: 2, filter: { families: ["MV"] } };
    const options = catalogOptions().map(row => row.id === stonebound.id ? { ...row, choices: [choice] } : row);
    const catalog = createFakeCatalog({ options }).adapter;
    const first = renderTrack(sheet, catalog);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    expect(screen.queryByRole("button", { name: "Maneuvers", description: /Done/ })).toBeNull();
    first.unmount();
    const subclass = { ...stoneOrigin, choices: [{ key: "moves", selections: [{ key: "a", label: "Trip" }, { key: "b", label: "Parry" }] }] };
    renderTrack(reprojectSheet(sheet, { build: { ...sheet.build, classes: [{ ...sheet.build.classes[0], subclass }] } }), catalog);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    expect(screen.getByRole("button", { name: "Maneuvers" })).toHaveAccessibleDescription("Done Trip, Parry");
  });

  test("Undo lists a redacted award apart from a known removal and a player-written entry", async () => {
    const user = userEvent.setup();
    const sheet = tracked();
    const award = sheet.build.features[2];
    award.source = { name: award.name, book: award.source.book };
    sheet.build.features.push({ ...award, id: "custom" as PcFeatureId, name: "My ward", source: { name: "Personal" } });
    const options = catalogOptions().filter(row => row.id !== STONE_SKIN)
      .map(row => row.id === stonebound.id ? { ...row, references: [] } : row);
    const { recorder } = renderTrack({ ...sheet, catalogStates: { [`feature:${award.id}`]: "current" as const } }, createFakeCatalog({ options }).adapter);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    await user.click(await screen.findByRole("button", { name: "Undo this level" }));
    expect(await screen.findByRole("region", { name: "Checked on save" })).toHaveTextContent("Stone Skin");
    const keeps = screen.getByRole("region", { name: "Keeps" });
    const removes = screen.getByRole("region", { name: "Removes" });
    expect(keeps).toHaveTextContent("My ward");
    expect(removes).toHaveTextContent("Level 3");
    expect(keeps).not.toHaveTextContent("Stone Skin");
    expect(removes).not.toHaveTextContent("Stone Skin");
    await user.click(screen.getByRole("button", { name: "Cancel change" }));
    expect(recorder.saves).toEqual([]);
  });

  test("a retained grant is listed on the level that earns it after Undo", async () => {
    const user = userEvent.setup();
    const sheet = tracked();
    sheet.build.features[1].acquiredAtLevel = 4;
    renderTrack(sheet);
    await openBuild(user);
    await user.click(screen.getByRole("button", { name: /^Level 3/ }));
    const stop = within(screen.getByRole("form", { name: "Finished Level 3" }));
    await user.click(stop.getByText(/^What this level added/));
    expect(stop.getByText("Rune Ward")).toBeVisible();
  });

  test.each(["typed", "changed"])("a %s Open Hand mark opens Monk 3 with its subclass row on a level 6 Monk", async kind => {
    const user = userEvent.setup();
    const base = tracked();
    const monk = { ...runeguardD10, name: "Monk" };
    const hand = { ...stonebound, name: "Open Hand", parent: identity(monk) };
    const entry = base.build.classes[0];
    const subclass = kind === "typed" ? { name: hand.name } : { ...stoneOrigin, name: hand.name };
    const sheet = reprojectSheet(base, { build: {
      ...base.build, classes: [{ ...entry, origin: { ...entry.origin, name: monk.name }, level: 6, subclass }],
      levels: Array.from({ length: 6 }, (_, index) => record(index + 1, { method: "average", value: 6 })),
    } });
    const catalogStates = kind === "changed" ? { [`subclass:${classId}`]: "changed" as const } : {};
    renderTrack({ ...sheet, catalogStates }, createFakeCatalog({ options: [monk, hand, runeSight, runeWard, runicSurge, stoneSkin] }).adapter);
    await openBuild(user);
    const list = within(screen.getByRole("region", { name: "Custom choices" }));
    await user.click(list.getByRole("button", { name: kind === "typed" ? /^Show Subclass: Open Hand/ : "Review update for Open Hand" }));
    const stop = screen.getByRole("form", { name: "Finished Level 3" });
    expect(row(stop, "Subclass")).toHaveAccessibleDescription("Done Open Hand");
    if (kind === "changed") expect(stop).toHaveTextContent(/Open Hand changed in the Compendium/);
  });

  test("rolling 7 on a finished d10 level saves the roll and reads it back as rolled", async () => {
    const user = userEvent.setup();
    const { stored } = renderTrack(tracked([record(1, { method: "max", value: 10 }), record(2), record(3, { method: "average", value: 6 })]));
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const form = screen.getByRole("form", { name: "Finished Level 2" });
    const stop = within(form);
    await user.click(row(form, "Hit points"));
    await user.click(stop.getByRole("radio", { name: "Roll" }));
    await user.type(stop.getByRole("spinbutton", { name: "Hit points rolled on a d10" }), "7");
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    expect(stored.sheet?.build.levels?.[1]?.hp).toEqual({ method: "roll", value: 7 });
    expect(row(form, "Hit points")).toHaveAccessibleDescription("Done d10: 7 (rolled)");
  });

  test("undoing and retaking a level shows the same growth beside the new feature", async () => {
    const user = userEvent.setup();
    const { stored } = renderTrack(withGrantedLevel(tracked(), 4));
    for (const attempt of [1, 2]) {
      const draft = await openOn(user, /^Level 4/, "Level 4");
      const summary = await draft.findByText(/^What this level adds/);
      await user.click(summary);
      const plan = within(summary.closest("details")!);
      expect(plan.getByText("Rune Charges 6 → 8")).toBeVisible();
      expect(plan.getByText("Runic Surge")).toBeVisible();
      await user.click(draft.getByRole("button", { name: "Confirm Level 4" }));
      await waitFor(() => expect(stored.sheet?.calculated.level).toBe(4));
      const finished = await openOn(user, /^Level 4/, "Finished Level 4");
      const added = await finished.findByText(/^What this level added/);
      await user.click(added);
      const saved = within(added.closest("details")!);
      expect(saved.getByText("Rune Charges 6 → 8")).toBeVisible();
      expect(saved.getByText("Runic Surge")).toBeVisible();
      if (attempt === 1) {
        await user.click(finished.getByRole("button", { name: "Undo this level" }));
        await user.click(await screen.findByRole("button", { name: "Confirm change" }));
        await waitFor(() => expect(stored.sheet?.calculated.level).toBe(3));
      }
    }
  });

  test("Level 3 lists its class, subclass, hit points and the features acquired at 3", async () => {
    const user = userEvent.setup();
    renderTrack(tracked());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 3" }));
    const stop = await screen.findByRole("form", { name: "Finished Level 3" });
    expect(row(stop, "Class for this level")).toHaveAccessibleDescription("Done Runeguard 3");
    expect(row(stop, "Subclass")).toHaveAccessibleDescription("Done Stonebound");
    expect(row(stop, "Hit points")).toHaveAccessibleDescription("Done d10: 6 (average)");
    // What the level added is the summary under the rows, closed until opened.
    const summary = within(stop).getByText("What this level added · 2 features");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("Rune Charges 4 → 6")).toBeVisible();
    const ward = within(stop).getByRole("button", { name: "Rune Ward" });
    await user.hover(ward);
    expect(await screen.findByText(/a Runeguard feature\./)).toBeVisible();
    await user.unhover(ward);
    expect(within(stop).queryByRole("button", { name: "Remove Rune Ward" })).toBeNull();
    expect(within(summary.closest("details")!).getByText("Stone Skin")).toBeVisible();
    expect(within(stop).queryByRole("button", { name: /^Acquired at level/ })).not.toBeInTheDocument();
    expect(within(stop).queryByRole("button", { name: "Save answers" })).not.toBeInTheDocument();
    expect(stop).toHaveTextContent("Nothing to confirm on a finished stop.");
  });

  test("Build opens on the first stop with something open, and the track counts it", async () => {
    const user = userEvent.setup();
    renderTrack(tracked());
    await openBuild(user);
    expect(await screen.findByRole("form", { name: "Finished Level 1" })).toBeVisible();
    expect(track().getByRole("button", { name: "Level 1" })).toHaveAttribute("aria-current", "step");
    expect(track().getByRole("button", { name: "Level 1" })).toHaveAccessibleDescription(/1 open/);
  });
});

describe("a finished stop shows what its choices were answered with (N10, p4-U4)", () => {
  test("Level 1 shows the class's skill choice done with the skills it gave, and its summary lists them", async () => {
    const user = userEvent.setup();
    const sheet = tracked();
    renderTrack(withClassAnswers(sheet, [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] }],
      { athletics: { rank: "proficient" }, insight: { rank: "proficient" } }));
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 1" }));
    const stop = await screen.findByRole("form", { name: "Finished Level 1" });
    expect(row(stop, "Choose skill proficiencies")).toHaveAccessibleDescription("Done Athletics, Insight");
    const summary = within(stop).getByText("What this level added · 1 feature · 1 choice");
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("Runeguard · Athletics, Insight")).toBeVisible();
    expect(track().getByRole("button", { name: "Level 1" })).not.toHaveAccessibleDescription(/open/);
  });
});

describe("a partly answered class choice reopens with what it holds (F2-R1)", () => {
  test("Level 1's skill choice saved with Athletics alone keeps Athletics picked; one more closes it with two skills", async () => {
    const user = userEvent.setup();
    const sheet = tracked();
    const { recorder } = renderTrack(withClassAnswers(sheet, [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }] }], { athletics: { rank: "proficient" } }));
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    expect(stop.getByRole("button", { name: "Choose skill proficiencies" })).toHaveAccessibleDescription("To choose Athletics · 1 of 2");
    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    const panel = within(stop.getByRole("region", { name: "Choose skill proficiencies" }));
    expect(panel.getByRole("button", { name: /^Athletics/ })).toHaveAttribute("aria-pressed", "true");
    expect(panel.getByRole("button", { name: /^Athletics/ })).toBeEnabled();
    expect(panel.queryByText(/Already proficient/)).not.toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: /^Insight/ }));
    expect(stop.getByRole("button", { name: "Choose skill proficiencies" })).toHaveAccessibleDescription("Done Athletics, Insight · 2 of 2");
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: runeguard.id, classId,
      selections: [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] }],
      keys: [`${runeguard.id}:skill:choice.skills.insight`],
    }]);
    // Only Insight is added: the build holds the two skills the choice asked for, and Level 1 reads it answered with them.
    await user.click(track().getByRole("button", { name: "Level 1" }));
    const reopened = await screen.findByRole("form", { name: "Finished Level 1" });
    expect(await within(reopened).findByRole("button", { name: "Choose skill proficiencies" })).toHaveAccessibleDescription("Done Athletics, Insight");
  });
});

describe("an open decision is answered on its own stop", () => {
  test("answering the skill choice on Level 1 sends one save with only its keys; the count drops by one and the records stay", async () => {
    const user = userEvent.setup();
    // Level 2 was saved without hit points, so two decisions are open.
    const levels = [record(1, { method: "max", value: 10 }), record(2), record(3, { method: "average", value: 6 })];
    const { recorder } = renderTrack(tracked(levels));
    expect(await screen.findByRole("button", { name: "2 open" })).toBeVisible();
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    // The panel holds the chooser alone: the choice is named once, by its row (and the panel's heading beside it).
    const panel = within(stop.getByRole("region", { name: "Choose skill proficiencies" }));
    expect(panel.queryByRole("group", { name: /Choose skill proficiencies/ })).not.toBeInTheDocument();
    expect(panel.queryByText(/choose 2/)).not.toBeInTheDocument();
    await user.click(panel.getByRole("button", { name: /^Athletics/ }));
    await user.click(panel.getByRole("button", { name: /^Religion/ }));
    expect(stop.getByRole("button", { name: "Choose skill proficiencies" })).toHaveAccessibleDescription("Done Athletics, Religion · 2 of 2");
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    // The header's count, and the one beside Level 2 on the track, where hit points are still open.
    expect(await screen.findByRole("button", { name: "Level 2" })).toHaveAccessibleDescription(/1 open/);
    expect(track().getByRole("button", { name: "Level 1" })).not.toHaveAccessibleDescription(/open/);
    expect(screen.getAllByText("1 open").length).toBeGreaterThan(0);
    expect(recorder.saves).toHaveLength(1);
    const [save] = recorder.saves;
    expect(save.acquire).toEqual([{
      optionId: runeguard.id, classId,
      selections: [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "religion", label: "Religion" }] }],
      keys: [`${runeguard.id}:skill:choice.skills.athletics`, `${runeguard.id}:skill:choice.skills.religion`],
    }]);
    expect(save.build.levels).toEqual(levels);
    expect(save.entity).toBeUndefined();
  });

  test("a level saved without hit points takes them later: the record gets them and the maximum grows", async () => {
    const user = userEvent.setup();
    const levels = [record(1, { method: "max", value: 10 }), record(2), record(3, { method: "average", value: 6 })];
    const sheet = tracked(levels);
    const { recorder } = renderTrack(sheet);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Average (6)" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    const [save] = recorder.saves;
    expect(save.build.levels?.[1]).toEqual(record(2, { method: "average", value: 6 }));
    expect(save.entity?.hp).toBeGreaterThan(sheet.entity.hp);
    expect(save.acquire).toBeUndefined();
  });
});

describe("an open choice of a held option, read as the Compendium host reads it (08-U1)", () => {
  test("Build settles on Level 1 with the skipped skill choice: its row is shown and answered, and the reads stop", async () => {
    const user = userEvent.setup();
    const { adapter, counter } = readingCatalog(catalogOptions());
    const { recorder } = renderTrack(tracked(), adapter);
    await user.click(await screen.findByRole("button", { name: "1 open" }));
    const stop = within(screen.getByRole("form", { name: "Finished Level 1" }));
    expect(track().getByRole("button", { name: "Level 1" })).toHaveAccessibleDescription(/1 open/);
    // Every option is read once per reader at most; nothing reads again while Build stays open.
    expect(await readsSettle(counter)).toBe(0);
    expect(counter.reads).toBeLessThan(30);

    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    await user.click(stop.getByRole("button", { name: /^Athletics/ }));
    await user.click(stop.getByRole("button", { name: /^Religion/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.map(request => request.optionId)).toEqual([runeguard.id]);
    expect(await readsSettle(counter)).toBe(0);
  });
});

describe("a line a held background gives outright but the build lacks (08-R2)", () => {
  const HEARTH = 731;
  /** A background that gives Stealth and Perception outright, and asks nothing. */
  const hearth: PcCatalogOptionDetail = {
    id: HEARTH, kind: "background", name: "Hearthkeeper", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [], choices: [], references: [],
    metadata: { proficiencies: [{ kind: "skill", value: "stealth", label: "Stealth" }, { kind: "skill", value: "perception", label: "Perception" }] },
  };
  const options = () => [...catalogOptions(), hearth];

  test("is counted on Origin and offered there; ticking it sends only its key and the count drops", async () => {
    const user = userEvent.setup();
    const base = tracked();
    // Perception was taken off under Details, so the background's line is open; the class's skills are held.
    const sheet = reprojectSheet(base, { build: {
      ...base.build, background: { name: "Hearthkeeper", catalogId: HEARTH, catalogRevision: 1, choices: [] },
      skills: { stealth: { rank: "proficient" }, athletics: { rank: "proficient" }, religion: { rank: "proficient" } },
    } });
    const { adapter, counter } = readingCatalog(options());
    const { recorder } = renderTrack(sheet, adapter, options());
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(track().getByRole("button", { name: /^Origin/ })).toHaveAccessibleDescription(/1 open/);
    expect(await readsSettle(counter)).toBe(0);

    await user.click(stop.getByRole("button", { name: "Perception" }));
    await user.click(stop.getByRole("checkbox", { name: "Add Perception from Hearthkeeper" }));
    expect(stop.getByRole("button", { name: "Perception" })).toHaveAccessibleDescription(/^Done/);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{ optionId: HEARTH, keys: [`${HEARTH}:skill:perception`] }]);
    await waitFor(() => expect(track().getByRole("button", { name: /^Origin/ })).not.toHaveAccessibleDescription(/open/));
  });
});

describe("a background's exclusive feat package is one question at Origin (14b)", () => {
  const REWARDED = 741;
  const feat = (id: number, name: string): PcCatalogOptionDetail => ({
    id, kind: "feat", name, source: "PHB", origin: "imported", revision: 1, sections: [{ text: `${name} rules.` }], metadata: {}, choices: [], references: [],
  });
  const lucky = feat(742, "Lucky");
  const skilled = feat(743, "Skilled");
  const branch = (n: number) => ({ groupId: "feats", alternativeId: `feats-${n}` });
  /** Rewarded as the catalog reads it: a linked pick per printed feat, each its own alternative (BMT p. 57). */
  const rewarded = (targets: PcCatalogOptionDetail[]): PcCatalogOptionDetail => ({
    id: REWARDED, kind: "background", name: "Rewarded", source: "BMT", origin: "imported", revision: 1, sections: [], references: [],
    metadata: { groups: [{ id: "feats", label: "Choose a feat", alternatives: [{ id: "feats-1", label: "Feat 1" }, { id: "feats-2", label: "Feat 2" }] }] },
    choices: targets.map((target, at) => ({ kind: "catalog" as const, key: `feats-${at + 1}`, label: "Feat", count: 1, options: [identity(target)], branch: branch(at + 1) })),
  });
  const held = () => {
    const base = tracked();
    return reprojectSheet(base, { build: { ...base.build, background: { name: "Rewarded", catalogId: REWARDED, catalogRevision: 1, choices: [] } } });
  };

  test("with both feats imported Origin asks once; Skilled sends the package and its feat alone, and a reload asks nothing more", async () => {
    const user = userEvent.setup();
    const options = [...catalogOptions(), rewarded([lucky, skilled]), lucky, skilled];
    const { recorder, stored } = renderTrack(held(), createFakeCatalog({ options }).adapter, options);
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await waitFor(() => expect(track().getByRole("button", { name: /^Origin/ })).toHaveAccessibleDescription(/\b1 open\b/));
    await user.click(stop.getByRole("button", { name: "Choose a feat" }));
    expect(stop.queryByRole("button", { name: /^Feat/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: /^Skilled/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: REWARDED, selections: [{ key: "branch.feats", selections: [{ key: "feats-2", label: "Skilled" }] }], keys: [`${REWARDED}:feature:choice.feats-2.${skilled.id}`],
    }]);
    expect(stored.sheet?.build.features.filter(feature => feature.category === "feat").map(feature => [feature.name, feature.from]))
      .toEqual([["Skilled", { ref: "background", choice: "feats-2" }]]);
    await waitFor(() => expect(track().getByRole("button", { name: /^Origin/ })).not.toHaveAccessibleDescription(/open/));
  });

  test("with neither feat imported the question stays open with nothing to pick, and nothing is granted", async () => {
    const user = userEvent.setup();
    const options = [...catalogOptions(), rewarded([])];
    renderTrack(held(), createFakeCatalog({ options }).adapter, options);
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await waitFor(() => expect(track().getByRole("button", { name: /^Origin/ })).toHaveAccessibleDescription(/\b1 open\b/));
    expect(stop.getByRole("button", { name: /none of its options is available here/ })).toBeVisible();
    expect(stop.queryByRole("checkbox", { name: /Lucky|Skilled/ })).toBeNull();
  });
});

describe("a finished level saved without hit points (08-R3)", () => {
  test("answering a deferred first die replaces the placeholder once and keeps later gains", async () => {
    const user = userEvent.setup();
    const sheet = tracked([{ ...record(1), rollOwed: true }, record(2, { method: "roll", value: 8 }), record(3, { method: "average", value: 6 })]);
    const { recorder, stored } = renderTrack(reprojectSheet(sheet, {
      entity: { ...sheet.entity, hp: 21, abilityScores: { ...sheet.entity.abilityScores, con: 16 } },
    }));
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    expect(stop.queryByRole("radio", { name: /Average|Roll/ })).toBeNull();
    await user.click(stop.getByRole("radio", { name: "Class maximum (13)" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(stored.sheet?.build.levels?.[0]).toEqual(record(1, { method: "max", value: 10 })));
    expect(recorder.saves[0].entity).toEqual({ hp: 33 });
    await user.click(track().getByRole("button", { name: "Level 2" }));
    await user.click(track().getByRole("button", { name: "Level 1" }));
    const reopened = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    await user.click(reopened.getByRole("button", { name: "Hit points" }));
    expect(reopened.getByRole("button", { name: "Hit points" })).toHaveAccessibleDescription("Done d10: 10 (maximum)");
    expect(reopened.queryByRole("radio", { name: /Class maximum/ })).toBeNull();
  });

  test("a kept first maximum is settled without a die and can be exchanged for the class maximum", async () => {
    const user = userEvent.setup();
    const sheet = tracked([record(1), record(2, { method: "average", value: 6 }), record(3, { method: "average", value: 6 })]);
    const { recorder, stored } = renderTrack(withClassAnswers(sheet,
      [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] }],
      { athletics: { rank: "proficient" }, insight: { rank: "proficient" } }));
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: /Keep the current maximum/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(stored.sheet?.build.startingHitPoints).toBe("keep"));
    expect(recorder.saves[0].entity).toBeUndefined();
    await waitFor(() => expect(track().getByRole("button", { name: "Level 1" })).not.toHaveAccessibleDescription(/open/));
    const reopened = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    await user.click(reopened.getByRole("button", { name: "Hit points" }));
    expect(reopened.getByRole("radio", { name: /Keep the current maximum/ })).toBeChecked();
    await user.click(reopened.getByRole("radio", { name: /Class maximum/ }));
    await user.click(reopened.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(stored.sheet?.build.levels?.[0].hp).toEqual({ method: "max", value: 10 }));
    expect(stored.sheet?.build.startingHitPoints).toBeUndefined();
  });

  test("saving another answer there records no hit points the player did not choose", async () => {
    const user = userEvent.setup();
    const levels = [record(1), record(2, { method: "average", value: 6 }), record(3, { method: "average", value: 6 })];
    const { recorder } = renderTrack(tracked(levels));
    await openBuild(user);
    const form = await screen.findByRole("form", { name: "Finished Level 1" });
    const stop = within(form);
    expect(row(form, "Hit points")).toHaveAccessibleDescription("To choose Not recorded");
    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    await user.click(stop.getByRole("button", { name: /^Athletics/ }));
    await user.click(stop.getByRole("button", { name: /^Religion/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.levels).toEqual(levels);
    expect(recorder.saves[0].entity).toBeUndefined();
  });
});

/** The sheet with features alone: no spell slots and no counter grows with the class level. */
const featuresOnly = (sheet: PcSheet) => reprojectSheet(sheet, { build: {
  ...sheet.build, pools: [], spellSources: [], classes: sheet.build.classes.map(({ rules: _rules, ...entry }) => entry),
  features: sheet.build.features.map(({ poolIds: _pools, ...feature }) => feature),
} });

describe("extra features on a finished level", () => {
  test("an extra from the catalog stays custom and removable after reopening the sheet", async () => {
    const user = userEvent.setup();
    const options = [...catalogOptions(), { ...runeWard, kind: "feat" as const, id: 951, name: "Hearthward" }];
    const catalog = createFakeCatalog({ options }).adapter;
    const first = renderTrack(tracked(), catalog, options);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 3" }));
    await user.click(screen.getByRole("button", { name: "Add extra feature" }));
    await user.click(screen.getByRole("menuitem", { name: "Browse catalog" }));
    const picker = within(screen.getByRole("dialog", { name: "Add a feature" }));
    await user.type(picker.getByRole("combobox", { name: "Search options" }), "Hearthward");
    await user.click(await picker.findByRole("option", { name: /Hearthward/ }));
    await user.click(await picker.findByRole("button", { name: "Choose Hearthward" }));
    await user.click(await screen.findByRole("button", { name: "Add to character" }));
    await waitFor(() => expect(first.stored.sheet).toBeDefined());
    first.unmount();

    renderTrack(first.stored.sheet!, catalog, options);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 3" }));
    await user.click(screen.getByText(/^What this level added/));
    expect(screen.getByRole("button", { name: "Remove Hearthward" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remove Rune Ward" })).toBeNull();
  });

  test("adding and removing a custom feature restores an empty level", async () => {
    const user = userEvent.setup();
    const sheet = featuresOnly(tracked());
    const { recorder } = renderTrack(sheet);
    await openBuild(user);
    // Without counters or slots Runeguard adds nothing at class level 2, and nothing was taken there.
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    expect(stop.getByText("Runeguard has nothing recorded for level 2. Add what this level gives you.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Add extra feature" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add custom feature" }));
    const form = within(await screen.findByRole("form", { name: "Add custom feature" }));
    await user.type(form.getByRole("textbox", { name: "Name" }), "Hearthward");
    await user.type(form.getByRole("textbox", { name: "Source label" }), "House rule");
    await user.click(form.getByRole("button", { name: "Add feature" }));

    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.find(feature => feature.name === "Hearthward")).toMatchObject({ acquiredAtLevel: 2 });
    expect(recorder.saves[0].build.levels).toEqual(sheet.build.levels);
    await user.click(await stop.findByText(/^What this level added/));
    expect(stop.getByText("Custom")).toBeVisible();
    expect(track().getByRole("button", { name: "Level 2" })).toHaveAccessibleDescription(/1 custom/);
    await user.click(stop.getByRole("button", { name: "Remove Hearthward" }));
    const confirmation = within(stop.getByRole("group", { name: "Remove Hearthward" }));
    await user.click(confirmation.getByRole("button", { name: "Remove Hearthward" }));
    expect(recorder.saves[1].build.features).toEqual(sheet.build.features);
    expect(stop.getByText(/Runeguard has nothing recorded/)).toBeVisible();
  });
});

describe("the chip while the catalog is read", () => {
  test("it shows no open count, and no \"0 open\", until the option details are in", async () => {
    const reading = createFakeCatalog({ options: catalogOptions() }).adapter;
    // Every detail is there, but the reads are still going: what they show so far is not counted.
    const loading: PcCatalogAdapter = { ...reading, useDetails: ids => ({ ...reading.useDetails(ids), loading: true }) };
    const { unmount } = renderTrack(own4(), loading);
    expect(screen.getByRole("button", { name: "Level up" })).toBeVisible();
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();
    unmount();

    renderTrack(own4());
    expect(await screen.findByRole("button", { name: "Level up, 1 open" })).toBeVisible();
  });
});

describe("loose ends", () => {
  test("a caster with cantrips to pick sees the count, and its link opens the Spells tab", async () => {
    const user = userEvent.setup();
    const wizard = emptyCaster.build.classes[0];
    const sheet = reprojectSheet(emptyCaster, {
      entity: { ...emptyCaster.entity, templateId: ++nextId },
      build: {
        ...emptyCaster.build,
        // Typed class rules: a full caster with three cantrips at level 1.
        classes: [{ ...wizard, rules: { spellcasting: { ability: "int", progression: "full", preparation: "prepared", cantripsByLevel: [3] } } }],
        spellSources: [{ id: "wizard-spells" as PcSpellSourceId, origin: { name: "Wizard" }, classId: wizard.id as PcClassId, spells: [] }],
      },
    });
    const { tabs } = renderTrack(sheet);
    await openBuild(user);
    const region = await screen.findByRole("region", { name: "Loose ends" });
    expect(region).toHaveTextContent("Spells · 3 cantrips to pick");
    const ends = within(region);
    await user.click(ends.getByRole("button", { name: "Open Spells" }));
    expect(tabs).toEqual(["spells"]);
    expect(screen.queryByRole("navigation", { name: "Build track" })).not.toBeInTheDocument();
  });
});

/** The tracked Tamsin with level 4 granted. */
function own4() {
  return withGrantedLevel(tracked(), 4);
}

// ─── p4d-R1: a subclass whose spells come in alternative packages (a land's circle spells) ──────────────

const VEILBOUND = 204;
const PACKAGE: PcCatalogChoice = { kind: "manual", key: "spell-package", label: "Spell package", text: "Choose a spell package from the option's rules." };
const packageSpell = (name: string, group: string, level: number) => ({ name, source: "PHB", group, level, mode: "prepared" as const });
/** Granite or Mist, each with spells at Runeguard 3, 4 and 5, as the importer writes a subclass with several `additionalSpells` groups. */
const veilbound: PcCatalogOptionDetail = {
  ...stonebound, id: VEILBOUND, name: "Veilbound", references: [], choices: [PACKAGE],
  metadata: { spellSuggestions: [
    packageSpell("Shield", "Granite", 3), packageSpell("Longstrider", "Granite", 3), packageSpell("Stoneskin", "Granite", 4), packageSpell("Wall of Stone", "Granite", 5),
    packageSpell("Fog Cloud", "Mist", 3), packageSpell("Misty Step", "Mist", 4), packageSpell("Mislead", "Mist", 5),
  ] },
};
const packageOptions = () => [runeguardD10, runeSight, runeWard, runicSurge, veilbound];
const spellKey = (group: string, name: string) => `${VEILBOUND}:spell:${`${group}|${name}|PHB`.toLowerCase()}`;
const sentKeys = (save: PcBuildSave | undefined) => save?.acquire?.flatMap(request => request.keys) ?? [];
const heldSpells = (save: PcBuildSave | undefined) => save?.build.spellSources.flatMap(source => source.spells.map(spell => spell.name)) ?? [];

/** Tamsin as Runeguard 3 with levels 1–3 recorded and `subclass` held (none: the subclass is still to choose). */
function packaged(subclass?: PcCatalogOptionDetail): PcSheet {
  const base = tracked();
  const { subclass: _stonebound, ...entry } = base.build.classes[0];
  const origin = subclass && { name: subclass.name, book: subclass.source, catalogId: subclass.id, catalogRevision: 1, choices: [] };
  return reprojectSheet(base, { build: { ...base.build, classes: [{ ...entry, ...(origin ? { subclass: origin } : {}) }], features: base.build.features.slice(0, 2) } });
}

/** Opens a stop from the track, opening Build first unless it stays open after a save. */
async function openOn(user: User, name: string | RegExp, form: string | RegExp) {
  if (!screen.queryByRole("navigation", { name: "Build track" })) await openBuild(user);
  await user.click(await track().findByRole("button", { name }));
  return within(await screen.findByRole("form", { name: form }));
}

describe("a subclass's alternative spell packages (p4d-R1)", () => {
  test("at the Level stop the package is one choice by name: the spells of the one picked are sent and listed, the others are not, and the next level sends only its new one", async () => {
    const user = userEvent.setup();
    const options = packageOptions();
    const { recorder } = renderTrack(withGrantedLevel(packaged(), 5), createFakeCatalog({ options }).adapter, options);
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Veilbound\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Veilbound" }));

    await user.click(await stop.findByRole("button", { name: "Spell package" }));
    const panel = within(stop.getByRole("region", { name: "Spell package" }));
    // A choice among the packages by name, not a box to type in.
    expect(panel.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(panel.getByRole("radio", { name: "Granite" }));
    expect(stop.getByRole("button", { name: "Spell package" })).toHaveAccessibleDescription(/Granite/);
    const summary = await stop.findByText(/^What this level adds/);
    await user.click(summary);
    const listed = within(summary.closest("details")!);
    expect(listed.getByText("Shield")).toBeVisible();
    expect(listed.getByText("Stoneskin")).toBeVisible();
    expect(listed.queryByText("Fog Cloud")).not.toBeInTheDocument();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(sentKeys(save)).toEqual(expect.arrayContaining([spellKey("Granite", "Shield"), spellKey("Granite", "Longstrider"), spellKey("Granite", "Stoneskin")]));
    expect(sentKeys(save).filter(key => key.includes(":spell:"))).toHaveLength(3);
    expect(save.build.classes[0].subclass?.applied).toContain("choice.spell-package.Granite");

    // Level 5: the package held, only its new spell is sent; nothing held is sent again.
    const next = await openOn(user, /^Level 5/, "Level 5");
    await user.click(next.getByRole("button", { name: "Confirm Level 5" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(sentKeys(recorder.saves[1]).filter(key => key.includes(":spell:"))).toEqual([spellKey("Granite", "Wall of Stone")]);
    expect(heldSpells(recorder.saves[1]).filter(name => name === "Shield")).toHaveLength(1);
  });

  test("at a finished stop the open package is answered by name: its spells are sent once and listed, and the row is answered", async () => {
    const user = userEvent.setup();
    const options = packageOptions();
    const { recorder } = renderTrack(packaged(veilbound), createFakeCatalog({ options }).adapter, options);
    const stop = await openOn(user, /^Level 3/, /^Finished Level 3/);
    await user.click(stop.getByRole("button", { name: "Spell package" }));
    const panel = within(stop.getByRole("region", { name: "Spell package" }));
    expect(panel.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(panel.getByRole("radio", { name: "Mist" }));
    const summary = await stop.findByText(/^What this level added · .*answers here add/);
    await user.click(summary);
    expect(within(summary.closest("details")!).getByText("Fog Cloud")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(sentKeys(recorder.saves[0]).filter(key => key.includes(":spell:"))).toEqual([spellKey("Mist", "Fog Cloud")]);
    expect(recorder.saves[0].build.classes[0].subclass?.applied).toContain("choice.spell-package.Mist");
    // Answered, the choice is no longer open on that stop: it shows what it was answered with (N10).
    await waitFor(() => expect(stop.getByRole("button", { name: "Spell package" })).toHaveAccessibleDescription(/^Done Mist/));
  });
});

// ─── 12: a subclass's spell packages are chosen and kept by ID ──────────────────────────────────────────

describe("spell packages are chosen and kept by ID (12)", () => {
  const PICKY = 206;
  const grant = (groupId: string) => ({ groupId, levelBasis: "classLevel" as const });
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const suggest = (id: string, label: string, name: string, level: number) => ({ name, source: "PHB", group: label, level, mode: "prepared" as const, spellGrant: grant(id) });
  const pick = (id: string, levels: number[], classes = ["Wizard"]): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-3`, label: "Choose spells", count: 1, filter: { levels, classes }, level: 3, mode: "known", branch: pkg(id), spellGrant: grant(id),
  });
  /** Two packages as the importer writes them: ids by position or name, labels as the supplied name or "Spell package N". */
  const picky = (ids: [string, string], labels: [string, string], choices: PcCatalogChoice[]): PcCatalogOptionDetail => ({
    ...stonebound, id: PICKY, name: "Pickyborn", references: [],
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: ids[0], label: labels[0] }, { id: ids[1], label: labels[1] }] }],
      spellGroups: [{ id: ids[0], label: labels[0], branch: pkg(ids[0]) }, { id: ids[1], label: labels[1], branch: pkg(ids[1]) }],
      spellSuggestions: [suggest(ids[0], labels[0], "Shield", 3), suggest(ids[1], labels[1], "Fog Cloud", 3), suggest(ids[1], labels[1], "Misty Step", 5)],
    },
    choices,
  });
  const UNNAMED: [string, string] = ["spells-1", "spells-2"];
  const UNNAMED_LABELS: [string, string] = ["Spell package 1", "Spell package 2"];
  const setup = (option: PcCatalogOptionDetail, sheet = withGrantedLevel(packaged(), 5)) => {
    const options = [runeguardD10, runeSight, runeWard, runicSurge, option];
    return { options, ...renderTrack(sheet, createFakeCatalog({ options }).adapter, options) };
  };
  async function takePickyborn(user: User, stop: ReturnType<typeof within>) {
    await user.click(stop.getByRole("button", { name: "Choose…" }));
    const picker = within(await stop.findByRole("region", { name: "Choose Runeguard subclass" }));
    await user.click(await picker.findByRole("option", { name: /^Pickyborn\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Pickyborn" }));
  }
  /** Opens the package row and presses the nth chip. */
  async function takePackage(user: User, stop: ReturnType<typeof within>, at: number) {
    await user.click(await stop.findByRole("button", { name: "Spell package" }));
    await user.click(within(stop.getByRole("region", { name: "Spell package" })).getAllByRole("button", { name: /^Spell package \d$|^Wild$/ })[at]);
  }
  const branchAnswer = (save: PcBuildSave | undefined) => save?.acquire?.flatMap(request => request.selections ?? []).find(answer => answer.key === "branch.spell-package");
  const answerKeys = (save: PcBuildSave | undefined) => save?.acquire?.flatMap(request => request.selections ?? []).map(answer => answer.key) ?? [];
  const spellLines = (save: PcBuildSave | undefined) => sentKeys(save).filter(key => key.includes(":spell:"));

  test("the second of two unnamed packages is saved by its ID, advances on its own spells, and reopens answered after a reload", async () => {
    const user = userEvent.setup();
    const first = setup(picky(UNNAMED, UNNAMED_LABELS, [pick("spells-1", [1]), pick("spells-2", [2])]));
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await takePickyborn(user, stop);
    await takePackage(user, stop, 1);
    // Its own list is asked, and the other package's is not.
    expect(stop.getByRole("button", { name: /Level 2 spell/ })).toBeVisible();
    expect(stop.queryByRole("button", { name: /Level 1 spell/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: /Level 2 spell/ }));
    await user.click(within(stop.getByRole("region", { name: /Level 2 spell/ })).getByRole("checkbox", { name: "Misty Step" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(first.recorder.saves).toHaveLength(1));
    const [save] = first.recorder.saves;
    expect(branchAnswer(save)?.selections[0].key).toBe("spells-2");
    expect(answerKeys(save)).toEqual(["branch.spell-package", "spells-2-known-3"]);
    // Only the second package's level 3 spell comes with it: its level 5 spell waits for level 5, the first package's never.
    expect(spellLines(save)).toHaveLength(2);
    const stored = first.stored.sheet!;
    first.unmount();

    const again = renderTrack(withGrantedLevel(stored, 5), createFakeCatalog({ options: first.options }).adapter, first.options);
    await openBuild(user);
    // Answered once: the held choice does not come back as an open decision on any level.
    expect(track().getByRole("button", { name: /^Level 4/ })).not.toHaveAccessibleDescription(/open/);
    const done = await openOn(user, /^Level 3/, /Level 3/);
    expect(done.getByRole("button", { name: "Spell package" })).toHaveAccessibleDescription(/^Done Spell package 2/);
    expect(done.queryByRole("button", { name: /Level 1 spell/ })).toBeNull();
    const five = await openOn(user, /^Level 5/, "Level 5");
    await user.click(await five.findByText(/^What this level adds/));
    expect(within(five.getByText(/^What this level adds/).closest("details")!).getByText("Misty Step")).toBeVisible();
    await user.click(five.getByRole("button", { name: "Confirm Level 5" }));
    await waitFor(() => expect(again.recorder.saves).toHaveLength(1));
    expect(spellLines(again.recorder.saves[0])).toHaveLength(1);
    expect(branchAnswer(again.recorder.saves[0])).toBeUndefined();
    expect(JSON.stringify(again.recorder.saves[0].build.classes[0].subclass?.choices)).not.toContain("spells-1");
  });

  test("switching package before saving sends the new package alone: the first one's pick is not carried over", async () => {
    const user = userEvent.setup();
    const { recorder } = setup(picky(UNNAMED, UNNAMED_LABELS, [pick("spells-1", [1]), pick("spells-2", [2])]));
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await takePickyborn(user, stop);
    await takePackage(user, stop, 1);
    await user.click(await stop.findByRole("button", { name: /Level 2 spell/ }));
    await user.click(within(stop.getByRole("region", { name: /Level 2 spell/ })).getByRole("checkbox", { name: "Misty Step" }));
    await takePackage(user, stop, 0);
    await user.click(await stop.findByRole("button", { name: /Level 1 spell/ }));
    await user.click(within(stop.getByRole("region", { name: /Level 1 spell/ })).getByRole("checkbox", { name: "Magic Missile" }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(branchAnswer(recorder.saves[0])?.selections[0].key).toBe("spells-1");
    expect(answerKeys(recorder.saves[0])).toEqual(["branch.spell-package", "spells-1-known-3"]);
    expect(JSON.stringify(recorder.saves[0].acquire)).not.toContain("105");
    expect(sentKeys(recorder.saves[0]).some(key => key.includes("choice.spells-2"))).toBe(false);
  });

  test("two packages with the same name are told apart by ID: the second one is the one sent", async () => {
    const user = userEvent.setup();
    const { recorder } = setup(picky(["spells-named-wild", "spells-2"], ["Wild", "Wild"], []));
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await takePickyborn(user, stop);
    await takePackage(user, stop, 1);
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(branchAnswer(recorder.saves[0])?.selections[0].key).toBe("spells-2");
    expect(spellLines(recorder.saves[0])).toHaveLength(1);
  });

  test("an unavailable list says so, stays open and does not block the rest of the stop; a manual answer is asked only in its own package", async () => {
    const user = userEvent.setup();
    const manual: PcCatalogChoice = { kind: "manual", key: "spells-2-known-3", label: "Choose spells", text: "Use the spell selection rules in this option.", level: 3, branch: pkg("spells-2") };
    const { recorder } = setup(picky(UNNAMED, UNNAMED_LABELS, [pick("spells-1", [1], ["Nobody"]), manual]));
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await takePickyborn(user, stop);
    await takePackage(user, stop, 0);
    await user.click(await stop.findByRole("button", { name: /Level 1 spell/ }));
    expect(within(stop.getByRole("region", { name: /Level 1 spell/ })).getByText("No spells match.")).toBeVisible();
    expect(stop.getByRole("button", { name: /Level 1 spell/ })).toHaveAccessibleDescription(/To choose/);
    expect(stop.queryByRole("button", { name: "Choose spells" })).toBeNull();
    await takePackage(user, stop, 1);
    expect(stop.getByRole("button", { name: "Choose spells" })).toHaveAccessibleDescription(/To choose/);
    expect(stop.queryByRole("button", { name: /Level 1 spell/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(answerKeys(recorder.saves[0])).toEqual(["branch.spell-package"]);
    // The unanswered manual choice is still open afterwards, on the level that brings it.
    await waitFor(() => expect(track().getByRole("button", { name: /^Level 3/ })).toHaveAccessibleDescription(/1 open/));
  });
});

// ─── D17: Origin's own rows are counted with its plan's lines ────────────────────

describe("Origin counts every unfinished row once, on the track, in its foot and on the chip (D17, P5-U12)", () => {
  const ELF = 760;
  const HIGH_ELF = 761;
  const elfIdentity = { id: ELF, kind: "species" as const, name: "Elf", source: "IRONVALE", origin: "homebrew" as const };
  const highElf: PcCatalogOptionDetail = {
    id: HIGH_ELF, kind: "lineage", name: "High Elf", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Of the high towers." }],
    metadata: {}, choices: [], references: [], parent: elfIdentity,
  };
  /** The 2024 Elf: its lineage and a skill are its choices. */
  const elf: PcCatalogOptionDetail = {
    ...elfIdentity, revision: 1, sections: [{ text: "Of the old woods." }], metadata: { sizes: ["Medium"] },
    references: [{ relation: "variant", option: identity(highElf) }],
    choices: [
      { kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [identity(highElf)] },
      { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "insight", label: "Insight" }, { value: "perception", label: "Perception" }] },
    ],
  };
  const options = () => [...catalogOptions(), elf, highElf];
  /** A Sage Elf whose Origin was confirmed with nothing else answered, before any class. */
  const confirmedElf = (patch: Partial<PcSheet["build"]> = {}): PcSheet => reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, templateId: ++nextId },
    build: {
      ...runeguardTamsin.build, classes: [], levels: [], startingClassId: undefined, features: [], pools: [], spellSources: [], skills: {}, saves: {},
      background: { name: "Sage", book: "XPHB" }, species: { name: "Elf", catalogId: ELF, catalogRevision: 1, choices: [] },
      training: { ...runeguardTamsin.build.training, languages: ["Common"] }, ...patch,
    },
  });
  const origin = () => track().getByRole("button", { name: /^Origin/ });

  test("a confirmed Elf has four: lineage, skill, Languages and Ability scores; a saved answer takes one off everywhere, and Origin reopens with the rest", async () => {
    const user = userEvent.setup();
    const { recorder } = renderTrack(confirmedElf(), createFakeCatalog({ options: options() }).adapter, options());
    expect(await screen.findByRole("button", { name: "Choose a class, 4 open" })).toBeVisible();
    await openBuild(user);
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b4 open\b/));
    await user.click(origin());
    const form = await screen.findByRole("form", { name: "Origin" });
    const stop = within(form);
    expect(stop.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();

    // Two languages answer Languages: the foot counts what stays open after Confirm.
    await user.click(stop.getByRole("button", { name: "Languages" }));
    await user.click(stop.getByRole("button", { name: /^Elvish/ }));
    expect(stop.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();
    await user.click(stop.getByRole("button", { name: /^Dwarvish/ }));
    expect(stop.getByText("3 choices left blank: they stay open on this stop")).toBeVisible();
    expect(origin()).toHaveAccessibleDescription(/\b4 open\b/);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.training.languages).toEqual(["Common", "Elvish", "Dwarvish"]);
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
    // The view's total (the sum of the stops; only Origin has any) says the same.
    expect(screen.getAllByText("3 open")).toHaveLength(2);

    // Reopened, Origin shows Languages done and the three rows still to choose, counted the same.
    await user.click(origin());
    const again = within(await screen.findByRole("form", { name: "Origin" }));
    expect(again.getByRole("button", { name: "Languages" })).toHaveAccessibleDescription(/^Done/);
    expect(again.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription(/^To choose/);
    expect(again.getByText("3 choices left blank: they stay open on this stop")).toBeVisible();
  });

  test("P5c-R3: point buy saved with points left stays open and counted once after the save, and reads done once they are spent", async () => {
    const user = userEvent.setup();
    const { recorder } = renderTrack(
      confirmedElf({ training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish", "Dwarvish"] } }),
      createFakeCatalog({ options: options() }).adapter, options(),
    );
    await openBuild(user);
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
    const pointBuy = async (stop: ReturnType<typeof within>, scores: [string, number][]) => {
      for (const [name, value] of scores) await user.selectOptions(stop.getByRole("combobox", { name: `${name} base` }), String(value));
    };

    await user.click(origin());
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(stop.getByRole("button", { name: "Ability scores" }));
    await user.click(stop.getByRole("button", { name: "Point buy" }));
    await pointBuy(stop, [["Intelligence", 8], ["Wisdom", 8], ["Charisma", 8], ["Strength", 15], ["Dexterity", 15], ["Constitution", 14]]);
    expect(stop.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("To choose 2 points left");
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.originScores).toEqual({ method: "pointBuy", base: { str: 15, dex: 15, con: 14, int: 8, wis: 8, cha: 8 } });
    // Lineage, skill and the unspent points: the stored scores count once, as the foot said before Confirm.
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
    expect(screen.getAllByText("3 open")).toHaveLength(2);

    // Reopened, the row resumes with what is left; spending the points answers it, and the count drops after the save.
    await user.click(origin());
    const again = within(await screen.findByRole("form", { name: "Origin" }));
    expect(again.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription("To choose 2 points left");
    expect(again.getByText("3 choices left blank: they stay open on this stop")).toBeVisible();
    await user.click(again.getByRole("button", { name: "Ability scores" }));
    await pointBuy(again, [["Constitution", 15]]);
    expect(again.getByRole("button", { name: "Ability scores" })).toHaveAccessibleDescription(/^Done/);
    await user.click(again.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].build.originScores).toEqual({ method: "pointBuy", base: { str: 15, dex: 15, con: 15, int: 8, wis: 8, cha: 8 } });
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b2 open\b/));
  });

  /** A High Elf whose own choices are a skill and a typed spellcasting ability (P6-N1). */
  const castingElf: PcCatalogOptionDetail = { ...highElf, choices: [
    { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
    { kind: "manual", key: "casting", label: "Spellcasting ability", text: "Intelligence, Wisdom or Charisma" },
  ] };
  const castingOptions = () => [...catalogOptions(), elf, castingElf];

  test("P6-N1: a High Elf's own choices stay Origin's after Confirm: counted once there, drawn there and answerable there", async () => {
    const user = userEvent.setup();
    const languages = { training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish", "Dwarvish"] } };
    const { recorder } = renderTrack(confirmedElf(languages), createFakeCatalog({ options: castingOptions() }).adapter, castingOptions());
    await openBuild(user);
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
    await user.click(origin());
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(stop.getByRole("button", { name: "Elf · Lineage" }));
    await user.click(within(stop.getByRole("region", { name: "Elf · Lineage" })).getByRole("button", { name: /^High Elf/ }));
    // The lineage is answered and its two choices are asked: Elf's skill, the scores and those two stay open.
    expect(stop.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    // The lineage is saved as Elf's answer, a feature of its own (taken before any level), with its own choices unanswered.
    expect(recorder.saves[0].build.lineage).toBeUndefined();
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys)).toEqual([`${ELF}:feature:choice.lineage.${HIGH_ELF}`]);
    // Counted once, on Origin: its badge and the view's total agree with the foot before Confirm.
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b4 open\b/));
    expect(screen.getAllByText("4 open")).toHaveLength(2);

    // Reopened, Origin draws the lineage done and its two choices to choose; answering them takes them off everywhere.
    await user.click(origin());
    const again = within(await screen.findByRole("form", { name: "Origin" }));
    expect(again.getByRole("button", { name: "Elf · Lineage" })).toHaveAccessibleDescription(/^Done High Elf/);
    expect(again.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();
    const skill = again.getByRole("button", { name: "High Elf · Skill proficiency" });
    expect(skill).toHaveAccessibleDescription(/^To choose/);
    await user.click(skill);
    await user.click(within(again.getByRole("region", { name: "High Elf · Skill proficiency" })).getByRole("button", { name: /^Arcana/ }));
    await user.click(again.getByRole("button", { name: "Spellcasting ability" }));
    await user.type(again.getByRole("textbox", { name: "Intelligence, Wisdom or Charisma" }), "Intelligence");
    expect(again.getByText("2 choices left blank: they stay open on this stop")).toBeVisible();
    await user.click(again.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    // The held lineage takes the answers: one request on its feature, no second High Elf and no lineage sent again.
    expect(recorder.saves[1].acquire).toEqual([expect.objectContaining({
      optionId: HIGH_ELF, featureId: expect.any(String),
      selections: [{ key: "skill-1", selections: [expect.objectContaining({ label: "Arcana" })] }, { key: "casting", selections: [expect.objectContaining({ label: "Intelligence" })] }],
    })]);
    await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b2 open\b/));
    expect(screen.getAllByText("2 open")).toHaveLength(2);
    // Reopened again, its answers read back done on Origin, where they were asked.
    await user.click(origin());
    const last = within(await screen.findByRole("form", { name: "Origin" }));
    expect(last.getByRole("button", { name: "High Elf · Skill proficiency" })).toHaveAccessibleDescription(/^Done Arcana/);
    expect(last.getByText("2 choices left blank: they stay open on this stop")).toBeVisible();
  });

  describe("P6-N1b: a High Elf's spellcasting ability, as the real catalog gives it", () => {
    /** As the 2024 High Elf reads to a player: its ability is a casting choice, its cantrip a spell choice, and a skill of its own. */
    const realHighElf: PcCatalogOptionDetail = { ...highElf, metadata: { spellSuggestions: [{ name: "Detect Magic", source: "XPHB", level: 3, mode: "innate" }] }, choices: [
      { kind: "ability", key: "spellcasting-ability", label: "Spellcasting ability", count: 1, context: "spellcasting",
        values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }] },
      { kind: "spell", key: "spells-1-known-1", label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, level: 1 },
      { kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "arcana", label: "Arcana" }, { value: "history", label: "History" }] },
    ] };
    const realOptions = () => [...catalogOptions(), elf, realHighElf];
    const languages = { training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish", "Dwarvish"] } };

    test("after Confirm it stays an Origin row, counted once in place of its spells line; answered there, the spells come with it", async () => {
      const user = userEvent.setup();
      const { recorder, stored } = renderTrack(confirmedElf(languages), createFakeCatalog({ options: realOptions() }).adapter, realOptions());
      await openBuild(user);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      await user.click(stop.getByRole("button", { name: "Elf · Lineage" }));
      await user.click(within(stop.getByRole("region", { name: "Elf · Lineage" })).getByRole("button", { name: /^High Elf/ }));
      // Elf's skill, the scores, and the lineage's ability, cantrip and skill.
      expect(stop.getByText("5 choices left blank: they stay open on this stop")).toBeVisible();
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].acquire?.flatMap(request => request.keys)).toEqual([`${ELF}:feature:choice.lineage.${HIGH_ELF}`]);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b5 open\b/));
      expect(screen.getAllByText("5 open")).toHaveLength(2);

      // Reopened, the ability is a row to choose; the spells it waits on are not a row of their own.
      await user.click(origin());
      const again = within(await screen.findByRole("form", { name: "Origin" }));
      const ability = again.getByRole("button", { name: "Spellcasting ability" });
      expect(ability).toHaveAccessibleDescription(/^To choose/);
      expect(again.queryByRole("button", { name: /High Elf spells/ })).not.toBeInTheDocument();
      expect(again.getByText("5 choices left blank: they stay open on this stop")).toBeVisible();
      await user.click(ability);
      await user.click(within(again.getByRole("region", { name: "Spellcasting ability" })).getByRole("button", { name: /^Intelligence/ }));
      expect(again.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();
      await user.click(again.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(2));
      // One request on the held lineage: the ability, and its spells with it.
      expect(recorder.saves[1].acquire).toEqual([expect.objectContaining({
        optionId: HIGH_ELF, featureId: expect.any(String), keys: [`${HIGH_ELF}:spellSource:own`],
        selections: [{ key: "spellcasting-ability", selections: [expect.objectContaining({ key: "int" })] }],
      })]);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b4 open\b/));
      expect(screen.getAllByText("4 open")).toHaveLength(2);
      // The spell source the answer made holds it.
      expect(stored.sheet?.build.spellSources.filter(source => source.origin.catalogId === HIGH_ELF)).toEqual([expect.objectContaining({ ability: "int" })]);
      await user.click(origin());
      const last = within(await screen.findByRole("form", { name: "Origin" }));
      expect(last.getByRole("button", { name: "Spellcasting ability" })).toHaveAccessibleDescription(/^Done Intelligence/);
      expect(last.getByText("4 choices left blank: they stay open on this stop")).toBeVisible();
    });

    const heldFeature = (answers: PcFeature["choices"] = []): PcFeature => ({
      id: "feature-high-elf" as PcFeatureId, name: "High Elf", category: "species", paragraphs: [], from: { ref: "species", choice: "lineage" },
      source: { name: "High Elf", book: "IRONVALE", catalogId: HIGH_ELF, catalogRevision: 1 },
      choices: [{ key: "spells-1-known-1", selections: [{ key: "1", label: "Fire Bolt", spellId: 1 }] }, { key: "skill-1", selections: [{ key: "arcana", label: "Arcana" }] }, ...answers],
    });
    /** Fire Bolt already in the lineage's own spell source, which has no ability: its cantrip has no attack and no DC. */
    const sourceWithoutAbility = (feature: PcFeature) => ({ id: "source-high-elf" as PcSpellSourceId, origin: feature.source, featureId: feature.id,
      spells: [{ id: "spell-fire-bolt" as PcSpell["id"], name: "Fire Bolt", level: 0, availability: "learned" as const }] });
    const brokenSheet = (feature: PcFeature) => confirmedElf({
      ...languages, features: [feature], spellSources: [sourceWithoutAbility(feature)], skills: { arcana: { rank: "proficient" } },
      species: { name: "Elf", catalogId: ELF, catalogRevision: 1, choices: [{ key: "lineage", selections: [{ key: `new-${HIGH_ELF}`, label: "High Elf", catalogId: HIGH_ELF }] }] },
    });

    /** Answers the open ability at Origin with Wisdom, then checks the stored sheet and a reload of it. */
    async function answerRepairs(sheet: PcSheet, gm: boolean) {
      const user = userEvent.setup();
      expect(sheet.calculated.spells.find(spell => spell.name === "Fire Bolt")).toMatchObject({ attack: undefined, dc: undefined });
      const catalog = () => createFakeCatalog({ gm, options: realOptions() }).adapter;
      const { recorder, stored, unmount } = renderTrack(sheet, catalog(), realOptions());
      await openBuild(user);
      // Elf's skill, the scores and the ability: the sum of the stops, and the rows Origin draws.
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
      expect(screen.getAllByText("3 open")).toHaveLength(2);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      expect(stop.getByText("3 choices left blank: they stay open on this stop")).toBeVisible();
      const ability = stop.getByRole("button", { name: "Spellcasting ability" });
      expect(ability).toHaveAccessibleDescription(/^To choose/);
      await user.click(ability);
      await user.click(within(stop.getByRole("region", { name: "Spellcasting ability" })).getByRole("button", { name: /^Wisdom/ }));
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      // The answer alone is sent: the spells are held already, and the server sets the ability on their source.
      expect(recorder.saves[0].acquire).toEqual([expect.objectContaining({ optionId: HIGH_ELF, featureId: "feature-high-elf", keys: [],
        selections: [{ key: "spellcasting-ability", selections: [expect.objectContaining({ key: "wis" })] }] })]);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b2 open\b/));
      // One source, its one cantrip, now with the ability: Fire Bolt has an attack and a DC.
      const saved = stored.sheet!;
      expect(saved.build.spellSources).toEqual([{ ...sourceWithoutAbility(heldFeature()), ability: "wis" }]);
      expect(saved.calculated.spells.find(spell => spell.name === "Fire Bolt")).toMatchObject({ ability: "wis", attack: expect.any(Number), dc: expect.any(Number) });
      expect(saved.build.features.find(feature => feature.id === "feature-high-elf")?.choices)
        .toContainEqual({ key: "spellcasting-ability", selections: [expect.objectContaining({ key: "wis" })] });

      // Reloaded, the row reads the answer back done and the count stays down.
      unmount();
      renderTrack(saved, catalog(), realOptions());
      await openBuild(user);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b2 open\b/));
      await user.click(origin());
      const again = within(await screen.findByRole("form", { name: "Origin" }));
      expect(again.getByRole("button", { name: "Spellcasting ability" })).toHaveAccessibleDescription(/^Done Wisdom/);
    }

    test.each([["GM", true], ["player", false]])("%s: with its spells added and no ability (the reported state), Origin counts the ability once, and its answer reaches the spell source", async (_, gm) => {
      await answerRepairs(brokenSheet(heldFeature()), gm);
    });

    test("an ability answered once that its spell source never took is open again, not Done, and answering it repairs the source", async () => {
      await answerRepairs(brokenSheet(heldFeature([{ key: "spellcasting-ability", selections: [{ key: "int", label: "Intelligence" }] }])), false);
    });
  });

  describe("P6-N2: a lineage hidden in the campaign after it was taken", () => {
    const DROW = 762;
    const drowName = "Elf – Drow Lineage";
    /** Drow, hidden from the campaign's players since it was taken; its own choice is a skill. */
    const drow: PcCatalogOptionDetail = {
      ...highElf, id: DROW, name: drowName, placement: { campaignId: 1, hidden: true },
      choices: [{ kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count: 1, values: [{ value: "stealth", label: "Stealth" }, { value: "deception", label: "Deception" }] }],
    };
    const drowElf: PcCatalogOptionDetail = {
      ...elf, references: [...elf.references, { relation: "variant", option: identity(drow) }],
      choices: elf.choices.map(choice => choice.kind === "lineage" ? { ...choice, options: [...choice.options, identity(drow)] } : choice),
    };
    const drowOptions = () => [...catalogOptions(), drowElf, highElf, drow];
    const languages = { training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish", "Dwarvish"] } };
    /** The Drow feature acquired for the Elf's lineage choice, as the server stores a lineage picked on its row, its own skill answered. */
    const heldDrow: PcFeature = { id: "feature-drow" as PcFeatureId, name: drowName, category: "species" as const, paragraphs: [],
      choices: [{ key: "skill-1", selections: [{ key: "stealth", label: "Stealth" }] }], from: { ref: "species", choice: "lineage" },
      source: { name: drowName, book: "IRONVALE", catalogId: DROW, catalogRevision: 1 } };
    const drowAnswer: PcFeatureChoice = { key: "lineage", selections: [{ key: `new-${DROW}`, label: drowName, catalogId: DROW }] };
    /**
     * The same feature and answer as a player's sheet read returns them: the server drops the link to an option the player
     * cannot see and keeps its name and book (`pcSheetView` `redactOrigin`, P6-N2).
     */
    const playersDrow: PcFeature = { ...heldDrow, source: { name: drowName, book: "IRONVALE" } };
    const playersAnswer: PcFeatureChoice = { key: "lineage", selections: [{ key: `new-${DROW}`, label: drowName }] };

    test.each([["GM", true, heldDrow, drowAnswer], ["player", false, playersDrow, playersAnswer]])("%s: the saved pick stays the lineage's answer, and the hidden lineage asks nothing", async (_, gm, held, answer) => {
      const user = userEvent.setup();
      const species = { name: "Elf", catalogId: ELF, catalogRevision: 1, choices: [answer] };
      const { recorder } = renderTrack(confirmedElf({ ...languages, species, features: [held], skills: { stealth: { rank: "proficient" } } }),
        createFakeCatalog({ gm, options: drowOptions() }).adapter, drowOptions());
      await openBuild(user);
      // Elf's skill and the scores: neither the held lineage nor its own skill is open.
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b2 open\b/));
      expect(screen.getAllByText("2 open")).toHaveLength(2);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      expect(stop.getByRole("button", { name: "Elf · Lineage" })).toHaveAccessibleDescription(/^Done Elf – Drow Lineage/);
      expect(stop.queryByText(/^Named earlier/)).not.toBeInTheDocument();
      expect(stop.queryByRole("button", { name: /Drow Lineage · Skill/ })).not.toBeInTheDocument();
      expect(stop.getByText("2 choices left blank: they stay open on this stop")).toBeVisible();
      // Answering Elf's skill saves nothing of the lineage: its feature and its answers stay as stored, and no request names it.
      await user.click(stop.getByRole("button", { name: "Elf · Skill proficiency" }));
      await user.click(within(stop.getByRole("region", { name: "Elf · Skill proficiency" })).getByRole("button", { name: /^Insight/ }));
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].build.species?.choices).toEqual([answer]);
      expect(recorder.saves[0].build.features).toEqual([held]);
      expect(recorder.saves[0].acquire?.some(request => request.optionId === DROW || request.featureId === held.id)).toBe(false);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b1 open\b/));
    });

    test("an open lineage choice's chooser does not offer the hidden one (P5c-R1)", async () => {
      const user = userEvent.setup();
      renderTrack(confirmedElf(languages), createFakeCatalog({ gm: true, options: drowOptions() }).adapter, drowOptions());
      await openBuild(user);
      await waitFor(() => expect(origin()).toHaveAccessibleDescription(/\b3 open\b/));
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      const lineage = within(stop.getByRole("listitem", { name: "Elf · Lineage" }));
      await user.click(lineage.getByRole("button", { name: "Elf · Lineage" }));
      const panel = within(stop.getByRole("region", { name: "Elf · Lineage" }));
      expect(panel.getByRole("button", { name: /^High Elf/ })).toBeVisible();
      expect(panel.queryByRole("button", { name: /Drow/ })).not.toBeInTheDocument();
    });
  });

  describe("10cut-R1: a lineage is held once, as the feature its species' choice gave", () => {
    const languages = { training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish", "Dwarvish"] } };

    test("a typed Elf with a typed Wood Elf, linked to the Compendium Elf and its lineage answered at Origin, holds High Elf alone", async () => {
      const user = userEvent.setup();
      const { recorder } = renderTrack(confirmedElf({ ...languages, species: { name: "Elf" }, lineage: "Wood Elf" }), createFakeCatalog({ options: options() }).adapter, options());
      await user.click(await screen.findByRole("button", { name: /custom/ }));
      const list = await screen.findByRole("region", { name: "Custom choices" });
      await user.click(within(list).getByRole("button", { name: "Link to a Compendium entry for Species: Elf (typed)" }));
      const picker = within(await screen.findByRole("dialog", { name: "Link species to the Compendium" }));
      await user.click(await picker.findByRole("option", { name: /^Elf\b/ }));
      await user.click(await picker.findByRole("button", { name: "Select Elf" }));
      const plan = within(await screen.findByRole("dialog", { name: "Link species to the Compendium" }));
      await user.click(await plan.findByRole("button", { name: "Link and confirm" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      // The Elf asks its lineage as a choice: the typed name goes with the typed species.
      expect(recorder.saves[0].build.species).toMatchObject({ catalogId: ELF });
      expect(recorder.saves[0].build.lineage).toBeUndefined();

      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      await user.click(stop.getByRole("button", { name: "Elf · Lineage" }));
      await user.click(within(stop.getByRole("region", { name: "Elf · Lineage" })).getByRole("button", { name: /^High Elf/ }));
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(2));
      expect(recorder.saves[1].build.lineage).toBeUndefined();
      expect(recorder.saves[1].acquire?.flatMap(request => request.keys)).toContain(`${ELF}:feature:choice.lineage.${HIGH_ELF}`);
    });

    test("a linked Elf still holding a name typed before its lineage choice existed drops it when Origin answers the choice", async () => {
      const user = userEvent.setup();
      const { recorder } = renderTrack(confirmedElf({ ...languages, lineage: "Wood Elf" }), createFakeCatalog({ options: options() }).adapter, options());
      await openBuild(user);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      await user.click(stop.getByRole("button", { name: "Elf · Lineage" }));
      await user.click(within(stop.getByRole("region", { name: "Elf · Lineage" })).getByRole("button", { name: /^High Elf/ }));
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].build.lineage).toBeUndefined();
      expect(recorder.saves[0].acquire?.flatMap(request => request.keys)).toEqual([`${ELF}:feature:choice.lineage.${HIGH_ELF}`]);
    });

    test("a player whose Elf is hidden is not asked for a lineage beside the High Elf the build holds", async () => {
      const user = userEvent.setup();
      // As a player reads it: the species' link dropped, its stored answer kept without the hidden link (`pcSheetView`).
      const species = { name: "Elf", choices: [{ key: "lineage", selections: [{ key: `new-${HIGH_ELF}`, label: "High Elf", catalogId: HIGH_ELF }] }] };
      const heldHighElf: PcFeature = { id: "feature-high-elf" as PcFeatureId, name: "High Elf", category: "species", paragraphs: [], choices: [],
        from: { ref: "species", choice: "lineage" }, source: { name: "High Elf", book: "IRONVALE", catalogId: HIGH_ELF, catalogRevision: 1 } };
      const gift: PcFeature = { ...heldHighElf, id: "gift" as PcFeatureId, name: "Duskborn",
        from: { ref: "species", choice: "kin-gift" }, source: { name: "Duskborn" } };
      species.choices.unshift({ key: "kin-gift", selections: [{ key: "new-77", label: "Duskborn", catalogId: 77 }] });
      const sheet = { ...confirmedElf({ ...languages, species, features: [gift, heldHighElf] }), lineageFeatureId: heldHighElf.id };
      renderTrack(sheet, createFakeCatalog({ gm: false, options: options() }).adapter, options());
      await openBuild(user);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      const speciesRow = stop.getByRole("button", { name: "Species" });
      expect(speciesRow).toHaveAccessibleDescription(/Elf · High Elf/);
      await user.click(speciesRow);
      expect(stop.queryByRole("group", { name: "Lineage" })).not.toBeInTheDocument();
      expect(stop.queryByRole("textbox", { name: "Lineage" })).not.toBeInTheDocument();
    });

    test("10cut-A5: a player's hidden species without a lineage choice keeps its named lineage when Languages is saved, though a catalog pick it gave reads as one", async () => {
      const user = userEvent.setup();
      // A homebrew species with no lineage choice, its lineage named (N18), and a generic catalog choice answered with
      // another species: the feature that gave is a species-category one from `ref: "species"`. The GM hid the species.
      const species = { name: "Wildkin", choices: [{ key: "kin-gift", selections: [{ key: "new-77", label: "Duskborn" }] }] };
      const gift: PcFeature = { id: "feature-duskborn" as PcFeatureId, name: "Duskborn", category: "species", paragraphs: [], choices: [],
        from: { ref: "species", choice: "kin-gift" }, source: { name: "Duskborn", book: "IRONVALE" } };
      const { recorder } = renderTrack(
        confirmedElf({ training: { ...runeguardTamsin.build.training, languages: ["Common", "Elvish"] }, species, lineage: "Moonshadow", features: [gift] }),
        createFakeCatalog({ gm: false, options: options() }).adapter, options(),
      );
      await openBuild(user);
      await user.click(origin());
      const stop = within(await screen.findByRole("form", { name: "Origin" }));
      expect(stop.getByRole("button", { name: "Species" })).toHaveAccessibleDescription(/Wildkin · Moonshadow/);
      await user.click(stop.getByRole("button", { name: "Species" }));
      expect(stop.queryByRole("textbox", { name: "Lineage" })).not.toBeInTheDocument();
      await user.click(stop.getByRole("button", { name: "Languages" }));
      await user.click(stop.getByRole("button", { name: /^Dwarvish/ }));
      await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
      await waitFor(() => expect(recorder.saves).toHaveLength(1));
      expect(recorder.saves[0].build.training.languages).toEqual(["Common", "Elvish", "Dwarvish"]);
      expect(recorder.saves[0].build.lineage).toBe("Moonshadow");
    });
  });

  test("P6-N4: beside the rows, the Background panel is named by its row without a heading that repeats it; other panels keep theirs", async () => {
    const user = userEvent.setup();
    renderTrack(confirmedElf({ background: undefined }), createFakeCatalog({ options: options() }).adapter, options());
    await openBuild(user);
    await user.click(origin());
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    await user.click(stop.getByRole("button", { name: "Background" }));
    const panel = stop.getByRole("region", { name: "Background" });
    expect(within(panel).queryByRole("heading")).not.toBeInTheDocument();
    expect(stop.queryAllByRole("heading", { name: "Background" })).toHaveLength(0);
    await user.click(stop.getByRole("button", { name: "Languages" }));
    expect(within(stop.getByRole("region", { name: "Languages" })).getByRole("heading", { level: 4, name: "Languages" })).toBeVisible();
  });

});

// Step 05: the XPHB Battle Master as the import gives it, written out by hand. The subclass asks Maneuvers (MV:B) 3 at
// Fighter 3 and 2 at 7; its Maneuver Options names the maneuvers as mentions and asks nothing.
describe("a Battle Master's maneuvers are one decision (05)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const base = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail =>
    ({ source: "XPHB", origin: "imported", revision: 1, sections: [{ text: `${detail.name}.` }], metadata: {}, choices: [], references: [], ...detail });
  const fighter = base({ id: 760, kind: "class", name: "Fighter", metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 10 } } });
  const maneuvers = ["Ambush", "Parry", "Rally", "Riposte", "Trip Attack"].map((name, index) => base({ id: 761 + index, kind: "optionalFeature", name, families: ["MV:B"] }));
  const listed = base({ id: 766, kind: "subclassFeature", name: "Maneuver Options", level: 3,
    references: maneuvers.map(target => ({ relation: "mention" as const, option: identity(target) })) });
  const combat = base({ id: 767, kind: "subclassFeature", name: "Combat Superiority", level: 3 });
  const heading = base({ id: 768, kind: "subclassFeature", name: "Battle Master", level: 3,
    references: [combat, listed].map(child => ({ relation: "feature" as const, option: identity(child) })) });
  const master = base({ id: 771, kind: "subclass", name: "Battle Master", level: 3, parent: identity(fighter),
    references: [{ relation: "progression", option: identity(heading), level: 3 }],
    choices: [[3, 3], [7, 2]].map(([level, count]) =>
      ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Maneuvers", count, filter: { families: ["MV:B"] }, level })) });
  const options = [fighter, ...maneuvers, listed, combat, heading, master];
  const byId = new Map(options.map(option => [option.id, option]));

  /** Fighter 3 who has just switched to Battle Master: its features are held, its maneuvers not yet chosen. */
  function switched(): PcSheet {
    const { build: start, entity } = runeguardTamsin;
    let build: PcSheet["build"] = {
      ...withFinishedOrigin(start), startingClassId: FIGHTER, features: [], spellSources: [], pools: [],
      classes: [{ id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(master), level: 3, hitDie: 10 as const }],
      levels: [1, 2, 3].map(level => ({ level, classId: FIGHTER, spells: [], hp: { method: "average" as const, value: 6 } })),
    };
    for (const option of [master, heading, combat, listed]) {
      const keys = resolveAcquirePlan(option, { build, entity, classId: FIGHTER, characterLevel: 3 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      // Each call numbers its new IDs from one: keep them apart.
      build = acquireAsServer(build, entity, [{ optionId: option.id, classId: FIGHTER, keys }], byId);
      build = { ...build, features: build.features.map(feature => feature.id.startsWith("saved-") ? { ...feature, id: `held-${option.id}-${feature.id}` as PcFeatureId } : feature) };
    }
    return reprojectSheet(runeguardTamsin, { entity: { ...entity, templateId: ++nextId }, build });
  }

  test("Level 3 asks Maneuvers once; Ambush, Parry and Rally save as three held maneuvers and a reload asks nothing more", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options }).adapter;
    const first = renderTrack(switched(), catalog, options);
    expect(await screen.findByRole("button", { name: "1 open" })).toBeVisible();
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    expect(stop.queryByRole("button", { name: "Choose features" })).toBeNull();
    // Maneuver Options is listed with its text, never as a decision of its own.
    expect(stop.getByRole("button", { name: "Maneuver Options" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(stop.queryByRole("button", { name: "Maneuver Options", description: /Open|Done|of \d/ })).toBeNull();
    await user.click(stop.getByRole("button", { name: "Maneuvers" }));
    const panel = within(stop.getByRole("region", { name: "Maneuvers" }));
    for (const name of ["Ambush", "Parry", "Rally"]) await user.click(await panel.findByRole("checkbox", { name: new RegExp(name) }));
    expect(stop.getByRole("button", { name: "Maneuvers" })).toHaveAccessibleDescription("Done Ambush, Parry, Rally · 3 of 3");
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(first.stored.sheet).toBeDefined());
    const saved = first.stored.sheet!;
    expect(saved.build.features.filter(feature => feature.source.catalogId !== undefined && maneuvers.some(target => target.id === feature.source.catalogId))
      .map(feature => [feature.name, feature.from?.choice])).toEqual(["Ambush", "Parry", "Rally"].map(name => [name, "optionalfeatureProgression-1-3"]));
    first.unmount();

    // The reload: nothing is open, and Level 3 reads its one decision back.
    renderTrack(saved, catalog, options);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 3" }));
    const reloaded = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    expect(reloaded.getByRole("button", { name: "Maneuvers" })).toHaveAccessibleDescription("Done Ambush, Parry, Rally");
    expect(reloaded.queryByRole("button", { name: "Choose features" })).toBeNull();
    expect(track().getByRole("button", { name: "Level 3" })).not.toHaveAccessibleDescription(/open/);
    expect(screen.queryByText(/\d+ open/)).toBeNull();
  });
});

// 05-R4/R5/R6: the 2014 Way of the Four Elements as the import gives it, written out by hand. Elemental Attunement is a
// level-3 grant; each free discipline (3, 6) is the live ED family, which the stops offer less the granted Attunement:
// a homebrew discipline added after the import is offered, one hidden from players is not.
describe("a Way of the Four Elements free discipline at the finished and open stops (05)", () => {
  const MONK = "monk" as PcClassId;
  const base = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail =>
    ({ source: "PHB", origin: "imported", revision: 1, sections: [{ text: `${detail.name}.` }], metadata: {}, choices: [], references: [], ...detail });
  const monk = base({ id: 780, kind: "class", name: "Monk", metadata: { subclassEntryLevel: 3, hitDie: { count: 1, faces: 8 } } });
  const discipline = (id: number, name: string, patch: Partial<PcCatalogOptionDetail> = {}) => base({ id, kind: "optionalFeature", name, families: ["ED"], ...patch });
  const [attunement, fangs, whip] = ["Elemental Attunement", "Fangs of the Fire Snake", "Water Whip"].map((name, index) => discipline(781 + index, name));
  const mist = discipline(784, "Mist Stance", { source: "homebrew", origin: "homebrew" });
  const gong = discipline(785, "Gong of the Summit", { placement: { campaignId: 1, hidden: true } });
  const tradition = base({ id: 786, kind: "subclass", name: "Way of the Four Elements", level: 3, parent: identity(monk),
    references: [{ relation: "grant", option: { ...identity(attunement), families: ["ED"] }, level: 3 }],
    choices: [3, 6].map(level => ({ kind: "optionalFeature" as const, key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level })) });
  const options = [monk, attunement, fangs, whip, mist, gong, tradition];
  const byId = new Map(options.map(option => [option.id, option]));
  const held = (sheet: PcSheet) => sheet.build.features.filter(feature => [attunement, fangs, whip, mist].some(target => target.id === feature.source.catalogId))
    .map(feature => [feature.name, feature.from?.choice ?? "granted"]);

  /** Monk at `level` holding the tradition and its granted Attunement, with `at3` as its level-3 discipline when given. */
  function monkSheet(level: number, at3?: PcCatalogOptionDetail): PcSheet {
    const { build: start, entity } = runeguardTamsin;
    const current: PcSheet["build"] = {
      ...withFinishedOrigin(start), startingClassId: MONK, features: [], spellSources: [], pools: [],
      classes: [{ id: MONK, origin: pcBuildOrigin(monk), subclass: pcBuildOrigin(tradition), level, hitDie: 8 as const }],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: MONK, spells: [], hp: { method: "average" as const, value: 5 } })),
    };
    const selections = at3 ? [{ key: "optionalfeatureProgression-1-3", selections: [{ key: `new-${at3.id}`, label: at3.name, catalogId: at3.id }] }] : undefined;
    const keys = resolveAcquirePlan(tradition, { build: current, entity, classId: MONK, characterLevel: level, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    const build = acquireAsServer(current, entity, [{ optionId: tradition.id, classId: MONK, keys, ...(selections ? { selections } : {}) }], byId);
    return reprojectSheet(runeguardTamsin, { entity: { ...entity, templateId: ++nextId }, build });
  }
  const offered = async (panel: ReturnType<typeof within>) => {
    await panel.findByRole("checkbox", { name: /Mist Stance/ });
    return panel.getAllByRole("checkbox").map((box: HTMLElement) => box.getAttribute("aria-label")).sort();
  };

  test("the finished Level 3 stop offers the family without Attunement, saves the homebrew pick, and a reload asks nothing", async () => {
    const user = userEvent.setup();
    const catalog = createFakeCatalog({ options }).adapter;
    const first = renderTrack(monkSheet(3), catalog, options);
    const stop = await openOn(user, /^Level 3/, /^Finished Level 3/);
    await user.click(stop.getByRole("button", { name: "Elemental Disciplines" }));
    const panel = within(stop.getByRole("region", { name: "Elemental Disciplines" }));
    expect(await offered(panel)).toEqual(["Fangs of the Fire Snake", "Mist Stance", "Water Whip"]);
    await user.click(panel.getByRole("checkbox", { name: /Mist Stance/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(first.stored.sheet).toBeDefined());
    const saved = first.stored.sheet!;
    expect(held(saved)).toEqual([["Elemental Attunement", "granted"], ["Mist Stance", "optionalfeatureProgression-1-3"]]);
    first.unmount();

    renderTrack(saved, catalog, options);
    await openBuild(user);
    expect(track().getByRole("button", { name: "Level 3" })).not.toHaveAccessibleDescription(/open/);
    expect(screen.queryByText(/\d+ open/)).toBeNull();
  });

  test("the open Level 6 stop asks its own discipline, offers the homebrew one without Attunement, and sends it as the level-6 answer", async () => {
    const user = userEvent.setup();
    const { recorder } = renderTrack(withGrantedLevel(monkSheet(5, fangs), 6), createFakeCatalog({ options }).adapter, options);
    const stop = await openOn(user, /^Level 6/, "Level 6");
    await user.click(stop.getByRole("button", { name: "Elemental Disciplines" }));
    const panel = within(stop.getByRole("region", { name: "Elemental Disciplines" }));
    expect(await offered(panel)).not.toContain("Elemental Attunement");
    expect(await offered(panel)).not.toContain("Gong of the Summit");
    await user.click(panel.getByRole("checkbox", { name: /Mist Stance/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 6" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.flatMap(request => request.selections ?? []).filter(answer => answer.key.startsWith("optionalfeatureProgression")))
      .toEqual([{ key: "optionalfeatureProgression-1-6", selections: [expect.objectContaining({ label: "Mist Stance", catalogId: mist.id })] }]);
  });
});

describe("a held feature's typed training choice on its finished stop (09-R6)", () => {
  const FIELD_KIT = 301;
  const fieldKit: PcCatalogOptionDetail = {
    ...runeWard, id: FIELD_KIT, kind: "subclassFeature", name: "Field Kit", level: 2,
    choices: [{ kind: "manual", key: "tools", label: "Field tools", text: "Name two tools.", training: { kind: "tool", count: 2 } }],
  };
  const options = () => [...catalogOptions(), fieldKit];
  const withKit = (choices: PcFeature["choices"] = []) => {
    const sheet = tracked();
    return reprojectSheet(sheet, { build: { ...sheet.build, features: [...sheet.build.features, {
      id: "feature-field-kit" as PcFeatureId, name: "Field Kit", source: { name: "Field Kit", book: "IRONVALE", catalogId: FIELD_KIT, catalogRevision: 1 },
      category: "subclass", level: 2, acquiredAtLevel: 2, classId, choices, paragraphs: [],
    }] } });
  };
  const level2 = async (user: User) => {
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    return within(await screen.findByRole("form", { name: "Finished Level 2" }));
  };

  test("an unanswered one is asked with its text box, never ticked Done, and a typed answer closes it only at its count", async () => {
    const user = userEvent.setup();
    const { recorder, stored } = renderTrack(withKit(), createFakeCatalog({ options: options() }).adapter, options());
    const stop = await level2(user);
    await user.click(stop.getByRole("button", { name: "Field tools" }));
    const panel = within(stop.getByRole("region", { name: "Field tools" }));
    expect(panel.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.type(panel.getByRole("textbox"), "Horn");
    expect(stop.getByRole("button", { name: "Field tools" })).toHaveAccessibleDescription(/^To choose Horn · 1 of 2/);
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([expect.objectContaining({
      optionId: FIELD_KIT, featureId: "feature-field-kit", selections: [{ key: "tools", selections: [{ key: "horn", label: "Horn" }] }],
    })]);
    // Half answered: the build has Horn and never a tool named Done, and the question is still open and editable.
    expect(stored.sheet?.build.training.tools).toEqual(expect.arrayContaining(["Horn"]));
    expect(stored.sheet?.build.training.tools).not.toContain("Done");
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const again = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    expect(again.getByRole("button", { name: "Field tools" })).toHaveAccessibleDescription(/^To choose Horn · 1 of 2/);
    await user.click(again.getByRole("button", { name: "Field tools" }));
    const reopened = within(again.getByRole("region", { name: "Field tools" }));
    expect(reopened.getByRole("textbox")).toHaveValue("Horn");
    await user.type(reopened.getByRole("textbox"), "{Enter}horn{Enter}Viol");
    expect(again.getByRole("button", { name: "Field tools" })).toHaveAccessibleDescription(/^Done Horn, Viol · 2 of 2/);
    await user.click(again.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].acquire?.[0].keys).toEqual([`${FIELD_KIT}:training:choice.tools.viol`]);
    expect(stored.sheet?.build.training.tools).toEqual(expect.arrayContaining(["Horn", "Viol"]));
    expect(stored.sheet?.build.training.tools).not.toContain("Done");
  });

  test("a stored one-value answer to a two-value question stays open on reload", async () => {
    const user = userEvent.setup();
    renderTrack(withKit([{ key: "tools", selections: [{ key: "horn", label: "Horn" }] }]), createFakeCatalog({ options: options() }).adapter, options());
    const stop = await level2(user);
    expect(stop.getByRole("button", { name: "Field tools" })).toHaveAccessibleDescription(/^To choose Horn · 1 of 2/);
  });

  test("its substitute offers no save the character already holds, as the editors do", async () => {
    const user = userEvent.setup();
    const IRON_MIND = 302;
    const save = (key: string, label: string) => ({ category: "save" as const, value: `save:${key}`, label, eligibility: "untrained" as const });
    const ironMind: PcCatalogOptionDetail = {
      ...runeWard, id: IRON_MIND, kind: "subclassFeature", name: "Iron Mind", level: 2,
      metadata: { proficiencies: [{ kind: "save", value: "wis", label: "Wisdom", source: "XPHB", grantId: "save-wis" }] },
      choices: [{ kind: "proficiency", key: "instead", label: "Instead of Wisdom", count: 1, substituteFor: "save-wis", values: [save("int", "Intelligence"), save("cha", "Charisma")] }],
    };
    const all = [...catalogOptions(), ironMind];
    const sheet = tracked();
    const held = reprojectSheet(sheet, { build: { ...sheet.build, saves: { ...sheet.build.saves, wis: { rank: "proficient" }, int: { rank: "proficient" } }, features: [...sheet.build.features, {
      id: "feature-iron-mind" as PcFeatureId, name: "Iron Mind", source: { name: "Iron Mind", book: "IRONVALE", catalogId: IRON_MIND, catalogRevision: 1, applied: ["prior.save:wis"] },
      category: "subclass", level: 2, acquiredAtLevel: 2, classId, choices: [], paragraphs: [],
    }] } });
    renderTrack(held, createFakeCatalog({ options: all }).adapter, all);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    await user.click(stop.getByRole("button", { name: /^Instead of Wisdom/ }));
    const panel = within(stop.getByRole("region", { name: /Instead of Wisdom/ }));
    expect(panel.getByRole("button", { name: /^Intelligence/ })).toBeDisabled();
    expect(panel.getByRole("button", { name: /^Intelligence/ })).toHaveTextContent(/Already proficient/);
    expect(panel.getByRole("button", { name: /^Charisma/ })).toBeEnabled();
  });

  test("a kept substitute whose trigger is gone is an open row on its stop, unchanged and not replaceable (09-R3)", async () => {
    const user = userEvent.setup();
    const LUTHIER = 303;
    const tool = (key: string, label: string) => ({ category: "tool" as const, value: `tool:${key}`, label, eligibility: "untrained" as const });
    const luthier: PcCatalogOptionDetail = {
      ...runeWard, id: LUTHIER, kind: "subclassFeature", name: "Luthier", level: 2,
      metadata: { proficiencies: [{ kind: "tool", value: "lute", label: "Lute", source: "XPHB", grantId: "tool-lute" }] },
      choices: [{ kind: "proficiency", key: "instead", label: "Instead of Lute", count: 1, substituteFor: "tool-lute", values: [tool("harp", "Harp"), tool("fife", "Fife")] }],
    };
    const all = [...catalogOptions(), luthier];
    const sheet = tracked();
    const held = (tools: string[]) => reprojectSheet(sheet, { build: { ...sheet.build, training: { ...sheet.build.training, tools }, features: [...sheet.build.features, {
      id: "feature-luthier" as PcFeatureId, name: "Luthier", source: { name: "Luthier", book: "IRONVALE", catalogId: LUTHIER, catalogRevision: 1 },
      category: "subclass", level: 2, acquiredAtLevel: 2, classId, choices: [{ key: "instead", selections: [{ key: "tool:harp", label: "Harp" }] }], paragraphs: [],
    }] } });
    const first = renderTrack(held(["Harp"]), createFakeCatalog({ options: all }).adapter, all);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    const rowOf = stop.getByRole("button", { name: /^Instead of Lute/ });
    expect(rowOf).toHaveAccessibleDescription(/^To choose Harp · Needs review/);
    await user.click(rowOf);
    const panel = within(stop.getByRole("region", { name: /Instead of Lute/ }));
    expect(panel.getByRole("button", { name: /^Harp/ })).toHaveAttribute("aria-pressed", "true");
    expect(panel.getByRole("button", { name: /^Fife/ })).toBeDisabled();
    first.unmount();

    // Holding Lute again restores normal editing and the row reads done.
    renderTrack(held(["Lute", "Harp"]), createFakeCatalog({ options: all }).adapter, all);
    await openBuild(user);
    expect(screen.queryByText(/Needs review/)).not.toBeInTheDocument();
    // Regained, the saved Harp answers its row: the training it gave does not reopen it.
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const regained = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    expect(regained.queryByRole("button", { name: /^Instead of Lute/, description: /^To choose/ })).not.toBeInTheDocument();
  });
});

// catalog-effects-gaps 09 (design §5): weapon mastery awards are finite choices on the class origin by award key, and on a
// feat's feature. Every award offers the whole vocabulary less the kinds the character's other awards hold.
describe("weapon mastery at its stops (09)", () => {
  const FIGHTER = "fighter" as PcClassId;
  const KINDS = ["Longsword", "Javelin", "Greatsword", "Longbow", "Maul", "Handaxe", "Glaive"].map(label => ({ label, value: `weapon:${label.toLowerCase()}` }));
  const award = (level: number | undefined, count: number, key = `weapon-mastery-${level}`): PcCatalogChoice =>
    ({ kind: "proficiency", mastery: true, key, label: "Weapon Mastery", count, values: KINDS, ...(level !== undefined ? { level } : {}) });
  const base = (detail: Pick<PcCatalogOptionDetail, "id" | "kind" | "name"> & Partial<PcCatalogOptionDetail>): PcCatalogOptionDetail =>
    ({ source: "XPHB", origin: "imported", revision: 1, sections: [{ text: `${detail.name}.` }], metadata: {}, choices: [], references: [], ...detail });
  const fighter = base({ id: 950, kind: "class", name: "Fighter", metadata: { hitDie: { count: 1, faces: 10 } },
    choices: [award(1, 3), award(4, 1), award(10, 1)] });
  const options = [fighter];
  const picks = (...labels: string[]) => labels.map(label => ({ key: `weapon:${label.toLowerCase()}`, label }));

  /** Fighter `level` holding Longsword, Javelin and Greatsword from level 1, with a record for each level. */
  function brakka(level: number, more: PcFeatureChoice[] = []): PcSheet {
    const { build: start, entity } = runeguardTamsin;
    const origin = { ...pcBuildOrigin(fighter), choices: [{ key: "weapon-mastery-1", selections: picks("Longsword", "Javelin", "Greatsword") }, ...more] };
    return reprojectSheet(runeguardTamsin, { entity: { ...entity, templateId: ++nextId }, build: {
      ...withFinishedOrigin(start), startingClassId: FIGHTER, features: [], spellSources: [], pools: [],
      classes: [{ id: FIGHTER, origin, level, hitDie: 10 as const }],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: FIGHTER, spells: [], hp: { method: "average" as const, value: 6 } })),
    } });
  }
  /** The kinds a mastery chooser offers, with the ones it shows but will not take. */
  const chips = (panel: ReturnType<typeof within>) => within(panel.getByRole("list", { name: "Weapon Mastery" })).getAllByRole("button")
    .map(chip => (chip as HTMLButtonElement).disabled ? `${chip.textContent} (off)` : chip.textContent);

  test("the Level 4 stop offers one kind less the three held at 1, sends it as the class's level 4 answer and adds no training", async () => {
    const user = userEvent.setup();
    const sheet = withGrantedLevel(brakka(3), 4);
    const { recorder } = renderTrack(sheet, createFakeCatalog({ options }).adapter, options);
    const stop = await openOn(user, /^Level 4/, "Level 4");
    expect(stop.getByRole("button", { name: "Weapon Mastery" })).toHaveAccessibleDescription(/Not chosen/);
    await user.click(stop.getByRole("button", { name: "Weapon Mastery" }));
    const panel = within(stop.getByRole("region", { name: "Weapon Mastery" }));
    // Weapon training neither blocks a kind nor is given by one: only the three held at level 1 are left out.
    expect(chips(panel)).toEqual(["Longbow", "Maul", "Handaxe", "Glaive"]);
    await user.click(panel.getByRole("button", { name: "Longbow" }));
    expect(stop.getByRole("button", { name: "Weapon Mastery" })).toHaveAccessibleDescription("Done Longbow");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const answers = recorder.saves[0].acquire?.filter(request => request.optionId === fighter.id).flatMap(request => request.selections ?? []);
    expect(answers).toEqual([{ key: "weapon-mastery-4", selections: [expect.objectContaining({ key: "weapon:longbow", label: "Longbow" })] }]);
    // No plan line comes from a mastery pick, and the level record names no spell.
    expect(recorder.saves[0].acquire?.flatMap(request => request.keys).filter(key => key.includes("weapon-mastery"))).toEqual([]);
    expect(recorder.saves[0].build.training).toEqual(sheet.build.training);
  });

  test("after a reload each award reads its kinds on its own stop, and Level 1 is changed in place without touching Level 4's pick", async () => {
    const user = userEvent.setup();
    const sheet = brakka(4, [{ key: "weapon-mastery-4", selections: picks("Longbow") }]);
    const view = renderTrack(sheet, createFakeCatalog({ options }).adapter, options);
    await openBuild(user);
    expect(track().getByRole("button", { name: "Level 4" })).not.toHaveAccessibleDescription(/open/);
    const four = await openOn(user, "Level 4", "Finished Level 4");
    expect(four.getByRole("button", { name: "Weapon Mastery" })).toHaveAccessibleDescription("Done Longbow");
    const one = await openOn(user, "Level 1", "Finished Level 1");
    expect(one.getByRole("button", { name: "Weapon Mastery" })).toHaveAccessibleDescription("Done Longsword, Javelin, Greatsword");
    await user.click(one.getByRole("button", { name: "Weapon Mastery" }));
    const panel = within(one.getByRole("region", { name: "Weapon Mastery" }));
    // Level 4's Longbow is not offered to Level 1; Level 1's own picks are, pressed, and the rest wait for one to go.
    expect(chips(panel)).toEqual(["Longsword", "Javelin", "Greatsword", "Maul (off)", "Handaxe (off)", "Glaive (off)"]);
    await user.click(panel.getByRole("button", { name: "Greatsword" }));
    await user.click(panel.getByRole("button", { name: "Maul" }));
    await user.click(one.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(view.stored.sheet).toBeDefined());
    expect(view.stored.sheet!.build.classes[0].origin.choices).toEqual([
      { key: "weapon-mastery-1", selections: [expect.objectContaining({ key: "weapon:longsword" }), expect.objectContaining({ key: "weapon:javelin" }), expect.objectContaining({ key: "weapon:maul" })] },
      { key: "weapon-mastery-4", selections: picks("Longbow") },
    ]);
    expect(view.stored.sheet!.build.training).toEqual(sheet.build.training);
  });

  test("the Weapon Master feat taken at Fighter 4 asks one kind beside its increase; it and the class's award leave out each other's pick", async () => {
    const user = userEvent.setup();
    const idOf = ({ id, kind, name, source, origin }: PcCatalogOptionDetail) => ({ id, kind, name, source, origin });
    const asiFeat = base({ id: 952, kind: "feat", name: "Ability Score Improvement", families: ["G"] });
    const weaponMaster = base({ id: 953, kind: "feat", name: "Weapon Master", families: ["G"], choices: [
      { kind: "ability", key: "ability-1", label: "Ability score increase", count: 1, amount: 1, values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }] },
      award(undefined, 1, "weapon-mastery"),
    ] });
    const asiFeature = base({ id: 951, kind: "classFeature", name: "Ability Score Improvement", level: 4, references: [{ relation: "mention", option: idOf(asiFeat) }] });
    const withAsi = { ...fighter, references: [{ relation: "progression" as const, option: idOf(asiFeature), level: 4 }] };
    const all = [withAsi, asiFeature, asiFeat, weaponMaster];
    const catalog = createFakeCatalog({ options: all }).adapter;
    catalog.useEligible = request => {
      const rows = all.filter(option => option.kind === "feat" && (!request.ids || request.ids.includes(option.id)));
      return { status: "ready", retry: () => {}, data: { rows, offset: 0, limit: 25, total: rows.length, unmetHidden: false, unmetIds: [] } };
    };
    const { recorder } = renderTrack(withGrantedLevel(brakka(3), 4), catalog, all);
    const stop = await openOn(user, /^Level 4/, "Level 4");
    await user.click(within(stop.getByRole("listitem", { name: "Choose a feat" })).getByRole("button", { name: "Change…" }));
    const picker = within((await stop.findAllByRole("region", { name: "Choose a feat" })).at(-1)!);
    await user.click(await picker.findByRole("option", { name: /^Weapon Master\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Weapon Master" }));
    const [classAward, featAward] = await stop.findAllByRole("button", { name: /^Weapon Mastery/ });
    const panelOf = async (button: HTMLElement) => {
      await user.click(button);
      // One workspace is open at a time.
      return within(stop.getByRole("region", { name: /^(Weapon Mastery|Ability score increase)/ }));
    };
    // The feat's pick first: the class's award, asked before it, leaves it out too.
    let panel = await panelOf(featAward);
    expect(chips(panel)).toEqual(["Longbow", "Maul", "Handaxe", "Glaive"]);
    await user.click(panel.getByRole("button", { name: "Glaive" }));
    panel = await panelOf(classAward);
    expect(chips(panel)).toEqual(["Longbow", "Maul", "Handaxe"]);
    await user.click(panel.getByRole("button", { name: "Longbow" }));
    panel = await panelOf(featAward);
    // With one to choose, pressing another switches: the class's Longbow is left out.
    expect(chips(panel)).toEqual(["Maul", "Handaxe", "Glaive"]);
    await user.click(await panelOf(stop.getByRole("button", { name: /^Ability score increase/ })).then(region => region.getByRole("button", { name: /Strength/ })));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const answers = recorder.saves[0].acquire?.flatMap(request => (request.selections ?? []).map(answer => [request.optionId, answer.key, answer.selections.map(pick => pick.key)]));
    expect(answers).toEqual(expect.arrayContaining([[fighter.id, "weapon-mastery-4", ["weapon:longbow"]], [weaponMaster.id, "weapon-mastery", ["weapon:glaive"]]]));
    expect(recorder.saves[0].build.training).toEqual(brakka(3).build.training);
  });

  // 09-R3: a feat's award is judged as its plan judges it, by distinct offered kinds, not by any stored pick.
  test("a homebrew feat's partial award reopens on its stop with its pick, and is finished there with the whole answer", async () => {
    const user = userEvent.setup();
    const bladesmith = base({ id: 954, kind: "feat", name: "Bladesmith", origin: "homebrew", choices: [award(undefined, 2, "weapon-mastery")] });
    const all = [fighter, bladesmith];
    const sheet = brakka(4, [{ key: "weapon-mastery-4", selections: picks("Longbow") }]);
    const feat: PcFeature = { id: "feature-bladesmith" as PcFeatureId, name: "Bladesmith", source: { name: "Bladesmith", catalogId: bladesmith.id }, category: "feat",
      acquiredAtLevel: 4, choices: [{ key: "weapon-mastery", selections: picks("Maul") }], paragraphs: [] };
    const partial = reprojectSheet(sheet, { build: { ...sheet.build, features: [feat] } });
    const view = renderTrack(partial, createFakeCatalog({ options: all }).adapter, all);
    await openBuild(user);
    expect(track().getByRole("button", { name: "Level 4" })).toHaveAccessibleDescription(/1 open/);
    const four = await openOn(user, "Level 4", "Finished Level 4");
    const featRow = four.getByRole("button", { name: /^Weapon Mastery/, description: /Maul/ });
    expect(featRow).toHaveAccessibleDescription(/Maul · 1 of 2/);
    await user.click(featRow);
    const panel = within(four.getByRole("region", { name: /^Weapon Mastery/ }));
    expect(panel.getByRole("button", { name: "Maul" })).toHaveAttribute("aria-pressed", "true");
    // The class's Longbow and Level 1's three stay out.
    expect(chips(panel)).toEqual(["Maul", "Handaxe", "Glaive"]);
    await user.click(panel.getByRole("button", { name: "Glaive" }));
    await user.click(four.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(view.stored.sheet).toBeDefined());
    const stored = view.stored.sheet!.build;
    expect(stored.features.find(entry => entry.id === feat.id)?.choices).toEqual([{ key: "weapon-mastery", selections: [
      expect.objectContaining({ key: "weapon:maul" }), expect.objectContaining({ key: "weapon:glaive" }),
    ] }]);
    expect(stored.classes[0].origin.choices).toEqual(sheet.build.classes[0].origin.choices);
    expect(stored.training).toEqual(sheet.build.training);
    expect(track().getByRole("button", { name: "Level 4" })).not.toHaveAccessibleDescription(/open/);
  });

  // C9-1 (XPHB p. 90): one kind may be changed after a Long Rest. The finished level keeps the answer editable.
  test("a complete award is changed later from its finished level", async () => {
    const user = userEvent.setup();
    const view = renderTrack(brakka(3), createFakeCatalog({ options }).adapter, options);
    await openBuild(user);
    const one = await openOn(user, "Level 1", "Finished Level 1");
    await user.click(one.getByRole("button", { name: "Weapon Mastery" }));
    const panel = within(one.getByRole("region", { name: "Weapon Mastery" }));
    await user.click(panel.getByRole("button", { name: "Longsword" }));
    await user.click(panel.getByRole("button", { name: "Longbow" }));
    await user.click(one.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(view.stored.sheet).toBeDefined());
    expect(view.stored.sheet!.build.classes[0].origin.choices?.[0].selections.map(pick => pick.label)).toEqual(["Javelin", "Greatsword", "Longbow"]);
  });

  test("a partial award stays one open row with its pick after a reload, and is finished there", async () => {
    const user = userEvent.setup();
    const sheet = brakka(1);
    const partial = reprojectSheet(sheet, { build: { ...sheet.build, classes: sheet.build.classes.map(entry => ({
      ...entry, origin: { ...entry.origin, choices: [{ key: "weapon-mastery-1", selections: picks("Longsword") }] },
    })) } });
    const view = renderTrack(partial, createFakeCatalog({ options }).adapter, options);
    await openBuild(user);
    expect(track().getByRole("button", { name: "Level 1" })).toHaveAccessibleDescription(/1 open/);
    const one = await openOn(user, "Level 1", "Finished Level 1");
    expect(one.getByRole("button", { name: "Weapon Mastery" })).toHaveAccessibleDescription(/Longsword · 1 of 3/);
    await user.click(one.getByRole("button", { name: "Weapon Mastery" }));
    const panel = within(one.getByRole("region", { name: "Weapon Mastery" }));
    expect(panel.getByRole("button", { name: "Longsword" })).toHaveAttribute("aria-pressed", "true");
    await user.click(panel.getByRole("button", { name: "Javelin" }));
    await user.click(panel.getByRole("button", { name: "Greatsword" }));
    await user.click(one.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(view.stored.sheet).toBeDefined());
    expect(view.stored.sheet!.build.classes[0].origin.choices).toEqual([{ key: "weapon-mastery-1", selections: [
      expect.objectContaining({ key: "weapon:longsword" }), expect.objectContaining({ key: "weapon:javelin" }), expect.objectContaining({ key: "weapon:greatsword" }),
    ] }]);
  });
});

describe("a level that only raises numbers", () => {
  test("says what it raised and asks for nothing", async () => {
    const user = userEvent.setup();
    renderTrack(tracked());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const form = await screen.findByRole("form", { name: "Finished Level 2" });
    expect(row(form, "What this level gave")).toHaveAccessibleDescription("Automatic Rune Charges 2 → 4 · Level 1 spell slots 0 → 2");
    expect(form).not.toHaveTextContent("nothing recorded");
    expect(within(form).getByRole("button", { name: "Add extra feature" })).toBeVisible();
  });

  test("names the proficiency bonus the level raised beside the class's own numbers", async () => {
    const user = userEvent.setup();
    const base = tracked(Array.from({ length: 5 }, (_, index) => record(index + 1, { method: "average", value: 6 })));
    renderTrack(reprojectSheet(base, { build: { ...base.build, classes: [{ ...base.build.classes[0], level: 5 }] } }));
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 5" }));
    expect(row(await screen.findByRole("form", { name: "Finished Level 5" }), "What this level gave"))
      .toHaveAccessibleDescription(/Rune Charges 8 → 10.*Proficiency bonus \+2 → \+3/);
  });

  test("still asks on a typed class, whose numbers are the player's own", async () => {
    const user = userEvent.setup();
    const base = tracked();
    const entry = base.build.classes[0];
    renderTrack(reprojectSheet(base, { build: { ...base.build, classes: [{ ...entry, origin: { name: "Runeguard" } }] } }));
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const form = await screen.findByRole("form", { name: "Finished Level 2" });
    expect(row(form, "What this level gave")).toHaveAccessibleDescription("To choose Nothing recorded");
  });
});

describe("a level's numbers before a second class was taken", () => {
  const casters = ["Bard", "Wizard"].map((name, index): PcCatalogOptionDetail =>
    ({ ...runeguardD10, id: 971 + index, name, choices: [], references: [] }));
  /** Each pair is a class and how many levels it took, in the order they were taken. */
  const caster = (...taken: ["Bard" | "Wizard", number][]) => {
    const base = tracked();
    const idOf = (name: string) => `class-${name.toLowerCase()}` as PcClassId;
    const records = taken.flatMap(([name, count]) => Array.from({ length: count }, () => idOf(name)))
      .map((id, index): PcLevelRecord => ({ level: index + 1, classId: id, spells: [], hp: { method: "average", value: 5 } }));
    return reprojectSheet(base, { build: {
      ...base.build, features: [], spellSources: [], pools: [], levels: records,
      startingClassId: idOf(taken[0][0]),
      classes: taken.map(([name, count]) => ({
        id: idOf(name), level: count, hitDie: 8, spellcasting: "full" as const,
        origin: { name, book: "IRONVALE", catalogId: name === "Bard" ? 971 : 972, catalogRevision: 1, choices: [] },
      })),
    } });
  };
  const given = async (sheet: PcSheet, level: number) => {
    const user = userEvent.setup();
    renderTrack(sheet, createFakeCatalog({ options: casters }).adapter, casters);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: new RegExp(`^Level ${level}(?!\\d)`) }));
    return row(await screen.findByRole("form", { name: `Finished Level ${level}` }), "What this level gave");
  };

  test.each([
    ["alone", caster(["Bard", 11])],
    ["with Wizard 2 taken after it", caster(["Bard", 11], ["Wizard", 2])],
  ])("Bard 11 %s reads its first sixth-level slot", async (_, sheet) => {
    expect(await given(sheet, 11)).toHaveAccessibleDescription("Automatic Level 6 spell slots 0 → 1");
  });

  test("Bard 11 taken after Wizard 2 shares their table as it stood then", async () => {
    expect(await given(caster(["Wizard", 2], ["Bard", 11]), 13))
      .toHaveAccessibleDescription("Automatic Level 7 spell slots 0 → 1 · Proficiency bonus +4 → +5");
  });
});

describe("a pick the level lets the player replace", () => {
  const RUNE_LINE = "When you learn new runes, you can also replace one you know.";
  const STYLE_LINE = "When you gain a Runeguard level, you can replace this style with another.";
  const target = (id: number, name: string): PcCatalogOptionDetail => ({ ...runeWard, id, kind: "feat", name, level: 1 });
  const styles = [target(961, "Defense"), target(962, "Archery")];
  const runes = [target(963, "Frost Rune"), target(964, "Fire Rune")];
  const choice = (key: string, label: string, level: number, options: PcCatalogOptionDetail[], text: string): PcCatalogChoice =>
    ({ kind: "catalog", key, label, level, count: 1, options: options.map(identity), allowances: [{ text }] });
  const options = () => [
    ...catalogOptions().map(option => option.id !== runeguardD10.id ? option : { ...option, choices: [
      choice("style", "Fighting style", 1, styles, STYLE_LINE),
      choice("rune-1", "First rune", 1, runes, RUNE_LINE),
      choice("rune-3", "Second rune", 3, runes, RUNE_LINE),
    ] }),
    ...styles, ...runes,
  ];
  const held = () => withClassAnswers(tracked(), [
    { key: "style", selections: [{ key: "961", label: "Defense", catalogId: 961 }] },
    { key: "rune-1", selections: [{ key: "963", label: "Frost Rune", catalogId: 963 }] },
  ], {});
  const render = (sheet: PcSheet) => renderTrack(sheet, createFakeCatalog({ options: options() }).adapter, options());
  const openStop = async (user: User, level: number) => {
    await user.click(track().getByRole("button", { name: new RegExp(`^Level ${level}`) }));
    return screen.findByRole("form", { name: `Finished Level ${level}` });
  };

  test("the decision that says so names the held pick, and goes to the stop that holds it", async () => {
    const user = userEvent.setup();
    render(held());
    await openBuild(user);
    const form = await openStop(user, 3);
    await user.click(row(form, "Second rune"));
    const panel = within(within(form).getByRole("region", { name: "Replace one you know" }));
    expect(panel.getByRole("listitem")).toHaveTextContent("Frost Rune");
    await user.click(panel.getByRole("button", { name: "Change Frost Rune at level 1" }));

    const first = await screen.findByRole("form", { name: "Finished Level 1" });
    expect(row(first, "First rune")).toHaveAttribute("aria-current", "true");
    expect(row(first, "First rune")).toHaveFocus();
    // Nothing was learned before the first stop, so it offers no way elsewhere.
    expect(within(first).queryByRole("button", { name: /^Change .* at level/ })).toBeNull();
  });

  test("a line about every class level is said under a later stop that has no decision for it", async () => {
    const user = userEvent.setup();
    render(held());
    await openBuild(user);
    const form = await openStop(user, 2);
    const panel = within(within(form).getByRole("region", { name: "You can also replace" }));
    expect(panel.getByText(STYLE_LINE)).toBeVisible();
    expect(panel.getByRole("button", { name: "Change Defense at level 1" })).toBeEnabled();
    // The rune line waits for the level that learns a new one.
    expect(panel.queryByText(RUNE_LINE)).toBeNull();
  });

  test("unsaved answers on a finished stop keep the player there until saved or cleared", async () => {
    const user = userEvent.setup();
    const { recorder } = render(held());
    await openBuild(user);
    const form = await openStop(user, 3);
    await user.click(row(form, "Second rune"));
    await user.click(within(form).getByRole("button", { name: "Fire Rune" }));
    expect(within(form).getByRole("button", { name: "Change Frost Rune at level 1" })).toBeDisabled();
    expect(form).toHaveTextContent("Save or clear your answers here first.");
    await user.click(within(form).getByRole("button", { name: "Clear answers" }));
    expect(within(form).getByRole("button", { name: "Change Frost Rune at level 1" })).toBeEnabled();
    expect(recorder.saves).toEqual([]);
  });

  test("the open Level stop keeps its answers while the player is away changing a pick", async () => {
    const user = userEvent.setup();
    render(withGrantedLevel(held(), 4));
    await openBuild(user);
    const level = await screen.findByRole("form", { name: "Level 4" });
    await user.click(row(level, "Hit points"));
    await user.click(within(level).getByRole("radio", { name: /^Average/ }));
    await user.click(within(level).getByRole("button", { name: "Change Defense at level 1" }));
    await screen.findByRole("form", { name: "Finished Level 1" });
    await user.click(track().getByRole("button", { name: /^Level 4/ }));
    const back = await screen.findByRole("form", { name: "Level 4" });
    await user.click(row(back, "Hit points"));
    expect(within(back).getByRole("radio", { name: /^Average/ })).toBeChecked();
  });
  describe("on a Warrior who borrows the runes, whose line says Fighter", () => {
    const BORROWED = "When you gain a Fighter level, you can replace one rune with a different one.";
    const rune = (key: string, label: string) => choice(key, label, 3, runes, BORROWED);
    const warrior: PcCatalogOptionDetail = { ...runeguardD10, name: "Warrior", choices: [SKILLS] };
    const knight: PcCatalogOptionDetail = { ...stonebound, choices: [rune("rune-3", "Rune carved")] };
    const borrowing = () => [
      ...catalogOptions().filter(option => option.id !== runeguardD10.id && option.id !== stonebound.id), warrior, knight, ...runes,
    ];
    const own = "class-own-fighter" as PcClassId;
    /** Warrior to `levels` levels, then as many of a typed class the player named Fighter. */
    const sheet = (levels: number, others = 0) => {
      const base = tracked(Array.from({ length: levels }, (_, index) => record(index + 1, { method: "average", value: 6 })));
      const entry = base.build.classes[0];
      return reprojectSheet(base, { build: {
        ...base.build,
        levels: [...base.build.levels!, ...Array.from({ length: others }, (_, index): PcLevelRecord =>
          ({ level: levels + index + 1, classId: own, spells: [], hp: { method: "average", value: 6 } }))],
        classes: [
          { ...entry, level: levels, origin: { ...entry.origin, name: "Warrior" }, subclass: {
            ...stoneOrigin, choices: [{ key: "rune-3", selections: [{ key: "963", label: "Frost Rune", catalogId: 963 }] }],
          } },
          ...(others > 0 ? [{ id: own, level: others, hitDie: 10 as const, origin: { name: "Fighter" } }] : []),
        ],
      } });
    };
    const show = (held: PcSheet) => renderTrack(held, createFakeCatalog({ options: borrowing() }).adapter, borrowing());

    test("Warrior 4, finished, names the rune and goes back to its answer; a custom Fighter gets none", async () => {
      const user = userEvent.setup();
      show(sheet(4, 1));
      await openBuild(user);
      const other = await openStop(user, 5);
      expect(within(other).queryByRole("region", { name: "You can also replace" })).toBeNull();
      const panel = within(within(await openStop(user, 4)).getByRole("region", { name: "You can also replace" }));
      expect(panel.getByText(BORROWED)).toBeVisible();
      await user.click(panel.getByRole("button", { name: "Change Frost Rune at level 3" }));
      const source = await screen.findByRole("form", { name: "Finished Level 3" });
      expect(row(source, "Rune carved")).toHaveFocus();
    });

    test("Warrior 4, being taken, names the rune and goes back to its answer", async () => {
      const user = userEvent.setup();
      show(withGrantedLevel(sheet(3), 4));
      await openBuild(user);
      const level = await screen.findByRole("form", { name: "Level 4" });
      const panel = within(within(level).getByRole("region", { name: "You can also replace" }));
      await user.click(panel.getByRole("button", { name: "Change Frost Rune at level 3" }));
      expect(row(await screen.findByRole("form", { name: "Finished Level 3" }), "Rune carved")).toHaveFocus();
    });
  });

  test("a decision of another class does not offer this class's picks under the same line", async () => {
    const user = userEvent.setup();
    const second = "class-second" as PcClassId;
    const other: PcCatalogOptionDetail = { ...runeguardD10, id: 975, name: "Stonecaller", references: [], choices: [choice("other", "Other rune", 1, runes, RUNE_LINE)] };
    const all = [...options(), other];
    const base = held();
    renderTrack(reprojectSheet(base, { build: {
      ...base.build,
      levels: [...base.build.levels!, { level: 4, classId: second, spells: [], hp: { method: "average", value: 6 } }],
      classes: [...base.build.classes, { id: second, level: 1, hitDie: 10, origin: { name: "Stonecaller", book: "IRONVALE", catalogId: 975, catalogRevision: 1, choices: [] } }],
    } }), createFakeCatalog({ options: all }).adapter, all);
    await openBuild(user);
    const form = await openStop(user, 4);
    await user.click(row(form, "Other rune"));
    expect(within(form).queryByRole("region", { name: "Replace one you know" })).toBeNull();
  });
});

describe("a feature's choice left short by a lost pick", () => {
  const EXPERTISE: PcCatalogChoice = {
    kind: "expertise", key: "expertise", label: "Choose Expertise", level: 3, count: 2,
    values: ["athletics", "insight", "religion"].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) })),
  };
  const options = () => catalogOptions().map(option => option.id === STONE_SKIN ? { ...stoneSkin, choices: [EXPERTISE] } : option);
  const held = (picks: string[]) => {
    const base = tracked();
    const selections = picks.map(value => ({ key: value, label: value[0].toUpperCase() + value.slice(1) }));
    return withClassAnswers(reprojectSheet(base, { build: {
      ...base.build,
      features: base.build.features.map(feature => feature.source.catalogId !== STONE_SKIN ? feature
        : { ...feature, choices: [{ key: "expertise", rank: "expertise" as const, selections }] }),
    } }), [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] }],
    { athletics: { rank: "expertise" }, insight: { rank: "proficient" } });
  };

  test.each([
    ["the lost pick has left the answer", ["athletics"]],
    ["the answer still lists an Expertise whose proficiency is gone", ["athletics", "religion"]],
  ])("the finished level offers it again with the pick that stayed, and one more completes it: %s", async (_, picks) => {
    const user = userEvent.setup();
    const { recorder, stored } = renderTrack(held(picks), createFakeCatalog({ options: options() }).adapter, options());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    expect(stop.getByRole("button", { name: "Choose Expertise" })).toHaveAccessibleDescription("To choose Athletics · 1 of 2");
    await user.click(stop.getByRole("button", { name: "Choose Expertise" }));
    const panel = within(stop.getByRole("region", { name: "Choose Expertise" }));
    expect(panel.getByRole("button", { name: /^Athletics/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(panel.getByRole("button", { name: /^Insight/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.[0].selections).toEqual([
      { key: "expertise", rank: "expertise", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] },
    ]);
    expect(stored.sheet?.build.skills.insight).toEqual({ rank: "expertise" });
    expect(track().getByRole("button", { name: /^Level 3/ })).not.toHaveAccessibleDescription(/open/);
  });

  /** A Rogue's Expertise as the importer writes it: skills, or one skill and thieves' tools, each value typed. */
  const ROGUE: PcCatalogChoice = {
    kind: "expertise", key: "expertise", label: "Choose Expertise", level: 3, count: 2,
    values: [...["Insight", "Religion"].map(label => ({ category: "skill" as const, value: `skill:${label.toLowerCase()}`, label })),
      { category: "tool" as const, value: "tool:thieves-tools", label: "Thieves' Tools" }],
  };
  const rogueOptions = () => catalogOptions().map(option => option.id === STONE_SKIN ? { ...stoneSkin, choices: [ROGUE] } : option);
  /** `skill`'s proficiency is gone or not: the answer lists it with thieves' tools, which stayed raised. */
  const rogue = (skill: "insight" | "religion") => {
    const base = tracked();
    const selections = [{ key: "tool:thieves-tools", label: "Thieves' Tools" }, { key: `skill:${skill}`, label: skill === "insight" ? "Insight" : "Religion" }];
    return withClassAnswers(reprojectSheet(base, { build: {
      ...base.build,
      training: { ...base.build.training, tools: ["Thieves' Tools"] }, toolExpertise: ["Thieves' Tools"],
      features: base.build.features.map(feature => feature.source.catalogId !== STONE_SKIN ? feature
        : { ...feature, choices: [{ key: "expertise", rank: "expertise" as const, selections }] }),
    } }), [{ key: "skills", selections: [{ key: "athletics", label: "Athletics" }, { key: "insight", label: "Insight" }] }],
    { athletics: { rank: "proficient" }, insight: { rank: skill === "insight" ? "expertise" : "proficient" } });
  };

  test("a complete answer that keeps thieves' tools is not open", async () => {
    const user = userEvent.setup();
    renderTrack(rogue("insight"), createFakeCatalog({ options: rogueOptions() }).adapter, rogueOptions());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    expect(stop.queryByRole("button", { name: "Choose Expertise" })).not.toBeInTheDocument();
    expect(track().getByRole("button", { name: /^Level 3/ })).not.toHaveAccessibleDescription(/open/);
  });

  test("the lost skill beside thieves' tools is chosen again, and the saved answer reads complete", async () => {
    const user = userEvent.setup();
    const { recorder, stored } = renderTrack(rogue("religion"), createFakeCatalog({ options: rogueOptions() }).adapter, rogueOptions());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    await user.click(stop.getByRole("button", { name: "Choose Expertise" }));
    const panel = within(stop.getByRole("region", { name: "Choose Expertise" }));
    expect(panel.getByRole("button", { name: /^Thieves' Tools/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(panel.getByRole("button", { name: /^Insight/ }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(stored.sheet?.build.skills.insight).toEqual({ rank: "expertise" });
    expect(stored.sheet?.build.toolExpertise).toEqual(["Thieves' Tools"]);
    await waitFor(() => expect(track().getByRole("button", { name: /^Level 3/ })).not.toHaveAccessibleDescription(/open/));
    expect(screen.queryByText("Waits for your choice.")).not.toBeInTheDocument();
  });
});

describe("a spell picked through a subclass is exchanged where it was picked", () => {
  const LINE = "When you gain a Runeguard level, you can replace one of these spells with another from the same lists.";
  const SECRETS: PcCatalogChoice = {
    kind: "spell", key: "secrets", label: "Choose spells", level: 3, count: 2, mode: "prepared", filter: { levels: [3], classes: ["Wizard"] },
    spellGrant: { groupId: "secrets" }, allowances: [{ text: LINE }],
  };
  const SPELLS = ["Fireball", "Counterspell", "Fly"].map((name, at) => spellSummary(9301 + at, name, 3, ["Wizard"]));
  const subclass = { ...stonebound, metadata: { ...stonebound.metadata, spellGroups: [{ id: "secrets", label: "Secrets" }] }, choices: [SECRETS] };
  const options = () => catalogOptions().map(option => option.id === stonebound.id ? subclass : option);
  const adapter = () => createFakeCatalog({ options: options(), spells: SPELLS }).adapter;
  const picked = (ids: number[]) => ({ key: "secrets", selections: ids.map(id => ({ key: `${id}`, label: SPELLS.find(spell => spell.id === id)!.name, spellId: id })) });
  /** The subclass's two picks as the save that took them left them. */
  const held = () => {
    const base = tracked();
    const context = { build: base.build, entity: base.entity, classId, characterLevel: 3, selections: [picked([9301, 9302])] };
    const keys = resolveAcquirePlan(subclass, context).lines.flatMap(line => line.apply?.kind === "spell" || line.apply?.kind === "spellSource" ? [line.key] : []);
    const build = acquireAsServer(base.build, base.entity, [{ optionId: subclass.id, classId, selections: [picked([9301, 9302])], keys }], new Map([[subclass.id, subclass]]));
    // The stand-in server numbers what each save adds from one: these are an earlier save's.
    return reprojectSheet(base, { build: JSON.parse(JSON.stringify(build).replaceAll("saved-", "held-")) as PcSheet["build"] });
  };
  const spells = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name));

  test("Level 3 lets one pick go for another, names what goes, and saves the new one to the same grant", async () => {
    const user = userEvent.setup();
    const sheet = held();
    expect(spells(sheet)).toEqual(expect.arrayContaining(["Fireball", "Counterspell"]));
    const { recorder, stored } = renderTrack(sheet, adapter(), options());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    expect(stop.getByRole("button", { name: "Choose spells" })).toHaveAccessibleDescription("Done Fireball, Counterspell");
    await user.click(stop.getByRole("button", { name: "Choose spells" }));
    const panel = within(stop.getByRole("region", { name: "Choose spells" }));
    await user.click(await panel.findByRole("checkbox", { name: "Fireball" }));
    await user.click(panel.getByRole("checkbox", { name: "Fly" }));
    expect(panel.getByText("Saving removes: Fireball.")).toHaveAttribute("role", "status");
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire?.[0].selections?.[0].selections.map(pick => pick.spellId)).toEqual([9302, 9303]);
    expect(spells(stored.sheet!).sort()).toEqual([...spells(sheet).filter(name => name !== "Fireball"), "Fly"].sort());
    // Each spell left is one the subclass gave: its mark names it.
    const linked = stored.sheet!.build.classes[0].subclass!.applied!.map(mark => mark.split("..").at(-1));
    expect(linked.sort()).toEqual(stored.sheet!.build.spellSources.flatMap(source => source.spells.map(spell => spell.id)).sort());
  });

  test("a later level of the class leads back to it", async () => {
    const user = userEvent.setup();
    renderTrack(withGrantedLevel(held(), 4), adapter(), options());
    await openBuild(user);
    const level = await screen.findByRole("form", { name: "Level 4" });
    const offer = within(within(level).getByRole("region", { name: "You can also replace" }));
    await user.click(offer.getByRole("button", { name: "Change Fireball, Counterspell at level 3" }));
    const third = await screen.findByRole("form", { name: "Finished Level 3" });
    expect(row(third, "Choose spells")).toHaveFocus();
  });
});

describe("a spell picked through a feature taken at a level", () => {
  const LINE = "When you gain a Runeguard level, you can replace one of these spells with another from the same lists.";
  const NAMES = ["Fireball", "Counterspell", "Fly", "Slow"];
  const SPELLS = NAMES.map((name, at) => spellSummary(9401 + at, name, 3, ["Wizard"]));
  const ask = (key: string, count: number): PcCatalogChoice => ({
    kind: "spell", key, label: `Choose ${key}`, level: 3, count, mode: "prepared", filter: { levels: [3], classes: ["Wizard"] },
    spellGrant: { groupId: key }, allowances: [{ text: LINE }],
  });
  const picked = (key: string, ...ids: number[]) => ({ key, selections: ids.map(id => ({ key: `${id}`, label: NAMES[id - 9401], spellId: id })) });
  const granting = (option: PcCatalogOptionDetail, choices: PcCatalogChoice[]): PcCatalogOptionDetail =>
    ({ ...option, metadata: { ...option.metadata, spellGroups: choices.map(choice => ({ id: choice.key, label: choice.key })) }, choices });
  const withOption = (option: PcCatalogOptionDetail) => catalogOptions().map(row => row.id === option.id ? option : row);
  const adapter = (options: PcCatalogOptionDetail[]) => createFakeCatalog({ options, spells: SPELLS }).adapter;
  /** The sheet as the save that answered `option`'s questions left it, once for each entry of `takes`. */
  const taken = (option: PcCatalogOptionDetail, takes: { featureId?: PcFeature["id"]; selections: PcFeatureChoice[] }[], base = tracked()) => {
    let build = base.build;
    takes.forEach(({ featureId, selections }, at) => {
      const context = { build, entity: base.entity, classId, featureId, characterLevel: 3, selections };
      const keys = resolveAcquirePlan(option, context).lines.flatMap(line => line.apply?.kind === "spell" || line.apply?.kind === "spellSource" ? [line.key] : []);
      build = acquireAsServer(build, base.entity, [{ optionId: option.id, classId, ...(featureId ? { featureId } : {}), selections, keys }], new Map([[option.id, option]]));
      // The stand-in server numbers what each save adds from one: these are earlier saves'.
      build = JSON.parse(JSON.stringify(build).replaceAll("saved-", `held${at}-`)) as PcSheet["build"];
    });
    return reprojectSheet(base, { build });
  };

  const cantrips = granting(stoneSkin, [ask("cantrips", 2)]);
  /** Two copies of one feature, each with its own answer. */
  const copies = () => {
    const base = tracked();
    const first = base.build.features.find(feature => feature.source.catalogId === STONE_SKIN)!;
    const second = { ...first, id: "feature-second-copy" as PcFeature["id"], name: "Second Skin" };
    return taken(cantrips, [{ featureId: first.id, selections: [picked("cantrips", 9401, 9402)] }, { featureId: second.id, selections: [picked("cantrips", 9401, 9402)] }],
      reprojectSheet(base, { build: { ...base.build, features: [...base.build.features, second] } }));
  };

  test("its finished level exchanges one copy's pick and leaves the other copy alone", async () => {
    const user = userEvent.setup();
    const sheet = copies();
    const options = withOption(cantrips);
    const { recorder, stored } = renderTrack(sheet, adapter(options), options);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    // The two copies are numbered apart, each under its own feature's name.
    expect(stop.getByRole("button", { name: "Choose cantrips (2 of 2)" })).toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Choose cantrips (1 of 2)" }));
    const panel = within(stop.getByRole("region", { name: "Choose cantrips (1 of 2)" }));
    await user.click(await panel.findByRole("checkbox", { name: "Fireball" }));
    await user.click(panel.getByRole("checkbox", { name: "Fly" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toHaveLength(1);
    const answers = (build: PcSheet["build"]) => build.features.filter(feature => feature.source.catalogId === STONE_SKIN)
      .map(feature => feature.choices[0].selections.map(pick => pick.label));
    expect(answers(stored.sheet!.build)).toEqual([["Counterspell", "Fly"], ["Fireball", "Counterspell"]]);
    // The terms are the grant's: each copy's source stays as it was, but for the spell exchanged.
    const terms = (build: PcSheet["build"]) => build.spellSources.filter(source => source.featureId !== undefined)
      .map(source => [source.featureId, source.ability, source.spells.map(spell => [spell.availability, spell.freeUsePoolId !== undefined])]);
    expect(terms(stored.sheet!.build)).toEqual(terms(sheet.build));
  });

  test("a later level of the class leads back to it", async () => {
    const user = userEvent.setup();
    const feature = tracked().build.features.find(entry => entry.source.catalogId === STONE_SKIN)!;
    const options = withOption(cantrips);
    renderTrack(withGrantedLevel(taken(cantrips, [{ featureId: feature.id, selections: [picked("cantrips", 9401, 9402)] }]), 4), adapter(options), options);
    await openBuild(user);
    const level = await screen.findByRole("form", { name: "Level 4" });
    const offer = within(within(level).getByRole("region", { name: "You can also replace" }));
    await user.click(offer.getByRole("button", { name: "Change Fireball, Counterspell at level 3" }));
    expect(row(await screen.findByRole("form", { name: "Finished Level 3" }), "Choose cantrips")).toHaveFocus();
  });

  test("two questions changed at once each name only what their own change removes", async () => {
    const user = userEvent.setup();
    const subclass = granting(stonebound, [ask("first", 1), ask("second", 1)]);
    const options = withOption(subclass);
    renderTrack(taken(subclass, [{ selections: [picked("first", 9401), picked("second", 9402)] }]), adapter(options), options);
    await openBuild(user);
    await user.click(track().getByRole("button", { name: /^Level 3/ }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 3" }));
    const change = async (key: string, from: string, to: string) => {
      await user.click(stop.getByRole("button", { name: `Choose ${key}` }));
      const panel = within(stop.getByRole("region", { name: `Choose ${key}` }));
      await user.click(await panel.findByRole("checkbox", { name: from }));
      await user.click(panel.getByRole("checkbox", { name: to }));
      return panel;
    };
    await change("first", "Fireball", "Fly");
    const second = await change("second", "Counterspell", "Slow");
    expect(second.getByText("Saving removes: Counterspell.")).toBeInTheDocument();
    await user.click(stop.getByRole("button", { name: "Choose first" }));
    expect(within(stop.getByRole("region", { name: "Choose first" })).getByText("Saving removes: Fireball.")).toBeInTheDocument();
  });
});
