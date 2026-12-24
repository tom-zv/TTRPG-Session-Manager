import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  changeSchedule, dueReminders, passedReminders, recordDue, scheduleClock, scheduleOf, type DueReminder, type ReminderPlan, type ScheduleCommand,
} from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolvePlacement } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { replayTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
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

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const NAMES = ["Captain", "Iris", "Rook", "Scout", "Moss"];
const TEXT = "ZZ east gate";
const plan = (more: Partial<ReminderPlan> = {}): ReminderPlan => ({ text: TEXT, round: 1, repeat: false, count: 20, side: "end", ...more });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const socket = () => fakeSocket("/encounter");
const requests = () => socket().emitsOf("encounter:request").map(args => args[0] as { baseVersion: number; requestedEvents: { type: string; values: Record<string, unknown> }[] });

const withCommands = (board: DnD5eEncounterState, ...commands: ScheduleCommand[]) => commands.reduce((next, command) => {
  const schedule = changeSchedule(next, command);
  if ("refusal" in schedule) throw new Error(schedule.refusal);
  return { ...next, schedule, version: next.version + 1 };
}, board);
const reminders = (board: DnD5eEncounterState, ...plans: ReminderPlan[]) =>
  plans.reduce((next, item) => withCommands(next, { type: "create", id: scheduleOf(next).nextId, plan: item }), board);

/** Captain at 22, Iris (the player's) at 17, Rook at 12, Scout at 8 and Moss at 6. */
function fight(options: { save?: boolean; acting?: number; reserves?: number[] } = {}) {
  const scores = [22, 17, 12, 8, 6];
  const board = normalizeDnD5eEncounterState(state(5, { id: 7, version: 3 }));
  board.entityStates.forEach((member, index) => Object.assign(member,
    { initiative: scores[index], initiativeEntered: true, inReserve: options.reserves?.includes(index) ?? false }));
  let live = rosterState(board);
  live.currentTurn = 0;
  live.roster.schedule = { ...live.roster.schedule, occurrence: { id: 1, position: "actor:0", reached: 22 }, remaining: ["actor:1", "actor:2", "actor:3", "actor:4"] };
  live.turnGeneration = 1;
  for (let turn = 0; turn < (options.acting ?? 0); turn++) live = replayTurn(live)!.state;
  if (options.save) {
    live.effects = changeEffects(live.effects!, live, { type: "apply", source: "manual", targets: [{ instanceId: options.acting ?? 0 }],
      preset: { name: "Venom", saves: [{ ability: "con", dc: { kind: "fixed", value: 13 }, anchor: "target", boundary: "end", onSuccess: "endRecipient", onFailure: "continue" }] } })!;
  }
  return live as DnD5eEncounterState;
}

/** The turn as the server would accept it, with what it recorded. */
function advanced(board: DnD5eEncounterState) {
  const after = replayTurn(rosterState(board))!.state;
  const due = dueReminders(after, passedReminders(scheduleOf(board), scheduleClock(board), scheduleClock(after)));
  return { due, after: { ...after, version: board.version + 1, schedule: recordDue(scheduleOf(board), { due }) } as DnD5eEncounterState };
}

async function open(board: DnD5eEncounterState, { gm = true, width = 1440, entries = () => [] }: { gm?: boolean; width?: number; entries?: (version: number) => HistoryEntry[] } = {}) {
  installLayoutApis();
  installMatchMedia(width);
  let shown = board;
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: board.entityStates.map(({ templateId, instanceId }) => ({
      templateId, name: NAMES[instanceId], role: "creature", controllerUserIds: instanceId === 1 ? [2] : [], controllerRevision: 3, createdAt: "2026-01-01",
      source: "MM", hp: 10, ac: 15, speeds: { walk: 30 }, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 } })) })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/dnd5e/encounters/7/history", () =>
      json({ encounterId: 7, version: shown.version, phase: "running", runId: "fight", entries: entries(shown.version), nextCursor: null })),
    http.get("/api/dnd5e/encounters/library/notes/:id", () => json({ revision: 1, text: "" })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(shown) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(<KeyboardShortcutsProvider>
    <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={gm} playerBoard={gm ? undefined : { details: encounter }} />
  </KeyboardShortcutsProvider>, { route: gm ? "/encounter-manager/1/7" : "/encounter-manager/1", campaigns: [testCampaign({ id: 1 })],
    user: testUser({ id: gm ? 1 : 2, isGm: gm }) });
  // The file's first mount alone takes over a second when every core is busy.
  await waitFor(() => expect(button(gm ? /Next Turn/ : /^End /)).toBeEnabled(), { timeout: 4000 });
  return {
    user: userEvent.setup(),
    /** What the server holds from now on, read by a rejoin. */
    holds: (next: DnD5eEncounterState) => { shown = next; },
    /** Another session's change, by its result. */
    show: async (next: DnD5eEncounterState) => {
      shown = next;
      // The board is drawn a tick after the cache has it. A check that nothing changed must not run before that.
      await act(async () => {
        queryClient.setQueryData(ENCOUNTER_KEYS.state(7), { encounterState: structuredClone(next) });
        await new Promise(resolve => setTimeout(resolve, 20));
      });
    },
    emit: (events: object[]) => act(() => { socket().serverEmit("encounter:operation", { encounterId: 7, version: shown.version + 1, operationId: `op${shown.version}`, appliedEvents: events }); }),
    turn: (due: DueReminder[]) => act(() => { socket().serverEmit("encounter:operation", { encounterId: 7, version: shown.version + 1, operationId: "turn",
      appliedEvents: [{ type: "nextTurn", values: {} }, ...(due.length ? [{ type: "remindersDue", values: { due } }] : [])] }); }),
  };
}

test("the review keeps a save's answer when a creature acts next, drops the reminder that moved and says where it went", async () => {
  const board = reminders(fight({ save: true, reserves: [4] }), plan(), plan({ text: "Signal", count: 19, side: "start" }));
  const { user, show } = await open(board);
  await user.keyboard("t");
  const review = () => within(screen.getByRole("region", { name: "Before advancing" }));
  expect(review().getAllByRole("group").map(row => row.getAttribute("aria-label"))).toEqual([
    "Captain · End of turn · Round 1 · Venom save · CON +0 vs DC 13", `Round 1 · Initiative 20 · End · ${TEXT}`, "Round 1 · Initiative 19 · Start · Signal"]);
  expect(review().getByText("1 save + 2 reminders to Pending")).toBeVisible();
  await user.click(review().getByRole("button", { name: "Pass" }));
  await user.click(review().getAllByRole("button", { name: "Done" })[0]);
  expect(review().getByText("1 reminder to Pending")).toBeVisible();

  // Back and Escape use nothing. The same turn still knows what was chosen.
  await user.click(review().getByRole("button", { name: "Back" }));
  await user.keyboard("t");
  expect(review().getByText("1 reminder to Pending")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(requests()).toHaveLength(0);
  await user.keyboard("t");

  const joined = resolvePlacement(rosterState(board), { type: "deploy", memberIds: [4], timing: "actNext", initiative: 6 },
    new Map(board.entityStates.map(({ templateId, instanceId }) => [templateId, { name: NAMES[instanceId], role: "creature", dexterity: 10 }])));
  if (!("board" in joined)) throw new Error(JSON.stringify(joined));
  await show({ ...joined.board, version: board.version + 1 });
  expect(review().getByText("Moss acts next.")).toBeVisible();
  expect(review().getByText(`“${TEXT}” now comes after Moss, before Iris.`)).toBeVisible();
  expect(review().getByRole("button", { name: "Pass", pressed: true })).toBeVisible();
  expect(review().queryByRole("button", { name: "Done" })).toBeNull();
  expect(review().getByText("Nothing to defer")).toBeVisible();
  await user.click(review().getByRole("button", { name: "Resolve & advance to Moss" }));
  expect(requests()).toMatchObject([{ baseVersion: board.version + 1, requestedEvents: [{ type: "advanceTurn", values: { defer: false, resolutions: [{ outcome: "success" }] } }] }]);
  expect(requests()[0].requestedEvents[0].values).not.toHaveProperty("reminders");
});

test("a refused advance keeps every choice, and one whose answer was lost is not sent again once the turn has moved", async () => {
  const board = reminders(fight(), plan(), plan({ text: "Signal", count: 19 }));
  const { user, holds } = await open(board);
  await user.keyboard("t");
  await user.click(screen.getAllByRole("button", { name: "Done" })[1]);
  socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
  await user.click(button("Advance to Iris"));
  expect(await screen.findByText(/^Not advanced\. Your choices are still here/)).toBeVisible();
  // The review's own message is the only one.
  expect(screen.queryByText(/^Action failed/)).toBeNull();
  expect(screen.getAllByRole("button", { name: "Done", pressed: true })).toHaveLength(1);
  expect(requests()).toHaveLength(1);

  const { after, due } = advanced(board);
  due[1].settled = true;
  holds({ ...after, schedule: recordDue(scheduleOf(board), { due }) });
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  await user.click(button("Advance to Iris"));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Before advancing" })).toBeNull());
  expect(await screen.findByRole("button", { name: "1 pending" })).toBeVisible();
  expect(requests()).toHaveLength(2);
  expect(requests()[1].requestedEvents[0].values.reminders).toEqual([
    { reminderId: 1, round: 1, revision: 1 }, { reminderId: 2, round: 1, revision: 1, done: true }]);
});

test("one reminder alone is settled with the turn, and a turn that passes nothing is not held up", async () => {
  const { user, turn } = await open(reminders(fight(), plan()));
  await user.click(button(/Next Turn/));
  expect(screen.getByText("Before Iris takes the next turn")).toBeVisible();
  await user.click(button("Done & advance"));
  expect(requests()[0].requestedEvents[0].values.reminders).toEqual([{ reminderId: 1, round: 1, revision: 1, done: true }]);
  turn([]);
  expect(await screen.findByText("Current turn: Iris")).toBeInTheDocument();
  await waitFor(() => expect(button(/Next Turn/)).toBeEnabled());
  await user.keyboard("t");
  await waitFor(() => expect(requests()).toHaveLength(2));
  expect(screen.queryByRole("region", { name: "Before advancing" })).toBeNull();
});

test("a player's open Undo stands through the GM's reminder and ends with a hit", async () => {
  const board = fight({ acting: 1 });
  const { show, user } = await open(board, { gm: false, entries: version => [{
    operationId: "own", version: 2, summary: "Turn advanced", source: "player", actorUserId: 2, round: 1, createdAt: "", isEffective: true, affected: [], results: [], reversal: null,
    correction: { ok: true, preview: { encounterId: 7, runId: "fight", version, kind: "undo", anchorOperationId: "own", targets: [{ operationId: "own", expectedLastReversalId: null }] }, review: true, outcomes: [] },
  }] });
  await user.click(button(/^Activity/));
  await user.click(await screen.findByRole("button", { name: /^Review Undo · Ended the turn/ }));
  const reminded = reminders(board, plan({ count: 10 }));
  await show(reminded);
  expect(button("Undo action")).toBeEnabled();
  expect(screen.queryByText(/Activity changed/)).toBeNull();
  const struck = structuredClone(reminded);
  struck.entityStates[3].currentHp -= 2;
  struck.version++;
  await show(struck);
  expect(await screen.findByText(/Activity changed/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo action" })).toBeNull();
});

test("after a player ends their turn only the GM hears of the reminder, and Done clears that one", async () => {
  const board = reminders(fight({ acting: 1 }), plan({ count: 15, repeat: true }));
  const { due } = advanced(board);
  const { user, turn, emit } = await open(board);
  turn(due);
  const notice = await screen.findByText("Iris ended their turn · Rook is acting");
  expect(notice.parentElement).toHaveTextContent(`Initiative 15 · End · ${TEXT}`);
  await user.click(button("Review"));
  await user.click(screen.getByRole("button", { name: `Done · ${TEXT}` }));
  expect(requests()).toMatchObject([{ requestedEvents: [{ type: "schedule", values: { type: "done", dueId: due[0].id } }] }]);
  // The turn was one version on, so this is the next.
  emit([]);
  expect(screen.queryByText("Iris ended their turn · Rook is acting")).toBeNull();
});

test("while disconnected the notice's Review opens Pending with its reminder, and Pending stays open", async () => {
  const board = reminders(fight({ acting: 1 }), plan({ count: 15, repeat: true }));
  const { due } = advanced(board);
  const { user, turn } = await open(board);
  turn(due);
  await screen.findByText("Iris ended their turn · Rook is acting");
  act(() => { socket().serverDisconnect(); });
  await user.click(button("Review"));
  const pending = () => within(screen.getByRole("region", { name: "Pending" }));
  // No save waits here, so none is promised back.
  expect(pending().getByText("The board cannot be changed right now.")).toBeVisible();
  expect(pending().getByRole("button", { name: `Done · ${TEXT}` })).toBeDisabled();
  expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();
});

test("disconnected Pending says that the saves it cannot list are not gone", async () => {
  const board = reminders(fight({ save: true }), plan());
  board.effects!.pending = [{ ...pendingForTurn(rosterState(board))[0], status: "deferred" }];
  const { user } = await open(board);
  await user.click(button("1 pending"));
  const pending = () => within(screen.getByRole("region", { name: "Pending" }));
  expect(pending().queryByText(/Saves show again/)).toBeNull();
  act(() => { socket().serverDisconnect(); });
  expect(pending().getByText("The board cannot be changed right now. Saves show again once connected.")).toBeVisible();
});

test.each([["desktop", 1440], ["phone", 390]])("a player's open save review stays as it is through the GM's reminder work, and nothing of it shows (%s)", async (_, width) => {
  const board = reminders(fight({ save: true, acting: 1 }), plan({ count: 15 }), plan({ text: "ZZ later", round: 3 }));
  const { user, show, turn } = await open(board, { gm: false, width });
  await user.click(button(/^End /));
  const dialog = () => screen.getByRole("dialog");
  const before = dialog().textContent;
  const edited = withCommands(board, { type: "edit", id: 2, revision: 1, plan: plan({ text: "ZZ edited", round: 4 }) }, { type: "stop", id: 2, revision: 2 });
  await show(edited);
  expect(dialog().textContent).toBe(before);
  await user.click(within(dialog()).getByRole("button", { name: /^Fail/ }));
  const chosen = dialog().textContent;
  const again = reminders(edited, plan({ text: "ZZ another", round: 2 }));
  await show(again);
  expect(dialog().textContent).toBe(chosen);
  await user.click(within(dialog()).getByRole("button", { name: "Apply & end turn" }));
  expect(requests()).toMatchObject([{ baseVersion: again.version, requestedEvents: [{ type: "advanceTurn" }] }]);
  expect(requests()[0].requestedEvents[0].values).not.toHaveProperty("reminders");
  turn(advanced(again).due);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.body).not.toHaveTextContent(/ZZ|Schedule|scheduled/);
  expect(screen.queryByRole("button", { name: /pending/i })).toBeNull();
});

test("a reminder is written once, asks for a round that is still to come and keeps its draft while the popup is closed", async () => {
  const { user, holds } = await open(fight());
  await user.click(button("Schedule"));
  expect(screen.getByText("Nothing scheduled.")).toBeVisible();
  await user.click(button("+ New reminder"));
  await user.type(screen.getByRole("textbox", { name: "Reminder" }), TEXT);
  await user.selectOptions(screen.getByRole("combobox", { name: "When" }), "count");
  await user.clear(screen.getByRole("spinbutton", { name: "Count" }));
  await user.type(screen.getByRole("spinbutton", { name: "Count" }), "25");
  await user.clear(screen.getByRole("spinbutton", { name: "Round" }));
  await user.type(screen.getByRole("spinbutton", { name: "Round" }), "1");
  expect(screen.getByText("That time has passed.")).toBeVisible();
  expect(button("Save reminder")).toBeDisabled();
  await user.click(button("Use round 2"));
  expect(screen.getByText("Round 2 · After Moss, before Captain · Nobody acts at 25")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(within(button(/^Schedule/)).getByRole("img", { name: "Unsaved draft" })).toBeVisible();
  await user.click(button(/^Schedule/));
  expect(screen.getByRole("textbox", { name: "Reminder" })).toHaveValue(TEXT);

  // The answer is lost, and the board read next has it.
  const saved = plan({ round: 2, count: 25, side: "start" });
  holds(reminders(fight(), saved));
  socket().autoAck("encounter:request", () => ({ success: false, error: "No answer", unconfirmed: true }));
  await user.click(button("Save reminder"));
  expect(await screen.findByText("Reminder saved")).toBeVisible();
  expect(screen.getByText(TEXT)).toBeVisible();
  expect(requests()).toMatchObject([{ requestedEvents: [{ type: "schedule", values: { type: "create", id: 1, plan: saved } }] }]);
});

test("a reminder opens those of its reserves that still wait and comes back to the choices made", async () => {
  const link = { entry: "actor:4", name: "Moss", memberIds: [4] } as const;
  const board = reminders(fight({ reserves: [4] }), plan({ link: { ...link, memberIds: [...link.memberIds] } }),
    plan({ text: "Gone", count: 19, link: { entry: "actor:9", name: "Riders", memberIds: [9] } }));
  const { user } = await open(board);
  await user.keyboard("t");
  expect(screen.getByText("Riders · Entry missing")).toBeVisible();
  await user.click(screen.getAllByRole("button", { name: "Done" })[0]);
  await user.click(button("Review Moss · 1 waiting →"));
  expect(button(/^Moss/)).toHaveAttribute("aria-expanded", "true");
  await user.click(button("Back to review"));
  expect(button("Review Moss · 1 waiting →")).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.keyboard("{Escape}");
  expect(button("Review Moss · 1 waiting →")).toHaveFocus();
  expect(screen.getAllByRole("button", { name: "Done", pressed: true })).toHaveLength(1);
  expect(requests()).toHaveLength(0);
});

describe("the page line beside a refused advance", () => {
  const refuse = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.keyboard("t");
    await user.click(screen.getAllByRole("button", { name: "Done" })[1]);
    socket().autoAck("encounter:request", () => ({ success: false, error: "The board changed" }));
    await user.click(button("Advance to Iris"));
    await screen.findByText(/^Not advanced\. Your choices are still here/);
  };
  const two = () => reminders(fight(), plan(), plan({ text: "Signal", count: 19 }));

  test("another refusal is shown while the refused review stands", async () => {
    const board = two();
    board.entityStates[3].inGrave = true;
    const { user } = await open(board);
    await refuse(user);
    await user.click(button(/in the grave$/));
    socket().autoAck("encounter:request", () => ({ success: false, error: "End its linked effects first" }));
    await user.click(button(/^Remove Scout/));
    await user.click(button(/Permanently remove Scout/));
    expect(await screen.findByText("Action failed: End its linked effects first")).toBeVisible();
  });

  test.each([["answering", "Done"], ["leaving with Back", "Back"]])("the advance's own message does not come back on %s", async (_, name) => {
    const { user } = await open(two());
    await refuse(user);
    await user.click(screen.getAllByRole("button", { name })[0]);
    expect(screen.queryByText(/^Not advanced/)).toBeNull();
    expect(screen.queryByText(/The board changed/)).toBeNull();
  });
});
