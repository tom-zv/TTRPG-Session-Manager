import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import type { Consequences, EncounterHistory, HistoryAction, HistoryEntry, HistoryOutcome, HistoryPreview } from "shared/DTO/encounterHistory.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { outcomeLine } from "./activityText.js";
import { Console } from "./Console.js";

const url = "/api/dnd5e/encounters/3/history";
const scope = { userId: 1, campaignId: 2, encounterId: 3 };

/** The fight as the server has it. A confirmed reversal changes it, as the socket would. */
type Row = Omit<HistoryEntry, "correction"> & { lastReversalId: string | null; plan?: Partial<Consequences>; refusal?: HistoryEntry["correction"] };
let fight: { version: number; rows: Row[]; undone: string[] };
const hpLine = (name: string, before: number, after: number): HistoryOutcome => ({ kind: "hp", instanceId: 1, name, before, after });
const row = (operationId: string, version: number, summary: string, more: Partial<Row> = {}): Row => ({
  operationId, version, summary, source: "gm", actorUserId: 1, round: 2, createdAt: "", isEffective: true, affected: [], results: [], reversal: null,
  lastReversalId: null, plan: { review: false, outcomes: [hpLine("Wolf", 12, 20)] }, ...more,
});
const event = (more: Partial<CombatEventRecord>) => ({ id: 1, eventType: "damage", rawAmount: 8, effectiveAmount: 8, tempHpAbsorbed: 0, sourceKind: "combatant",
  sourceName: "Orin", sourceGroup: null, correctedFrom: null, actor: null, isVoided: false, ...more } as CombatEventRecord);
const hitBy = (name: string, more: Partial<CombatEventRecord> = {}) => ({ results: [{ instanceId: 1, name, event: event(more) }], affected: [{ instanceId: 1, name }] });

const preview = (kind: HistoryPreview["kind"], ids: string[]): HistoryPreview => ({
  encounterId: 3, runId: "fight", version: fight.version, kind, anchorOperationId: ids[0],
  targets: ids.map(id => ({ operationId: id, expectedLastReversalId: fight.rows.find(({ operationId }) => operationId === id)!.lastReversalId })),
});
const entry = ({ lastReversalId, plan, refusal, ...rest }: Row): HistoryEntry => {
  const together = fight.rows.filter(other => !other.isEffective && other.lastReversalId === lastReversalId).map(({ operationId }) => operationId).toReversed();
  return { ...rest, correction: rest.reversal ? null : refusal ?? { ok: true, preview: rest.isEffective ? preview("undo", [rest.operationId]) : preview("redo", together), ...plan } };
};
const find = (id: string) => fight.rows.find(({ operationId }) => operationId === id)!;
const requests: string[] = [];
let pageSize = 30;
/** Holds back the list. */
let slow: Promise<void> | undefined;
beforeEach(() => {
  slow = undefined;
  fight = { version: 7, rows: [], undone: [] };
  requests.length = 0;
  pageSize = 30;
  server.use(
    http.get(url, async ({ request }) => {
      await slow;
      const params = new URL(request.url).searchParams;
      requests.push(params.get("undone") ?? "none");
      const before = Number(params.get("beforeVersion") ?? Infinity);
      const listed = fight.rows.filter(item => item.version < before && (params.get("undone") === "show" || (item.isEffective && !item.reversal)));
      const last = fight.undone.at(-1);
      return json({ encounterId: 3, phase: "running", version: fight.version, runId: "fight", entries: listed.slice(0, pageSize).map(entry),
        nextCursor: listed.length > pageSize ? { runId: "fight", beforeVersion: listed[pageSize - 1].version } : null,
        undone: { count: fight.rows.filter(item => !item.reversal && !item.isEffective).length, last: last ? entry(find(last)) : null } } satisfies EncounterHistory);
    }),
    http.get(`${url}/:id`, ({ params }) => {
      const found = find(String(params.id));
      return json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(found), lastReversalId: found.lastReversalId, input: null } satisfies HistoryAction);
    }),
    http.get(`${url}/:id/rewind-preview`, ({ request, params }) => {
      const redo = new URL(request.url).searchParams.get("kind") === "redo";
      const anchor = find(String(params.id));
      const rows = fight.rows.filter(item => redo ? !item.isEffective && item.lastReversalId === anchor.lastReversalId : item.isEffective && !item.reversal && item.version >= anchor.version).toReversed();
      return json({ ok: true, preview: preview(redo ? "redo" : "rewind", rows.map(({ operationId }) => operationId)), review: true,
        outcomes: [hpLine("Wolf", 12, 20), { kind: "turn", instanceId: null, name: "", before: "Round 2 · Wolf", after: "Round 2 · Orin" }], actions: rows.map(entry) });
    }),
  );
});
/** What the server does with an accepted reversal. */
function commit({ kind, targets, version }: HistoryPreview) {
  if (version !== fight.version) return false;
  fight.version++;
  const id = `r${fight.version}`;
  for (const { operationId } of targets) Object.assign(find(operationId), { isEffective: kind === "redo", lastReversalId: id });
  fight.undone = fight.undone.filter(other => !targets.some(({ operationId }) => operationId === other));
  if (kind !== "redo") fight.undone.push(targets[0].operationId);
  fight.rows.unshift(row(id, fight.version, "Undid action", { reversal: kind }));
  return true;
}

type Props = Partial<Parameters<typeof Console>[0]>;
/** The console on a board that follows the server, unless `follow` is off. */
function open(props: Props = {}, answer: (value: HistoryPreview) => boolean | Promise<boolean> = commit) {
  const user = userEvent.setup();
  const confirm = vi.fn(async (value: HistoryPreview) => {
    const answered = await answer(value);
    sync();
    return answered;
  });
  const board = (more: Props = {}) => <Console {...scope} version={fight.version} confirm={confirm} {...props} {...more} />;
  const view = renderWithProviders(board());
  const sync = (more: Props = {}) => {
    view.rerender(board(more));
    void view.queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(3) });
  };
  return { ...view, user, confirm, sync: (more?: Props) => act(async () => sync(more)) };
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const tray = () => within(screen.getByRole("region", { name: "Activity" }));
const expand = async (user: ReturnType<typeof userEvent.setup>) => user.click(await button(/^Activity/));
const pressed = (confirm: { mock: { calls: HistoryPreview[][] } }) => confirm.mock.calls.map(([{ kind, targets }]) => `${kind} ${targets.map(({ operationId }) => operationId).join("+")}`);

test("one press takes back exactly that hit, says so, and the keyboard is on the Redo that restores it", async () => {
  fight.rows = [row("heal", 7, "Healing 4"), row("hit", 5, "Damage 8", hitBy("Captain", { correctedFrom: { kind: "combatant", name: "Orin" } as never, sourceName: "Rook" }))];
  const { user, confirm } = open();
  await expand(user);
  const hit = await button(/Orin hit Captain/);
  expect(hit).toHaveTextContent("8 HP lost · Credit to Rook");
  await user.click(hit);
  await user.click(await button("Undo"));
  expect(await tray().findByText("Undone · Orin hit Captain · Credit to Rook")).toBeVisible();
  expect(confirm.mock.calls[0][0]).toMatchObject({ kind: "undo", version: 7, targets: [{ operationId: "hit", expectedLastReversalId: null }] });
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(tray().getByRole("button", { name: "Redo" })).toHaveFocus());
  expect(screen.queryByRole("button", { name: /Orin hit Captain/ })).toBeNull();
  expect(tray().getByRole("button", { name: /Healing 4/ })).toBeVisible();
  await user.keyboard("{Enter}");
  expect(await tray().findByText(/^Restored · Orin hit Captain/)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: /Orin hit Captain/ })).toHaveFocus());
  expect(pressed(confirm)).toEqual(["undo hit", "redo hit"]);
});

test.each(["row", "bar"])("a double-click, a held Enter and a press during the request undo one action from the %s", async place => {
  fight.rows = [row("third", 7, "Damage 3"), row("second", 6, "Damage 2"), row("first", 5, "Damage 1")];
  let release = () => {};
  const { user, confirm } = open({}, value => new Promise(done => { release = () => done(commit(value)); }));
  if (place === "row") {
    await expand(user);
    await user.click(await button(/Damage 3/));
  }
  const undo = await button("Undo");
  await waitFor(() => expect(undo).toBeEnabled());
  await user.dblClick(undo);
  // In flight, neither this control nor another one sends.
  fireEvent.click(undo);
  for (const other of screen.queryAllByRole("button", { name: /^(Undo|Redo)$/ })) fireEvent.click(other);
  expect(pressed(confirm)).toEqual(["undo third"]);
  await act(async () => release());
  const redo = await button("Redo");
  await waitFor(() => expect(redo).toHaveFocus());
  // The key is still down from before, and the second click of a pair lands on what is there now.
  expect(fireEvent.keyDown(redo, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(redo, { detail: 2 });
  if (place === "bar") fireEvent.click(await button("Undo"), { detail: 2 });
  expect(pressed(confirm)).toEqual(["undo third"]);
});

test.each([["it asks for it", { review: true }], ["it cannot tell", { review: undefined }]])("a correction is reviewed first when %s, and sends nothing before that", async (_why, plan) => {
  fight.rows = [row("hit", 7, "Damage 9", { plan: { ...plan, outcomes: [hpLine("Iris", 17, 24), { kind: "check", instanceId: 1, name: "Iris", subject: "Bless", before: true, after: false }] } })];
  const { user, confirm } = open();
  await expand(user);
  await user.click(await button(/Damage 9/));
  await user.click(await button("Review undo"));
  expect(tray().getByRole("heading", { name: "Review undo" })).toBeVisible();
  expect(tray().getByRole("button", { name: "Back" })).toHaveFocus();
  expect(within(tray().getByLabelText("What changes")).getAllByRole("definition").map(node => node.textContent)).toEqual(["17 → 24", "Pending check removed"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("button", { name: "Review undo" })).toHaveFocus());
  expect(confirm).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Review undo" }));
  await user.dblClick(await button("Undo action"));
  expect(await tray().findByText("Undone · Damage 9")).toBeVisible();
  expect(pressed(confirm)).toEqual(["undo hit"]);
});

test("the bar offers no Undo beside a turn, and nothing older in its place", async () => {
  fight.rows = [row("turn", 7, "Something else", { plan: { review: true, outcomes: [{ kind: "turn", instanceId: null, name: "", before: "a", after: "b" }] } }),
    row("hit", 6, "Damage 9")];
  const { user, confirm } = open();
  expect(await screen.findByText("Something else")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  // The older hit is taken back where it is named.
  await expand(user);
  await user.click(await button(/Damage 9/));
  await user.click(await button("Undo"));
  expect(await tray().findByText("Undone · Damage 9")).toBeVisible();
  expect(pressed(confirm)).toEqual(["undo hit"]);
});

test("a Redo of an older action in the bar offers no Undo of another one until its line is over", async () => {
  fight.rows = [row("new", 7, "Damage 2"), row("old", 6, "Damage 1")];
  const { user, confirm, sync } = open();
  await expand(user);
  await user.click(await button(/Damage 1/));
  await user.click(await button("Undo"));
  expect(await tray().findByText("Undone · Damage 1")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Activity/ }));
  await user.click(await button("Redo"));
  expect(await screen.findByText("Restored · Damage 1")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: /^Activity/ })).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(pressed(confirm)).toEqual(["undo old", "redo old"]);
  fight.version++;
  await sync();
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute("title", "Damage 2"));
});

test("after the Redo of an older action the keyboard passes over the Redo of yet another one", async () => {
  fight.rows = [row("newest", 7, "Damage 3"), row("new", 6, "Damage 2"), row("old", 5, "Damage 1")];
  const { user, confirm } = open();
  await expand(user);
  for (const title of ["Damage 3", "Damage 1"]) {
    await user.click(await button(new RegExp(title)));
    await user.click(await button("Undo"));
    expect(await tray().findByText(`Undone · ${title}`)).toBeVisible();
  }
  await user.click(screen.getByRole("button", { name: /^Activity/ }));
  await user.click(await button("Redo"));
  expect(await screen.findByText("Restored · Damage 1")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Redo" })).toHaveAttribute("title", "Damage 3"));
  await waitFor(() => expect(screen.getByRole("button", { name: /^Activity/ })).toHaveFocus());
  expect(pressed(confirm)).toEqual(["undo newest", "undo old", "redo old"]);
});

test("the bar's Undo stays off when the newest action cannot be undone", async () => {
  fight.rows = [row("new", 7, "Damage 2", { refusal: { ok: false, reason: "handoff" } }), row("old", 6, "Damage 1")];
  open();
  expect(await screen.findByText("Damage 2")).toBeVisible();
  expect(await button("Undo")).toBeDisabled();
});

test("the bar opens the review of what needs one, and leads back", async () => {
  fight.rows = [row("hit", 6, "Damage 9", { plan: { review: true, outcomes: [] } })];
  const { user, confirm } = open();
  await user.click(await button("Undo"));
  expect(tray().getByRole("heading", { name: "Damage 9" })).toBeVisible();
  // It leads back to where it was opened from.
  await user.click(await button("Cancel"));
  expect(screen.queryByRole("region", { name: "Activity" })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

test.each([
  ["an older hit that was undone last", () => { fight.undone = ["new", "old"]; }, ["redo old"]],
  ["a rewind", () => { find("new").lastReversalId = "r"; find("old").lastReversalId = "r"; }, []],
  ["a turn", () => { find("new").plan!.outcomes = [{ kind: "turn", instanceId: null, name: "", before: "a", after: "b" }]; }, []],
  ["one that cannot be restored", () => { find("new").refusal = { ok: false, reason: "dependency" }; }, []],
])("the bar's Redo is the newest undo that stands, and nothing older when that is %s", async (_what, change, sent) => {
  fight.rows = [row("new", 5, "Damage 2", { isEffective: false, lastReversalId: "r1" }), row("old", 4, "Damage 1", { isEffective: false, lastReversalId: "r2" }), row("base", 3, "Healing 1")];
  fight.undone = ["old", "new"];
  change();
  const { user, confirm } = open();
  await waitFor(async () => expect(await button("Undo")).toBeEnabled());
  const redo = screen.queryByRole("button", { name: "Redo" });
  if (redo) await user.click(redo);
  expect(pressed(confirm)).toEqual(sent);
});

test("a refusal says why and sends nothing again", async () => {
  fight.rows = [row("hit", 6, "Damage 8")];
  const { user, confirm } = open({}, () => {
    find("hit").refusal = { ok: false, reason: "handoff" };
    return false;
  });
  await user.click(await button("Undo"));
  expect(await screen.findByText("Not undone · Damage 8. Cannot cross a character sheet handoff.")).toBeVisible();
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
});

test("a refusal because the board moved asks for another press, which then does it", async () => {
  fight.rows = [row("hit", 6, "Damage 8")];
  let first = true;
  const { user, confirm } = open({}, value => {
    if (!first) return commit(value);
    first = false;
    return false;
  });
  await user.click(await button("Undo"));
  expect(await screen.findByText("Not undone · Damage 8. The board changed first. Press again.")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Undone · Damage 8")).toBeVisible();
  expect(confirm).toHaveBeenCalledTimes(2);
});

test("something that never left is said to be unsent, without a word of a read", async () => {
  fight.rows = [row("hit", 6, "Damage 8")];
  const { user } = open({ unsent: () => true }, () => false);
  await user.click(await button("Undo"));
  expect(await screen.findByText(/^Not undone · Damage 8\. It was not sent/)).toBeVisible();
});

test.each([[true, "Undone · Damage 8"], [false, "Not undone · Damage 8. No answer came. Press again."]])(
  "without an answer the action itself is read, and only that tells whether it applied (%s)", async (applied, said) => {
    fight.rows = [row("newer", 7, "Damage 1", { plan: { review: true, outcomes: [] } }), row("hit", 6, "Damage 8")];
    const read = Promise.withResolvers<void>();
    server.use(http.get(`${url}/hit`, async () => {
      await read.promise;
      return json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(find("hit")), lastReversalId: find("hit").lastReversalId, input: null });
    }));
    const { user, confirm } = open({ unanswered: () => true }, value => { if (applied) commit(value); return false; });
    await expand(user);
    await user.click(await button(/Damage 8/));
    await user.click(await button("Undo"));
    // Nothing is claimed before that read is in. The rows of a list do not count as one.
    expect(await screen.findByText("No answer · Damage 8. Checking whether it was undone…")).toBeVisible();
    for (const control of screen.queryAllByRole("button", { name: /^(Review )?(Undo|Redo)$/ })) expect(control).toBeDisabled();
    await act(async () => read.resolve());
    expect(await screen.findByText(said)).toBeVisible();
    expect(confirm).toHaveBeenCalledOnce();
  });

test("when that read fails too it stays unknown, and can be read again without sending anything", async () => {
  fight.rows = [row("hit", 6, "Damage 8")];
  let down = true;
  server.use(http.get(`${url}/hit`, () => down ? apiError(500, "Down")
    : json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(find("hit")), lastReversalId: find("hit").lastReversalId, input: null })));
  const { user, confirm } = open({ unanswered: () => true }, value => { commit(value); return false; });
  await expand(user);
  await user.click(await button(/Damage 8/));
  await user.click(await button("Undo"));
  expect(await screen.findByText(/It may have been undone, and that could not be checked/)).toBeVisible();
  down = false;
  await user.click(await button("Check again"));
  expect(await screen.findByText("Undone · Damage 8")).toBeVisible();
  expect(confirm).toHaveBeenCalledOnce();
});

test("an action that stands after another correction is told as that, and as nothing more, until it is undone again", async () => {
  fight.rows = [row("hit", 6, "Damage 8", { isEffective: true, lastReversalId: "r5" })];
  const { user, confirm, sync } = open({ unanswered: () => true }, () => {
    // Undone and restored once more meanwhile: it stands, but another reversal is on it.
    find("hit").lastReversalId = "r9";
    fight.version += 2;
    return false;
  });
  await expand(user);
  await user.click(await button(/Damage 8/));
  await user.click(await button("Undo"));
  expect(await tray().findByText("No answer · Damage 8. It stands after another correction.")).toBeVisible();
  // Somebody undoes it later. That is not taken for the request either.
  Object.assign(find("hit"), { isEffective: false, lastReversalId: "r10" });
  fight.version++;
  await sync();
  await waitFor(() => expect(screen.queryByText(/another correction/)).toBeNull());
  expect(screen.queryByText(/^Undone ·/)).toBeNull();
  expect(confirm).toHaveBeenCalledOnce();
});

test("an Undo that arrives late and is restored before the next read is no longer called not undone", async () => {
  fight.rows = [row("hit", 6, "Damage 8")];
  let late: HistoryPreview;
  const { user, sync } = open({ unanswered: () => true }, value => { late = value; return false; });
  await expand(user);
  await user.click(await button(/Damage 8/));
  await user.click(await button("Undo"));
  expect(await tray().findByText("Not undone · Damage 8. No answer came. Press again.")).toBeVisible();
  commit(late!);
  commit(preview("redo", ["hit"]));
  await sync();
  expect(await tray().findByText("No answer · Damage 8. It stands after another correction.")).toBeVisible();
});

test.each([[true, "No answer came. Press again."], [false, "The board changed first. Press again."]])(
  "a rewind that did not happen is not explained by what the first action alone waits for (%s)", async (unanswered, why) => {
    fight.rows = [row("b", 6, "Damage 2"), row("a", 5, "Damage 1", { refusal: { ok: false, reason: "dependency", blockerId: "b" } })];
    const { user } = open({ unanswered: () => unanswered }, () => false);
    await expand(user);
    await user.click(await button(/Damage 1/));
    await user.click(await button("Rewind to before this…"));
    await user.click(await button("Rewind 2 actions"));
    expect(await tray().findByText(`Not undone · 2 actions. ${why}`)).toBeVisible();
  });

const keptLine = (instanceId: number, name: string, subject: string, left: number | null): HistoryOutcome =>
  ({ kind: "keptResource", instanceId, name, subject, before: left, after: left });
const changes = () => within(tray().getByLabelText("What changes")).getAllByRole("term").map(term => [term.textContent, term.nextElementSibling!.textContent]);

test("a counter that changed under an open rewind is named after the refusal, once, and the next review says that it stays", async () => {
  fight.rows = [row("shield", 6, "Cast Shield · 1 level 1 slot"), row("a", 5, "Damage 1")];
  const kept = [{ entityId: 4, poolId: "slot:1" as const }];
  const { user, confirm } = open({ unanswered: () => false }, value => {
    if (value.kept) return commit(value);
    // The sheet changed and the board did not, so nothing on screen told of it.
    server.use(http.get(`${url}/:id/rewind-preview`, () => json({ ok: true, preview: { ...preview("rewind", ["a", "shield"]), kept }, review: true,
      outcomes: [hpLine("Wolf", 12, 20), keptLine(4, "Seren", "Level 1 slots", 2)], actions: fight.rows.toReversed().map(entry) })));
    return false;
  });
  await expand(user);
  await user.click(await button(/Damage 1/));
  await user.click(await button("Rewind to before this…"));
  await user.dblClick(await button("Rewind 2 actions"));
  expect(await tray().findByText("Not undone · 2 actions. A resource used here has changed since. Nothing was rewound. Review it again.")).toBeVisible();
  expect(pressed(confirm)).toEqual(["rewind a+shield"]);
  if (!screen.queryByRole("button", { name: "Rewind to before this…" })) await user.click(await button(/Damage 1/));
  await user.click(await button("Rewind to before this…"));
  await button("Rewind 2 actions");
  expect(changes()).toEqual([["Wolf · HP", "12 → 20"], ["Seren · Level 1 slots", "Stays at 2 remaining. Changed since."]]);
  await user.click(await button("Rewind 2 actions"));
  // What was reviewed is what is sent.
  expect(confirm.mock.calls.map(([value]) => value.kept)).toEqual([undefined, kept]);
});

test("a review of a rewind and of its Redo keeps a line for each counter that stays, of namesakes and of one character", async () => {
  fight.rows = [row("b", 6, "Damage 2"), row("a", 5, "Damage 1", { refusal: { ok: false, reason: "resource" } })];
  const outcomes = [keptLine(4, "Seren", "Level 1 slots", 2), keptLine(4, "Seren", "Dice", 0), keptLine(5, "Seren", "Dice", 0), keptLine(5, "Seren", "Focus", null)];
  server.use(http.get(`${url}/:id/rewind-preview`, ({ request }) => json({ ok: true, review: true, outcomes, actions: fight.rows.toReversed().map(entry),
    preview: preview(new URL(request.url).searchParams.get("kind") === "redo" ? "redo" : "rewind", ["a", "b"]) })));
  const { user } = open();
  await expand(user);
  // The use alone is refused, and the way across it is offered on its own row.
  await user.click(await button(/Damage 1/));
  expect(tray().getByText("This resource changed since. Adjust it on Play.")).toBeVisible();
  await user.click(await button("Rewind to before this…"));
  await button("Rewind 2 actions");
  expect(changes()).toEqual([["Seren · Level 1 slots", "Stays at 2 remaining. Changed since."], ["Seren · Dice", "Stays at 0 remaining. Changed since."],
    ["Seren · Dice", "Stays at 0 remaining. Changed since."], ["Seren · Focus", "No longer on the sheet. Not given back."]]);
  delete find("a").refusal;
  await user.click(await button("Rewind 2 actions"));
  await user.click(await button("Review redo"));
  await button("Redo 2 actions");
  const never = "Never given back, so not taken again.";
  expect(changes().map(([, value]) => value)).toEqual([`Stays at 2 remaining. ${never}`, `Stays at 0 remaining. ${never}`, `Stays at 0 remaining. ${never}`, `No longer on the sheet. ${never}`]);
});

test("a use whose counter changed since has no rewind of itself alone, whatever was undone above it", async () => {
  const resource = { refusal: { ok: false, reason: "resource" } } as const;
  fight.rows = [row("r7", 7, "Undid action", { reversal: "undo" }), row("b", 6, "Damage 2", { isEffective: false, lastReversalId: "r7" }), row("a", 5, "Damage 1", resource), row("c", 4, "Damage 3", resource)];
  const { user } = open();
  await expand(user);
  await user.click(await button("Show undone (1)"));
  await button(/Damage 2/);
  await user.click(await button(/Damage 1/));
  expect(tray().getByText("This resource changed since. Adjust it on Play.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Rewind to before this…" })).toBeNull();
  // An action that still stands above it makes a range.
  await user.click(await button(/Damage 3/));
  expect(await button("Rewind to before this…")).toBeEnabled();
});

test("a grouped Redo that a counter stands in the way of does not blame the action it is shown on", async () => {
  fight.rows = [row("a", 5, "Damage 1", { isEffective: false, lastReversalId: "r", refusal: { ok: false, reason: "resource" } })];
  const { user } = open();
  await expand(user);
  await user.click(await button("Show undone (1)"));
  await user.click(await button(/Damage 1/));
  expect(tray().getByText("A resource used here has changed since. Adjust it on Play.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Redo/ })).toBeNull();
});

const unclear = "No answer · 3 actions. Activity shows which of them stand.";
type Step = [kind: HistoryPreview["kind"], ids: string[]];
const all = ["a", "b", "c"];
test.each<[string, "rewind" | "redo", { before?: Step[]; later?: Step[] }, string, string | null]>([
  ["a rewind that arrived", "rewind", { before: [["rewind", all]] }, "Undone · 3 actions", "Review redo"],
  ["a rewind that never arrived", "rewind", {}, "Not undone · 3 actions. No answer came. Press again.", null],
  ["one that never arrived, with the first undone alone", "rewind", { before: [["undo", ["a"]]] }, unclear, null],
  ["the same after the check", "rewind", { later: [["undo", ["a"]]] }, unclear, null],
  ["one that arrives after the check", "rewind", { later: [["rewind", all]] }, "Undone · 3 actions", "Review redo"],
  ["one that arrived and was restored", "rewind", { before: [["rewind", all], ["redo", all]] }, unclear, null],
  ["a Redo that arrived", "redo", { before: [["redo", all]] }, "Restored · 3 actions", null],
  ["a Redo that never arrived", "redo", {}, "Not restored · 3 actions. No answer came. Press again.", "Review redo"],
  ["a Redo that arrived, with the first undone again alone", "redo", { before: [["redo", all], ["undo", ["a"]]] }, unclear, null],
])("without an answer a group is never judged by its first action alone: %s", async (_name, kind, { before = [], later = [] }, said, offered) => {
  fight.rows = [row("c", 7, "Damage 3"), row("b", 6, "Damage 2"), row("a", 5, "Damage 1")];
  if (kind === "redo") commit(preview("rewind", all));
  const { user, confirm, sync } = open({ unanswered: () => true }, () => { for (const step of before) commit(preview(...step)); return false; });
  await expand(user);
  if (kind === "redo") await user.click(await button(/^Show undone/));
  await user.click(await button(/Damage 1/));
  await user.click(await button(kind === "redo" ? "Review redo" : "Rewind to before this…"));
  await user.click(await button(kind === "redo" ? "Redo 3 actions" : "Rewind 3 actions"));
  if (later.length) {
    await tray().findByText(/^Not undone · 3 actions/);
    for (const step of later) commit(preview(...step));
    await sync();
  }
  const text = await tray().findByText(said);
  const line = within(text.closest<HTMLElement>("[role=status]")!);
  await waitFor(() => expect(line.queryAllByRole("button").map(({ textContent }) => textContent)).toEqual(offered ? [offered] : []));
  expect(confirm).toHaveBeenCalledOnce();
});

test("a second press on an effect's own Undo while the first is on its way is for nothing, also later", async () => {
  fight.rows = [row("cast", 7, "Effect changed")];
  let release = () => {};
  const props: Props = { unanswered: () => true };
  const { confirm, sync } = open(props, () => new Promise(done => { release = () => done(false); }));
  await waitFor(async () => expect(await button("Undo")).toBeEnabled());
  const about = entry(find("cast"));
  props.undoing = { entry: about, count: 1 };
  await sync();
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  props.undoing = { entry: about, count: 2 };
  await sync();
  await act(async () => release());
  expect(await screen.findByText(/^Not undone · Effect changed/)).toBeVisible();
  await waitFor(async () => expect(await button("Undo")).toBeEnabled());
  expect(confirm).toHaveBeenCalledOnce();
});

test("an accepted Undo whose board is still on its way takes no second press", async () => {
  fight.rows = [row("second", 7, "Damage 2"), row("first", 6, "Damage 1")];
  const sent: HistoryPreview[] = [];
  const { user } = open({ confirm: async value => { sent.push(value); return true; } });
  await user.click(await button("Undo"));
  expect(await screen.findByText("Undone · Damage 2")).toBeVisible();
  const controls = screen.getAllByRole("button", { name: /^(Undo|Redo)$/ });
  for (const control of controls) expect(control).toBeDisabled();
  for (const control of controls) fireEvent.click(control);
  expect(sent).toHaveLength(1);
});

test("an action undone in a run that is over by then opens no draft in the next one", async () => {
  fight.rows = [row("heal", 7, "Healing 4")];
  server.use(http.get(`${url}/heal`, () => json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(find("heal")), lastReversalId: null,
    input: { type: "heal", amount: 4, targets: [{ recipient: { instanceId: 1, templateId: 1 }, source: { kind: "unknown" } }] } } satisfies HistoryAction)));
  const place = { ready: true, runId: "fight", noRoom: () => undefined, reserve: vi.fn(), open: vi.fn() };
  const props: Props = { reopening: place };
  const { user } = open(props, value => {
    props.reopening = { ...place, runId: "next" };
    return commit(value);
  });
  await expand(user);
  await user.click(await button(/Healing 4/));
  await user.click(await button("Undo and edit"));
  await waitFor(() => expect(place.reserve.mock.calls).toEqual([[true], [false]]));
  expect(place.open).not.toHaveBeenCalled();
});

describe("a turn", () => {
  const outcome = (kind: HistoryOutcome["kind"], name: string, before: HistoryOutcome["before"], after: HistoryOutcome["after"], more: Partial<HistoryOutcome> = {}): HistoryOutcome =>
    ({ kind, instanceId: 1, name, before, after, ...more });
  const back = [outcome("turnCheck", "Captain", "passed", "turnEnd", { subject: "Web", effect: "endedBefore" }), outcome("turnCheck", "Captain", "deferred", "turnEnd", { subject: "Poison", effect: "stays" }),
    outcome("spend", "Iris", false, true, { subject: "Reaction" }), outcome("reminder", "Sound the alarm", "done", "scheduled"),
    outcome("settledCheck", "Captain", "passed", "passed", { subject: "Bless" }),
    outcome("turn", "", "Round 2 · Iris · Initiative 18", "Round 2 · Captain · Initiative 22", { subject: "Iris", turn: "Captain" })];
  const again = [outcome("turn", "", "Round 2 · Captain · Initiative 22", "Round 2 · Iris · Initiative 18", { subject: "Captain", turn: "Iris" })];
  const turnRow = (more: Partial<Row> = {}) => row("turn", 7, "Turn advanced, Effects updated", { affected: [{ instanceId: 1, name: "Captain" }], plan: { review: true, outcomes: back }, ...more });
  async function look(view = open()) {
    await expand(view.user);
    await view.user.click(await button(/Turn advanced/));
    await view.user.click(await button("Review undo"));
    return view;
  }

  test("is reviewed by who acts, line by line, with what stays settled apart, and the result says whose turn it is", async () => {
    fight.rows = [turnRow(), row("hit", 6, "Damage 8")];
    const { user } = await look();
    expect(tray().getByRole("heading", { name: "Iris → Captain" })).toBeVisible();
    const lines = [...screen.getByLabelText("What changes").children].map(line => [...line.children].map(({ textContent }) => textContent).join(": "));
    expect(lines).toEqual(["Captain · Web: Passed, ended → Active, save at turn end", "Captain · Poison: Deferred → Save at turn end", "Iris · Reaction: Ready → Used",
      "Reminder · Sound the alarm: Done → Scheduled"]);
    expect(tray().getByText("Round 2 · Iris · Initiative 18 → Round 2 · Captain · Initiative 22")).toBeVisible();
    expect(tray().getByText("Settled on their own and stay so: Captain · Bless passed.")).toBeVisible();
    await user.click(await button("Undo turn"));
    expect(await tray().findByText("Undone · Back on Captain’s turn")).toBeVisible();
    find("turn").plan!.outcomes = again;
    // The bar has no Redo for a turn, the line has it, behind its own review.
    const redo = await button("Review redo");
    await waitFor(() => expect(redo).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();
  });

  test.each<[string, HistoryOutcome, string]>([
    ["a Redo", outcome("turnCheck", "Captain", "turnEnd", "passed", { subject: "Web", effect: "endedAfter" }), "Captain · Web: Active, save at turn end → Passed, ended"],
    ["an effect whose time was up", outcome("turnCheck", "Captain", null, "turnEnd", { subject: "Web", effect: "endedBefore" }), "Captain · Web: Ended → Active, save at turn end"],
    ["several turns", outcome("turnCheck", "Captain", "passed", "turnEnd", { subject: "Web", effect: "endedBefore", turn: "Iris" }), "Captain · Web: Passed, ended → Active, save at Iris’ turn end"],
    ["one of two effects with one name", outcome("turnCheck", "Captain", "failed", "turnEnd", { subject: "Web", source: "Lurker", effect: "stays" }), "Captain · Web (Lurker): Failed → Save at turn end"],
    ["one of several checks", outcome("turnCheck", "Captain", "failed", "turnEnd", { subject: "Web", save: "str" }), "Captain · Web · STR save: Failed → Save at turn end"],
    ["a check with another DC", outcome("turnCheck", "Captain", "deferred", "deferred", { subject: "Ward" }), "Captain · Ward · Check: Changes"],
  ])("words %s", (_, said, line) => {
    const { label, value } = outcomeLine(said);
    expect(`${label}: ${value}`).toBe(line);
  });

  test("without anything settled on its own has no line for it", async () => {
    fight.rows = [turnRow({ plan: { review: true, outcomes: again } })];
    await look();
    expect(screen.queryByText(/stay so/)).toBeNull();
    // Nor a list of nothing: the turn is what changes.
    expect(screen.queryByLabelText("What changes")).toBeNull();
    expect(screen.queryByText(/Nothing on the board changes/)).toBeNull();
    expect(tray().getByText("Round 2 · Captain · Initiative 22 → Round 2 · Iris · Initiative 18")).toBeVisible();
  });

  test("that was restored is named too, and so is the one a rewind goes back to", async () => {
    fight.rows = [turnRow({ isEffective: false, lastReversalId: "r1", plan: { review: true, outcomes: again } }), row("hit", 6, "Damage 8")];
    fight.undone = ["turn"];
    server.use(http.get(`${url}/:id/rewind-preview`, () => json({ ok: true, preview: preview("rewind", ["hit", "turn"]), review: true, outcomes: back, actions: fight.rows.map(entry) })));
    const { user } = open();
    await expand(user);
    await user.click(await button(/^Show undone/));
    await user.click(await button(/Turn advanced/));
    await user.click(await button("Review redo"));
    await user.click(await button("Redo turn"));
    expect(await tray().findByText("Restored · Iris’ turn")).toBeVisible();
    await user.click(await button(/Damage 8/));
    await user.click(await button("Rewind to before this…"));
    await user.click(await button("Rewind 2 actions"));
    expect(await tray().findByText("Undone · 2 actions · Back on Captain’s turn")).toBeVisible();
  });

  test.each([[true, "Undone · Back on Captain’s turn"], [false, "Not undone · Turn advanced, Effects updated · Captain. No answer came. Press again."]])(
    "without an answer is asked for by its own operation (%s)", async (applied, said) => {
      fight.rows = [turnRow(), row("older", 5, "Turn advanced")];
      const asked: string[] = [];
      const view = open({ unanswered: () => true }, value => { if (applied) commit(value); return false; });
      view.confirm.mockClear();
      server.events.on("request:start", ({ request }) => { if (/history\/[^/]+$/.test(new URL(request.url).pathname)) asked.push(request.url.split("/").at(-1)!); });
      await expand(view.user);
      await view.user.click((await screen.findAllByRole("button", { name: /Turn advanced/ }))[0]);
      await view.user.click(await button("Review undo"));
      asked.length = 0;
      await view.user.click(await button("Undo turn"));
      expect(await tray().findByText(said)).toBeVisible();
      server.events.removeAllListeners();
      expect(new Set(asked)).toEqual(new Set(["turn"]));
      expect(pressed(view.confirm)).toEqual(["undo turn"]);
    });

  test("that something came after names it, leads to it, and is only widened to a rewind by its own review", async () => {
    fight.rows = [row("mark", 8, "Reaction", { affected: [{ instanceId: 1, name: "Iris" }] }), turnRow({ refusal: { ok: false, reason: "dependency", blockerId: "mark" } })];
    fight.version = 8;
    const { user, confirm } = open();
    await expand(user);
    await user.click(await button(/Turn advanced/));
    expect(tray().getByText("Reaction · Iris came later and depends on this. Undo it first.")).toBeVisible();
    expect(tray().queryByRole("button", { name: /^(Review u|U)ndo$/ })).toBeNull();
    await user.click(await button("Rewind to before this…"));
    expect(confirm).not.toHaveBeenCalled();
    expect(await button("Rewind 2 actions")).toBeEnabled();
    await user.click(await button("Back"));
    await user.click(await button("Show action"));
    await user.click(await button("Undo"));
    expect(await tray().findByText("Undone · Reaction · Iris")).toBeVisible();
    expect(pressed(confirm)).toEqual(["undo mark"]);
  });
});

/** The page offers the Undo, and only the read of the one action knows that it can never be accepted. */
function refusedForGood() {
  fight.rows = [row("removed", 7, "Combatant removed")];
  server.use(http.get(`${url}/removed`, () => json({ encounterId: 3, runId: "fight", version: fight.version, lastReversalId: null, input: null,
    entry: { ...entry(find("removed")), correction: { ok: false, reason: "unavailable" } } })));
  return open({ unanswered: () => false }, () => false);
}
const unavailable = "Not undone · Combatant removed. Correction unavailable.";

test("a refusal that no later press can change is said to be one, and the row offers no second press", async () => {
  const { user } = refusedForGood();
  await expand(user);
  await user.click(await button(/Combatant removed/));
  await user.click(await button("Undo"));
  expect(await screen.findByText(unavailable)).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
});

test("a refusal that no later press can change turns the bar's Undo off", async () => {
  const { user } = refusedForGood();
  await user.click(await button("Undo"));
  expect(await screen.findByText(unavailable)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled());
});

test("an older read of the action does not judge a newer request about it", async () => {
  fight.rows = [row("newer", 7, "Damage 1"), row("hit", 6, "Damage 8")];
  let lost = false, reads = 0;
  const { user, sync } = open({ unanswered: () => lost }, value => lost ? false : commit(value));
  await expand(user);
  await user.click(await button(/Damage 8/));
  await user.click(await button("Undo"));
  expect(await tray().findByText("Undone · Damage 8")).toBeVisible();
  await waitFor(async () => expect(within(tray().getByRole("status")).getByRole("button", { name: "Redo" })).toBeEnabled());
  // The other tab restores it. The list is read again, that one action is not, until the check asks for it.
  let failing = true;
  server.use(http.get(`${url}/hit`, () => {
    reads++;
    return failing ? apiError(500, "Down") : json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(find("hit")), lastReversalId: find("hit").lastReversalId, input: null });
  }));
  commit(preview("redo", ["hit"]));
  lost = true;
  await sync();
  await waitFor(() => expect(reads).toBeGreaterThan(0));
  const again = await button(/Damage 8/);
  if (again.getAttribute("aria-expanded") !== "true") await user.click(again);
  await waitFor(async () => expect(within(again.closest("article")!).getByRole("button", { name: "Undo" })).toBeEnabled());
  server.use(http.get(`${url}/hit`, () => {
    // Only the check of the request itself gets an answer.
    if (!failing) return apiError(500, "Down");
    failing = false;
    return json({ encounterId: 3, runId: "fight", version: fight.version, entry: entry(find("hit")), lastReversalId: find("hit").lastReversalId, input: null });
  }));
  await user.click(within(again.closest("article")!).getByRole("button", { name: "Undo" }));
  expect(await tray().findByText("Not undone · Damage 8. No answer came. Press again.")).toBeVisible();
  await act(async () => { await new Promise(done => setTimeout(done, 50)); });
  expect(tray().queryByText("Undone · Damage 8")).toBeNull();
});

test("a refused Redo of a group is not explained by what its first action waits for once that was undone alone", async () => {
  fight.rows = [row("b", 6, "Damage 2"), row("a", 5, "Damage 1")];
  commit(preview("rewind", ["a", "b"]));
  const { user } = open({}, () => {
    commit(preview("redo", ["a", "b"]));
    commit(preview("undo", ["a"]));
    find("a").refusal = { ok: false, reason: "dependency" };
    return false;
  });
  await expand(user);
  await user.click(await button(/^Show undone/));
  await user.click(await button(/Damage 1/));
  await user.click(await button("Review redo"));
  await user.click(await button("Redo 2 actions"));
  expect(await tray().findByText("Not restored · 2 actions. The board changed first. Press again.")).toBeVisible();
});

describe("the keyboard after a review", () => {
  const looked = { plan: { review: true, outcomes: [hpLine("Wolf", 0, 9)] } };
  async function review() {
    fight.rows = [row("other", 7, "Damage 1"), row("hit", 6, "Damage 9", looked)];
    const view = open();
    await expand(view.user);
    await view.user.click(await button(/Damage 9/));
    await view.user.click(await button("Review undo"));
    const move = async () => {
      fight.version++;
      fight.rows.unshift(row("player", 8, "Damage 2", { source: "player" }));
      await view.sync();
      await screen.findByText(/^The board changed while you were looking/);
    };
    return { ...view, move };
  }

  test("is on the line that says why, when the review closed by itself", async () => {
    const { move } = await review();
    await move();
    await waitFor(() => expect(screen.getByText(/^The board changed while you were looking/)).toHaveFocus());
  });

  test("stays wherever else the GM has it by then", async () => {
    const { move } = await review();
    const elsewhere = document.body.appendChild(document.createElement("section"));
    elsewhere.role = "region";
    elsewhere.tabIndex = 0;
    elsewhere.focus();
    await move();
    expect(await button(/Damage 2/)).toBeVisible();
    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
  });

  test("goes back to the button it was opened with, of the row or of the line", async () => {
    const { user } = await review();
    await user.click(await button("Back"));
    expect(await button("Review undo")).toHaveFocus();
    await user.click(await button("Review undo"));
    await user.click(await button("Undo action"));
    find("hit").plan = looked.plan;
    await waitFor(async () => expect(await button("Review redo")).toHaveFocus());
    // The open row offers the same once it is listed.
    await user.click(await button("Show undone (1)"));
    await waitFor(() => expect(tray().getAllByRole("button", { name: "Review redo" })).toHaveLength(2));
    const [onLine, onRow] = tray().getAllByRole("button", { name: "Review redo" });
    expect(onLine).toHaveAttribute("data-line-redo");
    await waitFor(() => expect(onRow).toBeEnabled());
    await user.click(onLine);
    await user.click(await button("Back"));
    await waitFor(() => expect(tray().getAllByRole("button", { name: "Review redo" })[0]).toHaveFocus());
  });
});

test("a board that changes under an open review closes it, sends nothing and says so", async () => {
  fight.rows = [row("hit", 7, "Damage 9", { plan: { review: true, outcomes: [] } })];
  const { user, confirm, sync } = open();
  await expand(user);
  await user.click(await button(/Damage 9/));
  await user.click(await button("Review undo"));
  fight.version++;
  fight.rows.unshift(row("player", 8, "Damage 1", { source: "player" }));
  await sync();
  expect(await screen.findByText("The board changed while you were looking at Damage 9. Nothing was undone.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo action" })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

test("a rewind and the Redo of one show every action from the server's own list, also beyond the loaded page", async () => {
  fight.rows = [row("heal", 7, "Healing 4"), row("turn", 6, "Turn advanced"), row("hit", 5, "Damage 8", { refusal: { ok: false, reason: "dependency", blockerId: "heal" } })];
  const { user, confirm } = open();
  await expand(user);
  await user.click(await button(/Damage 8/));
  expect(await tray().findByText("Healing 4 came later and depends on this. Undo it first.")).toBeVisible();
  await user.click(await button("Rewind to before this…"));
  const list = await tray().findByRole("list", { name: "Actions" });
  expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual([
    expect.stringContaining("Damage 8"), expect.stringContaining("Turn advanced"), expect.stringContaining("Healing 4")]);
  expect(tray().getByText("Round 2 · Wolf → Round 2 · Orin")).toBeVisible();
  delete find("hit").refusal;
  await user.dblClick(await button("Rewind 3 actions"));
  expect(await tray().findByText("Undone · 3 actions")).toBeVisible();
  expect(pressed(confirm)).toEqual(["rewind hit+turn+heal"]);
  await user.click(await button("Review redo"));
  await user.click(await button("Redo 3 actions"));
  expect(await tray().findByText("Restored · 3 actions")).toBeVisible();
  expect(pressed(confirm)[1]).toBe("redo hit+turn+heal");
});

test("undone actions are left out until the GM asks, and that choice stays after the tool was closed", async () => {
  fight.rows = [row("r7", 7, "Undid action", { reversal: "undo" }), row("gone", 6, "Damage 5", { isEffective: false, lastReversalId: "r7" }), row("kept", 5, "Damage 1")];
  const { user } = open();
  await expand(user);
  expect(await tray().findByRole("button", { name: /Damage 1/ })).toBeVisible();
  expect(tray().queryByText(/Damage 5|Undid/)).toBeNull();
  await user.click(await button("Show undone (1)"));
  expect(await tray().findByRole("button", { name: /Damage 5.*Undone/ })).toBeVisible();
  expect(tray().getByText("Undid action")).toBeVisible();
  await user.keyboard("{Escape}");
  await expand(user);
  expect(await button("Hide undone (1)")).toHaveAttribute("aria-pressed", "true");
  await user.click(await button("Hide undone (1)"));
  await waitFor(() => expect(tray().queryByText("Damage 5")).toBeNull());
  expect(requests).not.toContain("none");
});

test("an undone action that the Grave asks for is found all the same, and the list is as it was afterwards", async () => {
  fight.rows = [row("gone", 6, "Damage 5", { isEffective: false, lastReversalId: "r7" }), row("kept", 5, "Damage 1")];
  const { user, sync } = open({ slots: { Grave: <p>Buried</p> } });
  await button(/Damage 1/);
  await sync({ find: { version: 6, count: 1 } });
  await waitFor(() => expect(screen.getByText("Damage 5").closest("[data-found]")).toHaveFocus());
  await user.click(await button("Back to Grave"));
  await user.click(await button(/^Activity/));
  expect(await button("Show undone (1)")).toBeVisible();
  await waitFor(() => expect(tray().queryByText("Damage 5")).toBeNull());
});

test("what stands in the way is named by its ID, and brought up from another page or from the undone ones", async () => {
  pageSize = 2;
  fight.rows = [row("a", 7, "Damage 1"), row("b", 6, "Damage 2"), row("c", 5, "Damage 3"), row("base", 4, "Damage 4", { isEffective: false, lastReversalId: "r7" })];
  find("a").refusal = { ok: false, reason: "dependency", blockerId: "base" };
  const { user } = open();
  await expand(user);
  await user.click(await button(/Damage 1/));
  expect(await tray().findByText("Damage 4 comes before this. Restore it first.")).toBeVisible();
  await user.click(await button("Show action"));
  await waitFor(() => expect(screen.getByText("Damage 4").closest("[data-found]")).toHaveFocus());
  expect(tray().getByRole("button", { name: /Damage 4/ })).toHaveAttribute("aria-expanded", "true");
  expect(screen.queryByRole("button", { name: "Back to Grave" })).toBeNull();
});

test("a found action that is drawn again gets the keyboard back without scrolling, only if it had it", async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  fight.rows = [row("hit", 6, "Damage 5")];
  const { queryClient, sync } = open({ slots: { Grave: <p>Buried</p> } });
  await sync({ find: { version: 6, count: 1 } });
  const found = () => screen.getByText("Damage 5").closest<HTMLElement>("[data-found]")!;
  await waitFor(() => expect(found()).toHaveFocus());
  scrolled.mockClear();
  const again = async () => {
    const before = found(), gate = Promise.withResolvers<void>();
    slow = gate.promise;
    act(() => void queryClient.resetQueries({ queryKey: ENCOUNTER_KEYS.stats(3) }));
    await waitFor(() => expect(before.isConnected).toBe(false));
    gate.resolve();
    await screen.findByText("Damage 5");
  };
  await again();
  expect(found()).toHaveFocus();
  expect(scrolled).not.toHaveBeenCalled();
  act(() => found().blur());
  await again();
  expect(document.body).toHaveFocus();
});

test("a named reaction is one row: who used what, the cost, and an exception by name", async () => {
  const seren = { affected: [{ instanceId: 4, name: "Seren" }] };
  fight.rows = [
    row("d", 7, "Used Sidestep · Override", { ...seren, use: { name: "Sidestep", spell: false, costs: [], override: true } }),
    row("c", 6, "Used Stand, Fight · Focus × 1", { ...seren, offTurn: "Seren", use: { name: "Stand, Fight", spell: false, costs: [{ kind: "pool", label: "Focus", amount: 1 }] } }),
    row("b", 5, "Cast Shield · 1 free use", { ...seren, use: { name: "Shield", spell: true, costs: [{ kind: "freeUse", amount: 1 }] } }),
    row("a", 4, "Cast Healing Effect · 1 level 1 slot", { ...seren, use: { name: "Healing Effect", spell: true, costs: [{ kind: "slot", label: "level 1 slot", amount: 1 }] } }),
  ];
  const { user } = open();
  await expand(user);
  expect(await tray().findByRole("button", { name: /Seren used Sidestep · Override/ })).toHaveTextContent("Reaction stayed used");
  expect(tray().getByRole("button", { name: /Seren used Stand, Fight/ })).toHaveTextContent("Focus × 1 · Reaction used · Off turn");
  expect(tray().getByRole("button", { name: /Seren cast Shield/ })).toHaveTextContent("1 free use · Reaction used");
  const spell = tray().getByRole("button", { name: /Seren cast Healing Effect/ });
  expect(spell).toHaveTextContent("1 level 1 slot · Reaction used");
  expect(spell.querySelector("[data-kind]")).toHaveAttribute("data-kind", "reaction");
});

test("each turn on record has its heading, an old row only its round, and who acted off turn is named", async () => {
  const turn = (id: number, name: string) => ({ turn: { id, name } });
  fight.rows = [
    row("d", 7, "Damage 1", { ...turn(9, "Iris"), ...hitBy("Wolf", { effectiveAmount: 5, rawAmount: 7, tempHpAbsorbed: 2 }), offTurn: "Orin" }),
    row("c", 6, "Effects updated", { ...turn(9, "Iris"), offTurn: "Rook" }), row("b", 5, "Damage 2", turn(8, "Iris")), row("a", 4, "Damage 3", { round: 1 }),
  ];
  const { user } = open({ now: "Round 2 · Iris’s turn" });
  await expand(user);
  await tray().findByText("Damage 3");
  expect(tray().getAllByRole("heading", { level: 3 }).map(node => node.textContent)).toEqual(["Round 2 · Iris’s turn", "Round 2 · Iris’s turn", "Round 1"]);
  expect(tray().getByRole("button", { name: /Orin hit Wolf/ })).toHaveTextContent("5 HP lost · 2 temporary · Off turn");
  expect(tray().getByRole("button", { name: /Effects updated/ })).toHaveTextContent("By Rook, off turn");
});

test("an open review closes with its board, also when its action is not on the pages that were read again", async () => {
  pageSize = 1;
  fight.rows = [row("late", 7, "Damage 1"), row("hit", 5, "Damage 9", { plan: { review: true, outcomes: [] } })];
  const { user, confirm, sync } = open();
  await expand(user);
  await user.click(await button("Load older"));
  await user.click(await button(/Damage 9/));
  await user.click(await button("Review undo"));
  slow = new Promise(() => {});
  fight.version++;
  await sync();
  expect(await screen.findByText("The board changed while you were looking at Damage 9. Nothing was undone.")).toBeVisible();
  expect(confirm).not.toHaveBeenCalled();
});

test("an open row shows each target's result with the credit it has now", async () => {
  fight.rows = [row("both", 7, "Damage 6 / 6", { results: [
    { instanceId: 1, name: "Orin", event: event({ id: 1, effectiveAmount: 6, sourceKind: "group", sourceName: "Goblin 2", sourceGroup: { name: "Goblins" } as never }) },
    { instanceId: 2, name: "Captain", event: event({ id: 2, effectiveAmount: 6, sourceName: "Mira", isVoided: true, correctedFrom: { kind: "combatant", name: "Goblin 2" } as never }) },
    { instanceId: 3, name: "Rook", event: null },
  ] })];
  const { user } = open();
  await expand(user);
  await user.click(await button(/Damage · 3 targets.*Orin, Captain, Rook.*Credit corrected.*1 excluded from stats.*12 HP lost/));
  expect(within(tray().getByRole("list", { name: "Result and credit by target" })).getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "Orin6 HP lostCredit Goblins", "Captain6 HP lostCredit Mira · Excluded", "RookNo damage"]);
});

test.each<[HistoryOutcome["kind"], HistoryOutcome["before"], HistoryOutcome["after"], string]>([
  ["life", "grave", "up", "In the Grave → Up"], ["deathSaves", "1/2", "0/0", "1 passed, 2 failed → 0 passed, 0 failed"], ["spend", true, false, "Used → Ready"], ["spend", true, true, "Stays used"], ["resource", 1, 2, "1 → 2 remaining"],
  ["effect", false, true, "Restored"], ["effect", true, true, "Changes"], ["damage", false, true, "Due again"], ["combatant", null, "play", "Not in the fight → In play"],
  ["reminder", "done", "pending", "Done → Pending"], ["reveal", "Chest", "Mimic", "Chest → Mimic"], ["reveal", null, "Mimic", "Nothing → Mimic"], ["other", null, null, "Changes"],
  ["publicName", "The Baron", "Goblin 1", "The Baron → Goblin 1"],
])("a review says a change of %s from %s to %s as %s", (kind, before, after, value) => {
  expect(outcomeLine({ kind, instanceId: 1, name: "Tess", before, after }).value).toBe(value);
});

test("a review says that nothing changes only when nothing does, and names no players for a name they cannot see", async () => {
  fight.rows = [row("mask", 7, "Combatant edited")];
  let outcomes: HistoryOutcome[] = [];
  server.use(http.get(`${url}/:id/rewind-preview`, () => json({ ok: true, preview: preview("rewind", ["mask"]), review: true, outcomes, actions: fight.rows.map(entry) })));
  const { user } = open();
  await expand(user);
  await user.click(await button(/Combatant edited/));
  const told = async () => {
    await user.click(await button("Rewind to before this…"));
    const text = (await screen.findByLabelText("What changes")).textContent;
    await user.click(await button("Back"));
    return text;
  };
  expect(await told()).toBe("Nothing on the board changes.");
  outcomes = [{ kind: "other", instanceId: null, name: "", before: null, after: null }];
  expect(await told()).toBe("Something changes that cannot be named here.");
  outcomes = [{ kind: "publicName", instanceId: 2, name: "Goblin 1", before: "The Baron (disguised)", after: "Goblin 1" }];
  expect(await told()).toBe("Goblin 1 · Public nameThe Baron (disguised) → Goblin 1");
});

test("with nothing to undo, the running fight's footer shows Undo disabled", async () => {
  open();
  expect(await button("Undo")).toBeDisabled();
});
