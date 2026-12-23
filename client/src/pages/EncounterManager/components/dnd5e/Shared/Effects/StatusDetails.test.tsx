import { effectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { afterDamage } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEntity, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../../LiveEncounter/LiveEncounterView.js";
import { StatusDetails } from "./StatusDetails.js";
import { StatusBadges } from "./StatusBadges.js";
import { TurnReminders } from "./TurnReminders.js";
import { saveRows } from "../../LiveEncounter/Console/Pending.js";
import { EffectBoard, type Board } from "./useEffectPicker.js";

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
  const user = userEvent.setup();
  if (gm && screen.queryByRole("button", { name: "Tiles" })) await user.click(button("Tiles"));
  return { user, queryClient };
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
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button("Conditions of Lookout 7 · Blinded ×2 from Flash (Seren), Flash (Lookout 4)"));
  const second = within(screen.getByRole("region", { name: "Flash application 4" }));
  expect(second.getByText(/Source · Lookout 4/)).toBeInTheDocument();
  expect(second.getAllByText(/2 remaining/)[0]).toBeInTheDocument();
  await user.click(second.getByRole("button", { name: "Remove from target" }));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "remove", applicationId: 4, recipientId: 5, revision: 1,
  } }] });
  expect(button("Pinned · Lookout 4")).toHaveAttribute("aria-pressed", "false");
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

test("a refused edit keeps the frozen draft and a later operation asks once before the retry", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, origin: { id: 9, revision: 12 } });
  const { user } = await board(snapshot);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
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
  expect(screen.getByText(/Board changed/)).toHaveTextContent("The effects shown here are the same.");
  // The prompt is the sticky one, and it comes before the form for assistive technology.
  const prompt = screen.getByText(/Board changed/);
  expect(prompt.className).toMatch(/prompt/);
  expect(prompt.compareDocumentPosition(screen.getByLabelText("Reference")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(button("Continue"));
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByLabelText("Reference")).toHaveValue("corrected");
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 4, requestedEvents: [{ values: {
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
  await screen.findByLabelText("Inspect Scout 2 · Blinded from Flash (Seren)");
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
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/Conditions of Lookout 7 · Shock/));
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
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button("Conditions of Lookout 7 · Blinded (suppressed)"));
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
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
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
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 · Pending save/));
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
  await user.click(button(/^Ward/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Ward · #1");
  expect(dialog).not.toHaveTextContent(/Whole application|Edit target|Remove from target|Add another/);
});

test("a late success cannot dismiss a new draft opened on the same badge", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot, true, false);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("Refresh target"));
  expect(button("Refresh target")).toBeDisabled();
  await user.keyboard("{Escape}");
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("Edit target"));
  await user.type(screen.getByLabelText("Reference"), "new draft");
  await act(async () => socket().ack("encounter:request", { success: true }));
  expect(screen.getByLabelText("Reference")).toHaveValue("new draft");
});

// A player facing a link to a creature they cannot see may remove the effect from their target, nothing else.
const SECRET = /Lookout|Warlock Vex|\b(?:4|8)\b/;
type Links = { source?: number; preset?: object; recipient?: object; other?: object; hide: number[]; set?: [number, Partial<DnD5eEntity>] };

function linked(links: Links) {
  const snapshot = fight();
  apply(snapshot, { type: "apply", source: links.source ?? 0,
    targets: [{ instanceId: 7, ...(links.recipient && { overrides: links.recipient }) },
      ...(links.other ? [{ instanceId: 8, overrides: links.other }] : [])],
    preset: { name: "Hex", conditions: [{ name: "poisoned" }], ...links.preset } } as EffectChange);
  for (const id of links.hide) snapshot.entityStates.find(m => m.instanceId === id)!.hidden = true;
  if (links.set) Object.assign(snapshot.entityStates.find(m => m.instanceId === links.set![0])!, links.set[1]);
  return snapshot;
}

async function inspectAsPlayer(links: Links) {
  const { user } = await board(linked(links), false);
  await user.click(screen.getAllByRole("button", { name: /^Inspect Scout[ \d]*·/ })[0]);
  return { user, dialog: within(screen.getByRole("dialog")) };
}

const anchor4 = { instanceId: 4 };
const wisSave = (anchor: object) => ({ ability: "wis", dc: { kind: "fixed", value: 15 }, boundary: "end", anchor,
  onSuccess: "endRecipient", onFailure: "continue" });
const hiddenCases: [string, Links][] = [
  ["source", { source: 4, hide: [4] }],
  ["duration anchor", { recipient: { duration: { kind: "rounds", count: 2, anchor: anchor4, boundary: "start" } }, hide: [4] }],
  ["base save anchor", { preset: { saves: [wisSave(anchor4)] }, hide: [4] }],
  ["override save anchor", { recipient: { saves: [wisSave(anchor4)] }, hide: [4] }],
];

test.each(hiddenCases)("a player gets only Remove from target when the %s is hidden", async (_, links) => {
  const { user, dialog } = await inspectAsPlayer(links);
  expect(dialog.getByText(/^Source · /)).toBeInTheDocument();
  expect(dialog.getAllByRole("button", { name: /^(Edit|Refresh|End only|Remove|End whole)/ }).map(b => b.textContent))
    .toEqual(["Remove from target"]);
  expect(dialog.queryByText(/Whole application/)).toBeNull();
  expect(screen.getByRole("dialog")).not.toHaveTextContent(SECRET);
  expect(screen.getByRole("dialog").innerHTML).not.toMatch(SECRET);
  await user.click(dialog.getByRole("button", { name: "Remove from target" }));
  const sent = request() as { requestedEvents: { values: object }[] };
  expect(sent.requestedEvents[0].values).toEqual({ type: "remove", applicationId: 1, recipientId: 2, revision: 1 });
});

const deadLinks: [string, Links][] = [
  ["buried source", { source: 4, hide: [], set: [4, { inGrave: true }] }],
  ["parked source", { source: 8, hide: [], set: [8, { inReserve: true }] }],
  ["buried duration anchor", { recipient: { duration: { kind: "rounds", count: 2, anchor: anchor4, boundary: "start" } },
    hide: [], set: [4, { inGrave: true }] }],
  ["parked save anchor", { preset: { saves: [wisSave({ instanceId: 8 })] }, hide: [], set: [8, { inReserve: true }] }],
];

test.each(deadLinks)("a player can remove an effect from their target when the %s is visible but not eligible", async (_, links) => {
  const { user, dialog } = await inspectAsPlayer(links);
  expect(dialog.getAllByRole("button", { name: /^(Edit|Refresh|End only|Remove|End whole)/ }).map(b => b.textContent))
    .toEqual(["Remove from target"]);
  expect(dialog.queryByText(/Whole application/)).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Remove from target" }));
  const sent = request() as { requestedEvents: { values: object }[] };
  expect(sent.requestedEvents[0].values).toEqual({ type: "remove", applicationId: 1, recipientId: 2, revision: 1 });
});

test("a hidden anchor that applies only to another recipient's override leaves the player's own edit alone", async () => {
  const { dialog } = await inspectAsPlayer({ other: { saves: [wisSave(anchor4)] }, hide: [4] });
  expect(dialog.getByRole("button", { name: "Edit target" })).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Remove from target" })).toBeInTheDocument();
  expect(dialog.queryByText(/Whole application/)).toBeNull();
});

test("with every link visible a player's forms are as before", async () => {
  const { user, dialog } = await inspectAsPlayer({ source: 0, preset: { saves: [wisSave(anchor4)] }, hide: [] });
  await user.click(dialog.getByRole("button", { name: "Edit target" }));
  expect(screen.getByRole("button", { name: "Save tracking" })).toBeInTheDocument();
  await user.click(button("Cancel edit"));
  await user.click(dialog.getByText(/^Whole application/));
  expect(dialog.getByRole("button", { name: "Edit application" })).toBeInTheDocument();
});

test("a form open on an effect is closed, with nothing of the creature left, when a link becomes hidden", async () => {
  const snapshot = linked({ source: 4, preset: { saves: [wisSave({ instanceId: 8 })] }, hide: [] });
  const named = (hide: boolean) => {
    const members = snapshot.entityStates.filter(m => !m.inReserve && !(hide && m.instanceId === 4))
      .map(m => m.instanceId === 4 ? { ...m, name: "Warlock Vex", privateLabel: "Lookout 4" } : m);
    return { viewer: { isGm: false, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
      open: vi.fn(), targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined,
        actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
  };
  const member = snapshot.entityStates.find(m => m.instanceId === 7)! as unknown as DnD5eEntity;
  const view = render(<StatusDetails board={named(false)} member={member} close={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit target" }));
  await user.type(screen.getByLabelText("Reference"), "draft");
  view.rerender(<StatusDetails board={named(true)} member={member} close={vi.fn()} />);
  expect(screen.queryByLabelText("Reference")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(screen.getByRole("button", { name: "Remove from target" })).toBeInTheDocument();
  expect(view.container.innerHTML).not.toMatch(/Warlock Vex|Lookout 4|\b4\b/);
  view.rerender(<StatusDetails board={named(false)} member={member} close={vi.fn()} />);
  expect(screen.queryByLabelText("Reference")).toBeNull();
});

test("the GM's forms for hidden links are as before, with a dead source labelled", async () => {
  const snapshot = linked({ source: 4, preset: { saves: [wisSave({ instanceId: 8 })] }, hide: [4] });
  snapshot.entityStates.find(m => m.instanceId === 4)!.inGrave = true;
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  expect(screen.getByText(/^Source · .*\(dead\)$/)).toBeInTheDocument();
  await user.click(button("Edit target"));
  await user.click(screen.getByLabelText(/Override saves/));
  expect(screen.getByLabelText("Combatant ID")).toHaveValue(8);
});

// A draft names creatures the player picked: once one of them is hidden the form closes and nothing of it is left.
function draftBoard(snapshot: ReturnType<typeof fight>, hidden: number[], gm = false) {
  const members = snapshot.entityStates.filter(m => !m.inReserve && !hidden.includes(m.instanceId))
    .map(m => m.instanceId === 8 ? { ...m, name: "Warlock Vex", privateLabel: "Lookout 8" } : m);
  return { viewer: { isGm: gm, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
    open: vi.fn(), targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined,
      actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
}
const SELECTED = /Warlock Vex|Lookout 8|Unavailable|Replace concentration|\b8\b/;

function openDraft(snapshot: ReturnType<typeof fight>, gm = false) {
  const member = snapshot.entityStates.find(m => m.instanceId === 7)! as unknown as DnD5eEntity;
  const show = (hidden: number[], effects = snapshot.effects) => <StatusDetails
    board={{ ...draftBoard(snapshot, hidden, gm), effects } as Board} member={member} close={vi.fn()} />;
  const view = render(show([]));
  return { view, show, user: userEvent.setup() };
}

test("a source the player selected in an open draft closes the form when it is hidden, and its later concentration stays unseen", async () => {
  const snapshot = linked({ source: 0, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await user.click(screen.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  await user.selectOptions(screen.getByLabelText("Application source"), "8");
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  view.rerender(show([8]));
  expect(screen.queryByLabelText("Application source")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(view.container.innerHTML).not.toMatch(SELECTED);
  const later = structuredClone(snapshot);
  apply(later, { type: "apply", source: 8, targets: [{ instanceId: 8 }],
    preset: { name: "Hold", conditions: [], concentration: true } } as EffectChange);
  view.rerender(show([8], later.effects));
  expect(view.container.innerHTML).not.toMatch(SELECTED);
  expect(screen.queryByLabelText("Application source")).toBeNull();
});

test("a save anchor the player typed in the recipient override closes the form when that creature is hidden", async () => {
  const snapshot = linked({ source: 0, preset: { saves: [wisSave(anchor4)] }, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await user.click(screen.getByRole("button", { name: "Edit target" }));
  await user.click(screen.getByLabelText(/Override saves/));
  const input = screen.getByLabelText("Combatant ID");
  await user.clear(input);
  await user.type(input, "8");
  view.rerender(show([8]));
  expect(screen.queryByLabelText("Combatant ID")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(view.container.innerHTML).not.toMatch(SELECTED);
});

test("a draft survives a board update while every creature it selected stays visible", async () => {
  const snapshot = linked({ source: 0, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await user.click(screen.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  await user.selectOptions(screen.getByLabelText("Application source"), "8");
  view.rerender(show([5]));
  expect(screen.getByLabelText("Application source")).toHaveValue("8");
});

test("an id typed that never matched a visible creature does not close the form", async () => {
  const snapshot = linked({ source: 0, preset: { saves: [wisSave(anchor4)] }, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await user.click(screen.getByRole("button", { name: "Edit target" }));
  await user.click(screen.getByLabelText(/Override saves/));
  const input = screen.getByLabelText("Combatant ID");
  await user.clear(input);
  await user.type(input, "5");
  view.rerender(show([8]));
  expect(screen.getByLabelText("Combatant ID")).toHaveValue(5);
});

test("the GM's open draft keeps a hidden creature it selected", async () => {
  const snapshot = linked({ source: 0, hide: [] });
  const { view, show, user } = openDraft(snapshot, true);
  await user.click(screen.getByText(/^Whole application/));
  await user.click(button("Edit application"));
  await user.selectOptions(screen.getByLabelText("Application source"), "8");
  view.rerender(show([8]));
  expect(screen.getByLabelText("Application source")).toBeInTheDocument();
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

test("a change to the edited effect is announced with its current values and keeps the draft", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("Edit target"));
  await user.type(screen.getByLabelText("Reference"), "corrected");
  const next = changeEffects(snapshot.effects!, snapshot, { type: "edit", applicationId: 1, revision: 1,
    overrides: { conditions: [{ name: "poisoned" }], reference: "page 9" } })!;
  changeBoard(4, snapshot.effects, next);
  expect(screen.getByRole("alert")).toHaveTextContent("Flash · #1 changed. The current values are shown");
  expect(screen.getAllByText("page 9")[0]).toBeInTheDocument();
  expect(button("Save tracking")).toBeDisabled();
  await user.click(button("Continue"));
  expect(screen.getByLabelText("Reference")).toHaveValue("corrected");
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 4, requestedEvents: [{ values: {
    type: "recipient", applicationId: 1, revision: 2, recipientId: 2, overrides: { reference: "corrected" },
  } }] });
});

test.each([true, false])("a private schedule edit leaves open effect details alone, and what they send names the board as it is (GM %s)", async gm => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot, gm);
  await user.click(button(gm ? /^Copy 7 · Lookout 7/ : /^Inspect Scout 2 ·/));
  if (gm) await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(screen.getAllByRole("button", { name: "Edit target" })[0]);
  await user.type(screen.getByLabelText("Reference"), "corrected");
  operate(4, { type: "schedule", values: { type: "create", id: 1, plan: { text: "ZZ gate", round: 2, repeat: false, count: 20, side: "end" } } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.queryByText(/Board changed/)).toBeNull();
  await user.click(button("Save tracking"));
  expect(request()).toMatchObject({ baseVersion: 4, requestedEvents: [{ values: { type: "recipient", overrides: { reference: "corrected" } } }] });
});

test("an effect that ended while it was being edited is named", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("Edit target"));
  changeBoard(4, snapshot.effects, { ...snapshot.effects!, applications: [] });
  expect(screen.getByRole("alert")).toHaveTextContent("No longer here: Flash · #1.");
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
});

test("a player is not told that something about a hidden creature on the same effect changed", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  snapshot.entityStates.find(m => m.instanceId === 8)!.hidden = true;
  const { user } = await board(snapshot, false);
  await user.click(button(/^Inspect Scout 2 ·/));
  const next = changeEffects(snapshot.effects!, snapshot, { type: "remove", applicationId: 1, revision: 1,
    recipientId: snapshot.effects!.applications[0].recipients[1].id })!;
  changeBoard(4, snapshot.effects, next);
  expect(screen.getByRole("alert")).toHaveTextContent("The effects shown here are the same.");
});

// A built-in monster preset is named "<creature> — <ability>". A player is shown only the ability when the
// creature's real name is not theirs to know; the GM always sees the full name.
describe.each([
  ["a hidden source", { hide: true }],
  ["a source with a public name", { hide: false }],
])("effect names for %s", (_label, { hide }) => {
  const NAME = "Carrion Crawler \u2014 Paralyzing Tentacles";
  const surfaces = (gm: boolean) => {
    const snapshot = linked({ source: 4, preset: { name: NAME, saves: [wisSave({ instanceId: 4 })], reminders: [{ context: "active", text: "Paralyzed" }] }, hide: hide ? [4] : [] });
    const members = snapshot.entityStates.filter(m => !m.inReserve && (gm || !(hide && m.instanceId === 4)))
      .map(m => m.instanceId === 4 ? { ...m, name: "Carrion Crawler", displayName: hide ? "Carrion Crawler" : "Coiling Thing", privateLabel: undefined } : m);
    const member = members.find(m => m.instanceId === 7)! as unknown as DnD5eEntity;
    const viewer = { isGm: gm, userId: 2, campaignId: 1 };
    const board = { viewer, effects: snapshot.effects, members, selected: undefined, open: vi.fn(),
      targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
    return { snapshot, members, member, viewer, board };
  };
  const text = () => document.body.innerHTML;
  const shown = (_gm: boolean) => ({ full: text().includes("Carrion Crawler"), ability: text().includes("Paralyzing Tentacles") });

  test.each([true, false])("badge, tooltip and details dialog (GM: %s)", async gm => {
    const { board, member } = surfaces(gm);
    render(<EffectBoard.Provider value={board}><StatusBadges member={member} /></EffectBoard.Provider>);
    expect(screen.getByRole("button", { name: /^Inspect/ }).getAttribute("title") ?? "").toContain("Paralyzing Tentacles");
    await userEvent.setup().click(screen.getByRole("button", { name: /^Inspect/ }));
    expect(shown(gm)).toEqual({ full: gm, ability: true });
  });

  test.each([true, false])("details dialog alone, with its application heading and check (GM: %s)", gm => {
    const { board, member, snapshot } = surfaces(gm);
    board.effects = { ...snapshot.effects, pending: [{ id: 5, applicationId: 1, instanceId: 7, status: "due", reason: "repeat", occurrenceId: "o", revision: 1,
      save: { ability: "wis", dc: 15, boundary: "end" } }] } as unknown as EffectsState;
    render(<StatusDetails board={board} member={member} close={vi.fn()} />);
    expect(shown(gm)).toEqual({ full: gm, ability: true });
  });

  test.each([true, false])("save prompt labels (GM: %s)", gm => {
    const { snapshot, members, viewer } = surfaces(gm);
    const pending = [{ id: 5, applicationId: 1, instanceId: 7, status: "due", reason: "repeat", occurrenceId: "o", revision: 1,
      save: { ability: "wis", dc: 15, boundary: "end" } }] as unknown as EffectsState["pending"];
    const rows = saveRows(snapshot.effects!, pending, (members as unknown as DnD5eEntity[]).filter(m => m.instanceId === 7), gm, () => true, undefined, members as unknown as DnD5eEntity[], viewer);
    render(<>{rows.map(r => <p key={r.prompt.id} title={r.label}>{r.label}</p>)}</>);
    expect(shown(gm)).toEqual({ full: gm, ability: true });
  });

  test.each([true, false])("turn reminders (GM: %s)", async gm => {
    const { snapshot, members, member, viewer } = surfaces(gm);
    const controller = { board: { effects: snapshot.effects, version: 3 }, saves: { rows: [] }, activeMembers: [member], isGm: gm,
      lastOperation: undefined, canControlEntity: () => true, hpDisplayForEntity: () => "exact", visibleEntities: members,
      currentUser: { id: viewer.userId }, sourceScope: "s" } as unknown as Parameters<typeof TurnReminders>[0]["controller"];
    render(<TurnReminders controller={controller} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /Reminders/ }));
    expect(shown(gm)).toEqual({ full: gm, ability: true });
  });
});

test("a player's save prompt keeps the full preset name for a visible, unrenamed source and strips it for a hidden or renamed one", () => {
  const NAME = "Carrion Crawler \u2014 Paralyzing Tentacles";
  const effects = linked({ source: 4, preset: { name: NAME }, hide: [] }).effects!;
  const pending = [{ id: 5, applicationId: 1, instanceId: 7, status: "due", reason: "repeat", occurrenceId: "o", revision: 1,
    save: { ability: "wis", dc: 15, boundary: "end" } }] as unknown as EffectsState["pending"];
  const base = fight().entityStates as unknown as DnD5eEntity[];
  const viewer = { userId: 2, isGm: false };
  const label = (source: DnD5eEntity[]) => saveRows(effects, pending, base.filter(m => m.instanceId === 7), false, () => true,
    undefined, source, viewer)[0].label;
  const crawler = (patch: Partial<DnD5eEntity>) => base.map(m => m.instanceId === 4 ? { ...m, name: "Carrion Crawler", displayName: "Carrion Crawler", ...patch } : m);
  expect(label(crawler({}))).toContain(NAME);
  expect(label(crawler({ displayName: "Coiling Thing" }))).not.toContain("Carrion Crawler");
  expect(label(base.filter(m => m.instanceId !== 4))).not.toContain("Carrion Crawler");
  expect(label(crawler({}).filter(m => m.instanceId !== 4))).toContain("Paralyzing Tentacles");
});

describe("a publicly renamed source's preset name", () => {
  const SNAKE = "Constrictor Snake \u2014 Constrict";
  const publicSnake = (members: ReturnType<typeof fight>["entityStates"]) =>
    members.map(m => m.instanceId === 4 ? { ...m, name: "Constrictor Snake", displayName: "Coiling Thing", privateLabel: undefined } : m);
  const view = (gm: boolean) => {
    const snapshot = linked({ source: 4, preset: { name: SNAKE }, hide: [] });
    const members = publicSnake(snapshot.entityStates.filter(m => !m.inReserve));
    const member = members.find(m => m.instanceId === 7)! as unknown as DnD5eEntity;
    const board = { viewer: { isGm: gm, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined, open: vi.fn(),
      targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
    return { board, member, members, snapshot };
  };

  test.each([true, false])("is stripped for a player in both editors and whole for the GM (GM: %s)", async gm => {
    const { board, member } = view(gm);
    render(<StatusDetails board={board} member={member} close={vi.fn()} />);
    const user = userEvent.setup();
    const seen = () => ({ full: document.body.textContent.includes("Constrictor Snake"), ability: /Edit (this target|whole application) · Constrict/.test(document.body.textContent) });
    await user.click(screen.getByRole("button", { name: "Edit target" }));
    expect(seen()).toEqual({ full: gm, ability: true });
    await user.click(screen.getByRole("button", { name: "Cancel edit" }));
    await user.click(screen.getByText(/^Whole application/));
    await user.click(screen.getByRole("button", { name: "Edit application" }));
    expect(seen()).toEqual({ full: gm, ability: true });
  });

  test("two sources applying the same ability stay two tooltip lines, with no creature name for the player", () => {
    const { board, member, snapshot } = view(false);
    apply(snapshot, { type: "apply", source: 8, targets: [{ instanceId: 7 }],
      preset: { name: "Behir \u2014 Constrict", conditions: [{ name: "grappled" }] } } as EffectChange);
    snapshot.entityStates.find(m => m.instanceId === 8)!.hidden = true;
    board.effects = snapshot.effects;
    // The live board gives a player only the combatants they are shown.
    board.members = board.members.filter(m => m.instanceId !== 8);
    render(<EffectBoard.Provider value={board}><StatusBadges member={member} /></EffectBoard.Provider>);
    const trigger = screen.getByRole("button", { name: /^Inspect/ });
    // Each application is the named cause of its own condition icon, as this viewer may know it.
    const causes = (trigger.getAttribute("title") ?? "").split("\n").map(line => /From ([^·]+)/.exec(line)?.[1].trim());
    expect(causes).toHaveLength(2);
    expect(causes).toEqual(["Constrict (Coiling Thing)", "Constrict (Unavailable combatant)"]);
    expect(document.body.innerHTML).not.toMatch(/Snake|Behir/);
  });
});

test("the board-changed prompt takes focus from a control it disables, and leaves focus elsewhere alone", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, origin: { id: 9, revision: 12 } });
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  const edit = button("Edit target");
  edit.focus();
  expect(edit).toHaveFocus();
  const change = (version: number) => act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt,
    appliedEvents: [{ type: "damage", values: { targetId: 0, amount: 1 } }],
  }));
  change(4);
  await screen.findByText(/Board changed/);
  expect(button("Continue")).toHaveFocus();
  await user.click(button("Continue"));
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  const close = within(screen.getByRole("dialog")).getAllByRole("button", { name: /close/i }).at(-1)!;
  close.focus();
  change(5);
  await screen.findByText(/Board changed/);
  expect(close).toHaveFocus();
});
