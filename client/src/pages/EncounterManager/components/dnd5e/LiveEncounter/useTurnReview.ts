import { useState } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { scheduleOf, type PlannedReminder, type ReminderAnswer } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { RosterState, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot, scheduledSuccessor, turnSlots } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { countOf, turnLabel } from "../Shared/turnText.js";
import type { SaveRow } from "./Console/SaveGrid.js";
import { movedTo, reminderKey } from "./Console/scheduleText.js";

/** A save's result, or what happens to a reminder. `later` sends either to Pending, as no choice does. */
export type ReviewChoice = SaveResolution["outcome"] | "later" | "done";
export type TurnSent = boolean | "unsent" | "unanswered";

interface Shown { board: RosterState; entities: readonly DnD5eEntity[]; reminders: PlannedReminder[]; saves: string[] }

interface Review {
  /** The turn it would end. Another turn is another review. */
  turn: string;
  runId?: string | null;
  scope: string;
  open: boolean;
  choices: Record<string, ReviewChoice>;
  /** The board it was opened on, to say what changed since. */
  from: Shown;
  problem?: "refused" | "unanswered";
}

interface Options {
  enabled: boolean;
  /** The board can be changed and is known to be of this run. Until then nothing is shown and nothing forgotten. */
  ready: boolean;
  scope: string;
  runId?: string | null;
  board?: RosterState;
  entities: readonly DnD5eEntity[];
  saves: SaveRow[];
  reminders: PlannedReminder[];
  busy: boolean;
  send: (resolutions: SaveResolution[], reminders: ReminderAnswer[]) => Promise<TurnSent>;
}

const turnKey = (board: RosterState) => {
  const { occurrence } = board.roster.schedule;
  return [board.currentRound, occurrence?.id ?? board.turnGeneration, currentSlot(board)?.id].join("/");
};

/** The GM's review of what the next advance passes. It follows the board: a choice stays while its save or reminder
 * is still part of this advance, and goes with it otherwise. Only an accepted advance uses the choices. */
export function useTurnReview({ enabled, ready, scope, runId, board, entities, saves, reminders, busy, send }: Options) {
  const [review, setReview] = useState<Review>();
  const turn = board && turnKey(board);
  const over = !!review && (!enabled || review.scope !== scope || (ready && (review.turn !== turn ||
    (review.runId !== undefined && runId !== undefined && review.runId !== runId))));
  const current = over ? undefined : review;
  if (over) setReview(undefined);
  const known = new Set([...saves.map(row => row.identity), ...reminders.map(reminderKey)]);
  if (current && ready && Object.keys(current.choices).some(key => !known.has(key))) {
    setReview({ ...current, choices: Object.fromEntries(Object.entries(current.choices).filter(([key]) => known.has(key))) });
  }
  const edit = (change: (review: Review) => Partial<Review>) => setReview(latest => latest && { ...latest, ...change(latest) });

  const open = () => {
    if (!enabled || !ready || !board || turn === undefined || busy) return;
    const from = { board, entities, reminders, saves: saves.map(row => row.identity) };
    setReview({ turn, runId, scope, open: true, choices: current?.choices ?? {}, from });
  };
  const close = () => edit(() => ({ open: false, problem: undefined }));

  async function submit(all?: "later" | "done") {
    if (!current || busy) return;
    const chosen = (key: string) => all ?? current.choices[key];
    const resolutions = saves.flatMap(({ identity, prompt }): SaveResolution[] => {
      const outcome = current.choices[identity];
      return outcome && outcome !== "later" && outcome !== "done" ? [{ pendingId: prompt.id, revision: prompt.revision, outcome }] : [];
    });
    const sent = await send(resolutions, reminders.map(item => ({ reminderId: item.reminderId, round: item.round, revision: item.revision,
      ...(chosen(reminderKey(item)) === "done" && { done: true as const }) })));
    if (sent === true) setReview(latest => latest?.turn === current.turn ? undefined : latest);
    else if (sent !== "unsent") edit(() => ({ problem: sent === "unanswered" ? "unanswered" : "refused" }));
  }

  const view = current?.open && ready && board ? {
    saves, reminders, board, entities, busy, problem: current.problem, choices: current.choices,
    changes: changesSince(current.from, { board, entities, reminders, saves: saves.map(row => row.identity) }),
    choose: (keys: string[], choice?: ReviewChoice) => edit(latest => {
      const choices = { ...latest.choices };
      for (const key of keys) {
        if (choice) choices[key] = choice;
        else delete choices[key];
      }
      return { choices, problem: undefined };
    }),
    submit: (all?: "later" | "done") => void submit(all), close,
  } : undefined;
  return { open, view };
}

export type TurnReviewView = NonNullable<ReturnType<typeof useTurnReview>["view"]>;

/** What moved between the board the review was opened on and this one, as far as it matters to this advance. */
function changesSince(from: Shown, now: Shown): string[] {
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
  const saves = now.saves.filter(key => !from.saves.includes(key)).length;
  const gone = from.saves.filter(key => !now.saves.includes(key)).length;
  if (saves || gone) lines.push(saves ? "The saves changed. Check them again." : gone === 1 ? "A save was settled or changed." : `${gone} saves were settled or changed.`);
  return lines;
}

const sharedVerb = (slot: TurnSlot) => slot.memberIds.length > 1 ? "act" : "acts";
