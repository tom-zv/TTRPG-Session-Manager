import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PcConflictReason, PcRevisions, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcRecallText } from "shared/domain/encounters/dnd5e/pcSpellRecall.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { PcSheetAdapterContext, usePcSheetAdapter, type PcCommandOutcome } from "./adapter.js";
import { covers, predictSheet, type Prediction } from "./predictSheet.js";

/** Sheet-wide outcome sinks provided by the frame: one polite live region and the unavailable view. */
export type PcSheetStatus = {
  announce: (message: string) => void;
  unavailable: () => void;
};

export const PcSheetStatusContext = createContext<PcSheetStatus>({ announce: () => {}, unavailable: () => {} });

export type PcCommandGateState = {
  /** Writes sent or queued from this sheet that have not settled yet. */
  inFlight: number;
  /** A command failed in transport, so it may or may not have been applied. Cleared by a refresh. */
  unconfirmed: boolean;
  refreshing: boolean;
  /** The last refresh failed. */
  refreshFailed: boolean;
  /** Writes the sheet shows before the server has answered them, in the order they were made. */
  predictions: readonly Prediction[];
};

type PcWriteTurn = {
  /** Settles when every earlier write has; undefined when the turn is immediate. */
  ready?: Promise<void>;
  release: (unconfirmed: boolean) => void;
};

/**
 * One per sheet: writes go out one at a time in the order they were claimed, and after a failed
 * transport no write is sent until a refresh has shown the canonical state (design §5.3). It lives
 * in the frame, so it survives tab switches, closed dialogs and duplicate controls.
 */
export type PcCommandGate = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PcCommandGateState;
  /** Joins the sheet's write queue. Release the turn exactly once. */
  claim: () => PcWriteTurn;
  /** Shows a write at once. Pass the result to `settle` when the write has answered. */
  predict: (build: Prediction["build"]) => Prediction;
  /** Ends a prediction: kept until the real sheet reaches `landed`, or dropped when there is none. */
  settle: (prediction: Prediction, landed?: PcRevisions) => void;
  /** Drops accepted predictions that a sheet at `revisions` already holds. */
  prune: (revisions: PcRevisions) => void;
  /** Refreshes the sheet; on success, writes are allowed again. Returns whether it succeeded. */
  reconcile: (refresh: () => Promise<void>) => Promise<boolean>;
};

const IDLE: PcCommandGateState = { inFlight: 0, unconfirmed: false, refreshing: false, refreshFailed: false, predictions: [] };

function createPcCommandGate(): PcCommandGate {
  let state = IDLE;
  let last = Promise.resolve();
  const listeners = new Set<() => void>();
  const update = (patch: Partial<PcCommandGateState>) => {
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  };
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    claim: () => {
      const ready = state.inFlight > 0 ? last : undefined;
      let settle = () => {};
      last = new Promise<void>(resolve => { settle = resolve; });
      update({ inFlight: state.inFlight + 1 });
      return {
        ready,
        release: unconfirmed => {
          update({ inFlight: state.inFlight - 1, unconfirmed: state.unconfirmed || unconfirmed });
          settle();
        },
      };
    },
    predict: build => {
      const prediction: Prediction = { build };
      update({ predictions: [...state.predictions, prediction] });
      return prediction;
    },
    settle: (prediction, landed) => update({
      predictions: landed
        ? state.predictions.map(entry => (entry === prediction ? { ...prediction, landed } : entry))
        : state.predictions.filter(entry => entry !== prediction),
    }),
    prune: revisions => {
      const kept = state.predictions.filter(entry => !entry.landed || !covers(revisions, entry.landed));
      if (kept.length !== state.predictions.length) update({ predictions: kept });
    },
    reconcile: async refresh => {
      if (state.refreshing) return false;
      update({ refreshing: true, refreshFailed: false });
      try {
        await refresh();
        update({ refreshing: false, unconfirmed: false });
        return true;
      } catch {
        update({ refreshing: false, refreshFailed: true });
        return false;
      }
    },
  };
}

const PcCommandGateContext = createContext<PcCommandGate | null>(null);

/**
 * Gives every control below one shared command gate, and shows them the sheet with the gate's pending
 * predictions applied. The host's adapter keeps holding the real sheet. The frame renders one per sheet.
 */
export function PcCommandScope({ children }: { children: ReactNode }) {
  const [gate] = useState(createPcCommandGate);
  return createElement(PcCommandGateContext.Provider, { value: gate }, createElement(PredictedSheet, { gate }, children));
}

function PredictedSheet({ gate, children }: { gate: PcCommandGate; children?: ReactNode }) {
  const adapter = useContext(PcSheetAdapterContext);
  const { predictions } = useSyncExternalStore(gate.subscribe, gate.getSnapshot);
  const real = adapter?.sheet;
  const predicted = useMemo(() => (real && predictions.length > 0 ? predictSheet(real, predictions) : real), [real, predictions]);
  // The render that first sees a sheet holding an accepted write already skips its prediction.
  useEffect(() => {
    if (real) gate.prune(real.revisions);
  }, [gate, real]);
  const shown = useMemo(
    () => (adapter && predicted && predicted !== adapter.sheet ? { ...adapter, sheet: predicted } : adapter),
    [adapter, predicted],
  );
  return createElement(PcSheetAdapterContext.Provider, { value: shown }, children);
}

/** The sheet's gate (a private one outside a `PcCommandScope`) and its current state. */
export function usePcCommandGate(): [PcCommandGate, PcCommandGateState] {
  const shared = useContext(PcCommandGateContext);
  const [own] = useState(createPcCommandGate);
  const gate = shared ?? own;
  return [gate, useSyncExternalStore(gate.subscribe, gate.getSnapshot)];
}

const mustRefresh = (state: PcCommandGateState) => state.unconfirmed || state.refreshing;

/** The inline note a control shows after a non-ok outcome (surfaces U3). */
type CommandNote =
  | { kind: "conflict"; message: string }
  | { kind: "invalid"; message: string; issues: WriteIssue[] }
  | { kind: "failed"; message: string; retryable: boolean };

export type SubmitOptions = {
  /** What happened, announced after `ok` only, e.g. "Long rest complete." */
  describe?: (sheet: PcSheet) => string | undefined;
  /**
   * The control's current value in a canonical sheet, e.g. "2 of 5 left". After a `conflict` the
   * note shows it with the reason, without claiming the rejected change happened.
   */
  current?: (sheet: PcSheet) => string | undefined;
  /**
   * Lets the command queue behind another control's write instead of being ignored: it is built
   * again from the sheet that write left, so its revisions and any computed value are current. Pair
   * it with `blocked`. Leave it out where the user must see the result of the other write first.
   */
  rebuild?: (sheet: PcSheet) => PcSheetCommand | undefined;
  /**
   * Shows the command's result at once, from the same planner the server runs, and takes it back
   * if the server refuses or cannot confirm it. Needs `rebuild`. The control stays usable while its
   * write is pending, so repeated presses queue in order. Only for commands whose result the planner
   * can predict from the sheet alone (counters, Damage and Heal).
   */
  optimistic?: boolean;
};

/** Eligibility rejections lead with their real rule reason; other conflicts note the concurrent change. */
export function conflictMessage(reason: string, current?: string, code?: PcConflictReason): string {
  const prefix = code === "eligibility" ? undefined : "Changed elsewhere, so this was not applied.";
  return [prefix, reason, current].filter(Boolean).join(" ");
}

type Request = PcSheetCommand | (() => Promise<PcCommandOutcome>);

/** The build revision a queued pool press was made against, when it is one (spend or restore one use). */
const pressedBuild = (request: Request) =>
  typeof request !== "function" && (request.kind === "spendPool" || request.kind === "restorePool") ? request.expected.build : undefined;

export type CommandState = {
  /** One of this control's commands is waiting for an answer. */
  pending: boolean;
  /** This control has a non-optimistic command pending, or the sheet must be refreshed first. For controls that pass `rebuild`. */
  blocked: boolean;
  /** `blocked`, or another write on the sheet is pending. For controls that cannot queue. */
  locked: boolean;
  note: CommandNote | null;
  /** Sends once. Ignored while locked, or with `rebuild` while blocked. */
  submit: (request: Request, options?: SubmitOptions) => Promise<PcCommandOutcome | undefined>;
  /** After `failed`: re-reads the sheet first, then allows another submit. Never re-sends. */
  retry: () => Promise<void>;
  dismiss: () => void;
};

/**
 * Pending/outcome/announcement helper shared by every sheet control. It never changes a displayed
 * value itself: the host replaces `adapter.sheet` when `ok` or `conflict` arrives.
 */
export function useCommand(run?: (command: PcSheetCommand) => Promise<PcCommandOutcome>): CommandState {
  const adapter = usePcSheetAdapter();
  const status = useContext(PcSheetStatusContext);
  const [gate, gateState] = usePcCommandGate();
  const [pending, setPending] = useState(false);
  const [exclusive, setExclusive] = useState(false);
  const open = useRef({ all: 0, exclusive: 0 });
  const [note, setNote] = useState<CommandNote | null>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  const adapterRef = useRef(adapter);
  useEffect(() => {
    adapterRef.current = adapter;
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A refresh from anywhere on the sheet settles this control's failed note too.
  useEffect(() => gate.subscribe(() => {
    if (!gate.getSnapshot().unconfirmed) setNote(current => (current?.kind === "failed" ? null : current));
  }), [gate]);

  const send = run ?? adapter.run;

  const submit = useCallback(async (request: Request, options: SubmitOptions = {}) => {
    const optimistic = options.optimistic === true && options.rebuild !== undefined;
    const state = gate.getSnapshot();
    if ((busy.current && !optimistic) || mustRefresh(state) || (state.inFlight > 0 && !options.rebuild)) return undefined;
    const prediction = optimistic ? gate.predict(options.rebuild!) : undefined;
    if (!optimistic) busy.current = true;
    const counts = open.current;
    const track = (by: 1 | -1) => {
      counts.all += by;
      if (!optimistic) counts.exclusive += by;
      if (mounted.current) {
        setPending(counts.all > 0);
        setExclusive(counts.exclusive > 0);
      }
    };
    const turn = gate.claim();
    track(1);
    setNote(null);
    // A write that will not be sent, or has answered: its prediction is dropped, or kept until the
    // real sheet has caught up with it.
    const end = (landed?: PcRevisions) => {
      if (prediction) gate.settle(prediction, landed);
      busy.current = false;
    };
    let stale: PcCommandOutcome | undefined;
    if (turn.ready) {
      await turn.ready;
      const { latest, sheet } = adapterRef.current;
      // After an unconfirmed write nothing more is sent; the sheet's refresh notice says so.
      const rebuilt = mustRefresh(gate.getSnapshot()) ? undefined : options.rebuild?.(latest?.() ?? sheet);
      if (!rebuilt) {
        end();
        turn.release(false);
        track(-1);
        return undefined;
      }
      // A queued pool press is not moved to a changed build: the control it came from may no longer
      // pay from that pool (another client unlinked the feature), so it is refused like a stale send.
      const pressed = pressedBuild(request);
      if (pressed !== undefined && pressedBuild(rebuilt) !== pressed) {
        stale = { kind: "conflict", sheet: latest?.() ?? sheet, reason: "The character has changed.", code: "stale" };
      }
      request = rebuilt;
    }
    const beforePlay = adapterRef.current.sheet.revisions.play;
    let outcome: PcCommandOutcome;
    try {
      outcome = stale ?? (typeof request === "function" ? await request() : await send(request));
    } catch (error) {
      outcome = { kind: "failed", message: error instanceof Error ? error.message : "The request failed.", retryable: true };
    }
    // The sheet-wide effects happen even when this control has unmounted meanwhile.
    end(outcome.kind === "ok" ? outcome.sheet.revisions : undefined);
    turn.release(outcome.kind === "failed");
    if (outcome.kind === "ok") {
      const summary = options.describe?.(outcome.sheet);
      const { play: { spellRecall }, revisions } = outcome.sheet;
      if (spellRecall && spellRecall.revision === revisions.play && revisions.play !== beforePlay) {
        status.announce([summary, pcRecallText(spellRecall)].filter(Boolean).join(" "));
      } else if (summary) status.announce(summary);
    } else if (outcome.kind === "conflict") {
      status.announce(conflictMessage(outcome.reason, options.current?.(outcome.sheet), outcome.code));
    } else if (outcome.kind === "unavailable") {
      status.unavailable();
    }
    if (!mounted.current) {
      counts.all -= 1;
      if (!optimistic) counts.exclusive -= 1;
      return outcome;
    }
    track(-1);
    switch (outcome.kind) {
      case "conflict":
        setNote({ kind: "conflict", message: conflictMessage(outcome.reason, options.current?.(outcome.sheet), outcome.code) });
        break;
      case "invalid":
        setNote({ kind: "invalid", message: outcome.issues.map(issue => issue.message).join(" "), issues: outcome.issues });
        break;
      case "failed":
        setNote({ kind: "failed", message: outcome.message, retryable: outcome.retryable });
        break;
    }
    return outcome;
  }, [gate, send, status]);

  const retry = useCallback(async () => {
    setPending(true);
    const ok = await gate.reconcile(adapter.refresh);
    if (!mounted.current) return;
    setPending(false);
    setNote(ok ? null : { kind: "failed", message: "Still unable to reach the server.", retryable: true });
  }, [adapter, gate]);

  const dismiss = useCallback(() => {
    if (gate.getSnapshot().unconfirmed) return;
    setNote(null);
  }, [gate]);

  const blocked = exclusive || mustRefresh(gateState);
  return { pending, blocked, locked: pending || blocked || gateState.inFlight > 0, note, submit, retry, dismiss };
}
