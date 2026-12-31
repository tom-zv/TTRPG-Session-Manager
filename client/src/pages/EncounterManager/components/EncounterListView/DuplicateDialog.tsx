import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { DuplicateLine, EncounterDuplicateReview } from "shared/DTO/encounterDuplicate.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import DnD5eEncounterApi from "../../api/dnd5e/encounters/dnd5eEncounterApi.js";
import { useDuplicateDnD5eEncounter } from "../../api/dnd5e/encounters/query/useDnD5eEncounterMutations.js";
import type { usePendingDuplicate } from "../../api/dnd5e/encounters/query/usePendingDuplicate.js";
import { EncounterApiError } from "../../api/encounterApi.js";
import { encounterNameError } from "../../encounterName.js";
import { CheckList, CREATION_DIALOG_CLASS } from "../dnd5e/EncounterEditor/CreateEncounter/CreateEncounterForm.js";
import form from "../dnd5e/EncounterEditor/CreateEncounter/CreateEncounterForm.module.css";
import { timeText } from "../dnd5e/LiveEncounter/Console/scheduleText.js";
import styles from "./DuplicateDialog.module.css";

interface Props {
  source: { id: number; name: string };
  campaignId: number;
  duplicate: ReturnType<typeof usePendingDuplicate>;
  close: () => void;
  /** Opens an encounter and does nothing else there: the copy is complete. */
  onOpen: (id: number) => void;
}

/**
 * Copies an ended fight into a new setup. Every confirmation answers a fresh review of the lineup. Until a copy is
 * joined its receipt stays, and this shows that copy instead of a form.
 */
export function DuplicateDialog({ source, campaignId, duplicate, close, onOpen }: Props) {
  const { pending, remember, isSubmitting } = duplicate;
  const { sessionToken } = useAuth();
  const [session] = useState(sessionToken);
  const send = useDuplicateDnD5eEncounter();
  const nameRef = useRef<HTMLInputElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  // A receipt from before belongs to its own fight. Its name is a draft for no other.
  const [draft, setDraft] = useState(pending?.sourceId === source.id ? pending.name : undefined);
  const [facts, setFacts] = useState<EncounterDuplicateReview>();
  const [failure, setFailure] = useState("");
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const [wanted, setWanted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  /** The receipt of this dialog's own request. */
  const [own, setOwn] = useState<object>();
  // The answer settles the receipt a moment before `pending` shows it. Until then this is still the request it was, or
  // the recovery view would flash up with its button under a held Enter.
  const sending = busy || (!!pending && pending === own);
  const recovering = !!pending && !sending;
  const name = draft ?? `Copy of ${facts?.name ?? source.name}`;

  useEffect(() => {
    if (recovering) return;
    const abort = new AbortController();
    void DnD5eEncounterApi.reviewDuplicate(campaignId, source.id, session, abort.signal).then(next => {
      if (abort.signal.aborted) return;
      if (next.encounterId !== source.id || next.campaignId !== campaignId) throw new Error("The review does not match this fight.");
      setFacts(next);
    }).catch((reason: unknown) => {
      if (!abort.signal.aborted) setFailure(reason instanceof Error ? reason.message : "Could not check the fight.");
    });
    return () => abort.abort();
  }, [campaignId, source.id, session, attempt, recovering]);

  // A held Enter must neither confirm the next lineup unread nor cancel the draft.
  useLayoutEffect(() => {
    if (changed && !sending) notice.current?.focus();
  }, [changed, sending]);

  function readAgain() {
    setFacts(undefined);
    setFailure("");
    setAttempt(last => last + 1);
  }

  const blocked = facts?.blocked;
  const reminders = facts?.reminders.length ? facts.reminders : undefined;
  const includeReminders = wanted && !!reminders && !facts?.remindersBlocked;
  const ready = facts !== undefined && !blocked && !sending && session === sessionToken;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!facts || !ready) return;
    setDraft(name);
    const issue = encounterNameError(name);
    if (issue) return setError(issue);
    if (session !== localStorage.getItem("sessionToken")) return setError("Session changed. Reload the page.");
    const receipt = { sourceId: source.id, sourceName: facts.name, name: name.trim(), creating: true };
    if (pending || !remember(receipt)) return;
    nameRef.current?.focus();
    setOwn(receipt);
    setBusy(true);
    setError("");
    setChanged(false);
    try {
      const encounterId = await send.mutateAsync({ sourceId: source.id, campaignId, name: receipt.name, review: facts.review, includeReminders });
      if (remember({ ...receipt, creating: false, encounterId }, receipt) && active.current && session === localStorage.getItem("sessionToken")) {
        close();
        onOpen(encounterId);
      }
    } catch (reason) {
      if (reason instanceof EncounterApiError && reason.status < 500) {
        // Refused before anything was saved.
        if (!remember(null, receipt) || !active.current) return;
        if (reason.status === 409) {
          setChanged(true);
          readAgain();
        } else setError(reason.message);
        return;
      }
      // Without an answer the copy may exist. The mutation has the list read again, and the GM finds it there.
      remember({ ...receipt, creating: false }, receipt);
    } finally {
      setBusy(false);
    }
  }

  const title = `Duplicate ${recovering ? pending.sourceName : facts?.name ?? source.name}`;
  return <Dialog isOpen title={title} className={CREATION_DIALOG_CLASS} initialFocusRef={nameRef}
    onClose={() => { if (recovering || !isSubmitting()) close(); }}>
    {recovering ? <Recovery campaignId={campaignId} duplicate={duplicate} onOpen={id => { close(); onOpen(id); }} close={close} />
      : <form className={form.form} onSubmit={event => void submit(event)} noValidate>
        <NameField ref={nameRef} name={name} readOnly={sending} onChange={text => { setDraft(text); setError(""); }} />
        {changed && <p ref={notice} tabIndex={-1} role="alert">The fight changed. Check the lineup again.</p>}
        {facts ? <Lineup facts={facts} /> : !failure && <p role="status" className={styles.said}>Checking the lineup…</p>}
        {reminders && facts && <>
          <label className={form.party}>
            <input type="checkbox" checked={includeReminders} disabled={sending || !!facts.remindersBlocked}
              onChange={event => setWanted(event.target.checked)} />
            <span>Bring planned reminders ({reminders.length})
              {facts.remindersBlocked && <small>{facts.remindersBlocked}</small>}</span>
          </label>
          <ul className={styles.reminders} aria-label="Planned reminders">{reminders.map((reminder, index) => <li key={index}>
            {timeText(reminder.round, reminder)}{reminder.repeat && " · Every round"} · {reminder.text}</li>)}</ul>
        </>}
        {blocked && <p role="alert">{blocked}</p>}
        {failure && <p role="alert">{failure}</p>}
        {error && <p role="alert">{error}</p>}
        {sending && <p role="status" className={styles.said}>Duplicating…</p>}
        <div className={form.actions}>
          <Button variant="ghost" onClick={close} disabled={sending}>Cancel</Button>
          {failure ? <Button onClick={() => { nameRef.current?.focus(); readAgain(); }}>Check again</Button>
            : <Button variant="primary" type="submit" className={form.submit} disabled={!ready}>Duplicate</Button>}
        </div>
      </form>}
  </Dialog>;
}

/** Its suggestion is selected when the dialog opens, so typing replaces it. */
function NameField({ ref, name, readOnly, onChange }: {
  ref: React.Ref<HTMLInputElement>; name: string; readOnly: boolean; onChange: (text: string) => void;
}) {
  const entered = useRef(false);
  return <label>Encounter name
    <input ref={ref} value={name} autoComplete="off" readOnly={readOnly} onChange={event => onChange(event.target.value)}
      onFocus={event => {
        if (!entered.current) event.target.select();
        entered.current = true;
      }} />
  </label>;
}

function Lineup({ facts: { field, reserve } }: { facts: EncounterDuplicateReview }) {
  return <>
    <div className={styles.lineup}>
      <Placement label="On the field" lines={field} />
      <Placement label="In reserve" lines={reserve} />
    </div>
    <p className={styles.said}>This is the lineup as the fight ended. Anyone who fell is back on the field.</p>
    <p className={styles.said}>Copied with today’s character sheets and campaign settings. HP changes, initiative, effects and notes stay behind.</p>
  </>;
}

function Placement({ label, lines }: { label: string; lines: DuplicateLine[] }) {
  const id = useId();
  if (!lines.length) return null;
  return <section aria-labelledby={id}>
    <h3 id={id}>{label} · {lines.reduce((sum, line) => sum + line.count, 0)}</h3>
    <ul>{lines.map(({ name, count }) => <li key={name}>{name}{count > 1 && ` × ${count}`}</li>)}</ul>
  </section>;
}

/** A copy that was sent for and not joined yet. */
function Recovery({ campaignId, duplicate: { pending, remember }, onOpen, close }: Omit<Props, "source">) {
  const first = useRef<HTMLButtonElement>(null);
  const waiting = pending?.creating;
  const id = pending?.encounterId;
  useLayoutEffect(() => { first.current?.focus(); }, [waiting, id]);
  if (!pending) return null;
  if (waiting) return <div className={form.form}>
    <p role="status">Duplicating {pending.sourceName}…</p>
    <Button ref={first} onClick={close}>Close</Button>
  </div>;
  if (id === undefined) return <CheckList campaignId={campaignId} name={pending.name} except={pending.sourceId}
    onOpen={rowId => { if (remember({ ...pending, encounterId: rowId })) onOpen(rowId); }} startOver={() => remember(null)} />;
  return <div className={form.form}>
    <p>Saved {pending.name} as encounter #{id}. It has not been opened yet.</p>
    <Button ref={first} onClick={() => onOpen(id)}>Open encounter #{id}</Button>
    <Button onClick={() => { if (remember(null)) close(); }}>Leave it in the list</Button>
  </div>;
}
