import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { Consequences, EncounterHistory, HistoryEntry, HistoryOutcome, HistoryPreview } from "shared/DTO/encounterHistory.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { installMatchMedia } from "src/test/fakes/matchMedia.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import type { SentOperation } from "../../../../hooks/useGenericLiveEncounter.js";
import { PlayerActionNotice, PlayerActionNoticeProvider, useAnnounce } from "../../Shared/PlayerActions/PlayerActionNotice.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { PlayerActivityProvider, usePlayerActivityState } from "./PlayerActivity.js";

beforeEach(() => { installMatchMedia(390); });

const preview = (kind: HistoryPreview["kind"], id: string, guard: string | null = null, version = 7): HistoryPreview => ({
  encounterId: 3, runId: "fight", version, kind, anchorOperationId: id, targets: [{ operationId: id, expectedLastReversalId: guard }],
});
const hpLine = (before: number, after: number): HistoryOutcome => ({ kind: "hp", instanceId: 1, name: "Wolf", before, after });
const turnLine: HistoryOutcome = { kind: "turn", instanceId: null, name: "", before: "Round 2 · Hale", after: "Round 2 · Seren, Mira" };
/** One of the player's own actions, which stands. */
const own = (operationId: string, version: number, summary: string, told: Consequences, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  operationId, version, summary, source: "player", actorUserId: 1, round: 2, createdAt: "", isEffective: true,
  affected: [], results: [], reversal: null, correction: { ok: true, preview: preview("undo", operationId), ...told }, ...extra,
});
const wolf = { affected: [{ instanceId: 1, name: "Wolf" }] };
const hit = own("hit", 5, "Damage 8", { review: false, outcomes: [hpLine(12, 20)] }, wolf);
const turn = own("turn", 6, "Turn advanced", { review: true, outcomes: [turnLine] });
const undoneHit: HistoryEntry = { ...hit, isEffective: false, correction: { ok: true, preview: preview("redo", "hit", "undo-1"), review: false, outcomes: [hpLine(20, 12)] } };
const refused: HistoryEntry = { ...hit, correction: { ok: false, reason: "unavailable" } };
const at = (version: number, entry: HistoryEntry): HistoryEntry => entry.correction?.ok
  ? { ...entry, correction: { ...entry.correction, preview: { ...entry.correction.preview, version } } } : entry;

type Board = Partial<Pick<LiveEncounterController, "losses" | "mayRead" | "isWritable" | "observer" | "syncs" | "boardScope" | "phase" | "isRunning" | "activityRequest">>
  & { version?: number; played?: number };
const members = [{ ...entity({ instanceId: 1, templateId: 201, maxHp: 20, currentHp: 12 }), name: "Wolf" } as DnD5eEntity];

/** A server with one list of actions, and a player's board over it. */
function table(rows: HistoryEntry[] = [turn, hit], { size = 30 } = {}) {
  let list = rows, version = 7, phase: EncounterHistory["phase"] = "running", runId = "fight";
  let gate: () => Promise<Response | undefined> | undefined = () => undefined;
  const asked: URLSearchParams[] = [];
  server.use(http.get("/api/dnd5e/encounters/3/history", async ({ request }) => {
    const query = new URL(request.url).searchParams;
    asked.push(query);
    const stopped = await gate();
    if (stopped) return stopped;
    const before = Number(query.get("beforeVersion") ?? Infinity), limit = Number(query.get("limit") ?? size);
    const found = list.filter(row => row.version < before && (query.get("mine") !== "1" || row.actorUserId === 1));
    const entries = found.slice(0, limit);
    return json({ encounterId: 3, phase, version, runId, entries, nextCursor: found.length > limit ? { runId, beforeVersion: entries.at(-1)!.version } : null } satisfies EncounterHistory);
  }));
  const confirm = vi.fn<(preview: HistoryPreview) => Promise<boolean>>(async () => true);
  const reply = { unanswered: false, unsent: false }, refreshBoard = vi.fn(async () => true);
  let board: Board = {};
  const announced = { current: undefined as ReturnType<typeof useAnnounce> };
  const controller = () => {
    const { version: shown = 7, played = 5, ...rest } = board;
    return { campaignId: 2, encounterId: 3, currentUser: { id: 1 }, encounter: { version: shown, schedule: { reminders: [], due: [], edits: shown - played } },
      actions: { history: { confirm } }, boardScope: "a", losses: 1, syncs: 1, run: { runId: "fight" }, mayRead: true, isWritable: true, isRunning: true, observer: false,
      phase: "running", isHistory: false, encounterEnded: false, unavailable: false, hasDataError: false, isBootstrapping: false, connectionLost: false,
      sheetRoute: { boardActive: true }, activityRequest: 0, refreshBoard, lastSendUnsent: () => reply.unsent, lastSendUnconfirmed: () => reply.unanswered, ...rest,
    } as unknown as LiveEncounterController;
  };
  function Page() {
    const activity = usePlayerActivityState();
    const announce = useAnnounce();
    return <>
      <button type="button" onClick={activity?.show}>Activity</button>
      <button type="button" ref={() => { announced.current = announce; }}>Elsewhere</button>
      <PlayerActionNotice visible={members} hpDisplayFor={() => "exact"} scope="a" />
    </>;
  }
  const page = () => <PlayerActivityProvider controller={controller()}><PlayerActionNoticeProvider><Page /></PlayerActionNoticeProvider></PlayerActivityProvider>;
  const { rerender, queryClient, unmount } = renderWithProviders(page());
  const invalidate = () => act(async () => { void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(3) }); await Promise.resolve(); });
  return {
    confirm, reply, refreshBoard, asked, unmount,
    serves: (next: Partial<{ rows: HistoryEntry[]; version: number; phase: EncounterHistory["phase"]; runId: string }>) => {
      list = next.rows ?? list; version = next.version ?? version; phase = next.phase ?? phase; runId = next.runId ?? runId;
    },
    /** What answers instead of the list, or what the list waits for. */
    gate: (next: typeof gate) => { gate = next; },
    board: (next: Board) => { board = { ...board, ...next }; rerender(page()); },
    invalidate,
    notice: (operation?: SentOperation) => act(() => announced.current!([{ id: 1, kind: "damage", amount: 8, from: 20, to: 12 }], "a", operation)),
  };
}
const dialog = () => screen.getByRole("dialog");
const button = (name: string | RegExp) => screen.findByRole("button", { name });
async function opened(rows?: HistoryEntry[], options?: { size?: number }) {
  const game = table(rows, options), user = userEvent.setup();
  await user.click(await button("Activity"));
  await within(dialog()).findByRole("region", { name: "Recent activity" });
  return { game, user };
}
const held = () => {
  const wait = Promise.withResolvers<undefined>();
  return { wait: () => wait.promise, release: () => wait.resolve(undefined) };
};
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 20)); });
const status = () => screen.getAllByRole("status").map(row => row.textContent).join(" ");

test("an immediate Undo sends exactly the row's preview, once, for a double click, and its Redo stays under the keyboard", async () => {
  const { game, user } = await opened();
  const answer = held();
  game.confirm.mockImplementation(async () => { await answer.wait(); game.serves({ rows: [turn, at(8, undoneHit)], version: 8 }); return true; });
  const undo = await button(/^Undo · Damaged Wolf/);
  undo.focus();
  await user.dblClick(undo);
  await user.click(undo);
  answer.release();
  await settle();
  // The answer can come before the board. The old row still offers what was just sent, and takes no press.
  await user.click(undo);
  expect(game.confirm.mock.calls).toEqual([[preview("undo", "hit")]]);
  game.board({ version: 8, played: 6 });
  await game.invalidate();
  const redo = await button(/^Redo · Damaged Wolf/);
  await waitFor(() => expect(redo).toHaveAttribute("aria-disabled", "false"));
  expect(redo).toHaveFocus();
  expect(dialog()).toHaveTextContent("Undone · Damaged Wolf · 20 HP");
  game.confirm.mockImplementation(async () => true);
  await user.click(redo);
  expect(game.confirm.mock.lastCall).toEqual([preview("redo", "hit", "undo-1", 8)]);
});

test("a held key sends an immediate Undo and a reviewed Confirm once", async () => {
  const { game, user } = await opened();
  (await button(/^Undo · Damaged Wolf/)).focus();
  await user.keyboard("{Enter>5/}");
  expect(game.confirm).toHaveBeenCalledOnce();
  game.unmount();
  const second = await opened();
  await second.user.click(await button(/^Review Undo · Ended shared turn/));
  (await button("Undo shared turn")).focus();
  await waitFor(() => expect(second.game.asked.length).toBeGreaterThan(1));
  await second.user.keyboard("{Enter>5/}");
  await settle();
  expect(second.game.confirm.mock.calls).toEqual([[preview("undo", "turn")]]);
});

test("a turn opens its review with what it changes, and Back returns to the same row and filter", async () => {
  const { game, user } = await opened();
  await user.click(await button("Mine · Actions you submitted"));
  await user.click(await button(/^Review Undo · Ended shared turn/));
  const review = screen.getByRole("dialog", { name: "Undo shared turn?" });
  expect(review).toHaveTextContent("Active turnHaleSeren, Mira");
  expect(await button("Back")).toHaveFocus();
  await user.click(await button("Back"));
  await waitFor(async () => expect(await button(/^Review Undo · Ended shared turn/)).toHaveFocus());
  expect(await button("Mine · Actions you submitted")).toHaveAttribute("aria-pressed", "true");
  expect(game.confirm).not.toHaveBeenCalled();
});

test("a reversal without a line that this player may read says the plain sentence, and never that something unnamed changes", async () => {
  const { user } = await opened([own("quiet", 5, "Effects updated", { review: true, outcomes: [] })]);
  await user.click(await button(/^Review Undo · Effects updated/));
  expect(dialog()).toHaveTextContent("Undo only this action and its consequences.");
  expect(dialog()).not.toHaveTextContent(/cannot be named|changes/i);
});

test("a check that comes back reads as due at turn end again, by its effect and recipient", async () => {
  const web = (instanceId: number, name: string, after: string): HistoryOutcome => ({ kind: "turnCheck", instanceId, name, subject: "Web", effect: "endedBefore", before: "passed", after });
  const { user } = await opened([own("turn", 6, "Turn advanced", { review: true, outcomes: [turnLine, web(1, "Mira", "turnEnd"), web(2, "Mira", "due")] })]);
  await user.click(await button(/^Review/));
  expect(dialog()).toHaveTextContent("Mira · WebActive again, save due at turn end again");
  expect(dialog()).toHaveTextContent("Mira · WebActive again, save pending again");
});

test("private work leaves an open review as it is, and a press meanwhile is sent once its row says the same", async () => {
  const { game, user } = await opened();
  await user.click(await button(/^Review Undo/));
  await settle();
  const said = dialog().textContent, slow = held();
  game.serves({ rows: [at(8, turn), at(8, hit)], version: 8 });
  game.gate(slow.wait);
  game.board({ version: 8 });
  await game.invalidate();
  expect(dialog().textContent).toBe(said);
  await user.click(await button("Undo shared turn"));
  expect(game.confirm).not.toHaveBeenCalled();
  slow.release();
  await waitFor(() => expect(game.confirm.mock.calls).toEqual([[preview("undo", "turn")]]));
});

const withOutcomes = (outcomes: HistoryOutcome[]) => ({ ...turn, correction: { ok: true as const, preview: preview("undo", "turn", null, 8), review: true, outcomes } });
test.each<[string, { played?: number; row?: HistoryEntry; fails?: true; board?: Board }]>([
  ["a hit by somebody else", { played: 6 }],
  ["other consequences at the same version of play", { row: withOutcomes([turnLine, hpLine(1, 2)]) }],
  ["a second tab that undid and restored it", { row: { ...turn, correction: { ok: true, preview: preview("undo", "turn", "since", 8), review: true, outcomes: [turnLine] } } }],
  ["a correction that is gone", { row: { ...turn, correction: { ok: false, reason: "unavailable" } } }],
  ["a row that is gone", { row: hit }],
  ["a read that fails", { fails: true }],
  ["a dropped connection", { board: { isWritable: false, mayRead: false } }],
  ["something taken away from the player", { board: { losses: 2 } }],
])("%s ends an open review, sends nothing and stays in Activity under Mine", async (_, { played, row, fails, board }) => {
  const { game, user } = await opened();
  await user.click(await button("Mine · Actions you submitted"));
  await user.click(await button(/^Review Undo/));
  await settle();
  const slow = held();
  game.serves({ rows: [row ?? at(8, turn)], version: 8 });
  game.gate(async () => { await slow.wait(); return fails && apiError(500, "Down"); });
  game.board({ version: 8, ...(played && { played }), ...board });
  await game.invalidate();
  if (!played && !board) await user.click(await button("Undo shared turn"));
  slow.release();
  await waitFor(() => expect(screen.getByRole("dialog", { name: "Activity" })).toHaveTextContent(/changed\. Review|could not be read again/));
  await settle();
  expect(await button("Mine · Actions you submitted")).toHaveAttribute("aria-pressed", "true");
  expect(game.confirm).not.toHaveBeenCalled();
});

test("All and Mine are lists of their own, and an own action is found on a later page", async () => {
  const others = [9, 8, 7].map(version => own(`other-${version}`, version, "Healing 1", { review: false, outcomes: [] }, { actorUserId: 2, correction: null }));
  const { game, user } = await opened([...others.map(row => ({ ...row, version: row.version - 2 })), { ...hit, version: 2 }], { size: 2 });
  expect(screen.queryByText("Damaged Wolf")).toBeNull();
  await user.click(await button("Load older"));
  expect(await screen.findByText("Damaged Wolf")).toBeVisible();
  await user.click(await button("Mine · Actions you submitted"));
  expect(await screen.findByText("Damaged Wolf")).toBeVisible();
  expect(screen.queryByText(/another player/)).toBeNull();
  expect(game.asked.map(query => query.get("mine"))).toEqual(["0", "0", "1"]);
});

test("a teammate reads who used a reaction, what it took and an exception, and never what is left", async () => {
  const seren = { affected: [{ instanceId: 4, name: "Seren" }], actorUserId: 2, correction: null };
  await opened([
    own("b", 5, "Used Stand, Fight · Focus × 1 · Override", { review: false, outcomes: [] }, { ...seren, use: { name: "Stand, Fight", spell: false, costs: [{ kind: "pool", label: "Focus", amount: 1 }], override: true } }),
    own("a", 4, "Cast Shield · 1 level 1 slot", { review: false, outcomes: [] }, { ...seren, use: { name: "Shield", spell: true, costs: [{ kind: "slot", label: "level 1 slot", amount: 1 }] } }),
  ]);
  expect(dialog()).toHaveTextContent(/Seren used Stand, Fight · Override.*Focus × 1 · Reaction stayed used.*Seren cast Shield.*1 level 1 slot · Reaction used/);
});

test("rows say who logged them, and only a blocker the player can read is named", async () => {
  const blocker = { ...hit, operationId: "later", summary: "Healing 3", source: "gm" as const, actorUserId: 9 };
  await opened([{ ...hit, correction: { ok: false, reason: "dependency", blockerId: "later", blocker } },
    own("b", 4, "Healing 1", { review: false, outcomes: [] }, { ...wolf, correction: { ok: false, reason: "handoff" } }),
    own("c", 3, "Healing 2", { review: false, outcomes: [] }, { ...wolf, source: "player", actorUserId: 2, correction: null })]);
  expect(dialog()).toHaveTextContent("Blocked by “Healed Wolf” · Logged by GM.");
  expect(within(dialog()).getAllByText("Correction unavailable.")).toHaveLength(1);
  expect(dialog()).toHaveTextContent(/Logged by you.*Logged by another player/);
  expect(dialog()).not.toHaveTextContent(/#\d|handoff|sheet/);
});

test("a private reminder, a failed read and a dropped connection keep the rows, without corrections and marked", async () => {
  const { game, user } = await opened();
  await user.click(await button("Mine · Actions you submitted"));
  await screen.findByText("Damaged Wolf");
  const slow = held();
  game.gate(slow.wait);
  game.board({ version: 8 });
  await game.invalidate();
  expect(screen.getByText("Damaged Wolf")).toBeVisible();
  expect(screen.queryByText("Loading activity…")).toBeNull();
  await user.click(await button(/^Undo · Damaged Wolf/));
  expect(game.confirm).not.toHaveBeenCalled();
  game.gate(async () => apiError(500, "Down"));
  slow.release();
  await game.invalidate();
  expect(await screen.findByText("Out of date. Activity could not be read again.")).toBeVisible();
  expect(await button(/^Undo · Damaged Wolf/)).toHaveAttribute("aria-disabled", "true");
  // Disconnected, no read starts, whatever asks for one.
  game.gate(() => undefined);
  game.board({ mayRead: false, isWritable: false });
  const before = game.asked.length;
  await game.invalidate();
  await user.click(await button("All"));
  await user.click(await button("Mine · Actions you submitted"));
  await settle();
  expect(game.asked).toHaveLength(before);
  game.serves({ version: 8, rows: [at(8, turn), at(8, hit)] });
  game.board({ mayRead: true, isWritable: true });
  await waitFor(async () => expect(await button(/^Undo · Damaged Wolf/)).toHaveAttribute("aria-disabled", "false"));
  expect(await button("Mine · Actions you submitted")).toHaveAttribute("aria-pressed", "true");
  expect(document.querySelector("[data-stale]")).toBeNull();
});

test.each([["slow", 390], ["failed", 390], ["slow", 1366], ["failed", 1366]] as const)(
  "rows go at once when something is taken away, and stay gone through a %s read, a harmless change and a reconnect (%i)", async (how, width) => {
    installMatchMedia(width);
    const { game } = await opened();
    const slow = held();
    game.gate(async () => { await slow.wait(); return how === "failed" ? apiError(500, "Down") : undefined; });
    game.board({ version: 8, played: 6, losses: 2 });
    const gone = () => expect(document.body).not.toHaveTextContent("Wolf");
    gone();
    await game.invalidate();
    game.board({ version: 9, played: 7 });
    await game.invalidate();
    gone();
    game.board({ mayRead: false, isWritable: false });
    gone();
    game.board({ mayRead: true, isWritable: true, syncs: 2 });
    slow.release();
    await settle();
    game.gate(() => undefined);
    game.serves({ rows: [at(9, turn)], version: 9 });
    const user = userEvent.setup();
    if (how === "failed") await user.click(await button("Retry"));
    await game.invalidate();
    expect(await screen.findByText("Ended shared turn")).toBeVisible();
    gone();
  });

test("a line about a correction and a review drop the name with the rows", async () => {
  const { game, user } = await opened();
  await user.click(await button(/^Undo · Damaged Wolf/));
  await waitFor(() => expect(status()).toContain("Undone · Damaged Wolf"));
  game.board({ version: 8, played: 6, losses: 2 });
  expect(document.body).not.toHaveTextContent("Wolf");
});

test("a corrected hit on several says no HP, which would not tell whose it is", async () => {
  // Only the Wolf's HP may be read, so the hit has one HP line for its two targets.
  const pack = { ...hit, affected: [...wolf.affected, { instanceId: 2, name: "Outrider" }] };
  const { user } = await opened([pack]);
  await user.click(await button(/^Undo · Damaged Wolf and Outrider/));
  await waitFor(() => expect(status()).toContain("Undone · Damaged Wolf and Outrider"));
  expect(status()).not.toMatch(/HP/);
});

const operation = { operationId: "hit", version: 5 };
test("the notice undoes its own operation, never the latest one, and offers its Redo", async () => {
  const game = table([own("newer", 7, "Healing 4", { review: false, outcomes: [] }, wolf), hit]), user = userEvent.setup();
  game.notice(operation);
  expect(status()).toContain("Wolf 20 → 12 HP");
  game.confirm.mockImplementation(async () => { game.serves({ rows: [at(8, undoneHit)], version: 8 }); return true; });
  await user.dblClick(await button("Undo"));
  await waitFor(() => expect(status()).toContain("Undone · Damaged Wolf · 20 HP"));
  expect(game.confirm.mock.calls).toEqual([[preview("undo", "hit")]]);
  game.board({ version: 8, played: 6 });
  await user.click(await button("Redo"));
  await waitFor(() => expect(game.confirm.mock.lastCall).toEqual([preview("redo", "hit", "undo-1", 8)]));
});

test("a notice's Undo that needs a look opens the review in Activity", async () => {
  const game = table(), user = userEvent.setup();
  game.notice({ operationId: "turn", version: 6 });
  await user.click(await button("Undo"));
  expect(await screen.findByRole("dialog", { name: "Undo shared turn?" })).toBeVisible();
  expect(game.confirm).not.toHaveBeenCalled();
});

test.each<[string, HistoryEntry[], SentOperation]>([
  ["needs a look", [turn, hit], { operationId: "turn", version: 6 }],
  ["is done at once", [hit], operation],
  ["is refused", [refused], operation],
  ["has no row", [], operation],
])("somebody leaves the player's sight while a notice's Undo that %s is looked up: nothing opens, is sent or is named", async (_, rows, pressed) => {
  const game = table(rows), user = userEvent.setup(), slow = held();
  game.notice(pressed);
  game.gate(slow.wait);
  await user.click(await button("Undo"));
  await waitFor(() => expect(game.asked).toHaveLength(1));
  game.board({ version: 8, losses: 2 });
  slow.release();
  await waitFor(() => expect(status()).toContain("Activity changed. Review the latest actions before trying again."));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(game.confirm).not.toHaveBeenCalled();
  expect(document.body).not.toHaveTextContent(/Damaged|Hale|Seren/);
});

test.each([
  ["refused", "Correction unavailable."],
  ["unsent", "Not sent. Press again once you are connected."],
] as const)("a notice's Undo that is %s while somebody leaves the player's sight still says so, without a name", async (end, told) => {
  const game = table([hit]), user = userEvent.setup(), answer = held();
  game.confirm.mockImplementation(async () => { await answer.wait(); game.reply.unsent = end === "unsent"; return false; });
  game.notice(operation);
  await user.click(await button("Undo"));
  await waitFor(() => expect(game.confirm).toHaveBeenCalledOnce());
  game.board({ version: 8, losses: 2 });
  answer.release();
  await waitFor(() => expect(status()).toContain(told));
  expect(document.body).not.toHaveTextContent(/Damaged|Wolf/);
  expect(game.confirm).toHaveBeenCalledOnce();
});

test("a turn is called shared by the members this player can see, before and after its Undo, and by nothing else", async () => {
  const line = (before: string, after: string) => ({ review: true, outcomes: [{ ...turnLine, before: `Round 2 · ${before}`, after: `Round 2 · ${after}` }] });
  await opened([
    own("undone", 7, "Turn advanced", line("Seren, Mira", "Hale"), { isEffective: false }),
    own("alone", 6, "Turn advanced", line("Hale, Orin", "Seren")),
    { ...turn, operationId: "untold", version: 5, correction: { ok: false, reason: "unavailable" } }, { ...turn, version: 4 },
  ]);
  const titles = [...dialog().querySelectorAll("[data-row] b")].map(title => title.textContent);
  expect(titles).toEqual(["Ended shared turn", "Ended the turn", "Ended the turn", "Ended shared turn"]);
});

test.each<[string, HistoryEntry[]]>([
  ["has no row for this player", []],
  ["is blocked by something they may not read", [refused]],
  ["is blocked by something they can read", [{ ...hit, correction: { ok: false, reason: "dependency", blockerId: "turn", blocker: turn } }]],
  ["was undone already", [undoneHit]],
  ["is not theirs to correct", [{ ...hit, correction: null }]],
])("a notice's Undo of an operation that %s gives one plain answer after one read", async (_, rows) => {
  const game = table(rows), user = userEvent.setup();
  game.notice(operation);
  await user.click(await button("Undo"));
  await waitFor(() => expect(status()).toContain("Correction unavailable."));
  expect(document.body.textContent).toMatch(/Correction unavailable\.×?$/);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(game.asked).toHaveLength(1);
  expect(game.confirm).not.toHaveBeenCalled();
});

test("the notice keeps its Undo while its row goes, so the button tells nothing", async () => {
  const game = table([hit]);
  game.notice(operation);
  game.serves({ rows: [], version: 8 });
  game.board({ version: 8 });
  await game.invalidate();
  await settle();
  expect(await button("Undo")).toBeEnabled();
  expect(game.asked).toHaveLength(0);
});

/** Presses Undo, whose answer never comes. The board is read again before anything is said about it. */
async function unanswered(from: "row" | "notice", then: HistoryEntry[], game = table([turn, hit])) {
  const user = userEvent.setup();
  game.reply.unanswered = true;
  game.confirm.mockImplementation(async () => { game.serves({ rows: then, version: 8 }); return false; });
  const whole = Promise.withResolvers<boolean>();
  game.refreshBoard.mockImplementation(() => whole.promise);
  if (from === "notice") game.notice(operation);
  else await user.click(await button("Activity"));
  await user.click(await button(from === "notice" ? "Undo" : /^Undo · Damaged Wolf/));
  await waitFor(() => expect(status()).toContain("Reading the board again"));
  expect(status()).not.toMatch(/not undone|lost|not recorded|not sent|Press again/i);
  return { game, user, whole };
}
const after: [string, HistoryEntry[], RegExp][] = [
  ["landed", [at(8, undoneHit)], /Undone · Damaged Wolf/],
  ["never arrived", [at(8, hit)], /Not undone · Damaged Wolf\. No answer came\. Press again\./],
  ["was overtaken", [{ ...hit, correction: { ok: true, preview: preview("undo", "hit", "redo-2", 8), review: false, outcomes: [] } }], /Another correction is on it since/],
  ["stands and says no more", [refused], /No answer · Damaged Wolf\. It stands now\./],
  ["is undone and says no more", [{ ...refused, isEffective: false }], /No answer · Damaged Wolf\. It is undone now\./],
  ["has no row any more", [turn], /cannot be told whether it was undone/],
];
test.each(after.flatMap(([name, rows, said]) => (["row", "notice"] as const).map(from => ({ name, rows, said, from }))))(
  "a correction without a reply from a $from that $name says so after the board was read whole, and is never sent again", async ({ rows, said, from }) => {
    const { game, whole } = await unanswered(from, rows);
    whole.resolve(true);
    await waitFor(() => expect(status()).toMatch(said));
    expect(game.confirm).toHaveBeenCalledOnce();
  });

test("without a connection nothing is said about the correction until the board came back", async () => {
  const { game, whole } = await unanswered("notice", [at(8, undoneHit)]);
  game.board({ mayRead: false, isWritable: false });
  whole.resolve(false);
  await waitFor(() => expect(status()).toContain("It may have been undone, and that could not be checked."));
  game.board({ mayRead: true, isWritable: true, version: 8, played: 6, syncs: 2 });
  await waitFor(() => expect(status()).toContain("Undone · Damaged Wolf"));
  expect(game.confirm).toHaveBeenCalledOnce();
});

test("what became of a correction names nobody the player lost sight of meanwhile", async () => {
  const { game, whole } = await unanswered("notice", [turn]);
  game.board({ version: 8, played: 6, losses: 2 });
  whole.resolve(true);
  await waitFor(() => expect(status()).toContain("No answer · Your action. It cannot be told"));
  expect(status()).not.toContain("Damaged Wolf");
});

test("a refusal is one plain answer, and a request that never left says so", async () => {
  const { game, user } = await opened();
  game.confirm.mockResolvedValue(false);
  await user.click(await button(/^Undo · Damaged Wolf/));
  await waitFor(() => expect(status()).toContain("Correction unavailable."));
  game.reply.unsent = true;
  await waitFor(async () => expect(await button(/^Undo · Damaged Wolf/)).toHaveAttribute("aria-disabled", "false"));
  await user.click(await button(/^Undo · Damaged Wolf/));
  await waitFor(() => expect(status()).toContain("Not sent. Press again once you are connected."));
});

test.each<[string, Board]>([["a watcher", { observer: true }], ["an ended fight", { phase: "ended", isRunning: false, isWritable: false }]])(
  "%s reads the rows and has no correction", async (_, board) => {
    const game = table(), user = userEvent.setup();
    game.board(board);
    await user.click(await button("Activity"));
    expect(await screen.findByText("Damaged Wolf")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Undo|Redo/ })).toBeNull();
  });

test("another account or campaign has nothing of the list, the line or an answer on its way", async () => {
  const { game, user } = await opened();
  const slow = held();
  game.confirm.mockImplementation(async () => { await slow.wait(); return true; });
  await user.click(await button(/^Undo · Damaged Wolf/));
  game.board({ boardScope: "b" });
  expect(screen.queryByRole("dialog")).toBeNull();
  slow.release();
  await settle();
  expect(status()).not.toMatch(/Wolf|Undo/);
});

test("a private act between the reads of two pages does not end an open review", async () => {
  const { game, user } = await opened([turn, hit], { size: 1 });
  await user.click(await button("Load older"));
  await screen.findByText("Damaged Wolf");
  await user.click(await button(/^Review Undo/));
  await settle();
  // The second act is saved after the first page was read and before the second, so the list starts over.
  let reads = 0;
  game.gate(async () => { reads++; game.serves({ version: 7 + reads, rows: [at(7 + reads, turn), at(7 + reads, hit)] }); return undefined; });
  game.board({ version: 8 });
  await game.invalidate();
  await settle();
  expect(screen.getByRole("dialog", { name: "Undo shared turn?" })).toBeVisible();
  await user.click(await button("Undo shared turn"));
  await waitFor(() => expect(game.confirm.mock.calls).toEqual([[preview("undo", "turn")]]));
});

test("two presses in one step send one correction", async () => {
  const { game } = await opened();
  const undo = await button(/^Undo · Damaged Wolf/), answer = held();
  game.confirm.mockImplementation(async () => { await answer.wait(); return true; });
  await act(async () => { undo.click(); undo.click(); await Promise.resolve(); });
  answer.release();
  await settle();
  expect(game.confirm).toHaveBeenCalledOnce();
});

test("pages of two versions are never one list: the rows that were there stand until both are read anew", async () => {
  const { game, user } = await opened([turn, hit], { size: 1 });
  const slow = held(), late = own("late", 8, "Damage 3", { review: false, outcomes: [] }, wolf);
  game.serves({ rows: [late, at(8, turn), at(8, hit)], version: 8 });
  let reads = 0;
  game.gate(() => ++reads > 1 ? slow.wait() : undefined);
  await user.click(await button("Load older"));
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  await settle();
  expect([...dialog().querySelectorAll("[data-row]")].map(row => row.getAttribute("data-row"))).toEqual(["turn"]);
  slow.release();
});

test.each([401, 403, 404])("a refused read (%i) takes the rows away", async code => {
  const { game } = await opened();
  game.gate(async () => apiError(code, "No"));
  await game.invalidate();
  await waitFor(() => expect(document.querySelectorAll("[data-row]")).toHaveLength(0));
});

test("a correction without a reply whose fight is over by then cannot be told, and is not asked for again", async () => {
  const { game, user } = await opened();
  game.confirm.mockImplementation(async () => {
    game.reply.unanswered = true;
    game.gate(async () => apiError(409, "Encounter history has changed"));
    return false;
  });
  await user.click(await button(/^Undo · Damaged Wolf/));
  await waitFor(() => expect(dialog()).toHaveTextContent(/It cannot be told whether it was undone/));
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
});
