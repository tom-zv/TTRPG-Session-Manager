import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { effectKey, type EffectOffer } from "shared/DTO/effects/library.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { useEffectWrite } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { targetCount } from "../HpEditor.js";
import { departedNotice, DraftRecovery, NOT_SENT_NOTICE, RecoveryButton } from "../DraftRecovery.js";
import { LostTargets, once } from "../PlayerActions/PlayerDraftParts.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { EffectList } from "./EffectList.js";
import { EffectRecipients } from "./EffectRecipients.js";
import { EffectReview, ExhaustionReview } from "./EffectReview.js";
import { settleSource, withSource } from "./sourceChange.js";
import { memberLabel, pickedName, usePickerLibrary, type Board, type EffectPick } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

/** The value of the disabled source option, so the DOM keeps no ID of a source that left. */
const LOST_SOURCE = "unavailable";

type Props = {
  board: Board;
  targets: CombatTargets;
  /** Sets the draft aside, where a board has a place to keep it. */
  aside?: ReactNode;
};
export const isExhaustion = (pick?: EffectPick) => !!pick?.condition && pick.custom?.conditions?.[0]?.name === "exhaustion";

export function StatusPicker({ board, targets, aside }: Props) {
  const { editor, setEditor, viewer, actors } = board;
  const { source, pick } = editor;
  const { draft, ids, members, actions, missing } = targets;
  const root = useRef<HTMLFieldSetElement>(null);
  const recipientsButton = useRef<HTMLButtonElement>(null);
  const choosing = !!draft?.was;
  useLayoutEffect(() => {
    // A field would open a phone's keyboard over the list.
    const field = root.current?.querySelector<HTMLElement>("[data-entry]");
    const review = root.current?.querySelector<HTMLElement>("[data-review]");
    (review ?? (window.matchMedia("(pointer: coarse)").matches ? undefined : field) ?? recipientsButton.current)?.focus({ preventScroll: true });
  }, []);
  // The choice of recipients closes on the button that says who they are.
  const chose = useRef(choosing);
  useLayoutEffect(() => {
    if (chose.current && !choosing && document.activeElement === document.body) recipientsButton.current?.focus();
    chose.current = choosing;
  }, [choosing]);
  const replacing = pick?.concentration === "replace";
  const lost = typeof source === "number" && !actors.some(m => m.instanceId === source);
  // Consent given for a source does not wait for it to come back.
  useEffect(() => {
    if (lost && replacing) setEditor(current => ({ ...current, pick: current.pick && { ...current.pick, concentration: undefined } }));
  }, [lost, replacing, setEditor]);
  // A refusal on a board that has not moved is not a version conflict: the next change to the draft
  // clears it, so Apply needs no trip through "Use current board".
  const failedWith = useRef<readonly [unknown, unknown, string]>(undefined);
  const idsKey = ids.join(",");
  const retryable = !!draft?.failed && !draft.unconfirmed && !targets.outdated && missing.length === 0;
  const { review: reviewDraft } = targets;
  useEffect(() => {
    if (!retryable) {
      failedWith.current = undefined;
      return;
    }
    const now = [pick, source, idsKey] as const;
    const before = failedWith.current;
    if (!before) failedWith.current = now;
    else if (before.some((value, i) => value !== now[i])) {
      failedWith.current = undefined;
      reviewDraft();
    }
  }, [retryable, pick, source, idsKey, reviewDraft]);
  if (!draft || !actions) return null;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const actor = actors.find(m => m.instanceId === source);
  const actorScope = JSON.stringify([viewer.userId, viewer.isGm, viewer.campaignId, source,
    actor?.templateId, actor?.controllerRevision, actor?.role]);
  // A replacement that does not name what it ends is for the board it was made on.
  const unnamed = targets.outdated && replacing && !pick?.replaces;
  const blocked = missing.length > 0 || draft.failed || unnamed;
  // A player takes the empty places off one by one, and reads nothing about who had them.
  const slots = !viewer.isGm && missing.length > 0;
  const disabled = targets.paused || !!blocked || lost || ids.length === 0 || ids.length > 500 || !!draft.pending;
  const label = (m: DnD5eEntity) => memberLabel(m, viewer.isGm);
  const names = recipients.map(label);
  const total = draft.listed?.length ?? names.length;
  return <fieldset ref={root} disabled={draft.pending} data-effect-picker className={styles.picker} aria-label="Effect targets"
    onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
    <div className={styles.context}>
      <h2>{choosing ? "Recipients" : pick ? "Review effect" : "Add effect"}</h2>
      <label className={styles.source}>Source <select aria-label="Effect source" value={lost ? LOST_SOURCE : source} onChange={event => {
        const next = event.target.value;
        setEditor(withSource(editor, next === "manual" || next === "environment" ? next : Number(next)));
      }}>
        {lost && <option disabled value={LOST_SOURCE}>Unavailable source</option>}
        <option value="manual">Manual</option>
        <option value="environment">Environment</option>
        {actors.map(m => <option key={m.instanceId} value={m.instanceId}>{label(m)}</option>)}
      </select></label>
      <span aria-hidden="true" className={styles.muted}>→</span>
      <button type="button" ref={recipientsButton} data-recipients aria-live="polite" aria-expanded={choosing}
        title={names.join(", ")} disabled={choosing && !ids.length}
        onClick={once(choosing ? targets.keepRecipients : targets.chooseRecipients)}>
        {/* Somebody is skipped, or it is for everyone it was offered for. */}
        {names.length < total ? `${names.length} of ${targetCount(total)}` : names.length === 1 ? names[0] : targetCount(names.length)}{" "}
        <span aria-hidden="true">›</span></button>
      {!choosing && <>
        {aside && <span className={styles.aside}>{aside}</span>}
        <button type="button" className={styles.link} onClick={targets.cancel}>Cancel</button>
      </>}
    </div>
    {lost && <p role="alert">Choose an available source.</p>}
    {ids.length > 500 && <p role="alert">Choose at most 500 targets.</p>}
    {slots && <LostTargets targets={targets} />}
    {(slots ? draft.failed : blocked) && !draft.pending && <div role="alert">
      {draft.failed && !draft.unconfirmed && pickedName(editor) && <span>{pickedName(editor)} was not applied. </span>}
      {missing.length && !slots ? departedNotice(targets, label)
        : draft.unconfirmed ? NO_ANSWER_NOTICE
        : draft.unsent ? NOT_SENT_NOTICE
        : draft.failed ? "Action failed. Review before retrying." : "Board changed. Review before applying."}{" "}
      {draft.unconfirmed && (slots || !missing.length) ? <DraftRecovery targets={targets} /> : <RecoveryButton onClick={once(() => {
        if (replacing) setEditor({ ...editor, pick: { ...pick!, concentration: undefined } });
        targets.review();
      })}>{missing.length && !slots ? "Remove unavailable" : "Use current board"}</RecoveryButton>}
    </div>}
    {choosing && <EffectRecipients board={board} targets={targets} />}
    <div hidden={choosing}>
      <Choice key={actorScope} actorScope={actorScope} board={board} targets={targets} actor={actor} recipients={recipients} disabled={disabled} />
    </div>
  </fieldset>;
}

/** The list, or the review of what was chosen from it, with what this source may use. */
function Choice({ board, targets, actor, recipients, disabled, actorScope }: Props & {
  actorScope: string; actor?: DnD5eEntity; recipients: DnD5eEntity[]; disabled: boolean;
}) {
  const { editor, setEditor } = board;
  const { pick, source } = editor;
  const read = usePickerLibrary(board, actor);
  const { settled, unread, library, suggested, loading, refresh } = read;
  const write = useEffectWrite(board.viewer);
  const back = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pick && back.current && document.activeElement === document.body) list.current?.focus({ preventScroll: true });
    back.current = !!pick;
  }, [pick]);
  const settling = settled && !!pick?.moved;
  useEffect(() => {
    if (settling) setEditor(latest => latest.source === source ? settleSource(latest, actorScope, suggested, library) : latest);
  }, [settling, setEditor, source, actorScope, suggested, library]);
  const choose = (next?: EffectPick) => setEditor({ ...editor, pick: next, again: undefined, unusable: undefined });
  if (!pick) return <div ref={list} tabIndex={-1} className={styles.list}>
    <EffectList board={board} targets={targets} actor={actor} recipients={recipients} read={read}
      choose={next => choose({ ...next, ...(next.installed && { actorScope }) })} />
  </div>;
  const common = { board, targets, pick, choose, back: () => choose(), recipients, disabled };
  if (isExhaustion(pick)) return <ExhaustionReview {...common} />;
  const leave = <button type="button" className={styles.link} onClick={once(() => choose())}>Back to library</button>;
  if ((pick.moved || pick.suggestion) && unread) return <>{leave}
    <p role="alert">Could not check what this source may use. {pickedName(editor)} is kept.{" "}
      <button type="button" onClick={refresh}>Try again</button></p></>;
  if (pick.moved) return <>{leave}<p role="status">Checking {pickedName(editor)} for this source…</p></>;
  const isPicked = (effect: EffectOffer) => !!pick.installed && effectKey(effect) === effectKey(pick.installed);
  const current = pick.suggestion ? suggested.find(({ effect }) => isPicked(effect)) : library.find(isPicked);
  if (pick.installed && (pick.actorScope !== actorScope || JSON.stringify(current) !== JSON.stringify(pick.suggestion ?? pick.installed))) {
    return <>{leave}{loading ? <p role="status">Checking access…</p> : <p role="alert">Effect or source changed. Choose again.</p>}</>;
  }
  return <EffectReview {...common} write={write} actor={actor} />;
}
