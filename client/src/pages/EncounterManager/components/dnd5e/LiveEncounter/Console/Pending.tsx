import { useContext, useEffect, useRef, useState } from "react";
import { FiShield } from "react-icons/fi";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { lostText } from "../useTurnReview.js";
import { EffectsLinkContext } from "./effectsLink.js";
import { ReminderPanel, ReminderRow } from "./ReminderParts.js";
import { SaveList } from "./SaveList.js";
import { outcomeOf } from "./saveOutcome.js";
import { EffectBoard } from "../../Shared/Effects/useEffectPicker.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { once } from "../../Shared/PlayerActions/PlayerDraftParts.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import reminderStyles from "./Schedule.module.css";
import styles from "../TurnDock.module.css";
import { useBoardHeld } from "../../Shared/BoardHold.js";

export function Pending({ controller, disabled }: { controller: LiveEncounterController; disabled?: boolean }) {
  return controller.isGm ? <GmPending controller={controller} disabled={disabled} /> : <PlayerPending controller={controller} />;
}

/** Saves and private reminders that wait for the GM. Settling one leaves the turn and every other one alone. */
function GmPending({ controller, disabled }: { controller: LiveEncounterController; disabled?: boolean }) {
  const close = useContext(ToolClose);
  const leadsBack = useContext(EffectsLinkContext)?.leadsBack;
  const held = useBoardHeld();
  const { saves, pendingSaves, movedNote, handleNextTurn, nextTurnDisabled, dueReminders, board, changeSchedule } = controller;
  const { rows, marks, save } = pendingSaves;
  const [sending, setSending] = useState<string>();
  const [problem, setProblem] = useState<{ id: string; unanswered: boolean }>();
  const closeButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const upcoming = saves.rows.length - rows.length;
  const total = rows.length + dueReminders.length;
  // Disconnected, no save is listed, though the board last read may hold some.
  const savesHidden = disabled && !!board?.effects?.pending.length;
  async function done(id: string) {
    if (sending) return;
    setSending(id);
    setProblem(undefined);
    const result = await changeSchedule({ type: "done", dueId: id });
    setSending(undefined);
    if (result === "accepted") closeButton.current?.focus({ preventScroll: true });
    else setProblem({ id, unanswered: result === "unanswered" });
  }
  const wasSaving = useRef(pendingSaves.sending);
  useEffect(() => {
    // The rows that were saved are gone, and the button that saved them has nothing left to do.
    if (wasSaving.current && !pendingSaves.sending && (document.activeElement === document.body || document.activeElement?.matches(":disabled"))) {
      (saveButton.current?.disabled === false ? saveButton : closeButton).current?.focus({ preventScroll: true });
    }
    wasSaving.current = pendingSaves.sending;
  }, [pendingSaves.sending]);
  const outcome = outcomeOf(useContext(EffectBoard), rows, marks.answers, board?.settings.automation.concentrationLoss !== false);
  const { resolutions, later, open, invalid, gone } = outcome;
  const left = open.filter(({ key }) => !gone.has(key)).length;
  const answered = resolutions.length + later.length, tooMany = answered > PC_LIMITS.entries;
  // A lost answer matters only while the board still shows the reminder.
  const failed = problem && dueReminders.some(item => item.id === problem.id) ? problem : undefined;
  return <ReminderPanel title={`Pending${!rows.length && total > 1 ? ` · ${total}` : ""}`} rows={total > 2 ? "close" : undefined} saves={rows.length > 0} foot={<>
    <small aria-live="polite">{answered ? `${answered} answered · ${left} left open` : total > 0 && "Settling an item keeps the current turn."}</small>
    <button ref={closeButton} type="button" className={reminderStyles.secondary} onClick={close}>{leadsBack ? "Back to Effects" : "Close"}</button>
    {rows.length > 0 && <button ref={saveButton} type="button" className={reminderStyles.primary} disabled={disabled || held || marks.busy || invalid || tooMany || !answered}
      onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }} onClick={once(save)}>Save results</button>}
  </>}>
    {movedNote && <div role="status" className={reminderStyles.changed}>{movedNote}</div>}
    {/* Saves are not known until the board is current again, so nothing is called empty. */}
    {disabled ? <p role="status" className={reminderStyles.empty}>The board cannot be changed right now.{savesHidden && " Saves show again once connected."}</p>
      : !total && <p className={reminderStyles.empty}>Nothing pending.</p>}
    {pendingSaves.problem && <div role="alert" className={reminderStyles.changed}>{pendingSaves.problem === "unanswered" ? NO_ANSWER_NOTICE
      : `Not saved. ${pendingSaves.kept ? "Your answers are still here" : "Not every answer fits the board any more"}. Check the board, then save again.`}</div>}
    {marks.lost > 0 && <div role="status" className={reminderStyles.changed}>{lostText(marks.lost)}</div>}
    {tooMany && <p role="alert" className={reminderStyles.warn}>Choose at most {PC_LIMITS.entries} saves.</p>}
    {failed && <div role="alert" className={reminderStyles.changed}>{failed.unanswered ? NO_ANSWER_NOTICE : "Not cleared. Check the board and try again."}</div>}
    <SaveList rows={rows} marks={marks} outcome={outcome} />
    {upcoming > 0 && <div className={reminderStyles.event}>
      <span className={`${reminderStyles.bell} ${reminderStyles.soon}`}><FiShield aria-hidden="true" /></span>
      <div className={reminderStyles.copy}><p>{upcoming} {upcoming === 1 ? "save" : "saves"} at the end of this turn</p>
        <div className={reminderStyles.dest}>Not due yet. {upcoming === 1 ? "It comes" : "They come"} up with the next turn.</div></div>
      <button type="button" className={reminderStyles.secondary} disabled={nextTurnDisabled} onClick={handleNextTurn.request}>Review turn end</button>
    </div>}
    {board && dueReminders.map(item => <ReminderRow key={item.id} item={item} board={board} link={item.id}>
      <button type="button" className={reminderStyles.secondary} disabled={disabled || held || !!sending} aria-label={`Done · ${item.text}`}
        onClick={() => void done(item.id)}>Done</button>
    </ReminderRow>)}
  </ReminderPanel>;
}

function PlayerPending({ controller }: { controller: LiveEncounterController }) {
  const { saves, handleNextTurn, nextTurnDisabled, canEndTurn } = controller;
  const stored = saves.stored.length > 0;
  const projected = saves.rows.some(row => row.projected);
  return <div className={styles.checks}>
    <div className={styles.line}>
      {stored && <Button size="sm" disabled={saves.busy} onClick={saves.open}>Resolve saves</Button>}
      {projected && (canEndTurn
        ? <Button size="sm" disabled={nextTurnDisabled} onClick={handleNextTurn.request}>Review turn end</Button>
        : <span>Turn-end saves can be settled when the turn advances.</span>)}
    </div>
    {!saves.rows.length && <p>No pending saves</p>}
    {saves.rows.map(({ prompt, key, label, projected, rule }) => <p key={key}>
      <strong>{projected ? "Turn end" : prompt.status === "deferred" ? "Deferred" : "Due"}</strong>
      {" · "}{label} · {rule}
    </p>)}
  </div>;
}
