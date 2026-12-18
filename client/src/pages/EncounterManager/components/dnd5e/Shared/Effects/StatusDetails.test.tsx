import { afterDamage } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { act, screen, within } from "@testing-library/react";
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
const fight = () => normalizeDnD5eEncounterState(state(9, {
  id: 7, version: 3, currentTurn: 1, turnGeneration: 10, initiativeOrder: [0, 4, 7, 8],
  entityStates: [
    entity({ instanceId: 0, templateId: 101 }), copy(4), copy(5), copy(7), copy(8),
  ],
  roster: {
    version: 1, nextGroupId: 2, lastCopyNumber: { 100: 8, 101: 1 },
    groups: [{ id: 1, memberIds: [4, 7, 8], name: "Scouts", initiative: 20, initiativeEntered: true, rollerId: 7 }],
    schedule: { actNext: [], remaining: [] },
  },
}));
const socket = () => fakeSocket("/encounter");
const request = () => socket().emitsOf("encounter:request").at(-1)?.[0];
afterEach(() => resetFakeSockets());

async function board(snapshot: ReturnType<typeof fight>, gm = true, autoAccept = true) {
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  if (autoAccept) socket().autoAck("encounter:request", () => ({ success: true }));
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

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const save = { ability: "wis", dc: { kind: "fixed", value: 15 }, boundary: "end", anchor: "source",
  onSuccess: "endRecipient", onFailure: "continue" } as const;
const flash = {
  type: "apply", source: 0, preset: { name: "Flash", conditions: [{ name: "blinded" }], reference: "page 7",
    duration: { kind: "rounds", count: 2, anchor: "source", boundary: "start" } },
  targets: [{ instanceId: 7 }, { instanceId: 8 }],
} satisfies EffectChange;

function apply(snapshot: ReturnType<typeof fight>, command: EffectChange) {
  projectBoard(snapshot, changeEffects(snapshot.effects!, snapshot, command)!);
}

test("a pinned inspector leaves removal on the picked tile, for just one source and recipient", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  apply(snapshot, { ...flash, source: 4 });
  const { user } = await board(snapshot);
  await user.click(button(/^Pin entity:/));
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button("Inspect Lookout 7 · Blinded ×2, Flash ×2"));
  const second = within(screen.getByRole("region", { name: "Flash application 4" }));
  expect(second.getByText(/Source · Lookout 4/)).toBeInTheDocument();
  expect(second.getAllByText(/2 remaining/)[0]).toBeInTheDocument();
  await user.click(second.getByRole("button", { name: "Remove from target" }));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "remove", applicationId: 4, recipientId: 5, revision: 1,
  } }] });
  expect(button(/^Unpin entity:/)).toBeInTheDocument();
});

test("a participant can suppress one condition without caster control or access to a private peer", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  snapshot.entityStates.find(m => m.instanceId === 8)!.hidden = true;
  const { user } = await board(snapshot, false);
  await user.click(button(/^Inspect Scout 2 ·/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).not.toHaveTextContent(/Lookout|Whole application|Scout 3|immunity/i);
  expect(within(dialog).queryByLabelText("Exhaustion level")).toBeNull();
  await user.click(button("End only blinded"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "suppress", applicationId: 1, recipientId: 2, condition: "blinded", revision: 1,
  } }] });
});

test("the source picker validates each target's own save before converting to manual tracking", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, targets: [{ instanceId: 7 }, { instanceId: 8, overrides: { saves: [save] } }] });
  const { user } = await board(snapshot);
  await user.click(button("Conditions and effects for Seren"));
  await user.click(button("Manage Seren"));
  await user.click(screen.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  await user.click(button("Set manual tracking"));
  expect(button("Save tracking")).toBeDisabled();
  expect(screen.getByText(/change all source turns/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Application source"), "4");
  await user.click(screen.getByLabelText(/Clear reference/));
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "edit", source: 4, applicationId: 1, revision: 1,
    overrides: { concentration: false, reference: null, duration: { kind: "manual" }, saves: [] },
  } }] });
});

test("a refused edit keeps the frozen draft and a later operation blocks retry", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, origin: { id: 9, revision: 12 } });
  const { user } = await board(snapshot);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button(/^Inspect Lookout 7 ·/));
  await user.click(button("Edit target"));
  await user.type(screen.getByLabelText("Reference"), "corrected");
  await user.click(button("Save tracking"));
  await screen.findByText(/Change refused/);
  expect(screen.getByLabelText("Reference")).toHaveValue("corrected");
  expect(button("Save tracking")).toBeDisabled();
  await user.click(button("Review draft"));
  expect(button("Save tracking")).toBeEnabled();
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: "op-4", version: 4, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "damage", values: { targetId: 0, amount: 1 } }],
  }));
  await screen.findByText(/Board changed/);
  expect(button("Save tracking")).toBeDisabled();
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "recipient", applicationId: 1, revision: 1, recipientId: 2, overrides: { reference: "corrected" },
  } }] });
});

test("a controller can adjust only the pending occurrence and loses the open control on reassignment", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, preset: { ...flash.preset, saves: [save] } });
  snapshot.effects!.pending.push({ id: 5, occurrenceId: 4, applicationId: 1, revision: 2, recipientId: 2,
    instanceId: 7, reason: "repeat", status: "due", save: { ...save, dc: 15 } });
  snapshot.effects!.nextId = 6;
  const { user, queryClient } = await board(snapshot, false);
  await user.click(button(/^Inspect Scout 2 ·/));
  await user.click(screen.getByText("Override this check only"));
  await user.selectOptions(screen.getByLabelText("Check ability"), "dex");
  await user.clear(screen.getByLabelText("Check DC"));
  await user.click(button("Update check"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "resolve", outcome: "override", ability: "dex", dc: null, pendingId: 5, revision: 2,
  } }] });
  await user.click(button(/^Inspect Scout 2 ·/));
  await user.click(screen.getByText("Override this check only"));
  act(() => { queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
    { 100: { ...scout, controllerUserIds: [], controllerRevision: 4 }, 101: seren }); });
  await screen.findByLabelText("Inspect Scout 2 · Blinded, Flash");
  expect(screen.queryByText(/Flash · #1 · check/)).toBeNull();
  expect(screen.queryByLabelText("Check DC")).toBeNull();
});

test("level six requires explicit GM confirmation and sends no removal", async () => {
  const snapshot = fight();
  snapshot.entityStates[0].exhaustion = 5;
  const { user } = await board(snapshot);
  await user.click(button("Inspect Seren · Exhaustion 5"));
  await user.selectOptions(screen.getByLabelText("Exhaustion level"), "6");
  await user.click(button("Set level"));
  await user.keyboard("{Escape}");
  expect(request()).toBeUndefined();
  await user.click(button("Set level"));
  await user.click(button("Apply level six"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "exhaustion", instanceId: 0, level: 6, confirmed: true,
  } }] });
});

test("replacing manual concentration needs an explicit choice on the captured source", async () => {
  const snapshot = fight();
  snapshot.effects!.manualConcentration.push(0);
  apply(snapshot, flash);
  projectBoard(snapshot, afterDamage(snapshot.effects!, 0, 3, false));
  const { user } = await board(snapshot);
  await user.click(button("Inspect Seren · Pending save, Concentrating"));
  expect(screen.getByText(/Manual concentration · check #/)).toBeVisible();
  expect(button("End manual concentration")).toBeEnabled();
  await user.click(screen.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  expect(button("Save tracking")).toBeDisabled();
  await user.click(button("Replace concentration"));
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "edit", applicationId: 1, revision: 1, overrides: { concentration: true }, concentration: "replace",
  } }] });
});

test.each([true, false])("restoring a target uses the application's frozen implications (%s)", async implied => {
  const snapshot = fight();
  snapshot.settings = { ...snapshot.settings, automation: { ...snapshot.settings.automation, impliedConditions: implied } };
  apply(snapshot, { ...flash, preset: { name: "Shock", conditions: [{ name: "stunned" }] },
    targets: [{ instanceId: 7, overrides: { suppress: ["stunned"] } }] });
  snapshot.settings = { ...snapshot.settings, automation: { ...snapshot.settings.automation, impliedConditions: !implied } };
  const { user } = await board(snapshot);
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button(/Inspect Lookout 7 · Shock/));
  await user.click(button("Edit target"));
  expect(screen.queryByText(/Possible immunity/)).toBeNull();
  await user.click(button(/Restore suppressed conditions/));
  expect(!!screen.queryByText(/Possible immunity · Lookout 7 · incapacitated · in sunlight/)).toBe(implied);
});

test("after reload a suppressed namesake stays editable without presenting an active condition", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, preset: { ...flash.preset, name: "Blinded" } });
  apply(snapshot, { type: "suppress", applicationId: 1, recipientId: 2, revision: 1, condition: "blinded" });
  const { user } = await board(snapshot);
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button("Inspect Lookout 7 · Blinded (suppressed)"));
  expect(screen.queryByText(/Cannot see/)).toBeNull();
  await user.click(button("Edit target"));
  await user.click(button(/Restore suppressed conditions/));
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "recipient", applicationId: 1, revision: 2, recipientId: 2, overrides: { suppress: [] },
  } }] });
});

test("editing a frozen actor save never substitutes an unverified fallback DC", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, preset: { ...flash.preset, saves: [save] } });
  const { user } = await board(snapshot);
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button(/^Inspect Lookout 7 ·/));
  await user.click(button("Edit target"));
  await user.click(screen.getByLabelText(/Override saves/));
  expect(screen.getByLabelText("DC")).toHaveValue(15);
  await user.selectOptions(screen.getByLabelText("DC from"), "sourceDC");
  await user.type(screen.getByLabelText("Fallback DC"), "12");
  expect(button("Save tracking")).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("DC from"), "fixed");
  await user.clear(screen.getByLabelText("DC"));
  await user.type(screen.getByLabelText("DC"), "17");
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "recipient", applicationId: 1, revision: 1, recipientId: 2,
    overrides: { saves: [{ ...save, dc: { kind: "fixed", value: 17 } }] },
  } }] });
});

test("coincident repeat saves identify the application and update only the selected check", async () => {
  const snapshot = fight();
  const repeat = { ...save, anchor: "target" } as const;
  for (const source of [0, 4]) {
    apply(snapshot, { ...flash, source, preset: { name: "Flash", saves: [repeat] }, targets: [{ instanceId: 7 }] });
  }
  const effects = snapshot.effects!;
  const occurrenceId = effects.nextId++;
  for (const app of effects.applications) {
    effects.pending.push({ id: effects.nextId++, occurrenceId, applicationId: app.id, recipientId: app.recipients[0].id,
      revision: 2, instanceId: 7, reason: "repeat", status: "deferred", save: { ...repeat, dc: 15 } });
  }
  const { user } = await board(snapshot);
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button(/^Inspect Lookout 7 · Pending save/));
  expect(screen.getByRole("region", { name: "Flash · #1 · check #6" })).toHaveTextContent("Flash · #1 · check #6");
  const second = within(screen.getByRole("region", { name: "Flash · #3 · check #7" }));
  expect(second.getByText("Flash · #3 · check #7")).toBeVisible();
  await user.click(second.getByText("Override this check only"));
  await user.clear(second.getByLabelText("Check DC"));
  await user.type(second.getByLabelText("Check DC"), "17");
  await user.click(second.getByRole("button", { name: "Update check" }));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ values: {
    type: "resolve", outcome: "override", ability: "wis", dc: 17, pendingId: 7, revision: 2,
  } }] });
});

function buriedSource() {
  const snapshot = fight();
  apply(snapshot, { type: "apply", source: 8, targets: [{ instanceId: 8 }], preset: { name: "Ward" } });
  snapshot.entityStates.find(m => m.instanceId === 8)!.inGrave = true;
  snapshot.initiativeOrder = snapshot.initiativeOrder.filter(id => id !== 8);
  return snapshot;
}

test("the GM can end a grave member's self-link before removal without restoring or targeting it", async () => {
  const { user } = await board(buriedSource());
  await user.click(button(/in the grave/));
  await user.click(button(/^Manage · Ward/));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByLabelText("Exhaustion level")).toBeNull();
  expect(dialog.queryByRole("button", { name: /Add another/ })).toBeNull();
  await user.click(dialog.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  expect(button("Set manual tracking")).toBeEnabled();
  expect(within(screen.getByLabelText("Application source")).getByRole("option", { name: "Seren" })).toBeEnabled();
  await user.click(button("End whole application"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "remove", applicationId: 1, revision: 1,
  } }] });
  await user.click(button(/^Remove .* from the encounter$/));
  await user.click(button(/^Permanently remove/));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "removeEntity", values: { instanceId: 8 } }] });
});

test("a participating player can inspect but cannot edit a buried combatant's link", async () => {
  const { user } = await board(buriedSource(), false);
  await user.click(button(/in the grave/));
  await user.click(button(/^Manage · Ward/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Ward · #1");
  expect(dialog).not.toHaveTextContent(/Whole application|Edit target|Remove from target|Add another/);
});

test("a late success cannot dismiss a new draft opened on the same badge", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot, true, false);
  await user.click(button(/^Lookout 7 ·/));
  await user.click(button(/^Inspect Lookout 7 ·/));
  await user.click(button("Refresh target"));
  expect(button("Refresh target")).toBeDisabled();
  await user.keyboard("{Escape}");
  await user.click(button(/^Inspect Lookout 7 ·/));
  await user.click(button("Edit target"));
  await user.type(screen.getByLabelText("Reference"), "new draft");
  await act(async () => socket().ack("encounter:request", { success: true }));
  expect(screen.getByLabelText("Reference")).toHaveValue("new draft");
});
