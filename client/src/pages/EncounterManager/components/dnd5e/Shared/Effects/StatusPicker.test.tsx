import { effectSlice, projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { changeEffects, reconcileEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { updateEntityControllersCache } from "../../../../services/dnd5e/entityTemplateCache.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { EFFECT_KEYS } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { LiveEncounter } from "../../LiveEncounter/LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign({ id: 1 });
const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const scout: DnD5eEntityDetails = {
  templateId: 100, name: "Scout", role: "creature", controllerUserIds: [2], controllerRevision: 3,
  conditionImmunities: [{ conditionName: "blinded", conditionNote: "while submerged" },
    { conditionName: "incapacitated", conditionNote: "in sunlight" }],
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const seren = { ...scout, name: "Seren", templateId: 101, controllerUserIds: [] };
const copy = (id: number) => entity({
  instanceId: id, copyNumber: id, displayName: `Scout ${id}`, displayNameSource: "automatic",
  privateLabel: `Lookout ${id}`, affiliation: "enemy", inReserve: id === 5,
});
const fight = () => state(9, {
  id: 7, currentTurn: 1, turnGeneration: 10, initiativeOrder: [0, 4, 7, 8],
  entityStates: [
    entity({ instanceId: 0, templateId: 101 }), copy(4), copy(5), copy(7), copy(8),
  ],
  roster: {
    version: 1, nextGroupId: 2, lastCopyNumber: { 100: 8, 101: 1 },
    groups: [{ id: 1, memberIds: [4, 7, 8], name: "Scouts", initiative: 20, initiativeEntered: true, rollerId: 7 }],
    schedule: { actNext: [], remaining: [] },
  },
});
const socket = () => fakeSocket("/encounter");
const request = () => socket().emitsOf("encounter:request").at(-1)?.[0];
afterEach(() => resetFakeSockets());

async function board(gm = true, snapshot = fight()) {
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    http.get("/api/dnd5e/effects", () => json([bless])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={gm} playerBoard={gm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [campaign],
      user: testUser({ id: gm ? 1 : 2, isGm: gm }) },
  );
  await screen.findByLabelText("Conditions and effects for Seren");
  return { user: userEvent.setup(), queryClient };
}

const bless = { id: 42, revision: 3, origin: "homebrew", preset: { name: "Bless" } };
const button = (name: string) => screen.getByRole("button", { name });
const requests = () => socket().emitsOf("encounter:request");

test("E opens the real effect picker for the focused name and returns focus on Escape", async () => {
  const { user } = await board();
  const name = button("Seren");
  name.focus();
  await user.keyboard("e");
  expect(button("Remove Seren from targets")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(name).toHaveFocus();
  expect(requests()).toHaveLength(0);
});

test("Prone takes two clicks, then a reviewed Bless uses only the three draft recipients", async () => {
  const { user } = await board();
  const trigger = button("Conditions and effects for Seren");
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(within(screen.getByLabelText("Effect targets")).getAllByRole("button", { pressed: false })).toHaveLength(16);
  await user.click(button("Prone"));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "effect", values: {
    type: "apply", preset: { conditions: [{ name: "prone" }] }, targets: [{ instanceId: 0 }],
  } }] });
  expect(trigger).toHaveFocus();
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Remove Lookout 7 from targets"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "0");
  await user.click(button("Effects"));
  await user.click(await screen.findByText("Bless"));
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject({ requestedEvents: [{ type: "effect", values: {
    type: "preset", presetId: 42, revision: 3, targets: [{ instanceId: 4 }, { instanceId: 8 }, { instanceId: 0 }],
  } }] });
  expect(button("Select group Scouts")).toHaveAttribute("aria-pressed", "true");
});

test.each([true, false])("Stunned preflights implied immunity only when enabled (%s)", async enabled => {
  const snapshot = fight();
  snapshot.settings = { ...snapshot.settings, automation: { ...snapshot.settings.automation, impliedConditions: enabled } };
  const { user } = await board(true, snapshot);
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Stunned"));
  expect(requests()).toHaveLength(enabled ? 0 : 1);
  expect(!!screen.queryByText(/Possible immunity · Seren · incapacitated · in sunlight/)).toBe(enabled);
  if (enabled) await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    type: "apply", preset: { conditions: [{ name: "stunned" }] }, targets: [{ instanceId: 0 }],
  } }] });
});

test("a GM can include the warned member and review a refusal without losing edits", async () => {
  const { user } = await board();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  expect(screen.getByText(/Possible immunity/)).toHaveTextContent("Lookout 7 · blinded · while submerged");
  screen.getByLabelText("Effect name").focus();
  await user.keyboard("{End} at dusk");
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  expect(screen.getByLabelText("Effect name")).toHaveValue("Blinded at dusk");
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(1);
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    targets: [{ instanceId: 4 }, { instanceId: 7 }, { instanceId: 8 }],
  } }] });
});

test("a participating player sees neither immunity nor GM actions, even after rejection", async () => {
  const { user } = await board(false);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(screen.getByLabelText("Select Scout 1"));
  expect(screen.queryByLabelText("Member actions")).toBeNull();
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Effect" }));
  await user.click(button("Blinded"));
  // A player's ordinary choice waits for the review and an explicit Apply.
  expect(requests()).toHaveLength(0);
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  expect(screen.queryByText(/immunity|submerged/i)).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("a preset with a suppressed parent does not warn for the inactive child", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const { user } = await board(true, snapshot);
  const effect = { ...bless, preset: { name: "Fog", conditions: [
    { name: "restrained" }, { name: "blinded", dependsOn: "restrained" },
  ] } };
  server.use(http.get("/api/dnd5e/effects/suggestions/101", () => json([
    { effect, choice: { overrides: { suppress: ["restrained"] } }, snapshot: { saves: [] } },
  ])));
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Effects"));
  await user.click(await screen.findByText("Fog"));
  expect(screen.queryByText(/Possible immunity/)).toBeNull();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    type: "preset", overrides: { suppress: ["restrained"] },
  } }] });
});

test("suggestions follow the actor, preserving the reviewed variant and requiring missing DCs", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const { user } = await board(true, snapshot);
  const save = { ability: "wis", dc: { kind: "manual" }, boundary: "end", anchor: "target",
    onSuccess: "endRecipient", onFailure: "continue" };
  const effect = { ...bless, preset: { name: "Sleep", variants: [{ key: "deep", name: "Deep", rules: { saves: [save] } }] } };
  server.use(http.get("/api/dnd5e/effects/suggestions/101", ({ request }) =>
    json(new URL(request.url).searchParams.get("campaignId") === "1" ? [{ effect, matchedSources: [],
      choice: { variantKey: "deep", overrides: { concentration: false } }, snapshot: { saves: [{ ...save, dc: null }] } }] : [])));
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Effects"));
  await user.click(await screen.findByText("Sleep"));
  expect(button("Apply")).toBeDisabled();
  expect(screen.getByLabelText("WIS DC")).toHaveAttribute("max", String(Number.MAX_SAFE_INTEGER));
  screen.getByLabelText("WIS DC").focus();
  await user.keyboard("14");
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ values: {
    source: 0, presetId: 42, revision: 3, variantKey: "deep",
    overrides: { concentration: false, saves: [{ dc: { kind: "fixed", value: 14 } }] },
  } }] });
});

test("losing a projected source at the same revision removes the preview and blocks the old command", async () => {
  const { user, queryClient } = await board();
  const linked = { ...bless, sourceLinks: [{ kind: "item", id: 7 }],
    preset: { name: "Bless", sources: [{ candidateId: "local:item:7" }], reference: "Private folio" } };
  server.use(http.get("/api/dnd5e/effects", () => json([linked])));
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Effects"));
  await user.click(await screen.findByText("Bless"));
  expect(screen.getByPlaceholderText("Private folio")).toBeInTheDocument();
  server.use(http.get("/api/dnd5e/effects", () => json([bless])));
  await act(async () => { await queryClient.invalidateQueries({ queryKey: EFFECT_KEYS.all }); });
  await screen.findByText(/Effect or source changed/);
  expect(screen.queryByPlaceholderText("Private folio")).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("condition details preserve a long custom name and mark existing Prone before another application", async () => {
  const snapshot = fight();
  const name = "Unusually long name for a hand-entered magical effect on Seren";
  snapshot.entityStates[0].conditions = [name, "prone"].map(condition => ({
    name: condition, duration: null, startedOnRound: null,
  }));
  const { user } = await board(true, snapshot);
  await user.click(button("Inspect Seren · " + name + ", Prone"));
  expect(within(screen.getByRole("dialog")).getByText(name)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(button("Conditions and effects for Seren"));
  expect(button("Prone")).toHaveAttribute("aria-pressed", "true");
  await user.click(button("Prone"));
  expect(requests()).toHaveLength(0);
  expect(button("Apply")).toBeEnabled();
});

test("a vanished target stays in review until explicitly removed without resetting the one-off", async () => {
  const { user } = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Effects"));
  await user.click(button("One-off"));
  screen.getByLabelText("Effect name").focus();
  await user.keyboard("Moonlit");
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: "op-1", version: 1, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "rosterChange", values: { type: "park", memberIds: [8] } }],
  }));
  await screen.findByText(/No longer eligible: Lookout 8\./);
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Remove unavailable"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ values: {
    type: "apply", preset: { name: "Moonlit" }, targets: [{ instanceId: 4 }, { instanceId: 7 }],
  } }] });
});

const repeat = { ability: "wis", boundary: "end", anchor: "target", onSuccess: "endRecipient", onFailure: "continue" } as const;

test.each([true, false])("pending save inspection follows current control (GM %s)", async gm => {
  const snapshot = fight();
  snapshot.entityStates[0].conditions = [{ name: "prone", duration: null, startedOnRound: null }];
  snapshot.effects = {
    version: 1, nextId: 6, applications: [], legacy: [], manualConcentration: [], fallenProne: [],
    pending: [{ id: 5, occurrenceId: 4, applicationId: 2, recipientId: 3, revision: 1,
      instanceId: 0, reason: "repeat", status: "due", save: { ...repeat, dc: 17 } }],
  };
  const { user, queryClient } = await board(gm, snapshot);
  const control = (controllerUserIds: number[], controllerRevision: number) =>
    act(() => { queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
      { 100: scout, 101: { ...seren, controllerUserIds, controllerRevision } }); });
  expect(button(gm ? "Inspect Seren · Pending save, Prone" : "Inspect Seren · Prone"))
    .toHaveAttribute("title", expect.stringContaining("Prone"));
  control([2], 4);
  const inspect = await screen.findByLabelText("Inspect Seren · Pending save, Prone");
  expect(inspect.title).toContain("Pending save");
  await user.click(inspect);
  expect(within(screen.getByRole("dialog")).getByText("Pending save")).toBeInTheDocument();
  control([], 5);
  await screen.findByLabelText(gm ? "Inspect Seren · Pending save, Prone" : "Inspect Seren · Prone");
  expect(inspect.title.includes("Pending save")).toBe(gm);
  expect(inspect).toHaveAttribute("title", expect.stringContaining("Prone"));
  expect(!!screen.queryByText("Pending save")).toBe(gm);
});

test.each(["library", "suggestion", "variant"])("%s applies the reviewed DC even when the actor differs from fallback", async path => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const { user } = await board(true, snapshot);
  const saves = [{ ...repeat, dc: { kind: "sourceDC", fallback: 12 } }];
  const effect = { ...bless, preset: { name: "Sleep", sources: [{ candidateId: "local:item:7" }],
    saves, variants: [{ key: "deep", name: "Deep", rules: { saves } }] } };
  server.use(
    http.get("/api/dnd5e/effects", () => json([effect])),
    http.get("/api/dnd5e/effects/suggestions/101", () => json(path === "library" ? [] :
      [{ effect, snapshot: { saves: [{ ...repeat, dc: 17 }] } }])),
  );
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Effects"));
  if (path !== "library") await screen.findByText("Suggested");
  await user.click((await screen.findAllByText("Sleep"))[0]);
  if (path === "variant") await user.selectOptions(screen.getByLabelText("Variant"), "deep");
  const field = screen.getByLabelText("WIS DC");
  expect(field).toHaveValue(path === "suggestion" ? 17 : null);
  expect(button("Apply")).toHaveProperty("disabled", path !== "suggestion");
  if (path !== "suggestion") {
    field.focus();
    await user.keyboard("15");
  }
  const dc = path === "suggestion" ? 17 : 15;
  expect(field).toHaveValue(dc);
  await user.click(button("Apply"));
  const { requestedEvents: [{ values }] } = request() as { requestedEvents: { values: {
    variantKey?: string; overrides: unknown;
  } }[] };
  expect(values).toMatchObject({ source: 0, presetId: 42, overrides: { saves: [{ dc: { kind: "fixed", value: dc } }] } });
  expect(values.variantKey).toBe(path === "variant" ? "deep" : undefined);
  expect(resolveEffectSnapshot(effect.preset, { ...values, context: { sourceDC: 17 } }))
    .toMatchObject({ ok: true, value: { saves: [{ dc }] } });
});

test.each(["hide", "park"])("%s keeps unavailable player targets private until removed", async change => {
  const { user } = await board(false);
  await user.click(button("Conditions and effects for Scout 1"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "7");
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: "op-1", version: 1, createdAt: encounter.createdAt,
    appliedEvents: [change === "park" ? { type: "rosterChange", values: { type: "park", memberIds: [4] } }
      : { type: "setHidden", values: { targetId: 4, hidden: true } }],
  }));
  await screen.findByText("Unavailable target");
  expect(screen.getByLabelText("Effect targets")).not.toHaveTextContent(/#4|Lookout/);
  expect(button("Prone")).toBeDisabled();
  expect(requests()).toHaveLength(0);
  await user.click(button("Remove unavailable target"));
  await user.click(button("Prone"));
  expect(requests()).toHaveLength(0);
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ values: { targets: [{ instanceId: 7 }] } }] });
});

async function openEffects(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Effects"));
}

test("reopening the Effects tab shows the cached list at once and asks the server nothing", async () => {
  const { user } = await board();
  let reads = 0;
  server.use(http.get("/api/dnd5e/effects", () => { reads++; return json([bless]); }));
  await openEffects(user);
  await screen.findByText("Bless");
  expect(reads).toBe(1);
  await user.click(button("Conditions"));
  await user.click(button("Effects"));
  expect(screen.getByText("Bless")).toBeInTheDocument();
  expect(screen.queryByText("Loading effects…")).toBeNull();
  await user.click(button("Refresh"));
  expect(screen.getByText("Bless")).toBeInTheDocument();
  await vi.waitFor(() => expect(reads).toBe(2));
  expect(screen.queryByText("Loading effects…")).toBeNull();
});

test("suggestions render while the list request is still pending", async () => {
  const snapshot = fight();
  snapshot.currentTurn = 0;
  const { user } = await board(true, snapshot);
  const effect = { ...bless, id: 43, preset: { name: "Sleep" } };
  server.use(
    http.get("/api/dnd5e/effects", () => new Promise<Response>(() => undefined)),
    http.get("/api/dnd5e/effects/suggestions/101", () => json([{ effect, matchedSources: [], snapshot: { saves: [] } }])),
  );
  await openEffects(user);
  await screen.findByText("Suggested");
  expect(screen.getByText("Sleep")).toBeInTheDocument();
  expect(screen.getByText("Loading effects…")).toBeInTheDocument();
});

test("another viewer's cached list never appears for this viewer", async () => {
  const { user, queryClient } = await board();
  queryClient.setQueryData(EFFECT_KEYS.list({ userId: 99, isGm: true, campaignId: 1 }), [{ ...bless, id: 7, preset: { name: "Elsewhere" } }]);
  queryClient.setQueryData(EFFECT_KEYS.list({ userId: 1, isGm: true, campaignId: 2 }), [{ ...bless, id: 8, preset: { name: "Other table" } }]);
  server.use(http.get("/api/dnd5e/effects", () => new Promise<Response>(() => undefined)));
  await openEffects(user);
  await screen.findByText("Loading effects…");
  expect(screen.queryByText("Elsewhere")).toBeNull();
  expect(screen.queryByText("Other table")).toBeNull();
});

test("a catalog of 2,000 presets renders a bounded number of rows and the search reaches every one", async () => {
  const { user } = await board();
  const many = Array.from({ length: 2000 }, (_, index) => ({ ...bless, id: 1000 + index, preset: { name: `Preset ${index}` } }));
  server.use(http.get("/api/dnd5e/effects", () => json(many)));
  await openEffects(user);
  await screen.findByText("Preset 0");
  const rows = () => screen.getAllByRole("button", { name: /^Preset / });
  expect(rows().length).toBeLessThanOrEqual(60);
  expect(screen.queryByText("Preset 1999")).toBeNull();
  await user.click(screen.getByRole("button", { name: /Show more/ }));
  expect(rows().length).toBeLessThanOrEqual(120);
  fireEvent.change(screen.getByLabelText("Search effects"), { target: { value: "Preset 1999" } });
  expect(await screen.findByText("Preset 1999")).toBeInTheDocument();
});

test.each(["before", "after"])("a list read that started before the viewer's own write loses to the fresh list (old read finishes %s the save)", async order => {
  const { user } = await board();
  const old = [bless];
  const fresh = [bless, { ...bless, id: 43, preset: { name: "Moonlit" } }];
  let saved = false;
  let release = () => undefined as void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  server.use(
    http.get("/api/dnd5e/effects", async () => {
      reads++;
      if (reads > 1) return json(saved ? fresh : old);
      const answer = saved ? fresh : old;
      await gate;
      return json(answer);
    }),
    http.post("/api/dnd5e/effects", async () => { saved = true; return json(fresh[1]); }),
  );
  await openEffects(user);
  await user.click(button("One-off"));
  fireEvent.change(screen.getByLabelText("Effect name"), { target: { value: "Moonlit" } });
  fireEvent.change(screen.getByLabelText("Save as"), { target: { value: "Moonlit" } });
  if (order === "before") release();
  await user.click(button("Save copy"));
  await vi.waitFor(() => expect(saved).toBe(true));
  if (order === "after") release();
  await screen.findByText("Saved to your library.");
  await user.click(button("Back to library"));
  expect(await screen.findByRole("button", { name: /Moonlit/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Bless/ })).toBeInTheDocument();
});

/** Broadcast the effects another operator left behind as one operation. */
function changeBoard(version: number, before: EffectsState | undefined, after: EffectsState) {
  const ids = [...new Set([...before?.applications ?? [], ...after.applications].map(app => app.id))];
  const keys = { applications: ids, legacy: [], pending: [], manualConcentration: [], fallenProne: [] };
  operate(version, { type: "effectChange", values: {
    kind: "manual", keys, resolved: effectSlice(after, keys), nextId: after.nextId, affectedIds: [], references: [],
  } });
}
function operate(version: number, ...appliedEvents: DnD5eEncounterEvent[]) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents,
  }));
}
const scratch = { type: "damage", values: { targetId: 4, amount: 1 } } satisfies DnD5eEncounterEvent;

test("another action leaves an open addition alone, and it is sent with the version it was opened at", async () => {
  const { user } = await board();
  await user.click(button("Conditions and effects for Seren"));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "7");
  await user.click(button("Effects"));
  await user.click(await screen.findByText("Bless"));
  operate(1, scratch);
  expect(screen.queryByText("Use current board")).toBeNull();
  expect(button("Apply")).toBeEnabled();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: 0, requestedEvents: [{ values: { targets: [{ instanceId: 0 }, { instanceId: 7 }] } }] });
});

test("exhaustion sets a level, so it still asks for a review after another action while conditions do not", async () => {
  const { user } = await board();
  await user.click(button("Conditions and effects for Seren"));
  operate(1, scratch);
  expect(screen.queryByText("Use current board")).toBeNull();
  await user.click(button("Exhaustion"));
  expect(screen.getByText(/Board changed/)).toBeInTheDocument();
  expect(requests()).toHaveLength(0);
  expect(button("Prone")).toBeEnabled();
  await user.click(button("Use current board"));
  await user.click(button("Exhaustion"));
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ values: { type: "exhaustion", level: 1 } }] });
});

test.each([[true, /No answer/], [false, /Action failed/]] as const)(
  "a lost answer (%s) is not reported as a condition that was not applied", async (lost, message) => {
    const { user } = await board();
    socket().autoAck("encounter:request", () => lost ? undefined : { success: false, error: "Refused" });
    await user.click(button("Conditions and effects for Seren"));
    await user.click(button("Prone"));
    await screen.findByText(lost ? "Review again" : "Use current board");
    expect(screen.getByLabelText("Effect targets")).toHaveTextContent(message);
    expect(!!screen.queryByText(/was not applied/)).toBe(!lost);
    expect(button("Prone")).toBeDisabled();
    expect(button(lost ? "Review again" : "Use current board")).toBeEnabled();
    // The board was read again, never sent again.
    expect(requests()).toHaveLength(1);
  });

const spell = { ...bless, preset: { name: "Ward", concentration: true } };

/** Seren, or a player's own scout, holds Hold on two scouts, and the picker is open on a second concentration spell. */
async function replacing(gm = true) {
  const snapshot = normalizeDnD5eEncounterState({ ...fight(), currentTurn: 0 });
  const caster = gm ? 0 : 4;
  const cast = (name: string, on: number[]) => changeEffects(snapshot.effects!, snapshot, { type: "apply", source: caster,
    concentration: "replace", preset: { name, concentration: true }, targets: on.map(instanceId => ({ instanceId })) })!;
  projectBoard(snapshot, cast("Hold", [4, 7]));
  if (!gm) snapshot.entityStates.find(m => m.instanceId === 7)!.hidden = true;
  const view = await board(gm, snapshot);
  server.use(http.get("/api/dnd5e/effects", () => json([spell])));
  await openEffects(view.user);
  await view.user.selectOptions(screen.getByLabelText("Effect source"), String(caster));
  await view.user.click(await screen.findByText("Ward"));
  return { ...view, hold: snapshot.effects!, fog: cast("Fog", [8]), open: snapshot.version };
}
const named = (effects: EffectsState) => ({ source: 0, manual: false,
  applications: effects.applications.map(app => ({ id: app.id, recipients: app.recipients.map(r => r.id) })) });

test("replacing concentration shows what ends and names it, also after an unrelated action", async () => {
  const { user, hold, open } = await replacing();
  expect(screen.getByText("Replacing ends Hold on Lookout 4, Lookout 7.")).toBeInTheDocument();
  await user.click(button("Replace concentration"));
  operate(open + 1, scratch);
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: open, requestedEvents: [{ values: { concentration: "replace", replaces: named(hold) } }] });
});

test("a concentration that took the place of the one chosen must be chosen again", async () => {
  const { user, hold, fog, open } = await replacing();
  await user.click(button("Replace concentration"));
  changeBoard(open + 1, hold, fog);
  expect(screen.getByText("Concentration changed. Choose again.")).toBeInTheDocument();
  expect(screen.getByText("Replacing ends Fog on Lookout 8.")).toBeInTheDocument();
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Replace concentration"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: open, requestedEvents: [{ values: { replaces: named(fog) } }] });
});

test("choosing to apply without concentration still holds after the caster stopped concentrating", async () => {
  const { user, hold, open } = await replacing();
  await user.click(button("Apply without concentration"));
  changeBoard(open + 1, hold, { ...hold, applications: [] });
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ requestedEvents: [{ values: { concentration: "without" } }] });
});

test.each(["before", "after"])("an effect bound to the concentration counts as replaced when it was added %s the choice", async when => {
  const { user, hold, open } = await replacing();
  const snapshot = normalizeDnD5eEncounterState({ ...fight(), effects: hold });
  const bound = changeEffects(hold, snapshot, { type: "apply", source: 0, targets: [{ instanceId: 8 }],
    preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] } })!;
  if (when === "after") await user.click(button("Replace concentration"));
  changeBoard(open + 1, hold, bound);
  expect(screen.getByText("Replacing ends Hold on Lookout 4, Lookout 7 and Trapped on Lookout 8.")).toBeInTheDocument();
  expect(button("Apply")).toBeDisabled();
  expect(!!screen.queryByText("Concentration changed. Choose again.")).toBe(when === "after");
  await user.click(button("Replace concentration"));
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: open, requestedEvents: [{ values: { replaces: named(bound) } }] });
});

/** A player opens a concentration one-off from Scout 1, whose Hold reaches the given scouts. */
async function playerOneOff(on: number[], hide: number[] = []) {
  const snapshot = normalizeDnD5eEncounterState({ ...fight(), phase: "setup" });
  const cast = (state: typeof snapshot, name: string, targets: number[]) => changeEffects(state.effects!, state, { type: "apply",
    source: 4, concentration: "replace", preset: { name, concentration: true }, targets: targets.map(instanceId => ({ instanceId })) })!;
  const staged = cast(snapshot, "Hold", on);
  const running = { ...snapshot, phase: "running" as const };
  projectBoard(running, reconcileEffects(staged, snapshot, running));
  for (const id of hide) running.entityStates.find(m => m.instanceId === id)!.hidden = true;
  const { user } = await board(false, running);
  await openEffects(user);
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  await user.click(button("One-off"));
  fireEvent.change(screen.getByLabelText("Effect name"), { target: { value: "Ward" } });
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  return { user, hold: running.effects!, open: running.version, swap: (name: string, targets: number[]) => cast(running, name, targets) };
}
const hidden = (targetId: number, value: boolean) =>
  ({ type: "setHidden", values: { targetId, hidden: value } }) satisfies DnD5eEncounterEvent;
const picker = () => screen.getByLabelText("Effect targets");

test("a player learns nothing about a source that was hidden while its concentration changed, and must choose again on its return", async () => {
  const { user, hold, open, swap } = await playerOneOff([4, 7]);
  await user.click(button("Replace concentration"));
  operate(open + 1, hidden(4, true));
  await screen.findByText("Choose an available source.");
  const before = picker().textContent;
  changeBoard(open + 2, hold, swap("Fog", [4]));
  expect(picker().textContent).toBe(before);
  expect(before).not.toMatch(/Replac|Concentration changed/);
  operate(open + 3, hidden(4, false));
  expect(picker()).not.toHaveTextContent(/Concentration changed/);
  expect(button("Replace concentration")).toHaveAttribute("aria-pressed", "false");
  expect(button("Apply")).toBeDisabled();
});

test("a player is not shown that their caster waits for a target in reserve", async () => {
  const { user, open } = await playerOneOff([5]);
  expect(picker()).not.toHaveTextContent(/Replac|Choose concentration/);
  await user.click(button("Apply"));
  const sent = request() as { baseVersion: number; requestedEvents: { values: object }[] };
  expect(sent.baseVersion).toBe(open);
  expect(sent.requestedEvents[0].values).not.toHaveProperty("replaces");
  expect(JSON.stringify(sent)).not.toContain('"replace"');
});

const trap = (effects: EffectsState, source: number, targets: number[]) => changeEffects(effects,
  normalizeDnD5eEncounterState({ ...fight(), effects }), { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })),
    preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] } })!;

/** What a player is shown at each of two board changes, and after changing tabs. */
async function duringReplacement(hide: number[], change: "victim comes and goes" | "unrelated") {
  const { user, hold, open } = await playerOneOff([4], hide);
  await user.click(button("Replace concentration"));
  expect(button("Apply")).toBeEnabled();
  const bound = trap(hold, 4, [7]);
  const seen = [picker().textContent];
  for (const [before, after] of [[hold, bound], [bound, hold]]) {
    if (change === "unrelated") operate(open + seen.length, scratch);
    else changeBoard(open + seen.length, before, after);
    expect(button("Apply")).toBeDisabled();
    seen.push(picker().textContent);
  }
  await user.click(button("Conditions"));
  expect(button("Prone")).toBeDisabled();
  await user.click(button("Effects"));
  seen.push(picker().textContent);
  return { user, open, seen };
}

test.each([[[7], "victim comes and goes"], [[7], "unrelated"], [[], "victim comes and goes"], [[], "unrelated"]] as const)(
  "a player's replacement asks for a review after any change and goes on asking (hidden %j, %s)", async (hide, change) => {
    const { user, open, seen } = await duringReplacement([...hide], change);
    expect(seen[0]).not.toMatch(/Replacing ends|Board changed/);
    expect(seen[1]).toContain("Board changed. Review before applying.");
    expect(seen[1]).not.toMatch(/Concentration changed|Replacing ends|Trapped/);
    expect(seen.slice(2)).toEqual([seen[1], seen[1]]);
    await user.click(button("Use current board"));
    expect(button("Replace concentration")).toHaveAttribute("aria-pressed", "false");
    expect(button("Apply")).toBeDisabled();
    await user.click(button("Replace concentration"));
    await user.click(button("Apply"));
    const sent = request() as { requestedEvents: { values: object }[] };
    expect(sent).toMatchObject({ baseVersion: open + 2, requestedEvents: [{ values: { concentration: "replace" } }] });
    expect(sent.requestedEvents[0].values).not.toHaveProperty("replaces");
  });

test("a player's addition that replaces nothing is not interrupted by another action", async () => {
  const { user, open } = await playerOneOff([4, 7], [7]);
  await user.click(button("Apply without concentration"));
  operate(open + 1, scratch);
  expect(screen.queryByText("Use current board")).toBeNull();
  await user.click(button("Apply"));
  expect(request()).toMatchObject({ baseVersion: open, requestedEvents: [{ values: { concentration: "without" } }] });
});

test("after a refusal on a board that has not moved, changing the draft enables Apply again without a review", async () => {
  const { user } = await board();
  socket().autoAck("encounter:request", () => ({ success: false, error: "Effect unavailable" }));
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  await user.click(button("Apply"));
  await screen.findByText(/Review before retrying/);
  expect(button("Apply")).toBeDisabled();
  await user.click(button("Remove Lookout 7 from targets"));
  expect(screen.queryByText(/Review before retrying/)).toBeNull();
  expect(button("Apply")).toBeEnabled();
  socket().autoAck("encounter:request", () => ({ success: true }));
  await user.click(button("Apply"));
  expect(requests()).toHaveLength(2);
  expect(request()).toMatchObject({ requestedEvents: [{ values: { targets: [{ instanceId: 4 }, { instanceId: 8 }] } }] });
});

test("a refusal that follows a moved board, or no answer at all, still needs the review", async () => {
  const { user } = await board();
  socket().autoAck("encounter:request", () => undefined);
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  await user.click(button("Apply"));
  await screen.findByText(/No answer\. It may have applied\. Check the board before repeating it\./);
  await user.click(button("Remove Lookout 7 from targets"));
  expect(screen.getByText(/No answer/)).toBeInTheDocument();
  expect(button("Apply")).toBeDisabled();
});

test("a player's recipient notice and target count agree and name nothing hidden", async () => {
  const { user } = await board(false);
  await user.click(screen.getByLabelText("Select Scout 1"));
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Effect" }));
  await user.selectOptions(screen.getByLabelText("Add recipient"), "7");
  expect(screen.getByText("2 targets")).toBeInTheDocument();
  operate(1, hidden(7, true));
  expect(await screen.findByText("Unavailable target")).toBeInTheDocument();
  expect(screen.getByText("1 target")).toBeInTheDocument();
  expect(picker()).not.toHaveTextContent(/#7|Lookout 7|2 targets/);
});

test("the add picker leaves no ID of a source that was hidden while it was selected", async () => {
  const { user } = await board(false);
  await user.click(screen.getByLabelText("Select Scout 1"));
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Effect" }));
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  operate(1, hidden(4, true));
  await screen.findByText("Choose an available source.");
  const select = screen.getByLabelText("Effect source") as HTMLSelectElement;
  expect(select.value).toBe("unavailable");
  expect(select).toHaveDisplayValue("Unavailable source");
  expect(button("Prone")).toBeDisabled();
});

test("a player's open picker is cancelled when they lose control of their combatants", async () => {
  const { user, queryClient } = await board(false);
  await user.click(screen.getByLabelText("Select Scout 1"));
  await user.click(within(screen.getByRole("group", { name: "Board selection" })).getByRole("button", { name: "Effect" }));
  expect(picker()).toBeInTheDocument();
  act(() => updateEntityControllersCache(queryClient, 100, { controllerUserIds: [], controllerRevision: 4 }));
  await waitFor(() => expect(screen.queryByLabelText("Effect targets")).toBeNull());
  await waitFor(() => expect(screen.queryByLabelText("Select Scout 1")).toBeNull());
  // Control returns: nothing of the earlier draft comes back with it.
  act(() => updateEntityControllersCache(queryClient, 100, { controllerUserIds: [2], controllerRevision: 5 }));
  await screen.findByLabelText("Select Scout 1");
  expect(screen.queryByLabelText("Effect targets")).toBeNull();
  expect(screen.getByLabelText("Select Scout 1")).toHaveAttribute("aria-checked", "false");
});

test("a refusal that follows a board that really moved still needs the review before Apply", async () => {
  const { user } = await board();
  // The refusal is the server's answer to a request sent on the opening version, and the board moves before it arrives.
  socket().autoAck("encounter:request", () => {
    operate(1, scratch);
    return { success: false, error: "Version conflict" };
  });
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  await user.click(button("Apply"));
  await screen.findByText(/Board changed|Review before retrying/);
  await user.click(button("Remove Lookout 7 from targets"));
  expect(button("Apply")).toBeDisabled();
  expect(requests()).toHaveLength(1);
  await user.click(button("Use current board"));
  expect(button("Apply")).toBeEnabled();
});

const chestFight = (disguised: boolean) => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates[1], { displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised } });
  return snapshot;
};

test("Same creature still includes a disguised copy for the GM", async () => {
  const { user } = await board(true, chestFight(true));
  await user.click(button("Select group Scouts"));
  await user.click(button("Clear"));
  screen.getByRole("button", { name: "Lookout 4" }).focus();
  await user.keyboard(" ");
  await user.click(screen.getByRole("button", { name: "1 selected" }));
  await user.click(screen.getByRole("menuitem", { name: "Select same creature" }));
  expect(screen.getByRole("group", { name: "Board selection" })).toHaveTextContent("3 selected");
});

test("a disguise withholds the source's suggestions and drops one already chosen, keeping the library", async () => {
  const { user } = await board(false, chestFight(false));
  let asked = 0;
  server.use(http.get("/api/dnd5e/effects/suggestions/100", () => {
    asked++;
    return json([{ effect: { ...bless, id: 43, preset: { name: "Scout \u2014 Net" } }, matchedSources: [], snapshot: { saves: [] } }]);
  }));
  await openEffects(user);
  await user.selectOptions(screen.getByLabelText("Effect source"), "4");
  await user.click(await screen.findByText("Scout \u2014 Net"));
  expect(button("Apply")).toBeVisible();
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: "op-1", version: 1, createdAt: encounter.createdAt, appliedEvents: [{ type: "rosterChange", values: {
      type: "identity", instanceId: 4, displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised: true } } }],
  }));
  await screen.findByText("Bless");
  expect(screen.queryByText(/Net|Suggested/)).toBeNull();
  const before = asked;
  await user.click(button("Refresh"));
  await screen.findByText("Bless");
  expect(asked).toBe(before);
  expect(requests()).toHaveLength(0);
});

test.each([
  ["a disguised source", false, true, false],
  ["a disguised source since switched to manual tracking", false, true, true],
  ["a source the player knows", false, false, false],
  ["a disguised source, for the GM", true, true, false],
] as const)("Active on tells of a creature's preset only as far as its public name does: %s", async (_case, gm, disguised, manual) => {
  const known = gm || !disguised;
  const snapshot = chestFight(disguised);
  const normalized = normalizeDnD5eEncounterState(snapshot);
  const swallow = { ...bless, id: 43, preset: { name: "Kraken \u2014 Swallow" } };
  let effects = changeEffects(normalized.effects!, normalized, { type: "apply", source: 4, origin: { id: 43, revision: 3 },
    targets: [{ instanceId: 7 }], preset: swallow.preset })!;
  if (manual) {
    const [{ id: applicationId, revision }] = effects.applications;
    effects = changeEffects(effects, normalized, { type: "edit", applicationId, revision, source: "manual" })!;
  }
  const { user } = await board(gm, { ...snapshot, effects });
  server.use(http.get("/api/dnd5e/effects", () => json([swallow, { ...bless, id: 44, preset: { name: "Worm \u2014 Swallow" } }])));
  await user.click(button(`Conditions and effects for ${gm ? "Lookout 7" : "Scout 1"}`));
  await user.click(button("Effects"));
  await user.click(button("Refresh"));
  const activeOn = async (name: string) => {
    await user.click(await within(screen.getByLabelText("Effect targets")).findByRole("button", { name }));
    const shown = !!screen.queryByText(/^Active on/);
    await user.click(button("Back to library"));
    return shown;
  };
  expect([await activeOn("Kraken \u2014 Swallow"), await activeOn("Worm \u2014 Swallow")]).toEqual([known, false]);
});

test("an effect draft and a heal trade places, each with what was chosen in it", async () => {
  const { user } = await board();
  await user.click(button("Select group Scouts"));
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  await user.click(button("Set aside"));
  expect(button("Resume Effect · 3 targets")).toHaveFocus();
  await user.click(button("Heal"));
  await user.keyboard("7");
  await user.click(button("Switch drafts"));
  expect(screen.getByLabelText("Effect name")).toHaveValue("Blinded");
  expect(button("Apply")).toBeEnabled();
  expect(screen.getByText(/^Heal · 3 targets$/)).toBeVisible();
  await user.click(button("Switch drafts"));
  expect(screen.getByLabelText("Target amount")).toHaveValue("7");
  expect(screen.getByText(/^Effect · 3 targets$/)).toBeVisible();
});

test("what a replacement ends on someone off the board is named by who they are, never by a number", async () => {
  const { user, open } = await replacing();
  operate(open + 1, { type: "moveToGrave", values: { targetId: 7 } });
  const line = screen.getByText(/^Replacing ends Hold on/);
  expect(line).toHaveTextContent("Replacing ends Hold on Lookout 4, Lookout 7.");
  await user.click(button("Replace concentration"));
  expect(document.body).not.toHaveTextContent("#7");
});
