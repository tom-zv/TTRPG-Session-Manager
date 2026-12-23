import { useEffect, useRef, useState } from "react";
import type { LifecycleAction, LifecycleReview, LifecycleVitals } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { inSession } from "src/api/campaignsApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import DnD5eEncounterApi from "../../../api/dnd5e/encounters/dnd5eEncounterApi.js";
import { EncounterApiError } from "../../../api/encounterApi.js";
import styles from "./LifecycleDialog.module.css";
import { useBoardHeld } from "../Shared/BoardHold.js";

const labels = { endCombat: "End combat", resetEncounter: "Reset to setup", deleteEncounter: "Delete encounter" };

function vitals(v: LifecycleVitals) {
  return [`${v.currentHp}/${v.maxHp} HP`, `${v.tempHp} temp`, `exhaustion ${v.exhaustion}`,
    ...v.conditions.map(c => c.name)].join(" · ");
}

function Consequences({ facts }: { facts: LifecycleReview }) {
  const { action, phase, sheets, selected, encounterId } = facts;
  const end = action === "endCombat";
  const reset = action === "resetEncounter";
  const current = selected?.id === encounterId;
  return <>
    <p>{!selected || (current && !end) ? "Players will wait for the next combat."
      : current ? "Players keep this final board, read-only."
      : <>Players stay on <strong>{selected.name}</strong>.</>}</p>
    {sheets.length > 0 ? <details>
      <summary>{sheets.length} PC {sheets.length === 1 ? "sheet" : "sheets"} · {reset ? "Keep stored vitals" : "Save final vitals"}</summary>
      {sheets.map(sheet => <div key={sheet.entityId} className={styles.sheet}>
        <strong>{sheet.name}</strong>
        <span>Stored · {vitals(sheet.stored)}</span>
        <span>{reset ? "Discard" : "Save"} · {vitals(sheet.live)}</span>
      </div>)}
    </details> : <p>No PC sheets change.</p>}
    {end ? <p>The final roster locks and appears in Past fights. You can still inspect it, save GM notes and review Activity and statistics.
      Live Undo, Redo and rewind close. You cannot resume this fight.</p>
      : <>
        {reset ? <p>Keep the current lineup, groups, placements, settings and saved GM notes. Return Grave members,
          restore NPC HP and use stored PC vitals. Clear initiative scores, effects and turn progress.</p>
          : <p>Remove this encounter, its settings and GM notes. Library entries stay available.</p>}
        {phase !== "setup" && <p>{phase === "ended" ? "Remove this fight from Past fights. " : ""}
          Erase Activity, combat log and results. Spent resources stay spent.</p>}
        <strong>This cannot be undone.</strong>
      </>}
  </>;
}

interface Props {
  action: LifecycleAction;
  phase?: LifecycleReview["phase"];
  runId?: string | null;
  campaignId: number;
  encounterId: number;
  name: string;
  close: () => void;
  commit: (review: string) => Promise<"accepted" | "refused" | "unknown">;
  /** The run is being checked again after a changed board. The question stays; its answer waits. */
  checking?: boolean;
}

/** One mounted question per board visit and action. Only a fresh server read can enable another attempt. */
export function LifecycleDialog({ action, phase, runId, campaignId, encounterId, name, close, commit, checking }: Props) {
  const { sessionToken } = useAuth();
  const held = useBoardHeld();
  const [session] = useState(sessionToken);
  const cancel = useRef<HTMLButtonElement>(null);
  const [facts, setFacts] = useState<LifecycleReview>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [previous, setPrevious] = useState<{ review: string; unknown: boolean }>();
  useEffect(() => {
    const abort = new AbortController();
    void DnD5eEncounterApi.review(campaignId, encounterId, action, session, abort.signal).then(next => {
      if (abort.signal.aborted) return;
      if (next.encounterId !== encounterId || next.campaignId !== campaignId || next.action !== action) {
        throw new Error("The review does not match this encounter.");
      }
      setFacts(next);
    }).catch((error: unknown) => {
      if (!abort.signal.aborted) setFailure(error instanceof Error ? error.message : "Could not check the encounter.");
    });
    return () => abort.abort();
  }, [action, campaignId, encounterId, session, attempt]);

  useEffect(() => {
    if (previous) cancel.current?.focus();
  }, [previous]);

  async function confirm() {
    if (!facts || held || sending || session !== sessionToken) return;
    setSending(true);
    let outcome;
    try {
      outcome = await inSession(session, () => commit(facts.review));
    } catch (error) {
      outcome = error instanceof EncounterApiError && error.status < 500 ? "refused" : "unknown";
    }
    if (outcome === "accepted") {
      close();
      return;
    }
    setPrevious({ review: facts.review, unknown: outcome === "unknown" });
    setSending(false);
    setFacts(undefined);
    setAttempt(n => n + 1);
  }

  const replaced = facts && ((phase !== undefined && phase !== facts.phase) || (runId !== undefined && runId !== facts.runId));
  const label = labels[action];
  return <Dialog isOpen initialFocusRef={cancel} className={styles.dialog} onClose={() => { if (!sending) close(); }}
    title={`${label} · ${facts?.name ?? name}?`}>
    <div className={styles.body}>
      {replaced && <p role="alert">The board has changed. Reopen it to review this fight.</p>}
      {previous && <p role="alert">{previous.unknown
        ? facts ? "No reply. Check the latest details before trying again." : "No reply. Checking what happened."
        :
        facts && facts.review !== previous.review ? "Consequences changed. Review the new details." : "Action refused. Check the details before trying again."}</p>}
      {checking && <p role="status">Checking the current run…</p>}
      {failure ? <p role="alert">{failure}</p> : facts ? <Consequences facts={facts} /> : <p role="status">Checking consequences…</p>}
    </div>
    <div className="dialog-buttons">
      <Button ref={cancel} disabled={sending} onClick={close}>Cancel</Button>
      {failure ? <Button onClick={() => { setFailure(undefined); setAttempt(n => n + 1); }}>Check again</Button>
        : <Button variant="danger" disabled={!facts || replaced || checking || held || sending || session !== sessionToken} loading={sending}
            onClick={() => void confirm()}>{label}</Button>}
    </div>
  </Dialog>;
}
