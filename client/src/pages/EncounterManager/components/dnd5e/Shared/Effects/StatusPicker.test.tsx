import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { act, fireEvent, screen, within } from "@testing-library/react";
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

const bless = { id: 42, revision: 3, origin: "personal", preset: { name: "Bless" } };
const button = (name: string) => screen.getByRole("button", { name });
const requests = () => socket().emitsOf("encounter:request");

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
  await user.click(button("Conditions & effects"));
  await user.click(button("Blinded"));
  await screen.findByText(/Review before retrying/);
  expect(screen.queryByText(/immunity|submerged/i)).toBeNull();
  expect(screen.getByText(/Blinded was not applied/)).toBeInTheDocument();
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
  await screen.findByText(/No longer eligible: #8/);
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
    .toHaveTextContent(gm ? "+1" : "Prone");
  control([2], 4);
  const inspect = await screen.findByLabelText("Inspect Seren · Pending save, Prone");
  expect(inspect.title).toContain("Pending save");
  expect(inspect).toHaveTextContent("+1");
  await user.click(inspect);
  expect(within(screen.getByRole("dialog")).getByText("Pending save")).toBeInTheDocument();
  control([], 5);
  await screen.findByLabelText(gm ? "Inspect Seren · Pending save, Prone" : "Inspect Seren · Prone");
  expect(inspect.title.includes("Pending save")).toBe(gm);
  expect(inspect).toHaveTextContent(gm ? "+1" : "Prone");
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
  await screen.findByText("Remove unavailable");
  expect(screen.getByLabelText("Effect targets")).not.toHaveTextContent(/#4|Lookout/);
  expect(button("Prone")).toBeDisabled();
  expect(requests()).toHaveLength(0);
  await user.click(button("Remove unavailable"));
  await user.click(button("Prone"));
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
