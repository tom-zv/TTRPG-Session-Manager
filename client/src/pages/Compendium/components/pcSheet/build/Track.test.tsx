import { useState } from "react";
import { QueryClient, QueryClientProvider, useQueries } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireEntity, PcBuildSave, PcClassId, PcFeatureId, PcLevelRecord, PcSheet, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { applyAcquireLines, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcSheetTab } from "../adapter.js";
import { catalogDetailsFrom, PcCatalogAdapterContext, type PcCatalogAdapter } from "../catalogAdapter.js";
import { RUNE_IDS, runeguard, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster, reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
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
const stoneOrigin = { name: "Stonebound", book: "IRONVALE", catalogId: RUNE_IDS.stonebound, catalogRevision: 1 };
const record = (level: number, hp?: PcLevelRecord["hp"]): PcLevelRecord => ({ level, classId, ...(hp ? { hp } : {}) });

let nextId = 1900;
/** Tamsin as Runeguard 3 · Stonebound with a record for each level; her skill choice was skipped. */
function tracked(levels: PcLevelRecord[] = [record(1, { method: "max", value: 10 }), record(2, { method: "average", value: 6 }), record(3, { method: "average", value: 6 })]): PcSheet {
  const { build } = runeguardTamsin;
  return reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, templateId: ++nextId },
    build: {
      ...build,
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

/** Applies a save's acquire requests the way the server does, then stores the build. */
function serverSave(options: PcCatalogOptionDetail[]) {
  const byId = new Map(options.map(option => [option.id, option]));
  return (change: PcBuildSave, current: PcSheet) => {
    let { build } = change;
    let entity: PcAcquireEntity = { abilityScores: current.entity.abilityScores, speeds: current.entity.speeds, senses: current.entity.senses };
    let ids = 0;
    for (const request of change.acquire ?? []) {
      const option = byId.get(request.optionId);
      if (!option) continue;
      const context = {
        build, entity, characterLevel: pcTotalLevel(build), ...(request.classId ? { classId: request.classId } : {}),
        ...(request.featureId ? { featureId: request.featureId } : {}), ...(request.selections ? { selections: request.selections } : {}),
      };
      const lines = resolveAcquirePlan(option, context).lines.filter(line => request.keys.includes(line.key));
      ({ build, entity } = applyAcquireLines(option, context, lines, { options: byId, spells: new Map(), newId: prefix => `saved-${prefix}-${++ids}` }));
    }
    return saveLocally(current, { ...change, build });
  };
}

function BuildHost({ onTab }: { onTab: (tab: PcSheetTab) => void }) {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" onOpenTab={onTab} />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderTrack(sheet: PcSheet, catalog: PcCatalogAdapter = createFakeCatalog({ options: catalogOptions() }).adapter, options = catalogOptions()) {
  const tabs: PcSheetTab[] = [];
  const result = renderSheet(
    <QueryClientProvider client={new QueryClient()}>
      <PcCatalogAdapterContext.Provider value={catalog}><BuildHost onTab={tab => tabs.push(tab)} /></PcCatalogAdapterContext.Provider>
    </QueryClientProvider>,
    { sheet, saveBuild: serverSave(options) },
  );
  return { ...result, tabs };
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
  test("Level 3 lists its class, subclass, hit points and the features acquired at 3", async () => {
    const user = userEvent.setup();
    renderTrack(tracked());
    await openBuild(user);
    await user.click(track().getByRole("button", { name: "Level 3" }));
    const stop = await screen.findByRole("form", { name: "Finished Level 3" });
    expect(row(stop, "Class for this level")).toHaveAccessibleDescription("Done Runeguard 3");
    expect(row(stop, "Subclass")).toHaveAccessibleDescription("Done Stonebound");
    expect(row(stop, "Hit points")).toHaveAccessibleDescription("Done d10: 6 (average)");
    expect(row(stop, "Acquired at level 3")).toHaveAccessibleDescription("Done Rune Ward, Stone Skin");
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
    await user.click(stop.getByRole("checkbox", { name: "Athletics" }));
    await user.click(stop.getByRole("checkbox", { name: "Religion" }));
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
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Finished Level 1" }));
    expect(track().getByRole("button", { name: "Level 1" })).toHaveAccessibleDescription(/1 open/);
    // Every option is read once per reader at most; nothing reads again while Build stays open.
    expect(await readsSettle(counter)).toBe(0);
    expect(counter.reads).toBeLessThan(30);

    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    await user.click(stop.getByRole("checkbox", { name: "Athletics" }));
    await user.click(stop.getByRole("checkbox", { name: "Religion" }));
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
      ...base.build, background: { name: "Hearthkeeper", catalogId: HEARTH, catalogRevision: 1 },
      skills: { stealth: { rank: "proficient" }, athletics: { rank: "proficient" }, religion: { rank: "proficient" } },
    } });
    const { adapter, counter } = readingCatalog(options());
    const { recorder } = renderTrack(sheet, adapter, options());
    await openBuild(user);
    const stop = within(await screen.findByRole("form", { name: "Origin" }));
    expect(track().getByRole("button", { name: /^Origin/ })).toHaveAccessibleDescription(/1 open/);
    expect(await readsSettle(counter)).toBe(0);

    await user.click(stop.getByRole("button", { name: "Still open from Hearthkeeper" }));
    await user.click(stop.getByRole("checkbox", { name: "Add Perception from Hearthkeeper" }));
    expect(stop.getByRole("button", { name: "Still open from Hearthkeeper" })).toHaveAccessibleDescription(/^Done/);
    await user.click(stop.getByRole("button", { name: "Confirm Origin" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{ optionId: HEARTH, keys: [`${HEARTH}:skill:perception`] }]);
    await waitFor(() => expect(track().getByRole("button", { name: /^Origin/ })).not.toHaveAccessibleDescription(/open/));
  });
});

describe("a finished level saved without hit points (08-R3)", () => {
  test("saving another answer there records no hit points the player did not choose", async () => {
    const user = userEvent.setup();
    const levels = [record(1), record(2, { method: "average", value: 6 }), record(3, { method: "average", value: 6 })];
    const { recorder } = renderTrack(tracked(levels));
    await openBuild(user);
    const form = await screen.findByRole("form", { name: "Finished Level 1" });
    const stop = within(form);
    expect(row(form, "Hit points")).toHaveAccessibleDescription("To choose Not recorded");
    await user.click(stop.getByRole("button", { name: "Choose skill proficiencies" }));
    await user.click(stop.getByRole("checkbox", { name: "Athletics" }));
    await user.click(stop.getByRole("checkbox", { name: "Religion" }));
    await user.click(stop.getByRole("button", { name: "Save answers" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].build.levels).toEqual(levels);
    expect(recorder.saves[0].entity).toBeUndefined();
  });
});

describe("a level with nothing recorded", () => {
  test("says so and offers the add menu; a custom feature added there is taken at that level", async () => {
    const user = userEvent.setup();
    const { recorder } = renderTrack(tracked());
    await openBuild(user);
    // Runeguard adds nothing at class level 2, and nothing was taken there.
    await user.click(track().getByRole("button", { name: "Level 2" }));
    const stop = within(await screen.findByRole("form", { name: "Finished Level 2" }));
    expect(stop.getByText("Runeguard has nothing recorded for level 2. Add what this level gives you.")).toBeVisible();
    await user.click(stop.getByRole("button", { name: "Add something taken at this level" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add custom feature" }));
    const form = within(await screen.findByRole("form", { name: "Add custom feature" }));
    await user.type(form.getByRole("textbox", { name: "Name" }), "Hearthward");
    await user.click(form.getByRole("button", { name: "Add feature" }));

    expect(recorder.saves).toHaveLength(1);
    expect(recorder.saves[0].build.features.find(feature => feature.name === "Hearthward")).toMatchObject({ acquiredAtLevel: 2 });
    expect(recorder.saves[0].build.levels).toEqual(tracked().build.levels);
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
