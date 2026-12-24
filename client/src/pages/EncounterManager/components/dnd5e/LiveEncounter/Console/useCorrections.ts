import { useEffect, useRef, useState } from "react";
import type { Consequences, HistoryAction, HistoryEntry, HistoryPreview, RewindPreview } from "shared/DTO/encounterHistory.js";
import { possessive } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { getAction, getGroupPreview } from "../../../../api/dnd5e/encounters/historyApi.js";
import { useHistoryAction, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { useBoardHeld } from "../../Shared/BoardHold.js";
import type { Reopened } from "../../../../hooks/useCombatTargets.js";
import type { ReopenedInput } from "../../Shared/reopenDraft.js";
import { creditOf, entryTitle, hpResults, isAdvance, refusalText, reopenedOf, turnOutcome } from "./activityText.js";

export type CorrectionKind = HistoryPreview["kind"];
/** Everything that a reversal says about itself while and after it is sent. */
type Sent = { preview: HistoryPreview; title: string; credit?: string; excluded?: boolean;
  /** Whose turn it is after it, when that changes. `advance`: the action ended a turn. */
  turn?: string; advance?: boolean;
  /** It was meant to open as a draft, which only a plain answer does. */
  unopened?: true };
type Line = Sent & {
  /** `unread`: no answer came, and reading the action failed too, so nobody knows. */
  status: "sending" | "done" | "refused" | "checking" | "unread";
  /** The server refused it, so it cannot arrive any more. */
  answered?: boolean;
  /** Another correction is on it since. What became of this one cannot be told any more. */
  overtaken?: true;
  /** What to say after the result. */
  why?: string;
  /** The board it was said on. The bar goes back to the latest action once there is a newer one. */
  at: number;
};
/** Something that needs no request, such as a review that ran out. */
type Note = { status: "note"; text: string; warn: boolean; at: number; /** The undone action it is about. */ operationId?: string };
export type OpenReview = { entry: HistoryEntry; kind: CorrectionKind; version: number; from: "bar" | "row" | "line"; input?: ReopenedInput };
/** What is sent, and what it was said to change. */
export type Reviewed = { preview: HistoryPreview } & Partial<Pick<Consequences, "outcomes">>;
/** Where an undone action opens as a draft again. Each answers why it cannot. */
export type Reopening = {
  /** The board can take a draft now, and in which run. */
  ready: boolean;
  runId: string | null | undefined;
  noRoom: (input: ReopenedInput) => string | undefined;
  /** Keeps the place free while the action is being undone. */
  reserve: (reserved: boolean) => void;
  open: (input: ReopenedInput, about: Reopened) => string | undefined;
};

const wanted = (kind: CorrectionKind) => kind === "redo";
/** Whether the read of a group's first action holds for all of them: once undone, its Redo names the ones that went with it. */
const together = ({ targets }: HistoryPreview, { correction }: HistoryEntry) => targets.length === 1 ||
  !!correction?.ok && targets.every(({ operationId }) => correction.preview.targets.some(target => target.operationId === operationId));
/**
 * What a read of the first action tells about a reversal without an answer. A group is undone and restored as one, so
 * an untouched first action means that nothing happened, and a restored one that all of them were. An undone one can
 * have been undone alone since.
 */
export function fateOf({ preview }: Pick<Sent, "preview">, { entry, lastReversalId }: Pick<HistoryAction, "entry" | "lastReversalId">): "none" | "landed" | "overtaken" {
  if (lastReversalId === preview.targets.find(({ operationId }) => operationId === preview.anchorOperationId)?.expectedLastReversalId) return "none";
  return entry.isEffective === wanted(preview.kind) && (entry.isEffective || together(preview, entry)) ? "landed" : "overtaken";
}

/** A correction that holds for the board on screen and does no more than the button says. */
export const isImmediate = ({ correction }: HistoryEntry) => !!correction?.ok && correction.review === false && correction.preview.targets.length === 1;
export const movesTurn = ({ correction }: HistoryEntry) => !!correction?.ok && !!turnOutcome(correction.outcomes);

/**
 * The GM's reversals, wherever they are pressed: at most one at a time, each about the exact actions its button named.
 * The result line is about that one too. Without an answer the action itself is read again, and nothing is sent twice.
 */
export function useCorrections({ scope, version, writable, busy, confirm, unanswered, unsent, refresh, rows, reopening }: {
  scope: HistoryScope;
  version: number | undefined;
  writable: boolean;
  /** The rows are being read again. */
  busy: boolean;
  confirm?: (preview: HistoryPreview) => Promise<boolean>;
  unanswered?: () => boolean;
  unsent?: () => boolean;
  refresh: () => Promise<unknown>;
  rows: HistoryEntry[] | undefined;
  reopening?: Reopening;
}) {
  const held = useBoardHeld();
  const [line, setLine] = useState<Line | Note>();
  const [review, setReview] = useState<OpenReview>();
  /** Undone, and waiting for the board on which it opens. */
  const [opening, setOpening] = useState<{ input: ReopenedInput; about: Reopened; preview: HistoryPreview }>();
  const flight = useRef<symbol>(undefined);
  const latest = useRef(version);
  useEffect(() => { latest.current = version; }, [version]);
  const now = () => latest.current ?? 0;

  const sending = line?.status === "sending";
  const subject = !line || sending ? undefined : line.status === "note" ? line.operationId : line.preview.anchorOperationId;
  const read = useHistoryAction(scope, subject);
  const about = read.data;
  // A read can see the reversal arrive long after its answer was given up on, or something else happen to the action.
  // One from before the request tells nothing about it.
  if (line && line.status !== "note" && line.status !== "sending" && line.status !== "done" && !line.answered && about && about.version >= line.preview.version) {
    const fate = fateOf(line, about);
    // One that was overtaken is over, once the action is what it would have made of it.
    if (fate === "landed") setLine(line.overtaken ? undefined : { ...line, status: "done", why: undefined, at: about.version });
    else if (fate === "overtaken" && !line.overtaken) setLine({ ...line, status: "refused", overtaken: true, why: undefined });
  }
  // It was restored or undone once more since, so the line would tell of something that is over.
  if (line?.status === "done" && about && about.version > line.preview.version && about.entry.isEffective !== wanted(line.preview.kind)) setLine(undefined);

  if (line?.status === "note" && line.operationId && about && about.version >= line.at && about.entry.isEffective) setLine(undefined);

  // The answer can come before the board does. Until then the old rows still offer what was just sent.
  const behind = line?.status === "done" && version !== undefined && version <= line.preview.version;
  /** A correction is on its way. A press meanwhile is for nothing, now and later. */
  const running = sending || !!opening || line?.status === "checking" || behind;
  const ready = writable && !busy && !held && !running && !!confirm && version !== undefined;

  if (review && !sending) {
    const row = rows?.find(({ operationId }) => operationId === review.entry.operationId);
    if (!confirm) setReview(undefined);
    else if (version !== review.version || row && JSON.stringify(row.correction) !== JSON.stringify(review.entry.correction)) {
      setReview(undefined);
      setLine({ status: "note", warn: true, at: version ?? 0,
        text: `The board changed while you were looking at ${entryTitle(review.entry)}. Nothing was ${review.kind === "redo" ? "restored" : "undone"}.` });
    }
  }

  const say = (text: string, options: { warn?: boolean; operationId?: string } = {}) =>
    setLine({ status: "note", text, warn: !!options.warn, operationId: options.operationId, at: now() });
  useEffect(() => {
    // The draft is worked out on the board after the Undo. Everybody would still have the hit on the one before it.
    if (!opening || !reopening?.ready || held || version === undefined || version <= opening.preview.version) return;
    setOpening(undefined);
    if (reopening.runId !== opening.preview.runId) return reopening.reserve(false);
    const { input, about: subject } = opening;
    const problem = reopening.open(input, subject);
    if (problem) setLine({ status: "note", warn: true, operationId: subject.operationId, at: version, text: `Undone · ${subject.title} · Not opened to edit. ${problem}` });
  }, [opening, reopening, held, version]);

  /** Read the one action that was sent, and say no more than what that read shows. */
  async function check(sent: Sent, answered: boolean): Promise<Result> {
    const mine = flight.current = Symbol();
    const say = (next: Pick<Line, "status" | "why" | "overtaken">) => {
      if (flight.current === mine) setLine({ ...sent, answered, ...next, at: now() });
    };
    say({ status: answered ? "refused" : "checking" });
    let read: HistoryAction;
    try {
      read = await getAction(scope.encounterId, sent.preview.anchorOperationId);
    } catch {
      if (!answered) say({ status: "unread" });
      return answered ? "refused" : "unknown";
    }
    const fate = fateOf(sent, read);
    if (fate === "landed") {
      say(answered ? { status: "refused", why: sent.preview.kind === "redo" ? "It was restored already." : "It was undone already." } : { status: "done" });
      return answered ? "refused" : "done";
    }
    if (!answered && fate === "overtaken") {
      say({ status: "refused", overtaken: true });
      return "refused";
    }
    // What stands in the way of undoing the first action alone says nothing about a rewind, which takes the later ones along,
    // nor about a group that this action has left since.
    const alone = sent.preview.kind === "rewind" || sent.preview.targets.length > 1 && fate !== "none";
    let correction: RewindPreview | HistoryAction["entry"]["correction"] | undefined = alone ? undefined : read.entry.correction;
    // A counter on a sheet can change without the board. Only the group itself, asked again, tells of that: it keeps others now.
    if (answered && fate === "none" && sent.preview.kind === "rewind") {
      const group = await getGroupPreview(scope.encounterId, sent.preview.anchorOperationId, "rewind").catch(() => undefined);
      const recounted = group?.ok && group.preview.version === sent.preview.version && JSON.stringify(group.preview.kept) !== JSON.stringify(sent.preview.kept);
      correction = recounted ? { ok: false, reason: "resource" } : group;
    }
    say({ status: "refused", why: correction && !correction.ok
      ? refusalText(correction, rows?.find(row => row.operationId === correction.blockerId), sent.preview.kind)
      : answered ? "The board changed first. Press again." : "No answer came. Press again." });
    return "refused";
  }

  async function send(entry: HistoryEntry, { preview, outcomes }: Reviewed, input?: ReopenedInput): Promise<Result> {
    if (!ready || flight.current) return "refused";
    // Nothing is undone for a draft that has no place.
    const full = input && (reopening ? reopening.noRoom(input) : "The board cannot take a draft now.");
    if (full) {
      setReview(undefined);
      say(`Not undone · ${entryTitle(entry)}. ${full}`, { warn: true });
      return "refused";
    }
    if (input) reopening!.reserve(true);
    const mine = flight.current = Symbol();
    const events = hpResults(entry).flatMap(({ event }) => event ?? []);
    const sent: Sent = { preview, title: preview.targets.length > 1 ? `${preview.targets.length} actions` : entryTitle(entry),
      ...(events.length === 1 && preview.targets.length === 1 && events[0].correctedFrom && { credit: creditOf(events[0]) }),
      turn: turnOutcome(outcomes)?.turn, advance: preview.targets.length === 1 && isAdvance(entry),
      excluded: events.length > 0 && events.every(event => event.isVoided), ...(input && { unopened: true }) };
    setLine({ ...sent, status: "sending", at: now() });
    let applied = false;
    try {
      applied = await confirm!(preview);
    } catch { /* A sender that throws is no answer of the server either. */ }
    // Without a plain answer no draft comes of this press, whatever a read tells later.
    if (input && !applied) reopening!.reserve(false);
    if (flight.current !== mine) return "unknown";
    let result: Result = "done";
    setReview(undefined);
    if (applied) {
      setLine({ ...sent, unopened: undefined, status: "done", at: preview.version + 1 });
      if (input) {
        setOpening({ input, about: reopenedOf(entry, input), preview });
        result = "opening";
      }
    } else if (unsent?.()) {
      setLine({ ...sent, status: "refused", answered: true, why: "It was not sent. Press again once you are connected.", at: now() });
      result = "refused";
    } else {
      const answered = !unanswered?.();
      void refresh();
      result = await check(sent, answered);
    }
    flight.current = undefined;
    return result;
  }

  /** One press: at once when that is all it does, otherwise its review. Answers whether it was sent. */
  function press(entry: HistoryEntry, kind: CorrectionKind, from: OpenReview["from"], input?: ReopenedInput): "review" | Promise<Result> | undefined {
    if (!ready || flight.current) return undefined;
    if (kind !== "rewind" && isImmediate(entry) && entry.correction?.ok) return send(entry, entry.correction, input);
    setReview({ entry, kind, version: version!, from, input });
    return "review";
  }

  const undone = subject !== undefined && about && !about.entry.isEffective && about.version === version ? about.entry : undefined;
  // Beside "3 actions", a Redo of the first one alone would promise too much.
  const redo = undone && (line?.status === "note" || line && together(line.preview, undone)) ? undone : undefined;
  // Only the read of one action knows that the server can never correct it, such as when a template it needs is gone.
  const gone = about && about.version === version && about.entry.correction?.ok === false
    && about.entry.correction.reason === "unavailable" ? about.entry.operationId : undefined;
  return {
    line, ready, sending, running, review, press, send,
    /** The action the line is about, while it can be restored. */
    redo: redo?.correction?.ok ? redo : undefined,
    /** The action the line is about, when no press of it can be accepted. */
    gone,
    /** It is known whether the line has a Redo, and nothing is on its way that changes it. */
    settled: !busy && !running && (subject === undefined || about?.version === version || read.isError && !read.isFetching) && !(redo?.correction?.ok && confirm),
    closeReview: () => { if (!sending) setReview(undefined); },
    say,
    clear: () => setLine(value => value?.status === "sending" || value?.status === "checking" || value?.status === "unread" ? value : undefined),
    recheck: () => {
      if (line?.status !== "unread") return;
      void check(line, false).finally(() => { flight.current = undefined; });
    },
  };
}
/** `opening`: undone, and its draft opens as soon as the board shows that. */
type Result = "done" | "opening" | "refused" | "unknown";
export type Corrections = ReturnType<typeof useCorrections>;

/** The one line about the last correction. */
export function lineText(line: NonNullable<Corrections["line"]>): string {
  if (line.status === "note") return line.text;
  const { preview, title, credit, excluded, why, unopened, overtaken, turn, advance } = line;
  const redo = preview.kind === "redo";
  if (overtaken && preview.targets.length > 1) return `No answer · ${title}. Activity shows which of them stand.`;
  if (overtaken) return `No answer · ${title}. It ${redo ? "is undone" : "stands"} after another correction.`;
  switch (line.status) {
    case "sending": return `${redo ? "Restoring" : "Undoing"} · ${title}…`;
    case "done": return [redo ? "Restored" : "Undone", !(advance && turn) && title, turn && `${redo ? "" : "Back on "}${possessive(turn)} turn`, credit && `Credit to ${credit}`, redo && excluded && "Still excluded from stats",
      unopened && "Not opened to edit, because no answer came"].filter(Boolean).join(" · ");
    case "refused": return [`Not ${redo ? "restored" : "undone"} · ${title}.`, why].filter(Boolean).join(" ");
    case "checking": return `No answer · ${title}. Checking whether it was ${redo ? "restored" : "undone"}…`;
    case "unread": return `No answer · ${title}. It may have been ${redo ? "restored" : "undone"}, and that could not be checked.`;
  }
}
export const lineWarns = (line: NonNullable<Corrections["line"]>) => line.status === "note" ? line.warn : line.status === "refused" || line.status === "unread";
