import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PcConflictReason, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { usePcSheetAdapter, type PcCommandOutcome } from "./adapter.js";

/** Sheet-wide outcome sinks provided by the frame: one polite live region and the unavailable view. */
export type PcSheetStatus = {
  announce: (message: string) => void;
  unavailable: () => void;
};

export const PcSheetStatusContext = createContext<PcSheetStatus>({ announce: () => {}, unavailable: () => {} });

export type PcCommandGateState = {
  /** Commands sent from this sheet that have not answered yet. */
  inFlight: number;
  /** A command failed in transport, so it may or may not have been applied. Cleared by a refresh. */
  unconfirmed: boolean;
  refreshing: boolean;
  /** The last refresh failed. */
  refreshFailed: boolean;
};

/**
 * One per sheet: every write on the sheet waits while another is in flight, and after a failed
 * transport no write is sent until a refresh has shown the canonical state (design §5.3). It lives
 * in the frame, so it survives tab switches, closed dialogs and duplicate controls.
 */
export type PcCommandGate = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PcCommandGateState;
  begin: () => void;
  end: (unconfirmed: boolean) => void;
  /** Refreshes the sheet; on success, writes are allowed again. Returns whether it succeeded. */
  reconcile: (refresh: () => Promise<void>) => Promise<boolean>;
};

const IDLE: PcCommandGateState = { inFlight: 0, unconfirmed: false, refreshing: false, refreshFailed: false };

export function createPcCommandGate(): PcCommandGate {
  let state = IDLE;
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
    begin: () => update({ inFlight: state.inFlight + 1 }),
    end: unconfirmed => update({ inFlight: Math.max(0, state.inFlight - 1), unconfirmed: state.unconfirmed || unconfirmed }),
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

/** Gives every control below one shared command gate. The frame renders one per sheet. */
export function PcCommandScope({ children }: { children: ReactNode }) {
  const [gate] = useState(createPcCommandGate);
  return createElement(PcCommandGateContext.Provider, { value: gate }, children);
}

/** The sheet's gate (a private one outside a `PcCommandScope`) and its current state. */
export function usePcCommandGate(): [PcCommandGate, PcCommandGateState] {
  const shared = useContext(PcCommandGateContext);
  const [own] = useState(createPcCommandGate);
  const gate = shared ?? own;
  return [gate, useSyncExternalStore(gate.subscribe, gate.getSnapshot)];
}

const blocked = (state: PcCommandGateState) => state.inFlight > 0 || state.unconfirmed || state.refreshing;

/** The inline note a control shows after a non-ok outcome (surfaces U3). */
export type CommandNote =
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
};

/** Eligibility rejections lead with their real rule reason; other conflicts note the concurrent change. */
export function conflictMessage(reason: string, current?: string, code?: PcConflictReason): string {
  const prefix = code === "eligibility" ? undefined : "Changed elsewhere, so this was not applied.";
  return [prefix, reason, current].filter(Boolean).join(" ");
}

type Request = PcSheetCommand | (() => Promise<PcCommandOutcome>);

export type CommandState = {
  /** This control's own command is waiting for an answer. */
  pending: boolean;
  /** No write may be sent: this or another command on the sheet is pending, or the sheet must be refreshed first. */
  locked: boolean;
  note: CommandNote | null;
  /** Sends once. Ignored while locked. */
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
  const [note, setNote] = useState<CommandNote | null>(null);
  const mounted = useRef(true);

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
    if (blocked(gate.getSnapshot())) return undefined;
    gate.begin();
    setPending(true);
    setNote(null);
    let outcome: PcCommandOutcome;
    try {
      outcome = typeof request === "function" ? await request() : await send(request);
    } catch (error) {
      outcome = { kind: "failed", message: error instanceof Error ? error.message : "The request failed.", retryable: true };
    }
    // The sheet-wide effects happen even when this control has unmounted meanwhile.
    gate.end(outcome.kind === "failed");
    if (outcome.kind === "ok") {
      const summary = options.describe?.(outcome.sheet);
      if (summary) status.announce(summary);
    } else if (outcome.kind === "conflict") {
      status.announce(conflictMessage(outcome.reason, options.current?.(outcome.sheet), outcome.code));
    } else if (outcome.kind === "unavailable") {
      status.unavailable();
    }
    if (!mounted.current) return outcome;
    setPending(false);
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

  return { pending, locked: pending || blocked(gateState), note, submit, retry, dismiss };
}
