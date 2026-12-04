import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { usePcSheetAdapter, type PcCommandOutcome } from "./adapter.js";

/** Sheet-wide outcome sinks provided by the frame: one polite live region and the unavailable view. */
export type PcSheetStatus = {
  announce: (message: string) => void;
  unavailable: () => void;
};

export const PcSheetStatusContext = createContext<PcSheetStatus>({ announce: () => {}, unavailable: () => {} });

/** The inline note a control shows after a non-ok outcome (surfaces U3). */
export type CommandNote =
  | { kind: "conflict"; message: string }
  | { kind: "invalid"; message: string; issues: WriteIssue[] }
  | { kind: "failed"; message: string; retryable: boolean };

export type SubmitOptions = {
  /**
   * Summarises the control's value in a canonical sheet, e.g. "2 of 5 left". Used for the
   * announcement after `ok` and the note after `conflict`.
   */
  describe?: (sheet: PcSheet) => string | undefined;
};

type Request = PcSheetCommand | (() => Promise<PcCommandOutcome>);

export type CommandState = {
  pending: boolean;
  /** Pending, or waiting for Retry after a failed transport: controls stay disabled. */
  locked: boolean;
  note: CommandNote | null;
  /** Sends once. Ignored while pending or until Retry clears a failed transport. */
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
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<CommandNote | null>(null);
  const busy = useRef(false);
  const blocked = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const send = run ?? adapter.run;

  const submit = useCallback(async (request: Request, options: SubmitOptions = {}) => {
    if (busy.current || blocked.current) return undefined;
    busy.current = true;
    setPending(true);
    setNote(null);
    let outcome: PcCommandOutcome;
    try {
      outcome = typeof request === "function" ? await request() : await send(request);
    } catch (error) {
      outcome = { kind: "failed", message: error instanceof Error ? error.message : "The request failed.", retryable: true };
    }
    busy.current = false;
    if (!mounted.current) return outcome;
    setPending(false);
    switch (outcome.kind) {
      case "ok": {
        const summary = options.describe?.(outcome.sheet);
        if (summary) status.announce(summary);
        break;
      }
      case "conflict": {
        const summary = options.describe?.(outcome.sheet);
        const message = `Changed elsewhere. ${summary ?? outcome.reason}`;
        setNote({ kind: "conflict", message });
        status.announce(message);
        break;
      }
      case "invalid":
        setNote({ kind: "invalid", message: outcome.issues.map(issue => issue.message).join(" "), issues: outcome.issues });
        break;
      case "failed":
        blocked.current = true;
        setNote({ kind: "failed", message: outcome.message, retryable: outcome.retryable });
        break;
      case "unavailable":
        status.unavailable();
        break;
    }
    return outcome;
  }, [send, status]);

  const retry = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await adapter.refresh();
      blocked.current = false;
      if (mounted.current) setNote(null);
    } catch {
      if (mounted.current) setNote({ kind: "failed", message: "Still unable to reach the server.", retryable: true });
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }, [adapter]);

  const dismiss = useCallback(() => {
    if (blocked.current) return;
    setNote(null);
  }, []);

  return { pending, locked: pending || note?.kind === "failed", note, submit, retry, dismiss };
}
