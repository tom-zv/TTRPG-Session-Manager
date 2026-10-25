import { createRef } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuildSave } from "shared/DTO/pcSheets/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { NERIS_IDS, boundNeris, legacyPc, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { deferred } from "../testSupport/renderSheet.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { PcSheetHost } from "./PcSheetHost.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser({ isGm: true });
const campaign = testCampaign();
const scope = { viewer: { userId: gm.id, isGm: true, campaignId: campaign.id }, isCurrent: () => true };

const warlock: PcCatalogOptionDetail = {
  id: 76, name: "Warlock", kind: "class", source: "XPHB", edition: "2024", origin: "imported",
  sections: [{ text: "A pact with a patron." }], metadata: { hitDie: { count: 1, faces: 8 } },
  references: [], choices: [],
};

const acolyte: PcCatalogOptionDetail = {
  id: 77, name: "Acolyte", kind: "background", source: "XPHB", edition: "2024", origin: "imported",
  sections: [{ text: "You devoted yourself to service in a temple." }], metadata: {},
  references: [], choices: [],
};

const elf: PcCatalogOptionDetail = {
  id: 78, name: "Elf", kind: "species", source: "XPHB", edition: "2024", origin: "imported",
  sections: [{ text: "Created by the god Corellon." }], metadata: {},
  references: [], choices: [],
};

const highElf: PcCatalogOptionDetail = {
  id: 79, name: "High Elf", kind: "lineage", source: "XPHB", edition: "2024", origin: "imported",
  parent: { id: elf.id, kind: "species", name: elf.name, source: elf.source, origin: elf.origin, edition: elf.edition },
  sections: [{ text: "Touched by the magic of the Feywild." }], metadata: {},
  references: [], choices: [],
};

const catalogEntries = [warlock, acolyte, elf, highElf];

function openHost(id: number, {
  onBuildClose = () => {},
  leaveGuard,
  onBuildGuardedChange,
}: {
  onBuildClose?: () => void;
  leaveGuard?: React.RefObject<LeaveGuard | null>;
  onBuildGuardedChange?: (guarded: boolean) => void;
} = {}) {
  return renderWithProviders(
    <PcSheetHost
      scope={scope}
      entityId={id}
      viewerRole="gm"
      tab="play"
      onTabChange={() => {}}
      onBuildClose={onBuildClose}
      leaveGuard={leaveGuard}
      onBuildGuardedChange={onBuildGuardedChange}
    />,
    { user: gm, campaigns: [campaign] },
  );
}

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
  server.use(
    http.get("/api/dnd5e/pc-options", ({ request }) => {
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      const parentId = url.searchParams.get("parentId");
      const rows = catalogEntries.filter(entry =>
        (!kind || entry.kind === kind)
        && (!parentId || entry.parent?.id === Number(parentId)),
      );
      return json({ rows, total: rows.length, limit: 25, offset: 0 });
    }),
    http.get("/api/dnd5e/pc-options/:id", ({ params }) => {
      const found = catalogEntries.find(entry => entry.id === Number(params.id));
      return found ? json(found) : json({ message: "Not found" }, 404);
    }),
  );
});

test("single-class hides multiclass clutter, multiclass previews proficiency and Pact Magic, then keeps local classes and adopts a remote background on conflict", async () => {
  const user = userEvent.setup();
  const initial = reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    classes: [nerisVoss.build.classes[0]],
    spellSources: nerisVoss.build.spellSources.filter(source => source.classId !== NERIS_IDS.warlock),
    attacks: nerisVoss.build.attacks.filter(attack => attack.roll.kind !== "spell" || attack.roll.sourceId !== NERIS_IDS.warlockSource),
  } });
  const current = reprojectSheet(initial, {
    build: { ...initial.build, classes: [{ ...initial.build.classes[0], level: 5 }], background: { name: "Sailor" } },
    revisions: { ...initial.revisions, build: initial.revisions.build + 1 },
  });
  const path = `/api/dnd5e/entities/${initial.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  const reply = deferred<void>();
  let fresh = initial;
  server.use(
    http.get(path, () => json(fresh)),
    http.put(`${path}/build`, async ({ request }) => {
      saves.push(await request.json() as PcBuildSave);
      if (saves.length === 1) {
        await reply.promise;
        return json({ reason: "stale", message: "The build changed.", sheet: current }, 409);
      }
      return json(reprojectSheet(current, { build: saves[1].build, revisions: { ...current.revisions, build: current.revisions.build + 1 } }));
    }),
  );
  openHost(initial.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));

  // Single-class view hides starting-class and reorder clutter.
  expect(form.queryByRole("button", { name: /Starting class/i })).not.toBeInTheDocument();
  expect(form.queryByRole("button", { name: /^Move Wizard/ })).not.toBeInTheDocument();

  await user.click(form.getByRole("button", { name: "Add class" }));
  const picker = within(screen.getByRole("dialog", { name: "Add class" }));
  expect(picker.queryByRole("combobox", { name: /^(Level|Kind|Find parent)$/ })).not.toBeInTheDocument();
  expect(picker.queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
  await user.click(await picker.findByRole("option", { name: /^Warlock\b/ }));
  await user.click(await picker.findByRole("button", { name: "Select Warlock" }));

  // Multiclass view exposes starting-class toggle and reorder icon controls.
  expect(form.getByRole("button", { name: "Starting class, Wizard" })).toHaveAttribute("aria-pressed", "true");
  expect(form.getByRole("button", { name: "Starting class, Warlock" })).toHaveAttribute("aria-pressed", "false");
  expect(form.getByRole("button", { name: "Move Warlock up" })).toBeEnabled();
  expect(form.getByRole("button", { name: "Move Wizard down" })).toBeEnabled();

  const level = form.getByRole("textbox", { name: "Warlock level" });
  await user.clear(level);
  await user.type(level, "2");
  const summary = form.getByRole("region", { name: "Build summary" });
  expect(summary).toHaveTextContent("Level 6");
  expect(summary).toHaveTextContent("Prof +3");
  expect(summary).toHaveTextContent(/Pact.*2 slots/);
  expect(summary).toHaveTextContent("Max HP 40");
  expect(form.queryByRole("spinbutton", { name: "Current XP" })).not.toBeInTheDocument();

  // A watch notification may flag a stale draft, but it must not compose a new draft from the server.
  fresh = current;
  act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
  expect(await form.findByText(/server has a newer build/)).toBeVisible();
  expect(form.getByText("Sage")).toBeVisible();
  expect(level).toHaveValue("2");
  await user.click(form.getByRole("button", { name: "Save" }));
  try {
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(form.getByRole("textbox", { name: "Warlock level" })).toBeDisabled();
    expect(saves[0]).toMatchObject({
      expectedRevision: initial.revisions.build,
      build: {
        classes: [
          { origin: { name: "Wizard" }, level: 4 },
          { origin: { name: "Warlock", catalogId: warlock.id }, level: 2 },
        ],
        story: initial.build.story,
        armor: initial.build.armor,
      },
    });
    expect(saves[0].build.features).toEqual(initial.build.features);
    expect(saves[0].build.spellSources).toEqual(initial.build.spellSources);
  } finally {
    reply.resolve();
  }
  expect(await form.findByText(/Changed on both sides: Classes and levels/)).toBeVisible();
  expect(form.getByRole("textbox", { name: "Warlock level" })).toHaveValue("2");
  expect(form.getByText("Sailor")).toBeVisible();
  expect(saves).toHaveLength(1);

  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(saves[1]).toMatchObject({ expectedRevision: current.revisions.build, build: { background: { name: "Sailor" } } });
  expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("an explicit legacy Arcana total survives editing another field until Derive is chosen", async () => {
  const user = userEvent.setup();
  let canonical = reprojectSheet(legacyPc, { entity: { ...legacyPc.entity, skills: { arcana: "+7" } } });
  const path = `/api/dnd5e/entities/${canonical.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(canonical)),
    http.put(`${path}/build`, async ({ request }) => {
      const change = await request.json() as PcBuildSave;
      saves.push(change);
      canonical = reprojectSheet(canonical, { build: change.build, revisions: { ...canonical.revisions, build: canonical.revisions.build + 1 } });
      return json(canonical);
    }),
  );
  openHost(canonical.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  const skillsDisclosure = form.getByRole("button", { name: /Skill overrides/ });
  expect(skillsDisclosure).toHaveTextContent("1 active");
  await user.click(skillsDisclosure);
  const arcana = within(form.getByRole("group", { name: "Arcana" }));
  expect(arcana.getByRole("textbox", { name: "Total override" })).toHaveValue("7");

  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Training soon.");
  await user.click(form.getByRole("button", { name: "Save" }));
  await form.findByText("Build saved.");
  expect(saves[0]?.build.skills.arcana?.totalOverride).toBe(7);

  await user.click(arcana.getByRole("button", { name: "Derive" }));
  expect(arcana.getByText("Derived total")).toBeVisible();
  await user.click(arcana.getByRole("button", { name: "Increase Manual adjustment" }));
  expect(arcana.getByRole("textbox", { name: "Manual adjustment" })).toHaveValue("+1");
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saves[1]?.build.skills.arcana).toMatchObject({ totalOverride: null, adjustment: 1 }));
});

test("anchored origin pickers hide irrelevant filters, ability cards show live modifiers, and TagInput saves training arrays", async () => {
  const user = userEvent.setup();
  let canonical = nerisVoss;
  const path = `/api/dnd5e/entities/${canonical.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(canonical)),
    http.put(`${path}/build`, async ({ request }) => {
      const change = await request.json() as PcBuildSave;
      saves.push(change);
      canonical = reprojectSheet(canonical, {
        entity: { ...canonical.entity, ...change.entity },
        build: change.build,
        revisions: { ...canonical.revisions, build: canonical.revisions.build + 1 },
      });
      return json(canonical);
    }),
  );

  openHost(canonical.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));

  // Background picker opens anchored without Level, Option family, Kind, or Parent filters.
  const backgroundTrigger = form.getByRole("button", { name: /Choose background/i });
  await user.click(backgroundTrigger);
  const bgPicker = within(screen.getByRole("dialog", { name: "Choose background" }));
  expect(bgPicker.getByRole("combobox", { name: "Search options" })).toBeInTheDocument();
  expect(bgPicker.getByRole("group", { name: "Edition" })).toBeInTheDocument();
  expect(bgPicker.getByRole("textbox", { name: "Source" })).toBeInTheDocument();
  expect(bgPicker.queryByRole("combobox", { name: /^(Level|Kind|Find parent)$/ })).not.toBeInTheDocument();
  expect(bgPicker.queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
  await waitFor(() => expect(bgPicker.getByRole("combobox", { name: "Search options" })).toHaveFocus());
  await bgPicker.findByRole("option", { name: /^Acolyte\b/ });
  await user.keyboard("{ArrowDown}{Enter}");
  expect(await form.findByRole("button", { name: "Choose background: Acolyte" })).toBeVisible();
  await waitFor(() => expect(backgroundTrigger).toHaveFocus());

  // Species picker sets catalogId and reveals the paired Choose lineage picker.
  await user.click(form.getByRole("button", { name: /Choose species/i }));
  const speciesPicker = within(screen.getByRole("dialog", { name: "Choose species" }));
  expect(speciesPicker.queryByRole("combobox", { name: /^(Level|Kind|Find parent)$/ })).not.toBeInTheDocument();
  expect(speciesPicker.queryByRole("textbox", { name: "Option family" })).not.toBeInTheDocument();
  await user.click(await speciesPicker.findByRole("option", { name: /^Elf\b/ }));
  await user.click(await speciesPicker.findByRole("button", { name: "Select Elf" }));
  await user.click(form.getByRole("button", { name: "Choose lineage" }));
  const lineagePicker = within(screen.getByRole("dialog", { name: "Choose lineage" }));
  await user.click(await lineagePicker.findByRole("option", { name: /^High Elf\b/ }));
  await user.click(await lineagePicker.findByRole("button", { name: "Select High Elf" }));
  expect(form.getByRole("textbox", { name: "Lineage" })).toHaveValue("High Elf");

  // Advancement segmented toggle switches from XP to Milestones.
  const advancement = within(form.getByRole("group", { name: "Advancement method" }));
  expect(advancement.getByRole("button", { name: "XP" })).toHaveAttribute("aria-pressed", "true");
  await user.click(advancement.getByRole("button", { name: "Milestones" }));
  expect(advancement.getByRole("button", { name: "Milestones" })).toHaveAttribute("aria-pressed", "true");

  // Ability cards show live modifier and delta when changed via NumberStepper.
  const intel = within(form.getByRole("group", { name: "Intelligence" }));
  expect(intel.getByLabelText("Intelligence modifier +4")).toBeVisible();
  await user.click(intel.getByRole("button", { name: "Increase Intelligence score" }));
  await user.click(intel.getByRole("button", { name: "Increase Intelligence score" }));
  expect(intel.getByRole("textbox", { name: "Intelligence score" })).toHaveValue("20");
  expect(intel.getByLabelText("Intelligence modifier +5")).toBeVisible();
  expect(intel.getByText("+2")).toBeVisible();

  // TagInput updates training arrays cleanly.
  const armorInput = form.getByRole("textbox", { name: "Armor" });
  await user.type(armorInput, "Light armor{Enter}");
  await user.click(form.getByRole("button", { name: "Remove Draconic" }));

  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(saves[0]).toMatchObject({
    build: {
      background: { name: "Acolyte", catalogId: acolyte.id },
      species: { name: "Elf", catalogId: elf.id },
      lineage: "High Elf",
      advancement: "milestone",
      training: {
        armor: ["Light armor"],
        weapons: ["Simple weapons"],
        tools: ["Calligrapher's Supplies"],
        languages: ["Common", "Elvish"],
      },
    },
    entity: {
      abilityScores: { int: 20 },
    },
  });
});

test("failed save keeps the draft with Retry, toolbar Cancel uses inline confirm, and leaveGuard and onGuardedChange still protect dirty state", async () => {
  const user = userEvent.setup();
  const onBuildClose = vi.fn();
  const onBuildGuardedChange = vi.fn();
  const leaveGuard = createRef<LeaveGuard | null>();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  let getCount = 0;
  server.use(
    http.get(path, () => {
      getCount += 1;
      return json(nerisVoss);
    }),
    http.put(`${path}/build`, () => apiError(500, "Could not save build.")),
  );

  openHost(nerisVoss.entity.templateId, { onBuildClose, leaveGuard, onBuildGuardedChange });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  expect(onBuildGuardedChange).toHaveBeenLastCalledWith(false);

  const notes = form.getByRole("textbox", { name: "Progression notes" });
  await user.type(notes, "Hold onto spell scroll.");
  expect(onBuildGuardedChange).toHaveBeenLastCalledWith(true);

  // Failed transport save keeps draft and offers Retry (refresh only, then Save returns).
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByRole("alert")).toHaveTextContent("Could not save build.");
  expect(notes).toHaveValue("Hold onto spell scroll.");
  const readsBeforeRetry = getCount;
  await user.click(form.getByRole("button", { name: "Retry" }));
  expect(await form.findByText(/Sheet refreshed/)).toBeVisible();
  expect(getCount).toBeGreaterThan(readsBeforeRetry);
  expect(notes).toHaveValue("Hold onto spell scroll.");
  expect(form.getByRole("button", { name: "Save" })).toBeEnabled();

  // An outside leave asks with the same inline prompt; keeping stays.
  const onLeave = vi.fn();
  const onStay = vi.fn();
  act(() => leaveGuard.current?.(onLeave, onStay));
  const leavePrompt = within(form.getByRole("group", { name: "Discard unsaved build changes?" }));
  expect(leavePrompt.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  await user.click(leavePrompt.getByRole("button", { name: "Keep editing" }));
  expect(onStay).toHaveBeenCalledTimes(1);
  expect(onLeave).not.toHaveBeenCalled();
  expect(notes).toHaveValue("Hold onto spell scroll.");

  // Toolbar Cancel uses the inline confirm too.
  await user.click(form.getByRole("button", { name: "Cancel" }));
  const prompt = within(form.getByRole("group", { name: "Discard unsaved build changes?" }));
  expect(prompt.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(form.queryByRole("group", { name: "Discard unsaved build changes?" })).not.toBeInTheDocument();
  expect(notes).toHaveValue("Hold onto spell scroll.");
  expect(onBuildClose).not.toHaveBeenCalled();

  await user.click(form.getByRole("button", { name: "Cancel" }));
  await user.click(form.getByRole("button", { name: "Discard changes" }));
  expect(onBuildClose).toHaveBeenCalledTimes(1);
  expect(onLeave).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

test("E25: a mouse back button pressed outside the editor leaves the prompt it opened with focus on Keep editing", async () => {
  const user = userEvent.setup();
  const leaveGuard = createRef<LeaveGuard | null>();
  server.use(http.get(`/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`, () => json(nerisVoss)));
  openHost(nerisVoss.entity.templateId, { leaveGuard });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");

  // The browser goes Back as the button goes down, and the page gets the press only after the
  // prompt opened: its default action then moves focus to what was pressed, here the page itself.
  act(() => void leaveGuard.current?.(() => {}, () => {}));
  const keep = form.getByRole("button", { name: "Keep editing" });
  expect(keep).toHaveFocus();
  fireEvent.mouseDown(document.body, { button: 3 });
  act(() => keep.blur());
  await waitFor(() => expect(keep).toHaveFocus());

  // The forward button too.
  fireEvent.mouseDown(document.body, { button: 4 });
  act(() => keep.blur());
  await waitFor(() => expect(keep).toHaveFocus());
});

test("E25: a mouse back button that goes Back on release opens the prompt with focus on Keep editing", async () => {
  const user = userEvent.setup();
  const leaveGuard = createRef<LeaveGuard | null>();
  server.use(http.get(`/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`, () => json(nerisVoss)));
  openHost(nerisVoss.entity.templateId, { leaveGuard });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");

  // The press comes first, with no prompt open: its default moves focus to what was pressed.
  const increase = form.getByRole("button", { name: "Increase Intelligence score" });
  fireEvent.mouseDown(increase, { button: 3 });
  act(() => increase.focus());
  // The browser goes Back as the button comes up, and the prompt opens.
  act(() => void leaveGuard.current?.(() => {}, () => {}));
  expect(form.getByRole("button", { name: "Keep editing" })).toHaveFocus();
});

test("E25: a mouse back button pressed over a stepper while the prompt is open puts focus back on Keep editing", async () => {
  const user = userEvent.setup();
  const leaveGuard = createRef<LeaveGuard | null>();
  server.use(http.get(`/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`, () => json(nerisVoss)));
  openHost(nerisVoss.entity.templateId, { leaveGuard });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");

  act(() => void leaveGuard.current?.(() => {}, () => {}));
  const keep = form.getByRole("button", { name: "Keep editing" });
  const increase = form.getByRole("button", { name: "Increase Intelligence score" });
  fireEvent.mouseDown(increase, { button: 3 });
  act(() => increase.focus());
  await waitFor(() => expect(keep).toHaveFocus());
});

test("E25: after Retry focus is on a control of the editor: Retry again when the refresh fails, else Cancel", async () => {
  const user = userEvent.setup();
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  let read: Promise<void> | null = null;
  let refreshFails = true;
  server.use(
    http.get(path, async () => {
      await read;
      return refreshFails && read ? apiError(500, "Could not refresh the sheet.") : json(nerisVoss);
    }),
    http.put(`${path}/build`, () => apiError(500, "Could not save build.")),
  );
  openHost(nerisVoss.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByRole("alert")).toHaveTextContent("Could not save build.");

  /** Presses Retry and finishes its refresh. Retry is disabled while it runs, and the browser moves focus off it. */
  async function retry() {
    const refreshed = deferred<void>();
    read = refreshed.promise;
    const button = form.getByRole("button", { name: "Retry" });
    await user.click(button);
    expect(button).toBeDisabled();
    act(() => button.blur());
    await act(async () => refreshed.resolve());
  }

  await retry();
  expect(await form.findByRole("alert")).toHaveTextContent("Could not refresh the sheet.");
  await waitFor(() => expect(form.getByRole("button", { name: "Retry" })).toHaveFocus());

  refreshFails = false;
  await retry();
  expect(await form.findByText(/Sheet refreshed/)).toBeVisible();
  await waitFor(() => expect(form.getByRole("button", { name: "Cancel" })).toHaveFocus());
});

test("E25: after a failed refresh the Build view offers one Retry, the editor's, and it brings the sheet back", async () => {
  const user = userEvent.setup();
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  let readFails = false;
  server.use(
    http.get(path, () => readFails ? apiError(500, "Injected failure") : json(nerisVoss)),
    http.put(`${path}/build`, () => apiError(500, "Injected failure")),
  );
  openHost(nerisVoss.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByRole("alert")).toHaveTextContent("Injected failure");

  readFails = true;
  await user.click(form.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(form.getByRole("button", { name: "Retry" })).toBeEnabled());
  // The sheet's read error still shows above the view, but its Retry would leave the editor's failure behind.
  const outside = screen.getAllByRole("alert").filter(alert => !form.queryAllByRole("alert").includes(alert));
  expect(outside.map(alert => alert.textContent)).toEqual(["Injected failure"]);
  const [only, ...others] = screen.getAllByRole("button", { name: "Retry" });
  expect(others).toEqual([]);
  expect(only).toBe(form.getByRole("button", { name: "Retry" }));

  readFails = false;
  await user.click(only);
  expect(await form.findByText(/Sheet refreshed/)).toBeVisible();
  expect(screen.queryAllByRole("alert").filter(alert => !form.queryAllByRole("alert").includes(alert))).toEqual([]);
  await waitFor(() => expect(form.getByRole("button", { name: "Cancel" })).toHaveFocus());
  expect(form.getByRole("button", { name: "Save" })).toBeEnabled();
});

test("the sheet's read error keeps its own Retry once the Build view with a failed Retry closes", async () => {
  const user = userEvent.setup();
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  let readFails = false;
  server.use(
    http.get(path, () => readFails ? apiError(500, "Injected failure") : json(nerisVoss)),
    http.put(`${path}/build`, () => apiError(500, "Injected failure")),
  );
  const { rerender } = openHost(nerisVoss.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Soon.");
  await user.click(form.getByRole("button", { name: "Save" }));
  readFails = true;
  await user.click(await form.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(form.getByRole("button", { name: "Retry" })).toBeEnabled());

  rerender(<PcSheetHost scope={scope} entityId={nerisVoss.entity.templateId} viewerRole="gm" tab="play" onTabChange={() => {}} />);
  expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("an outside leave: a newer one replaces the waiting one, Discard closes and leaves once, a save in flight declines at once", async () => {
  const user = userEvent.setup();
  const onBuildClose = vi.fn();
  const leaveGuard = createRef<LeaveGuard | null>();
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  const saved = deferred<void>();
  server.use(
    http.get(path, () => json(nerisVoss)),
    http.put(`${path}/build`, async () => {
      await saved.promise;
      return json(nerisVoss);
    }),
  );
  openHost(nerisVoss.entity.templateId, { onBuildClose, leaveGuard });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  const notes = form.getByRole("textbox", { name: "Progression notes" });
  await user.type(notes, "Soon.");

  const first = { onLeave: vi.fn(), onStay: vi.fn() };
  const second = { onLeave: vi.fn(), onStay: vi.fn() };
  act(() => leaveGuard.current?.(first.onLeave, first.onStay));
  act(() => leaveGuard.current?.(second.onLeave, second.onStay));
  expect(first.onStay).toHaveBeenCalledTimes(1);
  expect(form.getAllByRole("group", { name: "Discard unsaved build changes?" })).toHaveLength(1);
  await user.click(form.getByRole("button", { name: "Discard changes" }));
  expect(onBuildClose).toHaveBeenCalledTimes(1);
  expect(second.onLeave).toHaveBeenCalledTimes(1);
  expect(second.onStay).not.toHaveBeenCalled();
  expect(first.onLeave).not.toHaveBeenCalled();
  expect(notes).toHaveValue("");

  // A save in flight: nothing is asked, and the leave is declined in the caller's tick.
  await user.type(notes, "Later.");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(form.getByRole("button", { name: "Saving…" })).toBeDisabled();
  const during = { onLeave: vi.fn(), onStay: vi.fn() };
  leaveGuard.current?.(during.onLeave, during.onStay);
  expect(during.onStay).toHaveBeenCalledTimes(1);
  expect(during.onLeave).not.toHaveBeenCalled();
  await act(async () => saved.resolve());
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(form.queryByRole("group", { name: "Discard unsaved build changes?" })).not.toBeInTheDocument();
});

test("uncommitted TagInput training text marks the build dirty and is included on Save", async () => {
  const user = userEvent.setup();
  const onBuildGuardedChange = vi.fn();
  const leaveGuard = createRef<LeaveGuard | null>();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  let canonical = nerisVoss;
  const path = `/api/dnd5e/entities/${canonical.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(canonical)),
    http.put(`${path}/build`, async ({ request }) => {
      const change = await request.json() as PcBuildSave;
      saves.push(change);
      canonical = reprojectSheet(canonical, {
        build: change.build,
        revisions: { ...canonical.revisions, build: canonical.revisions.build + 1 },
      });
      return json(canonical);
    }),
  );

  openHost(canonical.entity.templateId, { leaveGuard, onBuildGuardedChange });
  const form = within(await screen.findByRole("form", { name: "Build" }));
  expect(form.getByRole("button", { name: "Close" })).toBeVisible();
  expect(form.getByRole("button", { name: "Save" })).toBeDisabled();

  const languagesInput = form.getByRole("textbox", { name: "Languages" });
  await user.type(languagesInput, "Sylvan");

  expect(form.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(form.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(onBuildGuardedChange).toHaveBeenLastCalledWith(true);
  const onLeave = vi.fn();
  act(() => leaveGuard.current?.(onLeave));
  await user.click(form.getByRole("button", { name: "Keep editing" }));
  expect(onLeave).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();

  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(saves[0]?.build.training.languages).toEqual(["Common", "Elvish", "Draconic", "Sylvan"]);
  expect(languagesInput).toHaveValue("");
  expect(form.getByRole("button", { name: "Close" })).toBeVisible();
  expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(onBuildGuardedChange).toHaveBeenLastCalledWith(false);
  confirm.mockRestore();
});

test("tabbing through untouched skill and save adjustment steppers keeps the build clean and writes no empty entries", async () => {
  const user = userEvent.setup();
  const onBuildGuardedChange = vi.fn();
  const leaveGuard = createRef<LeaveGuard | null>();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  let canonical = nerisVoss;
  const path = `/api/dnd5e/entities/${canonical.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(canonical)),
    http.put(`${path}/build`, async ({ request }) => {
      const change = await request.json() as PcBuildSave;
      saves.push(change);
      canonical = reprojectSheet(canonical, {
        build: change.build,
        revisions: { ...canonical.revisions, build: canonical.revisions.build + 1 },
      });
      return json(canonical);
    }),
  );

  openHost(canonical.entity.templateId, { leaveGuard, onBuildGuardedChange });
  const form = within(await screen.findByRole("form", { name: "Build" }));

  await user.click(form.getByRole("button", { name: /Skill overrides/ }));
  const acrobatics = within(form.getByRole("group", { name: "Acrobatics" }));
  await user.click(acrobatics.getByRole("textbox", { name: "Manual adjustment" }));
  await user.tab();

  await user.click(form.getByRole("button", { name: /Saving throw overrides/ }));
  const strSave = within(form.getByRole("group", { name: "Strength save" }));
  await user.click(strSave.getByRole("textbox", { name: "Manual adjustment" }));
  await user.tab();

  expect(form.getByRole("button", { name: "Close" })).toBeVisible();
  expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(onBuildGuardedChange).toHaveBeenLastCalledWith(false);
  // Clean: the leave goes on at once, in the caller's tick, without a prompt.
  const onLeave = vi.fn();
  leaveGuard.current?.(onLeave);
  expect(onLeave).toHaveBeenCalledTimes(1);
  expect(form.queryByRole("group", { name: "Discard unsaved build changes?" })).not.toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();

  await user.type(form.getByRole("textbox", { name: "Progression notes" }), "Clean overrides.");
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(await form.findByText("Build saved.")).toBeVisible();
  expect(saves[0]?.build.skills.acrobatics).toBeUndefined();
  expect(saves[0]?.build.saves.str).toBeUndefined();
  confirm.mockRestore();
});

test("changed class levels say that maximum HP stays as saved, unless it was edited or the sheet is in an encounter", async () => {
  const user = userEvent.setup();
  const hint = "Max HP stays 40. Change it under Basics.";
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  server.use(http.get(path, () => json(nerisVoss)));
  const { unmount } = openHost(nerisVoss.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  expect(form.queryByText(hint)).not.toBeInTheDocument();
  const level = form.getByRole("textbox", { name: "Warlock level" });
  await user.clear(level);
  await user.type(level, "3");
  expect(form.getByText(hint)).toBeVisible();
  await user.clear(level);
  await user.type(level, "2");
  expect(form.queryByText(hint)).not.toBeInTheDocument();
  await user.clear(level);
  await user.type(level, "3");
  const maxHp = form.getByLabelText("Maximum HP");
  await user.clear(maxHp);
  await user.type(maxHp, "46");
  expect(form.queryByText(hint)).not.toBeInTheDocument();
  unmount();

  server.use(http.get(path, () => json(boundNeris)));
  openHost(boundNeris.entity.templateId);
  const bound = within(await screen.findByRole("form", { name: "Build" }));
  const boundLevel = bound.getByRole("textbox", { name: "Warlock level" });
  await user.clear(boundLevel);
  await user.type(boundLevel, "3");
  expect(bound.queryByText(hint)).not.toBeInTheDocument();
});

test("Basics and defenses save as stat-block fields, and only the edited ones are sent", async () => {
  const user = userEvent.setup();
  const path = `/api/dnd5e/entities/${nerisVoss.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(nerisVoss)),
    http.put(`${path}/build`, async ({ request }) => {
      saves.push(await request.json() as PcBuildSave);
      return json(nerisVoss);
    }),
  );
  openHost(nerisVoss.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  const maxHp = form.getByLabelText("Maximum HP");
  await user.clear(maxHp);
  await user.type(maxHp, "46");
  await user.type(form.getByLabelText("Fly speed"), "30");
  await user.type(form.getByLabelText("Armor Class"), "17");
  const resistances = form.getByLabelText("Resistances");
  await user.clear(resistances);
  await user.type(resistances, "fire, cold (while raging, unarmored)");
  await waitFor(() => expect(form.getByRole("button", { name: "Save" })).toBeEnabled());
  await user.click(form.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0].entity).toEqual({
    abilityScores: nerisVoss.entity.abilityScores,
    hp: 46,
    speeds: { ...nerisVoss.entity.speeds, fly: 30 },
    resistances: [{ damageType: "fire" }, { damageType: "cold", conditionNote: "while raging, unarmored" }],
  });
  expect(saves[0].build.armor).toEqual({ ...nerisVoss.build.armor, manual: 17 });
});

test("a catalog class whose stored Hit Die differs from its option can be corrected, and a class known by name gets no rules fields", async () => {
  const sheet = reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    classes: nerisVoss.build.classes.map(entry => entry.id === NERIS_IDS.warlock
      ? { ...entry, origin: { name: "Warlock", book: "XPHB", catalogId: warlock.id }, hitDie: 10 } : entry),
  } });
  server.use(http.get(`/api/dnd5e/entities/${sheet.entity.templateId}/pc-sheet`, () => json(sheet)));
  openHost(sheet.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));

  // The option says d8; the stored d10 (an old fallback or a hand pick) stays editable.
  expect(await form.findByRole("combobox", { name: "Warlock hit die" })).toHaveValue("10");
  // Wizard casts by its name: typed rules would replace that, so none are offered.
  expect(form.queryByRole("group", { name: "Wizard rules" })).not.toBeInTheDocument();
});

test("a catalog class whose Hit Die matches its option shows it read-only", async () => {
  const sheet = reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    classes: nerisVoss.build.classes.map(entry => entry.id === NERIS_IDS.warlock
      ? { ...entry, origin: { name: "Warlock", book: "XPHB", catalogId: warlock.id }, hitDie: 8 } : entry),
  } });
  server.use(http.get(`/api/dnd5e/entities/${sheet.entity.templateId}/pc-sheet`, () => json(sheet)));
  openHost(sheet.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  expect(await form.findByLabelText("Warlock hit die")).toHaveTextContent("d8");
  expect(form.queryByRole("combobox", { name: "Warlock hit die" })).not.toBeInTheDocument();
});

test("clearing the Armor Class override sends a cleared override, so the sheet uses its calculated Armor Class again", async () => {
  const user = userEvent.setup();
  const overridden = reprojectSheet(nerisVoss, { build: { ...nerisVoss.build, armor: { ...nerisVoss.build.armor, manual: 17 } } });
  const path = `/api/dnd5e/entities/${overridden.entity.templateId}/pc-sheet`;
  const saves: PcBuildSave[] = [];
  server.use(
    http.get(path, () => json(overridden)),
    http.put(`${path}/build`, async ({ request }) => {
      saves.push(await request.json() as PcBuildSave);
      return json(nerisVoss);
    }),
  );
  openHost(overridden.entity.templateId);
  const form = within(await screen.findByRole("form", { name: "Build" }));
  const armorClass = form.getByLabelText("Armor Class");
  expect(armorClass).toHaveValue(17);
  await user.clear(armorClass);
  await waitFor(() => expect(form.getByRole("button", { name: "Save" })).toBeEnabled());
  await user.click(form.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0].build.armor).toEqual({ ...nerisVoss.build.armor, manual: null });
});
