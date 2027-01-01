import { effectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { afterDamage } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { BadgesWithView } from "src/test/causeView.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "../../LiveEncounter/LiveEncounterView.js";
import { StatusDetails } from "./StatusDetails.js";
import { TurnReminders } from "./TurnReminders.js";
import { saveRows } from "../../LiveEncounter/Console/saveRows.js";
import type { Board } from "./useEffectPicker.js";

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
type User = ReturnType<typeof userEvent.setup>;
/** The draft for one target sits behind the list of targets, the one for all of them behind More. */
async function editHere(user: User) {
  await user.click(screen.getAllByRole("button", { name: /^\d+ targets? ⌄/ })[0]);
  await user.click(button(/^Edit for/));
}
async function editWhole(user: User) {
  await user.click(screen.getAllByRole("button", { name: /^More for/ })[0]);
  await user.click(button("Edit tracking"));
}
/** What a bare board answers about its own effects. */
const answers = (snapshot: ReturnType<typeof fight>) => ({
  scope: "fight",
  reads: { count: 0, failed: false, again: vi.fn() }, undoOf: () => undefined,
  dryRun: (command: EffectChange) => changeEffects(snapshot.effects!, snapshot, command),
});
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
  const second = within(screen.getByRole("region", { name: "Flash from Lookout 4" }));
  expect(second.getByText(/2 rounds left/)).toBeInTheDocument();
  await user.click(second.getByRole("button", { name: "End here" }));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "remove", applicationId: 4, recipientId: 5, revision: 1,
  } }] });
  await user.keyboard("{Escape}");
  expect(button("Pinned · Lookout 4")).toHaveAttribute("aria-pressed", "false");
});

test("a player reads what an effect defends against on their own creature alone, on the badge and under More", async () => {
  const seen = async (gm: boolean, creature: RegExp) => {
    const snapshot = fight();
    apply(snapshot, { type: "apply", source: 4, preset: { name: "Ward", changes: [{ kind: "defense", mode: "vulnerable", value: "fire" }] }, targets: [{ instanceId: 0 }, { instanceId: 7 }] });
    const { user } = await board(snapshot, gm);
    const badge = screen.getAllByRole("button", { name: creature }).at(-1)!;
    const title = badge.getAttribute("title") ?? "";
    await user.click(badge);
    await user.click(screen.getAllByRole("button", { name: /^More for Ward/ })[0]);
    const found = [/Vulnerability to Fire/.test(title), !!screen.queryByText("Vulnerability to Fire damage")];
    cleanup();
    resetFakeSockets();
    return found;
  };
  expect(await seen(false, /^Inspect Seren ·/)).toEqual([false, false]);
  expect(await seen(false, /^Inspect Scout 2 ·/)).toEqual([true, true]);
});

test("a participant can suppress one condition without caster control or access to a private peer", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  snapshot.entityStates.find(m => m.instanceId === 8)!.hidden = true;
  const { user } = await board(snapshot, false);
  await user.click(button(/^Inspect Scout 2 ·/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).not.toHaveTextContent(/Lookout|everyone|2 targets|Scout 3|immunity/i);
  expect(within(dialog).queryByLabelText("Exhaustion level")).toBeNull();
  await user.click(button("More for Flash"));
  await user.click(button("Stop blinded"));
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
  await editWhole(user);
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
  apply(snapshot, { ...flash, origin: { kind: "library", id: 9, revision: 12 } });
  const { user } = await board(snapshot);
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await editHere(user);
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
  await user.click(screen.getByText("Override this check only"));
  act(() => { queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
    { 100: { ...scout, controllerUserIds: [], controllerRevision: 4 }, 101: seren }); });
  await screen.findByLabelText("Inspect Scout 2 · Blinded from Flash (Seren)");
  expect(screen.queryByText(/^Flash save/)).toBeNull();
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
  expect(screen.getByText(/^Manual concentration · CON \+0 vs DC/)).toBeVisible();
  expect(button("End manual concentration")).toBeEnabled();
  // The spell they hold on others is listed with them.
  await editWhole(user);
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
  expect(button("Restore")).toBeEnabled();
  expect(!!screen.queryByText(/Possible immunity · Lookout 7 · incapacitated · in sunlight/)).toBe(implied);
});

test("after reload a suppressed namesake stays editable without presenting an active condition", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, preset: { ...flash.preset, name: "Blinded" } });
  apply(snapshot, { type: "suppress", applicationId: 1, recipientId: 2, revision: 1, condition: "blinded" });
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button("Conditions of Lookout 7 · Blinded (suppressed)"));
  expect(screen.getByText("0 active causes")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "End here" })).toBeNull();
  await user.click(button("Restore"));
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
  await editHere(user);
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
  // Told apart by who caused them, never by a number of the database.
  expect(screen.getByRole("region", { name: "Lookout 7 · Repeat save · Flash save · WIS +0 vs DC 15 · from Seren" })).toBeVisible();
  const second = within(screen.getByRole("region", { name: "Lookout 7 · Repeat save · Flash save · WIS +0 vs DC 15 · from Lookout 4" }));
  expect(document.body).not.toHaveTextContent(/check #/);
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
  expect(dialog.getByText(/^Before removing this combatant/)).toBeInTheDocument();
  await editWhole(user);
  expect(button("Set manual tracking")).toBeEnabled();
  expect(within(screen.getByLabelText("Application source")).getByRole("option", { name: "Seren" })).toBeEnabled();
  await user.click(button("End here"));
  expect(request()).toMatchObject({ baseVersion: 3, requestedEvents: [{ type: "effect", values: {
    type: "remove", applicationId: 1, recipientId: 2, revision: 1,
  } }] });
  await user.keyboard("{Escape}{Escape}");
  await user.click(button(/^Remove .* from the encounter$/));
  await user.click(button(/^Permanently remove/));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "removeEntity", values: { instanceId: 8 } }] });
});

test("a participating player can inspect but cannot edit a buried combatant's link", async () => {
  const { user } = await board(buriedSource(), false);
  await user.click(button(/in the grave/));
  await user.click(button(/^Ward/));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Wardfrom Scout 3");
  expect(dialog).not.toHaveTextContent(/everyone|Edit|End here|Add another/);
});

test("a late answer to a closed view leaves a new draft in the next one alone", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  const { user } = await board(snapshot, true, false);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("More for Flash"));
  await user.click(button("Restart for Lookout 7"));
  expect(button("Restart for Lookout 7")).toBeDisabled();
  await user.keyboard("{Escape}");
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await editHere(user);
  await user.type(screen.getByLabelText("Reference"), "new draft");
  await act(async () => socket().ack("encounter:request", { success: true }));
  expect(screen.getByLabelText("Reference")).toHaveValue("new draft");
});

// A player facing a link to a creature they cannot see may remove the effect from their target, nothing else.
/** Without the drawings, whose paths are full of numbers. */
const markup = (element: Element) => element.innerHTML.replace(/<svg.*?<\/svg>/gs, "");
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

test.each(hiddenCases)("a player gets only End here when the %s is hidden", async (_, links) => {
  const { user, dialog } = await inspectAsPlayer(links);
  expect(dialog.getAllByRole("button", { name: /^(Edit|Restart|Stop|End|Restore)/ }).map(b => b.textContent))
    .toEqual(["End here"]);
  expect(dialog.queryByText(/everyone/)).toBeNull();
  expect(screen.getByRole("dialog")).not.toHaveTextContent(SECRET);
  expect(markup(screen.getByRole("dialog"))).not.toMatch(SECRET);
  await user.click(dialog.getByRole("button", { name: "End here" }));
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
  expect(dialog.getAllByRole("button", { name: /^(Edit|Restart|Stop|End|Restore)/ }).map(b => b.textContent))
    .toEqual(["End here"]);
  expect(dialog.queryByText(/everyone/)).toBeNull();
  await user.click(dialog.getByRole("button", { name: "End here" }));
  const sent = request() as { requestedEvents: { values: object }[] };
  expect(sent.requestedEvents[0].values).toEqual({ type: "remove", applicationId: 1, recipientId: 2, revision: 1 });
});

test("a hidden anchor that applies only to another recipient's override leaves the player's own edit alone", async () => {
  const { user, dialog } = await inspectAsPlayer({ other: { saves: [wisSave(anchor4)] }, hide: [4] });
  await user.click(dialog.getByRole("button", { name: "2 targets ⌄" }));
  expect(dialog.getByRole("button", { name: /^Edit for Scout/ })).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "End here" })).toBeInTheDocument();
  expect(dialog.queryByText(/everyone/)).toBeNull();
});

test("with every link visible a player's forms are as before", async () => {
  const { user, dialog } = await inspectAsPlayer({ source: 0, preset: { saves: [wisSave(anchor4)] }, hide: [] });
  await editHere(user);
  expect(screen.getByRole("button", { name: "Save tracking" })).toBeInTheDocument();
  await user.click(button("Cancel edit"));
  await user.click(dialog.getByRole("button", { name: "More for Hex" }));
  expect(dialog.getByRole("button", { name: "Edit tracking" })).toBeInTheDocument();
});

test("a form open on an effect is closed, with nothing of the creature left, when a link becomes hidden", async () => {
  const snapshot = linked({ source: 4, preset: { saves: [wisSave({ instanceId: 8 })] }, hide: [] });
  const named = (hide: boolean) => {
    const members = snapshot.entityStates.filter(m => !m.inReserve && !(hide && m.instanceId === 4))
      .map(m => m.instanceId === 4 ? { ...m, name: "Warlock Vex", privateLabel: "Lookout 4" } : m);
    return { viewer: { isGm: false, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
      open: vi.fn(), ...answers(snapshot), targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, begun: () => false,
        actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
  };
  const member = snapshot.entityStates.find(m => m.instanceId === 7)! as unknown as DnD5eEntity;
  const view = render(<StatusDetails board={named(false)} member={member} close={vi.fn()} />);
  const user = userEvent.setup();
  await editHere(user);
  await user.type(screen.getByLabelText("Reference"), "draft");
  view.rerender(<StatusDetails board={named(true)} member={member} close={vi.fn()} />);
  expect(screen.queryByLabelText("Reference")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(screen.getByRole("button", { name: "End here" })).toBeInTheDocument();
  expect(markup(view.container)).not.toMatch(/Warlock Vex|Lookout 4|\b4\b/);
  view.rerender(<StatusDetails board={named(false)} member={member} close={vi.fn()} />);
  expect(screen.queryByLabelText("Reference")).toBeNull();
});

test("the GM's forms for hidden links are as before, with a dead source labelled", async () => {
  const snapshot = linked({ source: 4, preset: { saves: [wisSave({ instanceId: 8 })] }, hide: [4] });
  snapshot.entityStates.find(m => m.instanceId === 4)!.inGrave = true;
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  expect(screen.getByText(/^from .*\(dead\)$/)).toBeInTheDocument();
  await editHere(user);
  await user.click(screen.getByLabelText(/Override saves/));
  expect(screen.getAllByLabelText("Whose turn").at(-1)).toHaveDisplayValue("Lookout 8");
});

// A draft names creatures the player picked: once one of them is hidden the form closes and nothing of it is left.
function draftBoard(snapshot: ReturnType<typeof fight>, hidden: number[], gm = false) {
  const members = snapshot.entityStates.filter(m => !m.inReserve && !hidden.includes(m.instanceId))
    .map(m => m.instanceId === 8 ? { ...m, name: "Warlock Vex", privateLabel: "Lookout 8" } : m);
  return { viewer: { isGm: gm, userId: 2, campaignId: 1 }, effects: snapshot.effects, members, selected: undefined,
    open: vi.fn(), ...answers(snapshot), targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, begun: () => false,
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
  await editWhole(user);
  await user.selectOptions(screen.getByLabelText("Application source"), "8");
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  view.rerender(show([8]));
  expect(screen.queryByLabelText("Application source")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(markup(view.container)).not.toMatch(SELECTED);
  const later = structuredClone(snapshot);
  apply(later, { type: "apply", source: 8, targets: [{ instanceId: 8 }],
    preset: { name: "Hold", conditions: [], concentration: true } } as EffectChange);
  view.rerender(show([8], later.effects));
  expect(markup(view.container)).not.toMatch(SELECTED);
  expect(screen.queryByLabelText("Application source")).toBeNull();
});

test("a save anchor the player chose in the recipient override closes the form when that creature is hidden", async () => {
  const snapshot = linked({ source: 0, preset: { saves: [wisSave(anchor4)] }, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await editHere(user);
  await user.click(screen.getByLabelText(/Override saves/));
  await user.selectOptions(screen.getByLabelText("Whose turn"), "8");
  view.rerender(show([8]));
  expect(screen.queryByLabelText("Whose turn")).toBeNull();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(markup(view.container)).not.toMatch(SELECTED);
});

test("a draft survives a board update while every creature it selected stays visible", async () => {
  const snapshot = linked({ source: 0, hide: [] });
  const { view, show, user } = openDraft(snapshot);
  await editWhole(user);
  await user.selectOptions(screen.getByLabelText("Application source"), "8");
  view.rerender(show([5]));
  expect(screen.getByLabelText("Application source")).toHaveValue("8");
});

test("the GM's open draft keeps a hidden creature it selected", async () => {
  const snapshot = linked({ source: 0, hide: [] });
  const { view, show, user } = openDraft(snapshot, true);
  await editWhole(user);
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
  await editHere(user);
  await user.type(screen.getByLabelText("Reference"), "corrected");
  const next = changeEffects(snapshot.effects!, snapshot, { type: "edit", applicationId: 1, revision: 1,
    overrides: { conditions: [{ name: "poisoned" }], reference: "page 9" } })!;
  changeBoard(4, snapshot.effects, next);
  expect(screen.getByRole("alert")).toHaveTextContent("Flash changed. Check the current values below.");
  expect(screen.getByPlaceholderText("page 9")).toBeInTheDocument();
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
  await editHere(user);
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
  await editHere(user);
  changeBoard(4, snapshot.effects, { ...snapshot.effects!, applications: [] });
  expect(screen.getByText("Flash is no longer here, so what you had open was closed.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save tracking" })).toBeNull();
});

test("a player is not told that something about a hidden creature on the same effect changed", async () => {
  const snapshot = fight();
  apply(snapshot, flash);
  snapshot.entityStates.find(m => m.instanceId === 8)!.hidden = true;
  const { user } = await board(snapshot, false);
  await user.click(button(/^Inspect Scout 2 ·/));
  await editHere(user);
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
      targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, begun: () => false, actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
    return { snapshot, members, member, viewer, board };
  };
  const text = () => document.body.innerHTML;
  const shown = (_gm: boolean) => ({ full: text().includes("Carrion Crawler"), ability: text().includes("Paralyzing Tentacles") });

  test.each([true, false])("badge, tooltip and details dialog (GM: %s)", async gm => {
    const { board, member } = surfaces(gm);
    render(<BadgesWithView board={board} member={member} />);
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
    const controller = { board: { effects: snapshot.effects, version: 3 }, saves: { rows: [], stored: [] }, activeMembers: [member], isGm: gm,
      lastOperation: undefined, canControlEntity: () => true, hpDisplayForEntity: () => "exact", visibleEntities: members,
      currentUser: { id: viewer.userId }, sourceScope: "s" } as unknown as Parameters<typeof TurnReminders>[0]["controller"];
    render(<TurnReminders controller={controller} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /Reminders/ }));
    expect(shown(gm)).toEqual({ full: gm, ability: true });
  });
});

test("a player's Reminders line shows a standard condition capitalized and a typed one as typed", async () => {
  const member = { instanceId: 7, name: "Orin", conditions: [{ name: "poisoned" }, { name: "cursed by Vex" }] } as unknown as DnD5eEntity;
  const controller = { board: { version: 3 }, saves: { rows: [], stored: [] }, activeMembers: [member], isGm: false,
    lastOperation: undefined, canControlEntity: () => true, hpDisplayForEntity: () => "exact", visibleEntities: [member],
    currentUser: { id: 2 }, sourceScope: "s" } as unknown as Parameters<typeof TurnReminders>[0]["controller"];
  render(<TurnReminders controller={controller} />);
  const line = screen.getByRole("button", { name: /Reminders/ });
  expect(line).toHaveTextContent("Orin · Poisoned");
  expect(line).toHaveTextContent("Orin · cursed by Vex");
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
      targets: { members, version: 3, seen: { version: 3, play: 3 }, phase: "running", draft: undefined, begun: () => false, actions: { effects: { apply: vi.fn() } } } } as unknown as Board;
    return { board, member, members, snapshot };
  };

  test.each([true, false])("is stripped for a player in both editors and whole for the GM (GM: %s)", async gm => {
    const { board, member } = view(gm);
    render(<StatusDetails board={board} member={member} close={vi.fn()} />);
    const user = userEvent.setup();
    const seen = () => ({ full: document.body.textContent.includes("Constrictor Snake"), ability: /Edit (this target|for everyone) · Constrict/.test(document.body.textContent) });
    await editHere(user);
    expect(seen()).toEqual({ full: gm, ability: true });
    await user.click(screen.getByRole("button", { name: "Cancel edit" }));
    await editWhole(user);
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
    render(<BadgesWithView board={board} member={member} />);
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
  apply(snapshot, { ...flash, origin: { kind: "library", id: 9, revision: 12 } });
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await editHere(user);
  screen.getByLabelText("Reference").focus();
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

// Ending one cause, on the whole board: what is asked first, what is said afterwards, and what stays.
const gaze = { type: "apply", source: 0, preset: { name: "Dread gaze", conditions: [{ name: "frightened" }], concentration: true, saves: [{ ...save, anchor: "target" }],
  duration: { kind: "rounds", count: 8, anchor: "source", boundary: "start" } }, targets: [{ instanceId: 7 }, { instanceId: 8 }] } satisfies EffectChange;
const cry = { type: "apply", source: 4, preset: { name: "War cry", conditions: [{ name: "frightened" }],
  duration: { kind: "nextTurn", anchor: "source", boundary: "end" } }, targets: [{ instanceId: 7 }] } satisfies EffectChange;
const requests = () => socket().emitsOf("encounter:request").map(([sent]) => sent as { requestId: string; baseVersion: number; requestedEvents: { values: EffectChange }[] });

function frightened(...commands: EffectChange[]) {
  const snapshot = fight();
  for (const command of commands) apply(snapshot, command);
  return snapshot;
}
/** Open the view of Lookout 7 at the condition pressed. */
async function openAt(user: User, slot = "frightened") {
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/).querySelector(`[data-slot="${slot}"]`)!);
  return within(screen.getByRole("dialog", { name: "Active effects" }));
}
const cause = (name: RegExp | string) => within(screen.getByRole("region", { name }));
/** The server takes the last request: its operation, then its answer. Returns the effects after it. */
async function accept(snapshot: ReturnType<typeof fight>, version = 4) {
  const sent = requests().at(-1)!;
  const after = changeEffects(snapshot.effects!, snapshot, sent.requestedEvents[0].values)!;
  const keys = { applications: [...new Set([...snapshot.effects!.applications, ...after.applications].map(app => app.id))], legacy: [], pending: [], manualConcentration: [], fallenProne: [] };
  await act(async () => {
    socket().serverEmit("encounter:operation", { encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, causedByRequestId: sent.requestId,
      appliedEvents: [{ type: "effectChange", values: { kind: "manual", keys, resolved: effectSlice(after, keys), nextId: after.nextId, affectedIds: [], references: [] } }] });
    socket().ack("encounter:request", { success: true });
  });
  return after;
}

test("End here ends the one named cause, says which cause is left, and keeps the view open", async () => {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  expect(view.getByText("2 active causes")).toBeInTheDocument();
  expect(view.getByRole("status")).toHaveTextContent("Ending one cause leaves Lookout 7 frightened until the other ends.");
  expect(cause("War cry from Lookout 4").getByRole("img", { name: "Last round" })).toBeInTheDocument();
  await user.click(cause("Dread gaze from Seren").getByRole("button", { name: "End here" }));
  expect(requests()).toMatchObject([{ baseVersion: 3, requestedEvents: [{ values: { type: "remove", applicationId: 1, recipientId: 2, revision: 1 } }] }]);
  const after = await accept(snapshot);
  expect(view.getByRole("status")).toHaveTextContent("Dread gaze ended for Lookout 7. Still frightened from War cry.");
  expect(screen.queryByRole("region", { name: /Dread gaze/ })).toBeNull();
  // The keyboard goes to what can be ended next, and the other target keeps its effect.
  expect(cause("War cry from Lookout 4").getByRole("button", { name: "End here" })).toHaveFocus();
  expect(after.applications[0].recipients.map(r => r.instanceId)).toEqual([8]);
});

test("the last cause of all leaves the view open to say so", async () => {
  const snapshot = frightened(cry);
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  await user.click(view.getByRole("button", { name: "End here" }));
  await accept(snapshot);
  expect(screen.getByRole("dialog")).toHaveTextContent("War cry ended for Lookout 7. Lookout 7 is no longer frightened.");
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
});

test("the last target of a concentration is asked about, and a held Enter or a double-click answers nothing", async () => {
  const snapshot = frightened({ ...gaze, targets: [{ instanceId: 7 }] });
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  await user.dblClick(view.getByRole("button", { name: "End here" }));
  const question = within(view.getByRole("group", { name: "End Dread gaze for Lookout 7?" }));
  expect(question.getByText("Ends Seren’s concentration.")).toBeInTheDocument();
  expect(requests()).toHaveLength(0);
  question.getByRole("button", { name: "End effect" }).focus();
  await user.keyboard("{Enter>5/}");
  expect(requests()).toHaveLength(1);
});

test("ending for everyone names the targets, the concentration and what is bound to it, and asks again on a new board", async () => {
  const bound = { type: "apply", source: 0, preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] }, targets: [{ instanceId: 4 }] } as EffectChange;
  const snapshot = frightened(gaze, bound);
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  await user.click(view.getByRole("button", { name: "2 targets ⌄" }));
  await user.click(view.getByRole("button", { name: "End for everyone…" }));
  const question = () => view.getByRole("group", { name: "End Dread gaze for all remaining targets?" });
  expect(within(question()).getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(question()).toHaveTextContent("Lookout 7 · Lookout 8");
  expect(question()).toHaveTextContent("Also ends Trapped on Lookout 4.");
  expect(question()).toHaveTextContent("Ends Seren’s concentration.");
  // Another target left meanwhile.
  const next = changeEffects(snapshot.effects!, snapshot, { type: "remove", applicationId: 1, revision: 1, recipientId: 3 })!;
  changeBoard(4, snapshot.effects, next);
  expect(question()).not.toHaveTextContent("Lookout 8");
  expect(within(question()).getByRole("button", { name: "End effect" })).toBeDisabled();
  await user.click(button("Continue"));
  await user.click(within(question()).getByRole("button", { name: "End effect" }));
  expect(requests()).toMatchObject([{ baseVersion: 4, requestedEvents: [{ values: { type: "remove", applicationId: 1, revision: 2 } }] }]);
  expect(requests()[0].requestedEvents[0].values).not.toHaveProperty("recipientId");
});

test("an effect seen from its source shows its targets' own clock, or that they differ", async () => {
  const each = { ...gaze, preset: { ...gaze.preset, duration: { kind: "rounds", count: 8, anchor: "target", boundary: "start" } } } satisfies EffectChange;
  const snapshot = frightened(each);
  const { user } = await board(snapshot, true, false);
  await user.click(button("Inspect Seren · Concentrating"));
  const dialog = within(screen.getByRole("region", { name: "Dread gaze from Seren" }));
  expect(dialog.getByText(/^8 rounds left/)).toBeInTheDocument();
  const next = structuredClone(snapshot.effects!);
  next.applications[0].recipients[1].clock!.remaining = 1;
  next.applications[0].revision++;
  changeBoard(4, snapshot.effects, next);
  expect(dialog.getByText(/^Varies by target/)).toBeInTheDocument();
  expect(dialog.getByRole("img", { name: "Last round" })).toBeInTheDocument();
});

test("a draft for a target that left closes and says so", async () => {
  const snapshot = frightened(gaze);
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  await user.click(view.getByRole("button", { name: "2 targets ⌄" }));
  await user.click(view.getByRole("button", { name: "Edit for Lookout 7" }));
  const one = changeEffects(snapshot.effects!, snapshot, { type: "remove", applicationId: 1, revision: 1, recipientId: 2 })!;
  changeBoard(4, snapshot.effects, one);
  expect(screen.getByText(/^Dread gaze is no longer on that target, so/)).toBeInTheDocument();
});

test("a question about a concentration that ended meanwhile closes and says so", async () => {
  const snapshot = frightened(gaze);
  const { user } = await board(snapshot, true, false);
  await user.click(button("Inspect Seren · Concentrating"));
  await user.click(button("End concentration"));
  expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  changeBoard(4, snapshot.effects, { ...snapshot.effects!, applications: [] });
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(screen.getByText(/^Seren is no longer concentrating, so/)).toBeInTheDocument();
  expect(requests()).toHaveLength(0);
});

test("Escape takes back the question, then the list, then the view, and a held key only the first", async () => {
  const { user } = await board(frightened(gaze));
  const view = await openAt(user);
  await user.click(view.getByRole("button", { name: "2 targets ⌄" }));
  await user.click(view.getByRole("button", { name: "End for everyone…" }));
  await user.keyboard("{Escape>4/}");
  expect(view.queryByRole("group", { name: /^End Dread gaze/ })).toBeNull();
  expect(view.getByRole("button", { name: "End for everyone…" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(view.queryByRole("button", { name: "End for everyone…" })).toBeNull();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests()).toHaveLength(0);
});

test("the keyboard goes into a form that opens from a list, and back to its effect when it is left", async () => {
  const { user } = await board(frightened(gaze, cry), true, false);
  await openAt(user);
  await user.click(button("More for Dread gaze"));
  await user.click(button("Edit tracking"));
  const entry = screen.getByRole("region", { name: "Dread gaze from Seren" });
  expect(document.activeElement).toMatchObject({ tagName: expect.stringMatching(/INPUT|SELECT/) });
  expect(entry).toContainElement(document.activeElement as HTMLElement);
  await user.keyboard("{Escape}");
  expect(within(entry).queryByRole("button", { name: "Save tracking" })).toBeNull();
  expect(within(entry).getByRole("button", { name: /^2 targets/ })).toHaveFocus();
});

test("an End here without an answer is read back once and never sent again", async () => {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot, true, false);
  const view = await openAt(user);
  const joins = socket().emitsOf("encounter:join").length;
  // It was applied, and only the answer was lost.
  const ended = structuredClone(snapshot);
  apply(ended, { type: "remove", applicationId: 1, recipientId: 2, revision: 1 });
  ended.version = 4;
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(ended) }));
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version: 4, phase: "running", runId: "fight", entries: [], nextCursor: null })));
  await user.click(cause("Dread gaze from Seren").getByRole("button", { name: "End here" }));
  await act(async () => socket().ack("encounter:request", { success: false, error: "timeout", unconfirmed: true }));
  await view.findByText(/^No answer came, so the board was read again/);
  expect(screen.queryByRole("region", { name: /Dread gaze/ })).toBeNull();
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(requests()).toHaveLength(1);
  await waitFor(() => expect(cause("War cry from Lookout 4").getByRole("button", { name: "End here" })).toHaveFocus());
});

test("a refused End here says so, keeps the cause and sends nothing by itself", async () => {
  const { user } = await board(frightened(gaze, cry));
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  const view = await openAt(user);
  await user.click(cause("Dread gaze from Seren").getByRole("button", { name: "End here" }));
  expect(await view.findByRole("alert")).toHaveTextContent("Change refused. Nothing was changed.");
  expect(view.getByRole("button", { name: "OK" })).toHaveFocus();
  await user.click(view.getByRole("button", { name: "OK" }));
  expect(cause("Dread gaze from Seren").getByRole("button", { name: "End here" })).toBeEnabled();
  expect(requests()).toHaveLength(1);
});

test("a draft is still there, and can be sent, after the board was read again whole", async () => {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot);
  await openAt(user);
  await editHere(user);
  await user.type(screen.getByLabelText("Reference"), "page 9");
  const later = { ...structuredClone(snapshot), version: 6 };
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(later) }));
  server.use(http.get("/api/dnd5e/encounters/7/history", () => json({ encounterId: 7, version: 6, phase: "running", runId: "fight", entries: [], nextCursor: null })));
  // A gap in the versions has the board read again.
  operate(6, { type: "damage", values: { targetId: 0, amount: 1 } });
  await user.click(await screen.findByRole("button", { name: "Continue" }));
  expect(screen.getByLabelText("Reference")).toHaveValue("page 9");
  await user.click(button("Save tracking"));
  expect(requests()).toMatchObject([{ baseVersion: 6, requestedEvents: [{ values: { type: "recipient", overrides: { reference: "page 9" } } }] }]);
});

test("two effects of one name and one source are told apart, and each ends by its own ID", async () => {
  const plain = { ...gaze, preset: { ...gaze.preset, concentration: false }, targets: [{ instanceId: 7 }] };
  const { user } = await board(frightened(plain, plain));
  await openAt(user);
  await user.click(cause("Dread gaze · #3 from Seren").getByRole("button", { name: "End here" }));
  expect(requests()).toMatchObject([{ requestedEvents: [{ values: { type: "remove", applicationId: 3, recipientId: 4 } }] }]);
});

test("the slot that was pressed decides the condition shown, and the keyboard opens the first", async () => {
  const { user } = await board(frightened(cry, flash));
  const view = await openAt(user, "blinded");
  expect(view.getByRole("button", { name: "Blinded" })).toHaveAttribute("aria-pressed", "true");
  await user.keyboard("{Escape}");
  button(/^Conditions of Lookout 7 ·/).focus();
  await user.keyboard("{Enter}");
  const again = within(screen.getByRole("dialog"));
  expect(again.getAllByRole("button", { pressed: true })).toEqual([again.getByRole("button", { name: "Frightened" })]);
});

test("Restore gives back one condition and leaves another stopped one stopped", async () => {
  const snapshot = frightened({ ...flash, preset: { name: "Shock", conditions: [{ name: "blinded" }, { name: "prone" }] } });
  apply(snapshot, { type: "suppress", applicationId: 1, recipientId: 2, revision: 1, condition: "blinded" });
  apply(snapshot, { type: "suppress", applicationId: 1, recipientId: 2, revision: 2, condition: "prone" });
  const { user } = await board(snapshot);
  await user.click(button(/^Copy 7 · Lookout 7/));
  await user.click(button(/^Conditions of Lookout 7 ·/));
  await user.click(button("Prone · stopped"));
  await user.click(button("Restore"));
  expect(requests()).toMatchObject([{ requestedEvents: [{ values: { type: "recipient", recipientId: 2, overrides: { suppress: ["blinded"] } } }] }]);
});

/** An effect was ended and can be taken back. The log leaves out what was undone unless it is asked for. */
async function ended(review: boolean, press?: (undo: HTMLElement) => void) {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot, true, false);
  let effective = true;
  const row = (version: number, summary: string, isEffective = true) => ({ operationId: `op-${version}`, version, round: 1, createdAt: encounter.createdAt, actorUserId: 1, source: "gm",
    summary, affected: [], results: [], isEffective, reversal: null,
    correction: { ok: true, review, outcomes: [{ kind: "effect", instanceId: 1, name: "Scout", subject: "Dread gaze", before: false, after: true }],
      preview: { kind: isEffective ? "undo" : "redo", anchorOperationId: `op-${version}`, encounterId: 7, runId: "fight", version: effective ? 4 : 5, targets: [{ operationId: `op-${version}`, expectedLastReversalId: null }] } } });
  server.use(http.get("/api/dnd5e/encounters/7/history", ({ request }) => json({ encounterId: 7, version: effective ? 4 : 5, phase: "running", runId: "fight", nextCursor: null,
    entries: [row(4, "Dread gaze ended", effective), row(3, "Older")].filter(({ isEffective }) => isEffective || request.url.includes("undone=show")), undone: { count: effective ? 0 : 1, last: null } })),
  http.get("/api/dnd5e/encounters/7/history/op-4", () => json({ encounterId: 7, runId: "fight", version: 5, entry: row(4, "Dread gaze ended", false), lastReversalId: "op-5", input: null })));
  const view = await openAt(user);
  await user.click(cause("Dread gaze from Seren").getByRole("button", { name: "End here" }));
  await accept(snapshot);
  const undo = await view.findByRole("button", { name: review ? "Review undo" : "Undo" });
  await (press ? press(undo) : user.click(undo));
  const applied = async () => {
    effective = false;
    changeBoard(5, snapshot.effects, snapshot.effects!);
    await act(async () => socket().ack("encounter:request", { success: true }));
  };
  return { user, view, applied };
}

test("Undo beside the result takes back exactly that action at once, and says so when a read shows it", async () => {
  const { view, applied } = await ended(false);
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(requests()[1]).toMatchObject({ requestedEvents: [{ type: "history", values: { targets: [{ operationId: "op-4" }] } }] });
  expect(view.queryByText(/Undone/)).toBeNull();
  await applied();
  await view.findByText("Undone. The previous state is back.");
  expect(view.queryByRole("button", { name: "Undo" })).toBeNull();
  // The button is gone, and the keyboard is still in the form.
  const dialog = screen.getByRole("dialog");
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  expect(dialog).not.toHaveFocus();
});

test("Undo beside the result takes no keyboard that is elsewhere", async () => {
  let other: HTMLElement;
  const { view, applied } = await ended(false, undo => {
    other = screen.getAllByRole("button", { name: "End here" })[0];
    other.focus();
    fireEvent.click(undo);
  });
  expect(other!).toHaveFocus();
  await applied();
  await view.findByText("Undone. The previous state is back.");
});

test("Undo beside the result opens its review in the tray, which the window would cover", async () => {
  const { user, applied } = await ended(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  const tray = within(await screen.findByRole("region", { name: "Activity" }));
  expect(requests()).toHaveLength(1);
  expect(tray.getByText("Scout · Dread gaze")).toBeInTheDocument();
  await user.click(tray.getByRole("button", { name: "Undo action" }));
  await waitFor(() => expect(requests()).toHaveLength(2));
  await applied();
  expect(await screen.findByText("Undone · Dread gaze ended")).toBeInTheDocument();
});

test("a player is asked and told only about what they are shown", async () => {
  const snapshot = frightened({ ...gaze, source: 4 }, { ...cry, source: 8 });
  for (const id of [4, 8]) snapshot.entityStates.find(m => m.instanceId === id)!.hidden = true;
  const { user } = await board(snapshot, false, false);
  await user.click(button(/^Inspect Scout[ \d]*·/));
  const dialog = screen.getByRole("dialog");
  expect(cause(/^Dread gaze/).getByRole("button", { name: "1 target ⌄" })).toBeInTheDocument();
  // The hidden caster keeps a hidden target. That this ends nothing else is not said, nor that more would.
  await user.click(cause(/^Dread gaze/).getByRole("button", { name: "End here" }));
  expect(requests()).toHaveLength(1);
  await accept(snapshot);
  expect(within(dialog).getByRole("status")).toHaveTextContent(/^Dread gaze ended for Scout[ \d]*\. Still frightened from War cry\.$/);
  expect(within(dialog).queryByRole("button", { name: "Undo" })).toBeNull();
  expect(markup(dialog)).not.toMatch(/Lookout|concentration\./);
});

/** One press of a double-click, as a browser counts it. */
const press = (target: Element, detail: number) => {
  fireEvent.mouseDown(target, { detail });
  fireEvent.mouseUp(target, { detail });
  fireEvent.click(target, { detail });
};

test("a held Enter on End here ends one cause, also when the answer comes in between", async () => {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot, true, false);
  await openAt(user);
  screen.getAllByRole("button", { name: "End here" })[0].focus();
  await user.keyboard("{Enter>}");
  expect(requests()).toHaveLength(1);
  await accept(snapshot);
  expect(screen.getByRole("button", { name: "End here" })).toHaveFocus();
  // The browser presses the focused button for every repeat that nobody stops.
  expect(fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true })).toBe(false);
});

test("a double-click on Restart sends it once", async () => {
  const snapshot = frightened(gaze);
  const { user } = await board(snapshot, true, false);
  await openAt(user);
  await user.click(button("More for Dread gaze"));
  press(button("Restart for everyone"), 1);
  await accept(snapshot);
  press(button("Restart for everyone"), 2);
  expect(requests()).toHaveLength(1);
});

test("a player's action that lands between an End here and its answer makes the open draft ask", async () => {
  const snapshot = frightened(gaze, cry);
  const { user } = await board(snapshot, true, false);
  await openAt(user);
  await editHere(user);
  await user.type(screen.getByLabelText("Reference"), "p. 9");
  await user.click(cause("War cry from Lookout 4").getByRole("button", { name: "End here" }));
  const sent = requests().at(-1)!;
  const own = changeEffects(snapshot.effects!, snapshot, sent.requestedEvents[0].values)!;
  const keys = { applications: own.applications.map(a => a.id).concat(4), legacy: [], pending: [], manualConcentration: [], fallenProne: [] };
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, operationId: "op-4", version: 4, createdAt: encounter.createdAt, causedByRequestId: sent.requestId,
    appliedEvents: [{ type: "effectChange", values: { kind: "manual", keys, resolved: effectSlice(own, keys), nextId: own.nextId, affectedIds: [], references: [] } }] }));
  const other = changeEffects(own, snapshot, { type: "recipient", applicationId: 1, recipientId: 2, revision: 1, overrides: { reference: "from a player" } })!;
  changeBoard(5, own, other);
  await act(async () => socket().ack("encounter:request", { success: true }));
  expect(screen.getByText(/Board changed/)).toHaveTextContent("Dread gaze changed");
  expect(button("Save tracking")).toBeDisabled();
});

test("OK after a refusal keeps the keyboard in the view", async () => {
  const { user } = await board(frightened(gaze, cry));
  socket().autoAck("encounter:request", () => ({ success: false, error: "Refused" }));
  await openAt(user);
  await user.click(cause("Dread gaze from Seren").getByRole("button", { name: "End here" }));
  (await screen.findByRole("button", { name: "OK" })).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
});

test("a question about a concentration does not return by itself with the concentration", async () => {
  const snapshot = frightened(gaze);
  const { user } = await board(snapshot, true, false);
  await user.click(button(/^Conditions of Seren ·|^Inspect Seren ·/));
  await user.click(button("End concentration"));
  const next = changeEffects(snapshot.effects!, snapshot, { type: "endConcentration", instanceId: 0 })!;
  changeBoard(4, snapshot.effects, next);
  const go = screen.queryByRole("button", { name: "Continue" });
  if (go) await user.click(go);
  changeBoard(5, next, snapshot.effects!);
  expect(screen.queryByRole("group", { name: /^End Seren/ })).toBeNull();
});

test("a player sees nothing of an effect's damage: no timing, no turn, no notice when either changes", async () => {
  const snapshot = fight();
  apply(snapshot, { ...flash, preset: { ...flash.preset, damageTiming: { anchor: "source", boundary: "end" } } });
  const [app] = snapshot.effects!.applications;
  const due = (state: EffectsState): EffectsState => ({ ...state, nextId: state.nextId + 1, dueDamage: [{ id: state.nextId, applicationId: app.id, boundary: "end",
    instanceId: 0, turn: { round: 1, slotId: "actor:0", slotType: "normal", generation: 9, occurrence: 1 }, recipients: app.recipients.map(({ id }) => id) }] as unknown as EffectsState["dueDamage"] });
  snapshot.effects = due(snapshot.effects!);
  const { user, queryClient } = await board(snapshot, false);
  const damage = /damage|due\b|timing/i;
  expect(document.body.innerHTML).not.toMatch(/damage due/i);
  await user.click(screen.getAllByRole("button", { name: /Blinded from Flash/ })[0]);
  const dialog = () => screen.getByRole("dialog");
  await user.click(within(dialog()).getByRole("button", { name: /^More for/ }));
  expect(dialog()).not.toHaveTextContent(damage);
  await user.click(within(dialog()).getByRole("button", { name: "Edit tracking" }));
  expect(dialog()).not.toHaveTextContent(/damage timing/i);
  // The GM changes only the timing while the player's form is open.
  const next = structuredClone(snapshot);
  next.version++;
  next.effects!.applications[0].snapshot.damageTiming = { anchor: "target", boundary: "start" };
  next.effects!.applications[0].revision++;
  await act(async () => queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: next }));
  await waitFor(() => expect(dialog()).toHaveTextContent("The effects shown here are the same."));
  expect(dialog()).not.toHaveTextContent(/Flash changed/);
});
