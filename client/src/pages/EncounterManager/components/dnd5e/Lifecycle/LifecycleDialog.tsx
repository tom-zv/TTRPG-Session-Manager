import { useEffect, useRef, useState } from "react";
import type { LifecycleAction, LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { inSession } from "src/api/campaignsApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import DnD5eEncounterApi from "../../../api/dnd5e/encounters/dnd5eEncounterApi.js";
import { EncounterApiError } from "../../../api/encounterApi.js";
import { useBoardHeld } from "../Shared/BoardHold.js";
import { LifecycleQuestion, lifecycleTitle, type LifecycleProblem } from "./LifecycleQuestion.js";
import styles from "./LifecycleQuestion.module.css";

interface Props {
  action: LifecycleAction;
  phase?: LifecycleReview["phase"];
  runId?: string | null;
  campaignId: number;
  encounterId: number;
  name: string;
  /** The round and the campaign are not in the review. Whoever asks knows them. */
  round?: number;
  /** Requests of players that the GM has not answered. */
  waiting?: number;
  campaign?: string;
  close: () => void;
  commit: (review: string) => Promise<"accepted" | "refused" | "unknown">;
  /** The run is being checked again after a changed board. The question stays; its answer waits. */
  checking?: boolean;
}

/** One mounted question per board visit and action. Only a fresh server read can enable another attempt. */
export function LifecycleDialog({ action, phase, runId, campaignId, encounterId, name, round, waiting, campaign, close, commit, checking }: Props) {
  const { sessionToken } = useAuth();
  const held = useBoardHeld();
  const [session] = useState(sessionToken);
  const cancel = useRef<HTMLButtonElement>(null);
  const [facts, setFacts] = useState<LifecycleReview>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [previous, setPrevious] = useState<{ facts: LifecycleReview; unknown: boolean }>();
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
    setPrevious({ facts, unknown: outcome === "unknown" });
    setSending(false);
    setFacts(undefined);
    setAttempt(n => n + 1);
  }

  const replaced = facts && ((phase !== undefined && phase !== facts.phase) || (runId !== undefined && runId !== facts.runId));
  // Only a review that differs says that something changed. Until it is read, a refusal has no reason yet.
  let problem: LifecycleProblem | undefined;
  if (previous?.unknown) problem = "unknown";
  else if (previous && facts && !replaced) problem = facts.review === previous.facts.review ? "refused"
    : facts.notesRevision !== previous.facts.notesRevision ? "notes" : "changed";
  else if (previous && failure) problem = "refused";
  const status = checking ? "Checking the current run…" : facts || failure || problem ? undefined : "Checking consequences…";
  return <Dialog isOpen hideHeader initialFocusRef={cancel} className={styles.dialog} onClose={() => { if (!sending) close(); }}
    title={lifecycleTitle(action, facts?.name ?? name)}>
    <LifecycleQuestion action={action} name={facts?.name ?? name} facts={facts} waiting={waiting} round={round} campaign={campaign}
      replaced={replaced} problem={problem} failure={failure} status={status} sending={sending} cancelRef={cancel}
      blocked={checking || held || session !== sessionToken}
      onCancel={close} onConfirm={() => void confirm()} onRetry={() => {
        // The button makes way for the answer, so the keyboard would be left nowhere.
        cancel.current?.focus();
        setFailure(undefined);
        setAttempt(n => n + 1);
      }} />
  </Dialog>;
}
