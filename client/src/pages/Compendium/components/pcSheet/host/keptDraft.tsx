import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";

/** Unsaved Details changes a browser stores for `name`; `discard` closes Build, which drops them. */
export type KeptDraft = { name: string; discard: () => void };

/** Reports a browser's stored draft while there is one. `discard` must be stable. */
export function useReportKeptDraft(
  name: string | null, discard: () => void, onDraftKept: ((draft: KeptDraft | null) => void) | undefined,
) {
  useEffect(() => {
    if (name === null || !onDraftKept) return;
    onDraftKept({ name, discard });
    return () => onDraftKept(null);
  }, [name, discard, onDraftKept]);
}

/**
 * Answers a leave for a stored draft whose editor is not mounted to ask: another section is shown, or
 * the sheet is read again after another page (`usePcSheet` drops it with its last reader) or cannot be.
 * The question is the editor's own, in a dialog.
 */
export function useKeptDraftGuard(kept: KeptDraft | null) {
  type Leave = { onLeave: () => void; onStay?: () => void };
  const waiting = useRef<Leave | null>(null);
  const [asking, setAsking] = useState(false);
  // The draft went away under the question, which asks about nothing: it must not show for a later draft.
  if (asking && !kept) setAsking(false);
  const settle = () => {
    const leave = waiting.current;
    waiting.current = null;
    setAsking(false);
    return leave;
  };
  const guard: LeaveGuard = useCallback((onLeave, onStay) => {
    if (!kept) {
      onLeave();
      return;
    }
    const replaced = waiting.current;
    const leave: Leave = { onLeave, onStay };
    waiting.current = leave;
    setAsking(true);
    replaced?.onStay?.();
    return () => {
      if (waiting.current !== leave) return;
      waiting.current = null;
      setAsking(false);
    };
  }, [kept]);
  const question = (
    <ConfirmDialog
      isOpen={asking && kept !== null}
      title="Discard unsaved build changes?"
      message={`Discard unsaved build changes to ${kept?.name ?? "this character"}?`}
      confirmLabel="Discard changes"
      cancelLabel="Keep editing"
      danger
      keepOpenOnHistoryButtons
      onConfirm={() => {
        const leave = settle();
        kept?.discard();
        leave?.onLeave();
      }}
      onCancel={() => settle()?.onStay?.()}
    />
  );
  return { guard, question, asking };
}
