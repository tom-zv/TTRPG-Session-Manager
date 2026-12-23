import { useEffect, useRef, useState } from "react";
import type { HistoryEntry, HistoryPreview } from "shared/DTO/encounterHistory.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { describeEntry, explainRefusal, type Review } from "./Activity.js";
import { useBoardHeld } from "../../Shared/BoardHold.js";

type Props = {
  review: Review;
  entries: HistoryEntry[];
  encounterId: number;
  runId: string | null;
  version: number;
  busy: boolean;
  refresh: () => Promise<unknown>;
  confirm: (preview: HistoryPreview) => Promise<boolean>;
  /** Whether the last request got no answer, which a refusal does not mean. */
  unanswered?: () => boolean;
  close: () => void;
};

/** A player's look at one of their own actions before it is taken back. */
export function ReversalPanel({ review, entries, encounterId, runId, version, busy, refresh, confirm, unanswered, close }: Props) {
  const { entry } = review;
  const cancel = useRef<HTMLButtonElement>(null);
  const held = useBoardHeld();
  const [sending, setSending] = useState(false);
  const [rejected, setRejected] = useState<"refused" | "unanswered">();
  const anchor = entry.operationId;

  // Preserve exactly what was opened. A refetch can revoke authority without changing version.
  const current = entries.find(row => row.operationId === anchor);
  const result = entry.correction;
  const preview = result?.ok ? result.preview : undefined;
  const stale = !current?.correction || current.correction !== entry.correction
    || (preview && (preview.version !== version || preview.runId !== runId || preview.encounterId !== encounterId));
  const actions = preview?.targets.map(target => entries.find(row => row.operationId === target.operationId));
  const warning = rejected === "unanswered" ? NO_ANSWER_NOTICE
    : rejected ? "Correction refused. Review the updated activity before trying again."
    : result && !result.ok ? explainRefusal(result, entries)
    : stale ? "Activity changed. Review the latest actions before trying again."
    : actions?.some(action => !action) ? "Load older activity to review all affected actions." : null;
  const label = entry.isEffective ? "Undo" : "Redo";

  useEffect(() => {
    if (warning && !sending) cancel.current?.focus();
  }, [warning, sending]);

  async function submit() {
    if (sending || held || warning || busy || !preview) return;
    setSending(true);
    if (await confirm(preview)) {
      close();
    } else {
      setRejected(unanswered?.() ? "unanswered" : "refused");
      await refresh();
      setSending(false);
    }
  }

  return (
    <Dialog isOpen title={`${label} activity`} initialFocusRef={cancel} onClose={() => { if (!sending) close(); }}>
      {sending ? <p role="status">Applying correction…</p> : warning ? <p role="alert">{warning}</p> : (
        <>
          <p>{label === "Redo" ? "Reapply the recorded results." : "Undo only this action and its consequences."}</p>
          <ol>
            {actions?.map(action => action && (
              <li key={action.operationId}>Round {action.round} · #{action.version} · {describeEntry(action)}</li>
            ))}
          </ol>
        </>
      )}
      <div className="dialog-buttons">
        <Button ref={cancel} disabled={sending} onClick={close}>{warning ? "Close review" : "Cancel"}</Button>
        {!warning && preview && <Button variant="primary" disabled={busy || sending || held}
          onClick={submit}>Confirm {label.toLowerCase()}</Button>}
      </div>
    </Dialog>
  );
}
