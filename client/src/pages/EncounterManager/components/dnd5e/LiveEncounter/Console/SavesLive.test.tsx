import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { afterDamage, finishBoundary, pendingForTurn, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "../LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
afterEach(() => resetFakeSockets());

const encounter = { id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01" } as const;
const NAMES = ["Captain", "Seren", "Rook", "Vey", "Moss"];
const socket = () => fakeSocket("/encounter");
type Request = { requestId: string; baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] };
const requests = () => socket().emitsOf("encounter:request").map(args => args[0] as Request);
const sent = () => requests().map(({ requestedEvents: [{ values }] }) => values);

const wis = { ability: "wis", dc: { kind: "fixed", value: 15 }, anchor: "source", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" } as const;
type Apply = { source: number | "manual"; targets: number[]; preset: Partial<EffectPreset> & { name: string } };
/** Three saves at the end of the Captain's turn, each of another creature. */
const roar: Apply = { source: 0, targets: [2, 3, 4], preset: { name: "Roar", conditions: [{ name: "frightened" }], saves: [wis] } };
/** What Seren concentrates on. */
const gaze: Apply = { source: 1, targets: [3, 4], preset: { name: "Dread gaze", conditions: [{ name: "frightened" }], concentration: true } };

/** Captain acts first, then Seren, Rook, Vey and Moss. */
function fight(applies: Apply[] = [roar, gaze]) {
  const board = normalizeDnD5eEncounterState(state(5, { id: 7, version: 3 }));
  board.entityStates.forEach((member, index) => Object.assign(member, { displayName: NAMES[index], initiative: [22, 17, 12, 8, 6][index], initiativeEntered: true }));
  const live = rosterState(board);
  live.currentTurn = 0;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "actor:0", reached: 22 }, remaining: ["actor:1", "actor:2", "actor:3", "actor:4"] };
  live.turnGeneration = 1;
  for (const { source, targets, preset } of applies) {
    projectBoard(live, changeEffects(live.effects!, live, { type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset })!);
  }
  return live as DnD5eEncounterState;
}
/** The next version of a board, with these effects. */
const then = (board: DnD5eEncounterState, change: (effects: EffectsState) => EffectsState) => {
  const next = structuredClone(board);
  next.version++;
  projectBoard(next, change(next.effects!));
  return next;
};
const hit = (board: DnD5eEncounterState, who = 1, damage = 8) => then(board, effects => afterDamage(effects, who, damage, false, board.settings?.automation));

/** The board after the turn passed with nothing answered. */
const advanced = (board: DnD5eEncounterState) => {
  const live = rosterState(board), [end, start] = scheduledBoundaries(live, { type: "advance" });
  const ids = pendingForTurn(live).map(p => String(p.id));
  const finished = finishBoundary(live.effects!, end, ids, [], ids.length > 0)!;
  const next = { ...replayTurn(live)!.state, version: board.version + 1 } as DnD5eEncounterState;
  projectBoard(next, triggerBoundary(finished.state, start, start.board));
  return next;
};
/** A result another request saved. */
const settled = (board: DnD5eEncounterState, id: number, outcome: "success" | "failure") => then(board, effects =>
  resolveSaves(effects, [{ pendingId: id, revision: effects.pending.find(p => p.id === id)!.revision, outcome }])!.state);

async function open(board: DnD5eEncounterState) {
  installLayoutApis();
  installMatchMedia(1440);
  let shown = board;
  const entities = board.entityStates.map(({ templateId, instanceId }) => ({
    templateId, name: NAMES[instanceId], role: "creature", controllerUserIds: [] as number[], controllerRevision: 3, createdAt: "2026-01-01", source: "MM",
    hp: 10, ac: 15, speeds: { walk: 30 }, saves: { con: "+4" }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 12, cha: 10 } }));
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: [], nextCursor: null })),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "" })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(<KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) });
  await waitFor(() => expect(screen.getByRole("button", { name: /Next Turn/ })).toBeEnabled(), { timeout: 4000 });
  return {
    user: userEvent.setup(),
    /** What the server holds from now on, read by a rejoin. */
    holds: (next: DnD5eEncounterState) => { shown = next; },
    show: async (next: DnD5eEncounterState) => {
      shown = next;
      await act(async () => {
        queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
        await new Promise(resolve => setTimeout(resolve, 20));
      });
    },
  };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const pending = () => within(screen.getByRole("region", { name: "Pending" }));
const pressed = (list: { queryAllByRole: typeof screen.queryAllByRole }) => list.queryAllByRole("button", { pressed: true }).map(one => one.textContent);
/** Another connection than before: everything in between went unseen. */
const reconnect = () => act(async () => { socket().serverDisconnect(); socket().serverConnect(); });
const review = () => within(screen.getByRole("region", { name: "Before advancing" }));
const save = (name: string) => within(review().getByRole("group", { name: new RegExp(`^${name} · .*Roar`) }));

test.each(["open", "closed"])("early answers survive an unrelated hit while the review is %s, and only the new check is blank", async mode => {
  const board = fight();
  const { user, show } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  await user.click(save("Vey").getByRole("button", { name: "Fail" }));
  await user.click(save("Moss").getByRole("button", { name: "Pass" }));
  if (mode === "closed") await user.click(review().getByRole("button", { name: "Back" }));
  const next = hit(board);
  await show(next);
  if (mode === "closed") await user.keyboard("t");

  expect(save("Rook").getByRole("button", { name: "Pass" })).toHaveAttribute("aria-pressed", "true");
  expect(save("Vey").getByRole("button", { name: "Fail" })).toHaveAttribute("aria-pressed", "true");
  expect(save("Moss").getByRole("button", { name: "Pass" })).toHaveAttribute("aria-pressed", "true");
  expect(review().getAllByRole("button", { pressed: true })).toHaveLength(3);
  await user.click(review().getByRole("button", { name: /advance to Seren/i }));
  const due = pendingForTurn(rosterState(next));
  expect(requests()).toHaveLength(1);
  expect(requests()[0].baseVersion).toBe(next.version);
  expect(sent()[0]).toMatchObject({ pendingIds: due.map(p => String(p.id)), defer: true, resolutions: due.filter(p => p.reason === "repeat")
    .map((p, index) => ({ pendingId: p.id, revision: 1, outcome: ["success", "failure", "success"][index] })) });
});

/** Two hits on the caster and the three saves the Captain's turn put off. */
const waiting = () => hit(hit(advanced(fight())));

test("marked results go out as one action, a mark for later puts off, and what has no mark stays", async () => {
  const board = then(waiting(), effects => ({ ...effects, pending: effects.pending.map(p => ({ ...p, status: "due" as const })) }));
  const { user } = await open(board);
  await user.click(button("5 pending"));
  expect(button("Save results")).toBeDisabled();
  const [rook, vey, moss] = ["Rook", "Vey", "Moss"].map(name => within(pending().getByRole("group", { name: new RegExp(`^${name} .*Roar`) })));
  await user.click(rook.getByRole("button", { name: "Pass" }));
  await user.click(vey.getByRole("button", { name: "Later" }));
  expect(moss.getByRole("button", { name: "Fail" })).toHaveAttribute("aria-pressed", "false");
  await user.click(pending().getByRole("button", { name: "Fail remaining (1)" }));
  await user.click(pending().getByRole("button", { name: "Clear filled results" }));
  expect(pressed(pending())).toEqual(["Pass", "Later"]);
  await user.click(button("Save results"));
  const ids = board.effects!.pending.filter(p => p.reason === "repeat").map(p => p.id);
  expect(sent()).toMatchObject([{ type: "resolve", resolutions: [{ pendingId: ids[0], outcome: "success" }, { pendingId: ids[1], outcome: "defer" }] }]);
  expect((sent()[0].resolutions as unknown[])).toHaveLength(2);
});

test("a check answered in the turn review is answered in Pending, and the other way round", async () => {
  const board = then(waiting(), effects => ({ ...effects, pending: effects.pending.filter(p => p.reason === "concentration") }));
  const { user } = await open(board);
  await user.click(button("2 pending"));
  await user.click(within(pending().getByRole("group", { name: /Hit 1/ })).getByRole("button", { name: "Pass" }));
  await user.keyboard("{Escape}");
  await user.keyboard("t");
  const first = within(review().getByRole("group", { name: /Hit 1/ }));
  expect(first.getByRole("button", { name: "Pass" })).toHaveAttribute("aria-pressed", "true");
  await user.click(first.getByRole("button", { name: "Dismiss" }));
  await user.click(review().getByRole("button", { name: "Back" }));
  if (!screen.queryByRole("region", { name: "Pending" })) await user.click(button("2 pending"));
  expect(pressed(pending())).toEqual(["Dismiss"]);
  expect(requests()).toHaveLength(0);
});

test("a changed DC clears the answer to that check alone, and says so", async () => {
  const board = waiting();
  const { user, show } = await open(board);
  await user.click(button("5 pending"));
  await user.click(within(pending().getByRole("group", { name: /^Rook .*Roar/ })).getByRole("button", { name: "Pass" }));
  await user.click(within(pending().getByRole("group", { name: /^Vey .*Roar/ })).getByRole("button", { name: "Fail" }));
  const target = board.effects!.pending.find(p => p.instanceId === 2)!;
  await show(then(board, effects => resolveSaves(effects, [{ pendingId: target.id, revision: target.revision, outcome: "override", ability: "wis", dc: 18 }])!.state));
  const row = pending().getByRole("group", { name: /^Rook .*DC 18/ });
  expect(row).toHaveTextContent("Changed");
  expect(pressed(pending())).toEqual(["Fail"]);
  await user.click(button("Save results"));
  expect(sent()[0].resolutions).toMatchObject([{ outcome: "failure" }]);
  expect(sent()[0].resolutions).toHaveLength(1);
});

test("answers to a turn that moved on elsewhere are retired, never sent, and said once", async () => {
  const board = fight();
  const { user, show } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  await user.click(save("Vey").getByRole("button", { name: "Fail" }));
  const next = advanced(board);
  await show(next);
  expect(screen.queryByRole("region", { name: "Before advancing" })).toBeNull();
  expect(screen.getByText("Captain’s turn moved on. 2 marked saves were not sent.")).toBeVisible();
  await user.click(button("Close notification"));
  expect(screen.queryByText(/moved on/)).toBeNull();
  // The three wait as the advance left them, with no answer of this page.
  await user.click(button("3 pending"));
  expect(pending().getAllByRole("group", { name: /Roar save/ })).toHaveLength(3);
  expect(pressed(pending())).toEqual([]);
  expect(requests()).toHaveLength(0);
});

test("an Undo that brings the turn back brings no answer back, nor does the same creature's next turn", async () => {
  const board = fight();
  const { user, show } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  let next = advanced(board);
  await show(next);
  await show({ ...structuredClone(board), version: next.version + 1 });
  await user.keyboard("t");
  expect(pressed(review())).toEqual([]);
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  next = { ...structuredClone(board), version: next.version + 1 };
  for (let turn = 0; turn < 5; turn++) await show(next = advanced(next));
  expect(screen.getByText("Current turn: Captain")).toBeVisible();
  await user.keyboard("t");
  expect(pressed(review())).toEqual([]);
  expect(requests()).toHaveLength(0);
});

test("a page that missed an advance and its Undo retires the answers", async () => {
  const board = fight();
  const { user, holds } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  holds({ ...structuredClone(board), version: board.version + 2, turnGeneration: 3 } as DnD5eEncounterState);
  await reconnect();
  await waitFor(() => expect(screen.getByText("Captain’s turn moved on. One marked save was not sent.")).toBeVisible());
  expect(requests()).toHaveLength(0);
});

test("a rejoin in the same turn keeps the answers", async () => {
  const board = fight();
  const { user, holds } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  holds({ ...structuredClone(board), version: board.version + 1 });
  await reconnect();
  await waitFor(() => expect(button("Resolve 1, defer 2 & advance to Seren")).toBeEnabled());
  expect(pressed(review())).toEqual(["Pass"]);
});

test("a lost reply to Save results keeps the marks until the board shows what was saved", async () => {
  const board = waiting();
  const { user, holds } = await open(board);
  await user.click(button("5 pending"));
  const answered = board.effects!.pending.find(p => p.instanceId === 2)!;
  await user.click(within(pending().getByRole("group", { name: /^Rook .*Roar/ })).getByRole("button", { name: "Pass" }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  // It did apply, and the rejoin reads that.
  holds(settled(board, answered.id, "success"));
  await user.click(button("Save results"));
  await waitFor(() => expect(button("4 pending")).toBeVisible());
  expect(pending().queryByRole("group", { name: /^Rook .*Roar/ })).toBeNull();
  expect(pressed(pending())).toEqual([]);
  expect(button("Save results")).toBeDisabled();
  expect(requests()).toHaveLength(1);
});

/** The line drops while a request is out. Whether it was saved is known only after the next connection. */
const dropOnRequest = () => socket().autoAck("encounter:request", () => {
  socket().serverDisconnect();
  return { success: false, error: "No answer", unconfirmed: true };
});

test("answers saved while the line dropped are not called unsent, nor their checks changed", async () => {
  const board = waiting();
  const { user, holds } = await open(board);
  await user.click(button("5 pending"));
  const on = (name: string) => within(pending().getByRole("group", { name: new RegExp(`^${name}`) }));
  await user.click(on("Rook .*Roar").getByRole("button", { name: "Pass" }));
  await user.click(on("Seren .*Hit 1").getByRole("button", { name: "Later" }));
  dropOnRequest();
  const [rook, first] = [board.effects!.pending.find(p => p.instanceId === 2)!, board.effects!.pending.find(p => p.reason === "concentration")!];
  holds(then(board, effects => resolveSaves(effects, [{ pendingId: rook.id, revision: rook.revision, outcome: "success" },
    { pendingId: first.id, revision: first.revision, outcome: "defer" }])!.state));
  await user.click(button("Save results"));
  expect(pending().getByText(/It may have applied/)).toBeVisible();
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(button("4 pending")).toBeVisible());
  expect(pending().getByText(/It may have applied/)).toBeVisible();
  expect(pending().queryByText(/Nothing was sent/)).toBeNull();
  expect(pending().queryByText(/check changed/)).toBeNull();
  expect(pressed(pending())).toEqual([]);
  expect(requests()).toHaveLength(1);
});

test("the same marked saves after a reconnect keep the unanswered request through rate limiting", async () => {
  const board = waiting();
  const { user, holds } = await open(board);
  await user.click(button("5 pending"));
  await user.click(within(pending().getByRole("group", { name: /^Rook .*Roar/ })).getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds({ ...board, version: board.version + 1 });
  await user.click(button("Save results"));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(button("Save results")).toBeEnabled());
  socket().autoAck("encounter:request", () => ({ success: false, error: "Too many requests, slow down" }));
  await user.click(button("Save results"));
  expect(requests()[1]).toMatchObject({ requestId: requests()[0].requestId, baseVersion: board.version + 1 });
  await waitFor(() => expect(button("Save results")).toBeEnabled());
  await user.click(button("Save results"));
  expect(requests()[2].requestId).toBe(requests()[0].requestId);
});

test("an answer whose request never arrived keeps its mark, and one given again after that can be lost", async () => {
  const board = waiting();
  const { user, holds, show } = await open(board);
  await user.click(button("5 pending"));
  const rook = () => within(pending().getByRole("group", { name: /^Rook .*Roar/ }));
  await user.click(rook().getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds(board);
  await user.click(button("Save results"));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(button("Save results")).toBeEnabled());
  expect(pressed(pending())).toEqual(["Pass"]);
  await user.click(rook().getByRole("button", { name: "Fail" }));
  await show(settled(board, board.effects!.pending.find(p => p.instanceId === 2)!.id, "success"));
  expect(pending().getByText("One answer went with its save. Nothing was sent for it.")).toBeVisible();
});

test("an advance whose reply was lost says so and calls none of its answers unsent", async () => {
  const board = fight();
  const { user, holds } = await open(board);
  await user.keyboard("t");
  await user.click(save("Rook").getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds(advanced(board));
  await user.click(review().getByRole("button", { name: /advance to Seren/i }));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(screen.getByText("Captain’s turn moved on, and no answer came for it. Activity shows what was saved.")).toBeVisible());
  expect(screen.queryByText(/not sent|Nothing was sent/)).toBeNull();
});

test("saves without a reply are not counted as unsent when the turn has moved as well", async () => {
  const board = hit(fight());
  const { user, holds } = await open(board);
  await user.click(button("1 pending"));
  await user.click(pending().getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds(advanced(settled(board, board.effects!.pending[0].id, "success")));
  await user.click(button("Save results"));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(button("3 pending")).toBeVisible());
  expect(pending().getByText(/It may have applied/)).toBeVisible();
  expect(screen.queryByText(/not sent|Nothing was sent|no answer came for it/)).toBeNull();
});

test("while a newer board fails to load, the marks stay, can still be set and are not sent", async () => {
  const board = waiting();
  const { user } = await open(board);
  await user.click(button("5 pending"));
  await user.click(within(pending().getByRole("group", { name: /^Rook .*Roar/ })).getByRole("button", { name: "Pass" }));
  server.use(http.post("/api/dnd5e/entities/batch", () => new Response("{}", { status: 500 })));
  act(() => socket().serverEmit("encounter:operation", { encounterId: 7, version: board.version + 1, operationId: "add",
    appliedEvents: [{ type: "addEntity", values: { templateId: 900, name: "Newcomer", hp: 10 } }] }));
  await screen.findByText("The board could not be updated.", undefined, { timeout: 8000 });
  await user.click(within(pending().getByRole("group", { name: /^Vey .*Roar/ })).getByRole("button", { name: "Fail" }));
  expect(pressed(pending())).toEqual(["Pass", "Fail"]);
  expect(button("Save results")).toBeDisabled();
  await user.keyboard("t");
  expect(requests()).toHaveLength(0);
}, 15000);

test("checks still to come are told but not counted, and each stored one counts once until it is settled", async () => {
  const board = fight();
  const { user, show, holds } = await open(board);
  await user.click(button("Pending"));
  expect(pending().getByText("3 saves at the end of this turn")).toBeVisible();
  const next = advanced(board);
  await show(next);
  expect(button("3 pending")).toBeVisible();
  expect(pending().getAllByRole("group", { name: /Roar save/ })).toHaveLength(3);
  // One target saves: its own cause ends, and the other two keep theirs.
  const [first] = next.effects!.pending;
  const after = settled(next, first.id, "success");
  await show(after);
  expect(button("2 pending")).toBeVisible();
  expect(after.effects!.applications.find(app => app.source === 0)!.recipients.map(r => r.instanceId)).toEqual([3, 4]);
  holds(after);
  await reconnect();
  await waitFor(() => expect(button("2 pending")).toBeVisible());
  await show({ ...structuredClone(board), version: after.version + 1 });
  expect(button("Pending")).toBeVisible();
});

test("two hits are two checks under one notice, which closes without settling them and tells nothing twice", async () => {
  const board = fight();
  const { user, show } = await open(board);
  let next = hit(board);
  await show(next);
  expect(screen.getByText("Seren · Concentration check")).toBeVisible();
  await show(next = hit(next));
  expect(screen.getByText("Seren · 2 concentration checks")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Close notification" })).toHaveLength(1);
  await user.click(button("Close notification"));
  expect(screen.queryByText(/concentration checks/)).toBeNull();
  expect(button("2 pending")).toBeVisible();
  // Put off, it is the same check.
  const [first] = next.effects!.pending;
  await show(next = then(next, effects => resolveSaves(effects, [{ pendingId: first.id, revision: 1, outcome: "defer" }])!.state));
  expect(screen.queryByRole("button", { name: "Close notification" })).toBeNull();
  await show(hit(next));
  expect(screen.getByText("Seren · Concentration check")).toBeVisible();
  await user.click(button("Resolve"));
  expect(pending().getAllByRole("group", { name: /^Seren · Concentration · Hit/ })).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
});

test.each([true, false])("a failed first hit shows what ends with it and takes the second along only with automatic loss on (%s)", async loss => {
  const board = waiting();
  board.settings = { ...board.settings, automation: { ...board.settings.automation, concentrationLoss: loss } };
  const { user } = await open(board);
  await user.click(button("5 pending"));
  const [one, two] = [1, 2].map(n => within(pending().getByRole("group", { name: new RegExp(`Hit ${n}`) })));
  await user.click(two.getByRole("button", { name: "Pass" }));
  await user.click(one.getByRole("button", { name: "Fail" }));
  const ids = board.effects!.pending.filter(p => p.reason === "concentration").map(p => p.id);
  expect(two.queryAllByText("Canceled if the earlier save fails")).toHaveLength(loss ? 1 : 0);
  expect(two.getByRole<HTMLButtonElement>("button", { name: "Pass" }).disabled).toBe(loss);
  expect(pending().queryAllByText(/^Seren loses concentration\. Dread gaze ends for Vey and Moss\..* Vey stays frightened from Roar/i)).toHaveLength(loss ? 1 : 0);
  await user.click(button("Save results"));
  expect(sent()[0].resolutions).toEqual(ids.slice(0, loss ? 1 : 2)
    .map((pendingId, index) => ({ pendingId, revision: 1, outcome: ["failure", "success"][index] })));
});

test("a double-click saves once and neither half reaches the row that moves up", async () => {
  const board = waiting();
  const { user } = await open(board);
  await user.click(button("5 pending"));
  await user.dblClick(pending().getByRole("button", { name: "Fail remaining (3)" }));
  expect(pressed(pending())).toEqual(["Fail", "Fail", "Fail"]);
  // From the keyboard, the focus goes back and forth with the two buttons.
  button("Clear filled results").focus();
  await user.keyboard("{Enter}");
  expect(pressed(pending())).toEqual([]);
  expect(button("Fail remaining (3)")).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(button("Clear filled results")).toHaveFocus();
  const row = () => within(pending().getAllByRole("group", { name: /Roar save/ })[0]);
  await user.dblClick(row().getByRole("button", { name: "Pass" }));
  expect(row().getByRole("button", { name: "Pass" })).toHaveAttribute("aria-pressed", "true");
  await user.dblClick(button("Save results"));
  expect(requests()).toHaveLength(1);
});

test("a held Enter in the d20 goes one field on and saves nothing", async () => {
  const { user } = await open(waiting());
  await user.click(button("5 pending"));
  const fields = pending().getAllByRole("textbox", { name: /^d20 for .*Roar/ });
  await user.type(fields[0], "14");
  expect(pressed(pending())).toEqual(["Pass"]);
  fireEvent.keyDown(fields[0], { key: "Enter" });
  expect(fields[1]).toHaveFocus();
  fireEvent.keyDown(fields[1], { key: "Enter", repeat: true });
  expect(fields[1]).toHaveFocus();
  await user.type(fields[1], "42");
  expect(pending().getByText("Enter 1–20")).toBeVisible();
  expect(button("Save results")).toBeDisabled();
  await user.clear(fields[1]);
  expect(button("Save results")).toBeEnabled();
  expect(requests()).toHaveLength(0);
});

test("saves that go with a failed concentration are not announced as put off", async () => {
  const cast: Apply = { source: 1, targets: [2, 3], preset: { ...gaze.preset, saves: [{ ...wis, anchor: { instanceId: 0 } }] } };
  const board = hit(fight([cast]));
  const { user } = await open(board);
  await user.keyboard("t");
  expect(button("Defer 3 & advance to Seren")).toBeEnabled();
  await user.click(within(review().getByRole("group", { name: /Concentration/ })).getByRole("button", { name: "Fail" }));
  expect(review().getAllByText("Goes when its effect ends")).toHaveLength(2);
  expect(review().getByText("Nothing to defer")).toBeVisible();
  await user.click(button("Resolve & advance to Seren"));
  // All were shown, so all are listed. The server drops what the failure ends.
  expect(sent()[0]).toMatchObject({ defer: true, resolutions: [{ outcome: "failure" }] });
  expect(sent()[0].pendingIds).toHaveLength(3);
});

const on = (name: string | RegExp) => within(pending().getByRole("group", { name }));

test("the lines say what all marked results leave together, not each for itself", async () => {
  // Vey is frightened by Roar and by what Seren concentrates on.
  const board = waiting();
  const { user } = await open(board);
  await user.click(button("5 pending"));
  await user.click(on(/^Vey .*Roar/).getByRole("button", { name: "Pass" }));
  expect(on(/^Vey .*Roar/).getByText("Dread gaze still causes Frightened")).toBeVisible();
  await user.click(on(/Hit 1/).getByRole("button", { name: "Fail" }));
  expect(on(/^Vey .*Roar/).getByText("Roar ends here")).toBeVisible();
  const cascade = pending().getByText(/^Seren loses concentration\./);
  expect(cascade).toHaveTextContent("Dread gaze ends for Vey and Moss.");
  expect(cascade).not.toHaveTextContent(/Vey stays/);
  expect(cascade).toHaveTextContent("Moss stays Frightened from Roar.");
});

test("a save whose effect runs out with this turn is not called put off, whatever it is answered", async () => {
  const brief: Apply = { ...roar, targets: [2, 3], preset: { ...roar.preset, name: "Daze", duration: { kind: "rounds", count: 1, anchor: "source", boundary: "end" } } };
  let board = fight([brief]);
  for (let turn = 0; turn < 5; turn++) board = advanced(board);
  const { user } = await open(board);
  await user.keyboard("t");
  expect(button("Advance to Seren")).toBeVisible();
  expect(review().getByText("Nothing to defer")).toBeVisible();
  const rook = within(review().getByRole("group", { name: /^Rook .*Daze/ }));
  expect(rook.getByText("Goes when its effect ends")).toBeVisible();
  await user.click(rook.getByRole("button", { name: "Fail" }));
  expect(rook.getByText("Daze ends anyway")).toBeVisible();
  expect(advanced(board).effects!.pending).toEqual([]);
});

test("refused results do not promise an answer that somebody else's result took away", async () => {
  const board = waiting();
  const { user, holds } = await open(board);
  await user.click(button("5 pending"));
  await user.click(on(/^Rook .*Roar/).getByRole("button", { name: "Pass" }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "Changed" }));
  await user.click(button("Save results"));
  expect(await pending().findByText("Not saved. Your answers are still here. Check the board, then save again.")).toBeVisible();
  holds(settled(board, board.effects!.pending.find(p => p.instanceId === 2)!.id, "failure"));
  await user.click(button("Save results"));
  expect(await pending().findByText("Not saved. Not every answer fits the board any more. Check the board, then save again.")).toBeVisible();
});

test("a mark for the turn's end that goes with one's own Save results is told", async () => {
  const board = hit(fight([{ ...gaze, preset: { ...gaze.preset, saves: [{ ...wis, anchor: { instanceId: 0 } }] } }]));
  const { user, show } = await open(board);
  await user.keyboard("t");
  await user.click(within(review().getByRole("group", { name: /^Vey .*Dread gaze/ })).getByRole("button", { name: "Pass" }));
  await user.click(review().getByRole("button", { name: "Back" }));
  await user.click(button("1 pending"));
  await user.click(on(/^Seren/).getByRole("button", { name: "Fail" }));
  const next = settled(board, board.effects!.pending[0].id, "failure");
  // The board with the result comes before the reply.
  socket().holdAcks("encounter:request");
  await user.click(button("Save results"));
  await show(next);
  await act(async () => { socket().ack("encounter:request", { success: true, version: next.version }); });
  expect(await pending().findByText("One answer went with its save. Nothing was sent for it.")).toBeVisible();
});

/** Three marks in the review whose advance never arrived. The page is connected again and shows the same board. */
async function neverAdvanced() {
  const board = fight(), page = await open(board), { user, holds } = page;
  await user.keyboard("t");
  for (const name of ["Rook", "Vey", "Moss"]) await user.click(save(name).getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds(board);
  await user.click(review().getByRole("button", { name: /advance to Seren/i }));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(review().getByRole("button", { name: /advance to Seren/i })).toBeEnabled());
  expect(pressed(review())).toEqual(["Pass", "Pass", "Pass"]);
  expect(review().getByText(/It may have applied/)).toBeVisible();
  return { board, ...page };
}

test.each([
  ["Back", async (user: ReturnType<typeof userEvent.setup>) => user.click(review().getByRole("button", { name: "Back" }))],
  ["another mark", async (user: ReturnType<typeof userEvent.setup>) => user.click(save("Vey").getByRole("button", { name: "Fail" }))],
])("marks of an advance that never arrived are ordinary marks again after %s, and all are told when the turn moves", async (_, go) => {
  const { board, user, show } = await neverAdvanced();
  await go(user);
  await show(advanced(board));
  expect(screen.getByText("Captain’s turn moved on. 3 marked saves were not sent.")).toBeVisible();
});

test("a mark of an advance that never arrived says that its check changed", async () => {
  const { board, user, show } = await neverAdvanced();
  await user.click(save("Vey").getByRole("button", { name: "Fail" }));
  await show(then(board, effects => ({ ...effects, applications: effects.applications.map(app => app.snapshot.name !== "Roar" ? app
    : { ...app, snapshot: { ...app.snapshot, saves: [{ ...app.snapshot.saves![0], dc: 18 }] } }) })));
  expect(review().getAllByText(/This check changed, so its answer was cleared/)).toHaveLength(3);
});

test("a result that never arrived is told when somebody else settles its check later", async () => {
  const board = waiting();
  const { user, holds, show } = await open(board);
  await user.click(button("5 pending"));
  await user.click(on(/^Rook .*Roar/).getByRole("button", { name: "Pass" }));
  dropOnRequest();
  holds(board);
  await user.click(button("Save results"));
  await act(async () => { socket().serverConnect(); });
  await waitFor(() => expect(button("Save results")).toBeEnabled());
  await user.click(on(/^Vey .*Roar/).getByRole("button", { name: "Pass" }));
  await show(settled(board, board.effects!.pending.find(p => p.instanceId === 2)!.id, "failure"));
  expect(pending().getByText("One answer went with its save. Nothing was sent for it.")).toBeVisible();
  expect(pressed(pending())).toEqual(["Pass"]);
});

type Page = Awaited<ReturnType<typeof open>>;
/** A request without a reply on a line that is dead but not yet known to be: the read after it fails as well. */
async function unheard({ user }: Page, name: string | RegExp) {
  const silent = () => ({ success: false, error: "No answer", unconfirmed: true });
  socket().autoAck("encounter:request", silent);
  socket().autoAck("encounter:join", silent);
  await user.click(button(name));
  await waitFor(() => expect(screen.getByText(/It may have applied/)).toBeVisible());
}
/** The line is back, and the board is read whole. */
const heard = ({ holds }: Page, board: DnD5eEncounterState) => {
  holds(board);
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(board) }));
  return reconnect();
};

test.each(["is lost too", "is saved"])("answers of an advance nobody heard back from are not called unsent after Save results that %s", async second => {
  const start = hit(fight());
  const board = then(start, effects => resolveSaves(effects, [{ pendingId: effects.pending[0].id, revision: effects.pending[0].revision, outcome: "defer" }])!.state);
  const page = await open(board), { user } = page;
  await user.keyboard("t");
  for (const name of ["Rook", "Vey", "Moss"]) await user.click(save(name).getByRole("button", { name: "Pass" }));
  await unheard(page, /advance to Seren/i);
  await user.click(review().getByRole("button", { name: "Back" }));
  await user.click(button("1 pending"));
  await user.click(pending().getByRole("button", { name: "Pass" }));
  if (second === "is lost too") await unheard(page, "Save results");
  else {
    socket().autoAck("encounter:request", () => ({ success: true }));
    await user.click(button("Save results"));
  }
  expect(requests()).toHaveLength(2);
  await heard(page, advanced(board));
  await waitFor(() => expect(screen.getByText("Captain’s turn moved on, and no answer came for it. Activity shows what was saved.")).toBeVisible());
  expect(screen.queryByText(/not sent|Nothing was sent/)).toBeNull();
});

test("a result nobody heard back from is not called lost after an advance that never arrived", async () => {
  const board = waiting();
  const page = await open(board), { user } = page;
  await user.click(button("5 pending"));
  await user.click(on(/^Rook .*Roar/).getByRole("button", { name: "Pass" }));
  await unheard(page, "Save results");
  await user.keyboard("{Escape}");
  await user.keyboard("t");
  await unheard(page, /advance to Rook/i);
  await heard(page, settled(board, board.effects!.pending.find(p => p.instanceId === 2)!.id, "success"));
  await waitFor(() => expect(button("4 pending")).toBeVisible());
  expect(screen.queryByText(/not sent|Nothing was sent/)).toBeNull();
});

test("a result nobody heard back from is not called lost after another mark, once the board is read", async () => {
  const board = waiting();
  const page = await open(board), { user } = page;
  await user.click(button("5 pending"));
  await user.click(on(/^Rook .*Roar/).getByRole("button", { name: "Pass" }));
  await unheard(page, "Save results");
  await user.click(on(/^Vey .*Roar/).getByRole("button", { name: "Pass" }));
  await heard(page, settled(board, board.effects!.pending.find(p => p.instanceId === 2)!.id, "success"));
  await waitFor(() => expect(button("4 pending")).toBeVisible());
  expect(pending().queryByText(/Nothing was sent/)).toBeNull();
  expect(pressed(pending())).toEqual(["Pass"]);
});

test("a refused advance keeps its promise with a save left open, and not when an answer is gone", async () => {
  const board = hit(fight());
  const { user, holds, show } = await open(board);
  await user.keyboard("t");
  await user.click(review().getByRole("button", { name: "Fail remaining (3)" }));
  await user.click(within(review().getByRole("group", { name: /^Seren/ })).getByRole("button", { name: "Pass" }));
  await user.click(save("Moss").getByRole("button", { name: "Fail" }));
  socket().autoAck("encounter:request", () => ({ success: false, error: "Changed" }));
  await user.click(button(/advance to Seren/));
  expect(await review().findByText("Not advanced. Your choices are still here. Check the turn, then advance again.")).toBeVisible();
  const next = settled(board, board.effects!.pending[0].id, "success");
  holds(next);
  await user.click(button(/advance to Seren/));
  expect(await review().findByText("Not advanced. Not every answer fits the board any more. Check the turn, then advance again.")).toBeVisible();
  // A refusal leaves no doubt: what goes now is told.
  await user.click(save("Moss").getByRole("button", { name: "Pass" }));
  await show(advanced(next));
  expect(screen.getByText("Captain’s turn moved on. 3 marked saves were not sent.")).toBeVisible();
});

test("a passed hit does not say that concentration holds when another one ends it", async () => {
  const { user } = await open(waiting());
  await user.click(button("5 pending"));
  await user.click(on(/Hit 1/).getByRole("button", { name: "Pass" }));
  expect(on(/Hit 1/).getByText("Concentration holds")).toBeVisible();
  await user.click(on(/Hit 2/).getByRole("button", { name: "Fail" }));
  expect(on(/Hit 1/).getByText("A failure ends concentration")).toBeVisible();
  expect(pending().queryByText("Concentration holds")).toBeNull();
});

test("repeat and concentration saves include Exhaustion once", async () => {
  const board = waiting();
  board.entityStates[2].exhaustion = 2;
  board.entityStates[1].exhaustion = 1;
  const { user } = await open(board);
  await user.click(button("5 pending"));
  expect(on(/^Rook .*Roar/).getByText(/ · Exhaustion 2 −4$/)).toBeVisible();
  await user.click(on(/Hit 1/).getByRole("button", { name: "Fail" }));
  expect(on(/Hit 1/).getByText("Concentration ends · Exhaustion 1 −2")).toBeVisible();
  expect(on(/Hit 2/).getByText("Canceled if the earlier save fails")).toBeVisible();
});

test("a mark on a stored check outlives a move of the turn, and not the same turn coming back", async () => {
  const start = fight(), check = hit(start);
  // Put off, so that no advance changes it.
  const board = then(check, effects => resolveSaves(effects, [{ pendingId: effects.pending[0].id, revision: 1, outcome: "defer" }])!.state);
  const { user, show, holds } = await open(board);
  await user.click(button("1 pending"));
  await user.click(on(/^Seren/).getByRole("button", { name: "Pass" }));
  await show(advanced(board));
  expect(button("4 pending")).toBeVisible();
  expect(pressed(pending())).toEqual(["Pass"]);
  expect(screen.queryByText(/not sent/)).toBeNull();
  // A gap hides an advance and its Undo: the same turn again, moved twice.
  const now = advanced(board);
  holds({ ...structuredClone(now), version: now.version + 2, turnGeneration: now.turnGeneration! + 2 } as DnD5eEncounterState);
  await reconnect();
  await waitFor(() => expect(button("4 pending")).toBeVisible());
  expect(pressed(pending())).toEqual([]);
});

test("a check that waited at the start, was listed or was put off is not told as new", async () => {
  let board = hit(fight());
  const { user, show } = await open(board);
  const cue = () => screen.queryByRole("button", { name: "Close notification" });
  expect(cue()).toBeNull();
  await user.keyboard("t");
  await show(board = hit(board));
  await user.click(review().getByRole("button", { name: "Back" }));
  expect(cue()).toBeNull();
  await show(board = hit(board));
  expect(cue()).toBeVisible();
  const last = board.effects!.pending.at(-1)!;
  await show(then(board, effects => resolveSaves(effects, [{ pendingId: last.id, revision: last.revision, outcome: "defer" }])!.state));
  expect(cue()).toBeNull();
  // Taken back, it is due again and no news.
  await show({ ...board, version: board.version + 2 });
  expect(cue()).toBeNull();
});

test("a Heightened repeat save rolls with Disadvantage until the GM cancels it for that target alone", async () => {
  const board = fight();
  board.effects!.applications[0].recipients[0].heightened = true;
  const { user } = await open(board);
  await user.keyboard("t");
  const row = save("Rook");
  expect(row.getByText(/Disadvantage · Heightened/)).toBeVisible();
  expect(save("Vey").queryByText(/Heightened/)).toBeNull();
  const roll = row.getByRole("button", { name: "Roll" });
  await user.click(roll);
  const first = row.getByRole("textbox");
  const value = (first as HTMLInputElement).value;
  expect(row.getByText(/\d+, \d+ →/)).toBeVisible();
  await user.selectOptions(row.getByRole("combobox"), "higher");
  expect(first).toHaveValue(value);
  expect(row.getByText(/Roll mode changed/)).toBeVisible();
  await user.click(roll);
  expect(row.queryByText(/→|Roll mode changed/)).toBeNull();
  expect(row.getByText(/Normal \(cancel\)/)).toBeVisible();
});
