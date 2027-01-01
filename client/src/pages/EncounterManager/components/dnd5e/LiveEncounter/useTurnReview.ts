import { useState } from "react";
import type { RollMode } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { scheduleOf, type PlannedReminder, type ReminderAnswer } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { RosterState, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { possessive } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { currentSlot, scheduledSuccessor, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { countOf, turnLabel } from "../Shared/turnText.js";
import {
  answer, answerFor, failBlanks, filledIn, isAnswered, matchAnswers, rollFor, settle, type SaveAnswers, type SaveOutcome,
} from "./Console/saveAnswers.js";
import { changeText, type SaveRow } from "./Console/saveRows.js";
import { movedTo, reminderKey } from "./Console/scheduleText.js";
import { turnKey } from "./useTurnMoves.js";

/** What happens to a reminder. `later` sends it to Pending, as no choice does. */
export type ReminderChoice = "done" | "later";
export type SaveSent = boolean | "unsent" | "unanswered";

interface Shown { board: RosterState; entities: readonly DnD5eEntity[]; reminders: PlannedReminder[]; saves: SaveRow[] }
type Failure = "refused" | "unanswered";

interface Work {
  scope: string;
  runId?: string | null;
  /** The turn the next advance ends, and how often it had moved by then. Another turn is another review. */
  turn?: string;
  moves: number;
  /** Whose turn that is, for the line that says it is over. */
  whose: string;
  /** How often this viewer had lost something by then. After another loss the name is not told again. */
  losses: number;
  open: boolean;
  /** The saves answered so far, in the review or in Pending: a check in both has one answer. */
  answers: SaveAnswers;
  /** Answers whose check has gone, until the next one is given. */
  lost: number;
  choices: Record<string, ReminderChoice>;
  /** The board the review was opened on, to say what changed since. */
  from?: Shown;
  /** A player's stored checks are open, and these were there then. */
  saves?: SaveRow[];
  /** Pending and Before advancing can each have an unanswered request. */
  saveKey?: symbol;
  advanceKey?: symbol;
  /** What is on its way, and the checks it answers. */
  sending?: { what: "turn" | "saves"; keys: ReadonlySet<string> };
  /** `given`: the checks it answered. */
  problem?: { what: "turn" | "saves"; how: Failure; given: string[] };
  /** The requests without a reply since the board was last read whole, and how often it had been when the last of them
   * left. See `unsureOf`. */
  doubt?: { what: "turn" | "saves"; keys: ReadonlySet<string>; syncs: number; read?: true };
  /** The turn ended elsewhere while answers waited for it. `unknown`: they were sent and no answer came. */
  moved?: { whose: string; losses: number; count: number; how: "unsent" | "sending" | "unknown" };
}

interface Options {
  enabled: boolean;
  /** Whether the GM reads this. Nobody else is told what changed on the rest of the board. */
  gm: boolean;
  /** The board can be changed and is known to be of this run. Until then nothing is shown and nothing forgotten. */
  ready: boolean;
  /** A newer board is being read. What is on screen stays as it is until that one is shown. */
  held: boolean;
  /** How often the board has been read whole. */
  syncs: number;
  scope: string;
  runId?: string | null;
  board?: RosterState;
  /** See `useTurnMoves`. */
  moves: number;
  whose: string;
  /** See `useComposedDnD5eEncounter`. */
  losses: number;
  entities: readonly DnD5eEntity[];
  /** Every check, stored or asked for when this turn ends. */
  rows: SaveRow[];
  reminders: PlannedReminder[];
  busy: boolean;
  advance: (resolutions: SaveResolution[], reminders: ReminderAnswer[], key: symbol) => Promise<SaveSent>;
  save: (resolutions: SaveResolution[], key: symbol) => Promise<SaveSent>;
}

const isDue = (row: SaveRow) => row.prompt.status === "due";
const omit = <T,>(record: Readonly<Record<string, T>>, gone: (key: string) => boolean) => {
  const kept = Object.entries(record).filter(([key]) => !gone(key));
  return kept.length === Object.keys(record).length ? record : Object.fromEntries(kept);
};

/** The checks that requests without a reply may have settled or put off. Whatever happened to them is not called a loss,
 * until a board read whole has shown what became of it and the GM has gone on from the line that says so. After that
 * an answer still there is one like any other. */
const unsureOf = ({ doubt, problem }: Work) => doubt && (!doubt.read || problem?.how === "unanswered") ? doubt.keys : undefined;

/** Another request without a reply. What an earlier one may have done is still open while no board has been read since. */
const doubted = (earlier: Work["doubt"], { what, keys, syncs }: NonNullable<Work["doubt"]>): Work["doubt"] => !earlier || earlier.read ? { what, keys, syncs }
  : { what: earlier.what === "turn" ? "turn" : what, keys: new Set([...earlier.keys, ...keys]), syncs };

/** Carries the work to the board on screen. Returns the same object when nothing about it changes. */
function follow(work: Work, turn: string, { moves, whose, losses, runId, rows, reminders, syncs }: Options): Work {
  const unsure = unsureOf(work);
  const doubt = work.doubt && !work.doubt.read && syncs > work.doubt.syncs ? { ...work.doubt, read: true as const } : work.doubt;
  if (work.turn === undefined) return { ...work, turn, moves, whose, losses, runId };
  if (work.turn !== turn || work.moves !== moves) {
    // The answers belong to the turn that is over. Only one to a stored check that still waits, unchanged, is still an
    // answer to anything, unless the same turn came back: whatever happened in between was not seen.
    const stored = new Map(work.turn === turn ? [] : rows.filter(row => !row.projected).map(row => [row.key, row]));
    const answers = omit(work.answers, key => !stored.has(key) || !isAnswered(answerFor(work.answers, stored.get(key)!)));
    const ownSaves = work.sending?.what === "saves" ? work.sending.keys : undefined;
    const count = Object.entries(work.answers).filter(([key, given]) => !(key in answers) && isAnswered(given) && !unsure?.has(key) && !ownSaves?.has(key)).length;
    const how = work.sending?.what === "turn" ? "sending" : unsure && work.doubt?.what === "turn" ? "unknown" : "unsent";
    return { scope: work.scope, runId, turn, moves, whose, losses, open: false, saves: work.saves, saveKey: work.saveKey, answers, lost: 0, choices: {}, sending: work.sending, doubt,
      problem: work.problem?.what === "saves" ? work.problem : undefined,
      moved: count || how !== "unsent" ? { whose: work.whose, losses: work.losses, count, how } : work.moved };
  }
  const own = work.sending?.keys;
  const matched = matchAnswers(work.answers, rows, unsure);
  const lost = work.lost + matched.lost.filter(key => !own?.has(key)).length;
  const planned = new Set(reminders.map(reminderKey));
  const choices = omit(work.choices, key => !planned.has(key));
  return matched.answers === work.answers && choices === work.choices && whose === work.whose && losses === work.losses && lost === work.lost && runId === work.runId && doubt === work.doubt ? work
    : { ...work, runId, whose, losses, answers: matched.answers, lost, choices, doubt };
}

/** What the GM or a player has marked but not sent: the saves, in the turn review and in Pending, and the reminders the next advance
 * passes. It follows the board. A choice stays while its save or reminder is still the same one, and goes with it
 * otherwise. Only an accepted request uses the choices. */
export function useTurnReview(options: Options) {
  const { enabled, gm, ready, held, scope, runId, board, moves, entities, rows, reminders, busy, whose, losses } = options;
  const fresh = (): Work => ({ scope, runId, moves, whose: "", losses, open: false, answers: {}, lost: 0, choices: {} });
  const [stored, setWork] = useState(fresh);
  let work = stored;
  const turn = board && turnKey(board);
  const replaced = work.scope !== scope || (!enabled && work.turn !== undefined) ||
    (ready && work.runId != null && runId != null && work.runId !== runId);
  if (replaced) work = fresh();
  if (enabled && ready && !held && turn !== undefined) work = follow(work, turn, options);
  if (work !== stored) setWork(work);

  const due = rows.filter(isDue), pending = rows.filter(row => !row.projected);
  /** Every change by hand answers what was last said about the work. */
  const edit = (change: (work: Work) => Partial<Work>) =>
    setWork(latest => ({ ...latest, problem: undefined, moved: undefined, lost: 0, ...change(latest) }));
  const mark = (change: (answers: SaveAnswers) => SaveAnswers) => edit(latest => ({ answers: change(latest.answers) }));

  const open = () => {
    if (!enabled || !ready || !board || busy) return;
    edit(() => ({ open: true, from: { board, entities, reminders, saves: due } }));
  };

  const openSaves = () => {
    if (!enabled || !ready || busy || !pending.length) return;
    edit(() => ({ saves: pending }));
  };
  /** The answers stay for the next time, and so does what is still to be said about them. */
  const leave = () => setWork(latest => ({ ...latest, open: false, saves: undefined }));

  async function send(what: "turn" | "saves", answered: SaveRow[], request: (key: symbol) => Promise<SaveSent>) {
    const keys = new Set(answered.map(({ key }) => key));
    const given = answered.filter(row => isAnswered(answerFor(work.answers, row))).map(({ key }) => key);
    const field = what === "turn" ? "advanceKey" : "saveKey";
    const key = work[field] ?? Symbol();
    setWork(latest => ({ ...latest, [field]: key, sending: { what, keys }, problem: undefined, moved: undefined, doubt: latest.doubt?.read ? undefined : latest.doubt }));
    const sent = await request(key);
    setWork(latest => {
      const { moved, ...rest } = { ...latest, sending: undefined };
      const over = moved?.how === "sending";
      if (sent === true) {
        return { ...rest, ...(!over && { moved }), answers: omit(latest.answers, key => keys.has(key)), ...(what === "saves" && { saves: undefined }),
          // Once the turn has moved, what is open now belongs to the next one.
          ...(what === "turn" && !over && { open: false, choices: {}, from: undefined }) };
      }
      const how = sent === "unanswered" ? "unanswered" : "refused";
      if (over) return { ...rest, ...((moved.count > 0 || how === "unanswered") && { moved: { ...moved, how: how === "unanswered" ? "unknown" : "unsent" } }) };
      return { ...rest, moved, ...(how === "unanswered" && { doubt: doubted(latest.doubt, { what, keys, syncs: options.syncs }),
        // What changed meanwhile may have been put off by this very request.
        answers: omit(latest.answers, key => keys.has(key) && !!latest.answers[key].changed) }), ...(sent !== "unsent" && { problem: { what, how, given } }) };
    });
  }

  function submit(all?: ReminderChoice) {
    if (busy) return;
    void send("turn", due, key => options.advance(settle(work.answers, due).resolutions, reminders.map(item => ({
      reminderId: item.reminderId, round: item.round, revision: item.revision,
      ...((all ?? work.choices[reminderKey(item)]) === "done" && { done: true as const }) })), key));
  }
  function save() {
    const { canceled, resolutions, later, invalid } = settle(work.answers, pending);
    const deferred = later.filter(isDue).map(({ prompt }): SaveResolution => ({ pendingId: prompt.id, revision: prompt.revision, outcome: "defer" }));
    const all = [...resolutions, ...deferred], ids = new Set(all.map(({ pendingId }) => pendingId));
    if (busy || invalid || !all.length) return;
    // A canceled check goes with the failure before it, and so does an answer it had.
    void send("saves", pending.filter(({ key, prompt }) => ids.has(prompt.id) || canceled.has(key)), key => options.save(all, key));
  }

  const marks: SaveMarks = {
    answers: work.answers, busy, lost: work.lost,
    choose: (chosen, outcome) => mark(answers => answer(answers, chosen, outcome)),
    mode: (row, mode) => mark(answers => ({ ...answers, [row.key]: { ...answerFor(answers, row), signature: row.signature, mode } })),
    roll: (row, text, detail) => mark(answers => rollFor(answers, row, text, detail)),
    fill: chosen => mark(answers => failBlanks(answers, chosen)),
    unfill: chosen => mark(answers => answer(answers, filledIn(answers, chosen))),
  };
  const kept = !work.problem?.given.some(key => !isAnswered(work.answers[key]));
  const view = work.open && work.from && ready && board ? {
    saves: due, marks, reminders, board, entities, busy, problem: work.problem?.what === "turn" ? work.problem.how : undefined, kept, choices: work.choices,
    changes: gm ? changesSince(work.from, { board, entities, reminders, saves: due }, work.lost) : saveChanges(work.from.saves, due, work),
    choose: (key: string, choice?: ReminderChoice) => edit(latest => ({
      choices: choice ? { ...latest.choices, [key]: choice } : omit(latest.choices, other => other === key) })),
    submit, close: () => edit(() => ({ open: false })),
  } : undefined;
  const read = !!work.doubt?.read;
  const problemWith = (what: "turn" | "saves") => work.problem?.what === what ? work.problem.how : undefined;
  /** What a player has open, and what a line on their board says while neither is. */
  const player = gm || !ready || !board ? undefined : {
    openSaves, leave,
    shown: view ? { mode: "turn" as const, rows: due, marks, changes: view.changes, problem: view.problem, kept, read, busy, board, submit: () => submit() }
      : work.saves && { mode: "saves" as const, rows: pending, marks, changes: saveChanges(work.saves, pending, work), problem: problemWith("saves"), kept, read, busy, board, submit: save },
    note: view || work.saves ? undefined
      : work.moved && work.moved.how !== "sending" ? movedText({ ...work.moved, how: work.moved.how, whose: work.moved.losses === losses ? work.moved.whose : "" }, whose)
      : problemWith("turn") === "unanswered" && read ? `No answer came for it. It is still ${possessive(whose)} turn.`
      : work.lost ? lostText(work.lost) : undefined,
    dismiss: () => setWork(({ moved: _, problem: __, ...rest }) => ({ ...rest, lost: 0 })),
  };
  return {
    open, view, player, leave, advance: () => submit(),
    pending: { rows: pending, marks, save, sending: work.sending?.what === "saves", problem: work.problem?.what === "saves" ? work.problem.how : undefined, kept },
    moved: work.moved && work.moved.how !== "sending" ? movedText({ ...work.moved, how: work.moved.how }) : undefined,
    dismissMoved: () => setWork(({ moved: _, ...rest }) => rest),
  };
}

/** The answers given so far, and what can be done with them, for every list that shows a save to the GM. */
export interface SaveMarks {
  answers: SaveAnswers;
  busy: boolean;
  /** How many answers went with a check that is gone. */
  lost: number;
  choose: (rows: SaveRow[], outcome?: SaveOutcome) => void;
  mode: (row: SaveRow, mode?: RollMode) => void;
  roll: (row: SaveRow, text: string, detail?: string) => void;
  fill: (rows: SaveRow[]) => void;
  unfill: (rows: SaveRow[]) => void;
}

/** What a player has open: the review of the turn they end, or their stored checks. */
export type PlayerSavesView = NonNullable<NonNullable<ReturnType<typeof useTurnReview>["player"]>["shown"]>;
export type TurnReviewView = NonNullable<ReturnType<typeof useTurnReview>["view"]>;

/** What moved between the board the review was opened on and this one, as far as it matters to this advance. */
function changesSince(from: Shown, now: Shown, lost: number): string[] {
  const lines: string[] = [];
  const name = ({ board, entities }: Shown, slot: TurnSlot) => turnLabel(board.roster.groups, entities, slot.id, slot.memberIds);
  const [before, after] = [from, now].map(({ board }) => scheduledSuccessor(board));
  const find = ({ board }: Shown, id: string | undefined) => turnSlots(board).find(slot => slot.id === id);
  const moved = (slot: TurnSlot | undefined) => {
    const old = slot && find(from, slot.id), next = slot && find(now, slot.id);
    if (!old || !next) return undefined;
    const [was, is] = [countOf(from.board, old), countOf(now.board, next)];
    return was === is ? undefined : `${name(now, next)} moved from ${was} to ${is}.`;
  };
  const outgoing = currentSlot(now.board);
  const own = moved(outgoing);
  if (own) lines.push(`${own} This turn still finishes where it began.`);
  for (const line of new Set([moved(before), moved(after)])) if (line && line !== own) lines.push(line);
  if (after && before?.id !== after.id) lines.push(`${name(now, after)} ${sharedVerb(after)} next.`);
  const keys = new Set(now.reminders.map(reminderKey));
  const old = new Set(from.reminders.map(reminderKey));
  for (const item of from.reminders) {
    if (keys.has(reminderKey(item))) continue;
    const reminder = scheduleOf(now.board).reminders.find(({ id }) => id === item.reminderId);
    if (!reminder) lines.push(`“${item.text}” was stopped.`);
    else if (reminder.revision !== item.revision) lines.push(`“${item.text}” was edited.`);
    else lines.push(`“${item.text}” now comes ${movedTo(now.board, now.entities, item)}.`);
  }
  const added = now.reminders.filter(item => !old.has(reminderKey(item)));
  if (added.length) lines.push(added.length === 1 ? `“${added[0].text}” now comes up here.` : `${added.length} more reminders now come up here.`);
  const was = new Map(from.saves.map(row => [row.key, row.signature])), current = new Map(now.saves.map(row => [row.key, row.signature]));
  const count = (keys: Iterable<[string, string]>, test: (key: string, signature: string) => boolean) => [...keys].filter(one => test(...one)).length;
  const say = (n: number, one: string, many: string) => { if (n) lines.push(n === 1 ? one : `${n} ${many}`); };
  say(count(current, key => !was.has(key)), "A save was added. It has no answer yet.", "saves were added. They have no answer yet.");
  say(count(current, (key, signature) => was.has(key) && was.get(key) !== signature), "A save changed. Check it again.", "saves changed. Check them again.");
  say(count(was, key => !current.has(key)), "A save was settled or is gone.", "saves were settled or are gone.");
  if (lost) lines.push(lostText(lost));
  return lines;
}

/** The same for a player, about the checks they may answer and nothing else. */
function saveChanges(from: SaveRow[], now: SaveRow[], { answers, lost }: Pick<Work, "answers" | "lost">): string[] {
  const seen = new Set(from.map(({ key }) => key)), answered = now.some(row => isAnswered(answerFor(answers, row)));
  return [...new Set(now.flatMap(row => {
    const given = answerFor(answers, row);
    if (given?.changed) return given.was === undefined ? [] : changeText(given.was, row);
    if (seen.has(row.key) || isAnswered(given)) return [];
    return `New ${row.projected ? "turn-end " : ""}save for ${row.who}.${answered ? " Other answers kept." : ""}`;
  })), ...(lost ? [lostText(lost)] : [])];
}

const sharedVerb = (slot: TurnSlot) => slot.memberIds.length > 1 ? "act" : "acts";

export const lostText = (lost: number) => lost === 1 ? "One answer went with its save. Nothing was sent for it."
  : `${lost} answers went with their saves. Nothing was sent for them.`;

/** One line for answers that waited for a turn which is over. It names the turn as this viewer may read it. `now` is whose
 * turn a player's board shows: Activity need not tell them of a turn that went to somebody they may not see. */
export function movedText({ whose, count, how }: { whose: string; count: number; how: "unsent" | "unknown" }, now?: string) {
  const turn = whose ? `${possessive(whose)} turn` : "The turn";
  if (how === "unknown") return `${turn} moved on, and no answer came for it. ${now === undefined ? "Activity shows what was saved." : now && `It is ${possessive(now)} turn now.`}`.trimEnd();
  return `${turn} moved on. ${count === 1 ? "One marked save was" : `${count} marked saves were`} not sent.`;
}
