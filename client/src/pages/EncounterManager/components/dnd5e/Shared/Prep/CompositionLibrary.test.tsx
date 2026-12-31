import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { BoardLibrary, CompositionLibrary } from "./CompositionLibrary.js";

const api = "/api/dnd5e/encounters/library";
const board: DnD5eEncounter = {
  ...state(2), phase: "setup", version: 7, campaignId: 1, name: "Ford", description: "", status: "planned",
  location: "", difficulty: "medium", createdAt: "",
  entities: ["Scout", "Guard"].map((name, instanceId) => ({
    ...entity({ instanceId, templateId: 10 + instanceId, inReserve: true, initiative: 0, currentHp: 2 }),
    name, role: "creature", controllerUserIds: [], controllerRevision: 1,
    createdAt: "", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
    speeds: { walk: 30 }, size: "medium", alignment: "neutral",
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  })),
};
const row: EncounterComposition = {
  id: 5, campaignId: 1, name: "Patrol", kind: "squad", revision: 4, changed: false,
  members: [{ key: "a", templateId: 10, role: "creature", templateName: "Scout", initiative: 0 }],
};
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const props = { campaignId: 1, userId: 22, disabled: false, prep: { applyComposition: vi.fn(async () => false) } };

beforeEach(() => {
  sessionStorage.clear();
  props.prep.applyComposition.mockClear();
  server.use(
    http.get(api, () => json([row])),
    http.get("/api/dnd5e/encounters/prep", () => json({ templates: board.entities })),
    http.get("/api/dnd5e/effects", () => json([])),
  );
});

test("a squad saves only selected IDs at the reviewed version, with optional initiative and authored local effect targets", async () => {
  const user = userEvent.setup();
  const posts: unknown[] = [];
  server.use(http.post(api, async ({ request }) => {
    posts.push([new URL(request.url).search, await request.json()]);
    return json(row);
  }));
  const view = (version: number) => <BoardLibrary {...props} encounter={{ ...board, version }} />;
  const { rerender } = renderWithProviders(view(7));
  await user.click(await button("Encounter library"));
  await user.click(await button("Save from roster"));
  await user.click(await button("Squad"));
  await user.selectOptions(screen.getByLabelText("Destination"), "Global");
  await user.click(screen.getByLabelText(/Guard/));
  await user.click(screen.getByLabelText("Keep NPC initiative totals"));
  await user.click(await button("Add starting effect"));
  await user.type(screen.getByLabelText("Effect name"), "Fog");
  await user.click(screen.getAllByLabelText(/Guard/)[1]);
  rerender(view(8));
  expect(await button("Save squad")).toBeDisabled();
  await user.click(await button(/review current version/));
  await user.click(await button("Save squad"));
  await screen.findByText(/Saved Patrol/);
  expect(posts).toEqual([["", { name: "Ford", kind: "squad",
    selection: { encounterId: 12, expectedVersion: 8, includeInitiative: true, members: [{ instanceId: 1, key: "m1" }] },
    effects: [{ type: "manual", name: "Fog", source: "manual", targets: [{ key: "m1" }] }],
  }]]);
});

test("a renamed source requires review and a concurrent edit keeps the losing draft and explicit zero", async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  server.use(http.get(api, () => json([{ ...row, revision: writes.length ? 5 : 4, changed: true, members: [{ ...row.members[0], templateName: "Old" }] }])),
    http.post(api, async ({ request }) => {
      writes.push(await request.json());
      return json({ ...row, id: 6, name: "Patrol draft" });
    }),
    http.put(api + "/5", async ({ request }) => {
      writes.push(await request.json());
      return json({ message: "Composition changed.", revision: 5 }, 409);
    }));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.type(screen.getByLabelText(/^New encounter name/), "Ford");
  expect(await button("Create & prepare")).toBeDisabled();
  await user.click(await button("Review references"));
  await user.type(screen.getByLabelText(/^Library name/), " draft");
  expect(await button("Save library entry")).toBeDisabled();
  await user.click(await button("Accept current template"));
  await user.click(await button("Save library entry"));
  expect(await screen.findByText(/Conflict.*revision 5/)).toBeInTheDocument();
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Patrol draft");
  await user.click(await button("Save draft as a new copy"));
  await screen.findByText(/Saved Patrol draft/);
  expect(writes).toEqual([{ revision: 4, patch: { name: "Patrol draft", members: row.members } },
    { name: "Patrol draft", kind: "squad", members: row.members, groups: [], effects: [] }]);
});

test("target overrides clear inherited suppression and concentration but cannot replace a shared source clock", async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  const effect = { type: "manual", name: "Fog", source: "manual", targets: [{ key: "a" }], overrides: {
    conditions: [{ name: "blinded" }], suppress: ["blinded"], concentration: true,
    duration: { kind: "nextTurn", anchor: "source", boundary: "end" },
  } };
  server.use(http.get(api, () => json([{ ...row, effects: [effect] }])),
    http.put(api + "/5", async ({ request }) => { writes.push(await request.json()); return json(row); }));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.click(await button("Edit"));
  await user.click(screen.getByText(/Tracking for/));
  const target = within(screen.getByText(/Tracking for/).parentElement!);
  await user.selectOptions(target.getByLabelText("Duration"), "Manual");
  await user.selectOptions(target.getByLabelText("Concentration"), "Off");
  await user.click(target.getByLabelText(/Override conditions/));
  await user.click(target.getByRole("button", { name: "Remove blinded" }));
  await user.click(await button("Save library entry"));
  await screen.findByText(/source clock/);
  expect(writes).toEqual([]);
  await user.click(screen.getByText("Shared tracking"));
  await user.selectOptions(screen.getAllByLabelText("Duration")[0], "Manual");
  await user.click(await button("Save library entry"));
  await waitFor(() => expect(writes).toEqual([{ revision: 4, patch: { effects: [{
    ...effect, overrides: { ...effect.overrides, duration: { kind: "manual" } },
    targets: [{ key: "a", overrides: { duration: { kind: "manual" }, concentration: false, conditions: [], suppress: [] } }],
  }] } }]));
});

test("after an interrupted application a fresh join can retry only the reviewed revision on a still empty board", async () => {
  const user = userEvent.setup();
  sessionStorage.setItem("pendingComposition.22.1", JSON.stringify({ id: 5, revision: 4, encounterId: 12 }));
  const view = (version: number) => <BoardLibrary {...props} encounter={{ ...board, version, entities: [] }} />;
  const first = renderWithProviders(view(0));
  await user.click(await button("Add the setup"));
  await screen.findByText(/No answer came, and the board is still empty/);
  first.unmount();
  const second = renderWithProviders(view(0));
  await user.click(await button("Add the setup"));
  await screen.findByText(/No answer came, and the board is still empty/);
  second.unmount();
  renderWithProviders(view(1));
  expect(await screen.findByText(/The board changed and is still empty/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add the setup" })).toBeNull();
  expect(props.prep.applyComposition.mock.calls).toEqual(Array(2).fill([0, expect.objectContaining({ id: 5, revision: 4 })]));
});

test("an application checks the current scope and revision again, then sends just the reviewed identity and opening version", async () => {
  const user = userEvent.setup();
  let current = row;
  server.use(http.get(api, ({ request }) => json(new URL(request.url).searchParams.get("campaignId") === "1" ? [current] : [])));
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  await user.selectOptions(screen.getByLabelText("Browse"), "Global only");
  await screen.findByText(/No saved squads/);
  await user.selectOptions(screen.getByLabelText("Browse"), "Campaign and global");
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
  current = { ...row, revision: 5 };
  await user.click(await button("Add 1 combatant"));
  await screen.findByText(/Current revision 5/);
  expect(props.prep.applyComposition).not.toHaveBeenCalled();
  await user.click(await button("Review the current entry"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
  await user.click(await button("Add 1 combatant"));
  await screen.findByText(/No answer came/);
  expect(props.prep.applyComposition.mock.calls).toEqual([[7, { id: 5, revision: 5 }]]);
});

test.each(["resume", "add"])("Library %s replaces a first list read that still has the old copy count", async mode => {
  const user = userEvent.setup();
  const first = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const encounter = mode === "resume" ? { ...board, version: 0, entities: [] } : board;
  let copies = encounter.entities.length;
  server.use(http.get("/api/dnd5e/encounters/summaries", async () => {
    const entityCount = copies;
    started.resolve();
    if (entityCount === encounter.entities.length) await first.promise;
    return json({ encounters: [{ id: board.id, entityCount }] });
  }));
  function Count() {
    const list = useDnD5eEncounterSummaries(props.campaignId);
    return <p>Copies: {list.data?.[0]?.entityCount}</p>;
  }
  if (mode === "resume") sessionStorage.setItem("pendingComposition.22.1", JSON.stringify({ id: 5, revision: 4, encounterId: board.id }));
  const applyComposition = async () => {
    copies = encounter.entities.length + 1;
    return true;
  };
  renderWithProviders(<><Count /><BoardLibrary {...props} encounter={encounter} prep={{ applyComposition }} /></>,
    { user: testUser({ id: props.userId }) });
  await started.promise;
  try {
    if (mode === "add") {
      await user.click(await button("Encounter library"));
        }
    const apply = await button(mode === "resume" ? "Add the setup" : "Add 1 combatant");
    await waitFor(() => expect(apply).toBeEnabled());
    await user.click(apply);
    await screen.findByText(`Copies: ${encounter.entities.length + 1}`);
  } finally {
    await act(async () => first.resolve());
  }
  expect(screen.getByText(`Copies: ${encounter.entities.length + 1}`)).toBeInTheDocument();
});

test("a saved HP roll whose formula is no longer supported needs a replacement before creation", async () => {
  const user = userEvent.setup();
  const create = vi.fn(async () => undefined);
  server.use(http.get(api, () => json([{ ...row, members: [{ ...row.members[0], hp: "roll" }] }])));
  renderWithProviders(<CompositionLibrary {...props} create={create} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.type(screen.getByLabelText(/^New encounter name/), "Ford");
  await screen.findByText(/choose average or fixed HP/i);
  expect(await button("Create & prepare")).toBeDisabled();
  await user.click(await button("Edit"));
  await user.selectOptions(screen.getByLabelText("HP"), "Fixed");
  expect(await button("Save library entry")).toBeEnabled();
  expect(create).not.toHaveBeenCalled();
});

test("returning to base tracking inherits the shared clock, concentration and suppressed conditions", async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  const preset = { name: "Mist", concentration: true, duration: { kind: "nextTurn", anchor: "source", boundary: "end" } };
  const effect = { type: "preset", effect: { kind: "library", id: 2, revision: 1 }, source: "manual", targets: [{ key: "a", overrides: { reference: null } }],
    overrides: { duration: { kind: "manual" }, concentration: false, conditions: [{ name: "blinded" }], suppress: ["blinded"] } };
  server.use(http.get(api, () => json([{ ...row, effects: [effect] }])),
    http.get("/api/dnd5e/effects", () => json([{ kind: "library", id: 2, revision: 1, preset }])),
    http.put(api + "/5", async ({ request }) => { writes.push(await request.json()); return json(row); }));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.click(await button("Edit"));
  await user.click(screen.getByText(/Tracking for/));
  const target = within(screen.getByText(/Tracking for/).parentElement!);
  await user.selectOptions(target.getByLabelText("Duration"), "Rounds");
  await user.selectOptions(target.getByLabelText("Duration"), "Use base duration");
  await user.selectOptions(target.getByLabelText("Concentration"), "true");
  await user.selectOptions(target.getByLabelText("Concentration"), "Use base concentration");
  await user.click(target.getByLabelText(/Override conditions/));
  await user.click(target.getByLabelText(/Override conditions/));
  expect(target.getByRole("button", { name: /Clear condition suppression.*blinded/ })).toBeVisible();
  await user.click(await button("Save library entry"));
  await screen.findByText(/Saved Patrol/);
  expect(writes).toEqual([{ revision: 4, patch: { effects: [effect] } }]);
});

const mist = (more: { id?: number; revision?: number; name?: string } = {}) =>
  ({ kind: "library", id: more.id ?? 2, revision: more.revision ?? 1, preset: { name: more.name ?? "Mist" } });
const misty = { type: "preset" as const, effect: { kind: "library" as const, id: 2, revision: 1 }, source: "manual" as const, targets: [{ key: "a" }] };

/** Answers the full preset list and records the scope of each read. */
function readPresets(answer: (scope: string | null) => Response | Promise<Response>) {
  const reads: (string | null)[] = [];
  server.use(http.get("/api/dnd5e/effects", ({ request }) => {
    const scope = new URL(request.url).searchParams.get("campaignId");
    reads.push(scope);
    return answer(scope);
  }));
  return reads;
}

test("only an entry that names a preset reads the presets, in a library that holds both kinds", async () => {
  const user = userEvent.setup();
  const reads = readPresets(() => json([mist()]));
  server.use(http.get(api, () => json([
    row,
    { ...row, id: 6, name: "Fogbound", effects: [{ type: "manual", name: "Fog", source: "manual", targets: [{ key: "a" }] }] },
    { ...row, id: 7, name: "Misty", effects: [misty] },
  ])));
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  const add = () => screen.getByRole("button", { name: "Add 1 combatant" });
  for (const name of [/^Fogbound/, /^Patrol/]) {
    await user.click(await button(name));
    await waitFor(() => expect(add()).toBeEnabled());
  }
  await user.click(add());
  await screen.findByText(/No answer came/);
  expect(props.prep.applyComposition.mock.calls).toEqual([[7, { id: 5, revision: 4 }]]);
  expect(reads).toEqual([]);

  await user.click(await button(/^Misty/));
  await screen.findByText(/^Mist\b/);
  expect(reads).toEqual(["1"]);
});

test.each([
  ["was revised", [mist({ revision: 2 })]],
  ["is gone", []],
])("an entry whose preset %s has to be reviewed before use", async (_case, presets) => {
  const user = userEvent.setup();
  readPresets(() => json(presets));
  server.use(http.get(api, () => json([{ ...row, effects: [misty] }])));
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  await screen.findByText(/References changed/);
  expect(await button("Add 1 combatant")).toBeDisabled();
});

test("a failed preset list blocks an entry that names a preset until Retry reads it", async () => {
  const user = userEvent.setup();
  let failing = true;
  readPresets(() => failing ? new Response("{}", { status: 500 }) : json([mist()]));
  server.use(http.get(api, () => json([{ ...row, effects: [misty] }])));
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  await screen.findByText(/Could not check references/);
  expect(await button("Add 1 combatant")).toBeDisabled();
  failing = false;
  await user.click(await button("Retry"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 combatant" })).toBeEnabled());
});

test("a first added effect reads the presets, and a failed read keeps the draft savable and offers Retry", async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  let failing = true;
  const reads = readPresets(() => failing ? new Response("{}", { status: 500 }) : json([mist()]));
  server.use(http.put(api + "/5", async ({ request }) => { writes.push(await request.json()); return json(row); }));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.click(await button("Edit"));
  await user.type(screen.getByLabelText(/^Library name/), " two");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save library entry" })).toBeEnabled());
  expect(reads).toEqual([]);

  await user.click(await button("Add starting effect"));
  await screen.findByText(/Could not load effects/);
  await user.type(screen.getByLabelText("Effect name"), "Fog");
  await user.click(screen.getByRole("checkbox", { name: "Scout" }));
  expect(await button("Save library entry")).toBeEnabled();

  failing = false;
  await user.click(await button("Retry"));
  await screen.findByRole("option", { name: /^Mist/ });
  expect(screen.getByLabelText("Effect name")).toHaveValue("Fog");
  expect(screen.queryByText(/Could not load effects/)).toBeNull();
  await user.selectOptions(screen.getByLabelText("Effect preset"), "library:2");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save library entry" })).toBeEnabled());
  await user.click(await button("Save library entry"));
  await waitFor(() => expect(writes).toEqual([{ revision: 4, patch: { name: "Patrol two", effects: [misty] } }]));
});

test("accepting a changed spell drops a slot that it has no use for any more", async () => {
  const user = userEvent.setup();
  const rest = { type: "preset", source: "manual", targets: [{ key: "a" }] };
  const effect = { ...rest, effect: { kind: "spell", id: 9, revision: 1 }, castLevel: 4 };
  const writes: unknown[] = [];
  server.use(http.put(api + "/5", async ({ request }) => { writes.push(await request.json()); return json(row); }));
  server.use(http.get(api, () => json([{ ...row, effects: [effect] }])));
  readPresets(() => json([{ kind: "spell", id: 9, revision: 2, origin: "edited", source: "HB", level: 1, preset: { name: "Grip" } }]));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.click(await button("Edit"));
  await user.click(await button(/Accept revision 2/));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save library entry" })).toBeEnabled());
  await user.click(await button("Save library entry"));
  await waitFor(() => expect(writes).toEqual([{ revision: 4, patch: { effects: [{ ...rest, effect: { kind: "spell", id: 9, revision: 2 } }] } }]));
});

test("a starting spell effect asks which part is meant, and keeps the effect itself as an answer", async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  const effect = { type: "preset", effect: { kind: "spell", id: 9, revision: 1 }, source: "manual", targets: [{ key: "a" }] };
  server.use(http.get(api, () => json([{ ...row, effects: [effect] }])),
    http.get("/api/dnd5e/effects", () => json([{ kind: "spell", id: 9, revision: 1, level: 1, source: "TEST", bySlot: [],
      preset: { name: "Omen", variants: [{ key: "luck", name: "Luck", rules: {} }] } }])),
    http.put(api + "/5", async ({ request }) => { writes.push(await request.json()); return json(row); }));
  renderWithProviders(<CompositionLibrary {...props} close={vi.fn()} />);
  await user.click(await button("Squads"));
  await user.click(await button("Edit"));
  const choice = await screen.findByLabelText("Effect");
  await waitFor(() => expect(choice).toHaveDisplayValue("Choose…"));
  await user.type(screen.getByLabelText(/^Library name/), " two");
  await user.click(await button("Save library entry"));
  expect(await screen.findByText("Choose the effect of Omen.")).toBeVisible();
  expect(writes).toEqual([]);
  await user.selectOptions(choice, "Omen");
  await user.click(await button("Save library entry"));
  await waitFor(() => expect(writes).toEqual([{ revision: 4, patch: { name: "Patrol two", effects: [{ ...effect, variantKey: null }] } }]));
});

test("a destination changed during a slow read offers only that destination's presets and keeps the draft", async () => {
  const user = userEvent.setup();
  const slow = Promise.withResolvers<void>();
  const reads = readPresets(async scope => {
    if (scope !== "1") return json([mist({ id: 3, name: "Global mist" })]);
    await slow.promise;
    return json([mist({ name: "Campaign mist" })]);
  });
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  await user.click(await button("Save from roster"));
  await user.click(await button("Add starting effect"));
  await user.type(screen.getByLabelText("Effect name"), "Fog");
  await user.selectOptions(screen.getByLabelText("Destination"), "Global");
  await screen.findByRole("option", { name: /^Global mist/ });
  await act(async () => slow.resolve());
  expect(reads).toEqual(["1", null]);
  expect(screen.queryByRole("option", { name: /^Campaign mist/ })).toBeNull();
  expect(screen.getByLabelText("Effect name")).toHaveValue("Fog");
});

test("the library opens on its entry, and Escape asks once before an unsaved draft is dropped", async () => {
  const user = userEvent.setup();
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  const entry = await button(/^Patrol/);
  await waitFor(() => expect(entry).toHaveFocus());

  await user.click(await button("Edit"));
  await user.type(screen.getByLabelText(/^Library name/), " two");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Discard unsaved changes?" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Discard unsaved changes?" })).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Library name/)).toHaveValue("Patrol two");

  // Put back as it was, there is nothing to ask about.
  await user.clear(screen.getByLabelText(/^Library name/));
  await user.type(screen.getByLabelText(/^Library name/), "Patrol");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test.each(["Edit", "Duplicate", "Save from roster"])("Back to library from %s asks before a changed draft is dropped, and not otherwise", async view => {
  const user = userEvent.setup();
  renderWithProviders(<BoardLibrary {...props} encounter={board} />);
  await user.click(await button("Encounter library"));
  await button(/^Patrol/);
  const question = () => screen.queryByRole("dialog", { name: "Discard unsaved changes?" });
  const name = () => screen.getByLabelText(view === "Save from roster" ? /name/i : /^Library name/);

  await user.click(await button(view));
  await user.click(await button("Back to library"));
  expect(question()).not.toBeInTheDocument();
  expect(await button(view)).toBeVisible();

  await user.click(await button(view));
  await user.type(name(), " two");
  await user.click(await button("Back to library"));
  await user.click(await button("Keep editing"));
  expect(question()).not.toBeInTheDocument();
  expect(name()).toHaveDisplayValue(/ two$/);
  expect(await button("Back to library")).toHaveFocus();

  await user.click(await button("Back to library"));
  await user.click(await button("Discard changes"));
  expect(question()).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: /^Patrol/ })).toHaveFocus());
  expect(screen.getByRole("dialog", { name: "Encounter library" })).toBeVisible();
});
