import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { playVersion } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { HistoryEntry, HistoryPreview } from "shared/DTO/encounterHistory.js";
import { getOriginal, type Original } from "../../../../api/dnd5e/encounters/historyApi.js";
import { ENCOUNTER_KEYS } from "../../../../api/dnd5e/encounters/query/keys.js";
import { EncounterApiError } from "../../../../api/encounterApi.js";
import type { SentOperation } from "../../../../hooks/useGenericLiveEncounter.js";
import { useBoardHeld } from "../../Shared/BoardHold.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { fateOf, isImmediate } from "./useCorrections.js";
import { doneDetail, playerTitle, UNAVAILABLE } from "./playerActivityText.js";

type Kind = "undo" | "redo";
interface Line {
  kind: Kind;
  title: string;
  operation: SentOperation;
  /** What was sent. Absent while the row is still looked up, and when nothing was. */
  preview?: HistoryPreview;
  /** `unread`: no answer came and nothing could be read either. `untold`: it was read, and does not say. */
  status: "sending" | "checking" | "done" | "refused" | "unsent" | "unlooked" | "unread" | "none" | "overtaken" | "standing" | "undone" | "untold" | "note";
  detail?: string;
  /** What this player could see when it was written. Its names are not repeated once they see less. */
  losses: number;
  /** The same for the last time its status was told. */
  told: number;
  /** How often the board had been read whole when the request left. */
  since: number;
}
export interface PlayerReview {
  entry: HistoryEntry;
  preview: HistoryPreview;
  kind: Kind;
  played: number;
  losses: number;
  /** Confirmed while its row was being read again. It is sent once that still says the same. */
  asked: boolean;
}

const placeOf = ({ operationId, version }: HistoryEntry): SentOperation => ({ operationId, version });

/** The same correction with the same consequences, whichever version of the board it was read on. */
function sameCorrection(a: HistoryEntry["correction"] | undefined, b: HistoryEntry["correction"]) {
  const said = (one: typeof a) => one?.ok && JSON.stringify([one.preview.runId, one.preview.kind,
    one.preview.targets.map(row => [row.operationId, row.expectedLastReversalId]), one.review, one.outcomes]);
  return !!a?.ok && !!b?.ok && said(a) === said(b);
}

const CHANGED = "Activity changed. Review the latest actions before trying again.";

/** What the row tells about a correction without an answer. Its last reversal is named by its own correction alone. */
function fateFrom(preview: HistoryPreview, entry: HistoryEntry | undefined): Line["status"] {
  if (!entry) return "untold";
  const last = entry.correction?.ok ? entry.correction.preview.targets.find(({ operationId }) => operationId === entry.operationId) : undefined;
  if (!last) return entry.isEffective ? "standing" : "undone";
  const fate = fateOf({ preview }, { entry, lastReversalId: last.expectedLastReversalId });
  return fate === "landed" ? "done" : fate;
}

/** The player's Activity and the corrections made from it or from a notice: at most one at a time, each about exactly
 * the action that was pressed. It outlives the change between the phone's layout and the desktop's. */
export function usePlayerActivity(controller: LiveEncounterController) {
  const { campaignId, encounterId, currentUser, encounter, actions, boardScope, losses, syncs, run, mayRead, isWritable, isRunning, observer } = controller;
  const userId = currentUser?.id ?? 0, version = encounter?.version, played = encounter ? playVersion(encounter) : 0;
  const held = useBoardHeld(), client = useQueryClient();
  const fresh = () => ({ scope: boardScope, open: false, mine: false, line: undefined as Line | undefined, review: undefined as PlayerReview | undefined });
  const [stored, setState] = useState(fresh);
  let state = stored;
  // Another account, campaign, visit or fight has nothing of this one.
  if (state.scope !== boardScope) setState(state = fresh());
  const { open, mine, line, review } = state;
  type State = typeof stored;
  const change = (next: Partial<State> | ((now: State) => Partial<State>)) =>
    setState(now => now.scope === boardScope ? { ...now, ...(typeof next === "function" ? next(now) : next) } : now);

  const flight = useRef<symbol>(undefined);
  const latest = useRef({ syncs, losses, played });
  useEffect(() => { latest.current = { syncs, losses, played }; });
  useEffect(() => () => { flight.current = undefined; }, [boardScope]);

  const mayCorrect = isWritable && isRunning && !observer && !!actions;
  const settled = line?.status !== "sending" && line?.status !== "checking";
  // The answer can come before the board does. Until then the old rows still offer what was just sent.
  const behind = line?.status === "done" && !!line.preview && version !== undefined && version <= line.preview.version;
  const ready = mayCorrect && !held && settled && !behind;
  // What a correction said names somebody this player may not see any more.
  if (line && settled && line.status !== "unread" && line.status !== "note" && line.told !== losses) change({ line: undefined });

  const subject = review && { ...placeOf(review.entry), runId: review.preview.runId };
  const read = useQuery({
    queryKey: ENCOUNTER_KEYS.original(userId, campaignId, encounterId, subject, losses),
    enabled: !!subject && mayRead,
    queryFn: ({ signal }) => getOriginal(encounterId, subject!, signal),
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
  });
  const row = read.isFetching || !read.data ? undefined : read.data;
  if (review) {
    const over = !mayCorrect || review.played !== played || review.losses !== losses || !!run && run.runId !== review.preview.runId
      || !!row && !sameCorrection(row.entry?.correction, review.entry.correction);
    const lost = read.isError && !read.isFetching;
    if (over || lost) {
      change({ review: undefined, line: { ...lineOf(review.kind, "", placeOf(review.entry)), status: "note",
        detail: over ? CHANGED : "Activity could not be read again. Nothing was sent." } });
    }
  }

  function lineOf(kind: Kind, title: string, operation: SentOperation): Line {
    return { kind, title, operation, status: "sending", losses, told: losses, since: syncs };
  }
  const refresh = () => client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.history(userId, campaignId, encounterId) });

  /** The board was read whole, so its row tells what became of this. Nothing is sent. */
  async function tell(sent: Line & { preview: HistoryPreview }, token: symbol) {
    const say = (next: Partial<Line>) => { if (flight.current === token) change({ line: { ...sent, ...next, told: latest.current.losses } }); };
    let found: Original;
    try {
      found = await getOriginal(encounterId, { ...sent.operation, runId: sent.preview.runId });
    } catch (error) {
      say(error instanceof EncounterApiError && error.status === 409 ? { status: "untold" } : { status: "unread", since: latest.current.syncs });
      return;
    }
    say({ status: found.runId === sent.preview.runId ? fateFrom(sent.preview, found.entry) : "untold" });
  }

  async function check(sent: Line & { preview: HistoryPreview }, token: symbol) {
    change({ line: { ...sent, status: "checking" } });
    const whole = latest.current.syncs > sent.since || await controller.refreshBoard();
    if (flight.current !== token) return;
    if (whole) await tell(sent, token);
    else change({ line: { ...sent, status: "unread" } });
  }

  async function send(entry: HistoryEntry, preview: HistoryPreview, kind: Kind, token: symbol) {
    const sent = { ...lineOf(kind, playerTitle(entry), placeOf(entry)), preview };
    change({ review: undefined, line: sent });
    let accepted = false;
    try {
      accepted = await actions!.history.confirm(preview);
    } catch { /* A sender that throws is no answer of the server either. */ }
    if (flight.current !== token) return;
    if (accepted) {
      change({ line: { ...sent, status: "done", told: latest.current.losses, detail: doneDetail(entry) } });
    } else if (controller.lastSendUnsent()) change({ line: { ...sent, status: "unsent", told: latest.current.losses } });
    else if (controller.lastSendUnconfirmed()) await check(sent, token);
    else {
      change({ line: { ...sent, status: "refused", told: latest.current.losses } });
      void refresh();
    }
  }

  async function alone(work: (token: symbol) => Promise<void>) {
    if (!ready || flight.current) return;
    const token = flight.current = Symbol();
    try {
      await work(token);
    } finally {
      if (flight.current === token) flight.current = undefined;
    }
  }

  /** At once where that is all it does, otherwise its review. */
  async function begin(entry: HistoryEntry, token: symbol) {
    const { correction } = entry;
    if (!correction?.ok) return change({ line: { ...lineOf("undo", "", placeOf(entry)), status: "refused" } });
    const kind = entry.isEffective ? "undo" : "redo";
    if (isImmediate(entry)) return send(entry, correction.preview, kind, token);
    change({ open: true, line: undefined, review: { entry, preview: correction.preview, kind, asked: false, played: latest.current.played, losses: latest.current.losses } });
  }

  /** The row of the list that was pressed, as it stands there. */
  const press = (entry: HistoryEntry) => { void alone(token => begin(entry, token)); };

  /** One operation by its ID. Whatever keeps it from being corrected, also that no row tells of it, has one answer. */
  const correct = (operation: SentOperation, kind: Kind) => { void alone(async token => {
    const looked = lineOf(kind, "", operation);
    change({ line: looked });
    const say = (status: Line["status"]) => { if (flight.current === token) change({ line: { ...looked, status } }); };
    if (!run?.runId) return say("unlooked");
    let found: Original | undefined, failure: unknown;
    try {
      found = await getOriginal(encounterId, { ...operation, runId: run.runId });
    } catch (error) {
      failure = error;
    }
    if (flight.current !== token) return;
    // The answer can name somebody who left this player's sight while it was on its way.
    if (latest.current.losses !== losses) return change({ line: { ...looked, status: "note", detail: CHANGED } });
    if (!found) return say(failure instanceof EncounterApiError && failure.status < 500 ? "refused" : "unlooked");
    if (!found.entry?.correction?.ok || found.entry.isEffective !== (kind === "undo")) return say("refused");
    await begin(found.entry, token);
  }); };

  const confirm = () => {
    if (!review || !ready) return;
    if (!row) return change({ review: { ...review, asked: true } });
    void alone(token => send(review.entry, review.preview, review.kind, token));
  };
  useEffect(() => {
    if (review?.asked && row && ready) confirm();
  });

  const recheck = () => {
    if (line?.status !== "unread" || !line.preview || flight.current) return;
    const token = flight.current = Symbol(), { preview } = line;
    void check({ ...line, preview }, token).finally(() => { if (flight.current === token) flight.current = undefined; });
  };
  // The connection came back, and the board with it.
  useEffect(() => {
    if (line?.status === "unread" && mayRead && syncs > line.since) recheck();
  });

  return {
    open, mine, line, review, ready, userId, losses,
    /** Its row is being read once more. */
    waiting: !!review && (review.asked || !row),
    show: () => change({ open: true, mine: false }),
    close: () => change(now => ({ open: false, review: undefined, ...(now.line?.status === "note" && { line: undefined }) })),
    choose: (next: boolean) => change(now => ({ mine: next, ...(now.line && ENDED.has(now.line.status) && { line: undefined }) })),
    leaveReview: () => change({ review: undefined }),
    press, correct, confirm, recheck,
    dismiss: () => change({ line: undefined }),
  };
}
/** Nothing is on its way or still unknown. */
const ENDED: ReadonlySet<Line["status"]> = new Set(["done", "refused", "unsent", "unlooked", "none", "overtaken", "standing", "undone", "untold", "note"]);
export const isEnded = ({ status }: Line) => ENDED.has(status);
export type PlayerActivityState = ReturnType<typeof usePlayerActivity>;

/** The one line about the last correction. It leaves the name out once this player sees less than when it was made. */
export function playerLine({ kind, title, status, detail, losses: then }: Line, losses: number): string {
  const redo = kind === "redo", about = then === losses && title ? title : "Your action";
  const without = `No answer · ${about}.`;
  switch (status) {
    case "note": return detail ?? "";
    case "sending": return redo ? "Redoing…" : "Undoing…";
    case "done": return [redo ? "Redone" : "Undone", about, then === losses && detail].filter(Boolean).join(" · ");
    case "refused": return UNAVAILABLE;
    case "unsent": return "Not sent. Press again once you are connected.";
    case "unlooked": return "Activity could not be read. Nothing was sent.";
    case "checking": return `${without} Reading the board again…`;
    case "unread": return `${without} It may have been ${redo ? "redone" : "undone"}, and that could not be checked.`;
    case "none": return `Not ${redo ? "redone" : "undone"} · ${about}. No answer came. Press again.`;
    case "overtaken": return `${without} Another correction is on it since.`;
    case "standing": return `${without} It stands now.`;
    case "undone": return `${without} It is undone now.`;
    case "untold": return `${without} It cannot be told whether it was ${redo ? "redone" : "undone"}.`;
  }
}
