import { useContext, useRef, useState } from "react";
import type { EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { calcMod, formatSignedValue } from "../../Shared/dnd5eUtils.js";
import { memberLabel, shownEffectName } from "../../Shared/Effects/useEffectPicker.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { saveRule, type SaveRow } from "./SaveGrid.js";
import { ReminderPanel, ReminderRow } from "./ReminderParts.js";
import { SaveLine } from "./TurnReview.js";
import { ToolClose } from "../../Shared/toolClose.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import reminderStyles from "./Schedule.module.css";
import styles from "../TurnDock.module.css";
import { useBoardHeld } from "../../Shared/BoardHold.js";

export function saveRows(effects: EffectsState, due: PendingEffect[], members: DnD5eEntity[], gm: boolean,
  exact: (member: DnD5eEntity) => boolean, concentrationLoss?: boolean, sources: DnD5eEntity[] = members,
  viewer: EncounterViewer = { userId: undefined, isGm: gm }): SaveRow[] {
  const actors = new Map(members.map(m => [m.instanceId, m]));
  const stored = new Set(effects.pending.map(p => p.id));
  const apps = new Map(effects.applications.map(app => [app.id, shownEffectName(viewer, sources, app)]));
  // The identity keeps the stored name: revealing a source changes what is shown, not which check this is.
  const storedApps = new Map(effects.applications.map(app => [app.id, app.snapshot.name]));
  const checks = [...effects.pending, ...due.filter(p => !stored.has(p.id))];
  return checks.flatMap(prompt => {
    const member = actors.get(prompt.instanceId);
    if (!member) return [];
    const { applicationId, id, save } = prompt;
    const name = applicationId === 0 ? "Manual concentration" : `${apps.get(applicationId) ?? "Application"} · #${applicationId}`;
    const who = memberLabel(member, gm);
    const label = `${who} · ${name} · check #${id}`;
    const storedLabel = `${who} · ${applicationId === 0 ? name : `${storedApps.get(applicationId) ?? "Application"} · #${applicationId}`} · check #${id}`;
    const score = member.abilityScores?.[save.ability];
    const value = member.saves?.[save.ability] ?? (Number.isFinite(score) ? calcMod(score) : undefined);
    const modifier = exact(member) && value !== undefined ? formatSignedValue(value) : undefined;
    const projected = !stored.has(id);
    // Projected IDs can be reused for a different recipient after an intervening edit.
    const rule = saveRule(prompt, concentrationLoss);
    const identity = JSON.stringify([prompt, projected, member.controllerRevision, storedLabel, modifier, rule]);
    return [{ prompt, label, identity, projected, modifier, rule }];
  }).sort((a, b) => priority(a) - priority(b));
}

function priority({ prompt }: SaveRow) {
  return prompt.status === "deferred" ? 2 : prompt.reason === "concentration" ? 0 : 1;
}

export function Pending({ controller, disabled }: { controller: LiveEncounterController; disabled?: boolean }) {
  return controller.isGm ? <GmPending controller={controller} disabled={disabled} /> : <PlayerPending controller={controller} />;
}

/** Saves and private reminders that wait for the GM. Settling one leaves the turn and every other one alone. */
function GmPending({ controller, disabled }: { controller: LiveEncounterController; disabled?: boolean }) {
  const close = useContext(ToolClose);
  const held = useBoardHeld();
  const { saves, handleNextTurn, nextTurnDisabled, dueReminders, board, changeSchedule } = controller;
  const [sending, setSending] = useState<string>();
  const [problem, setProblem] = useState<{ id: string; unanswered: boolean }>();
  const closeButton = useRef<HTMLButtonElement>(null);
  const total = saves.rows.length + dueReminders.length;
  // Disconnected, no save is listed, though the board last read may hold some or be about to.
  const savesHidden = disabled && !!board && (!!board.effects?.pending.length || pendingForTurn(board).length > 0);
  async function done(id: string) {
    if (sending) return;
    setSending(id);
    setProblem(undefined);
    const result = await changeSchedule({ type: "done", dueId: id });
    setSending(undefined);
    if (result === "accepted") closeButton.current?.focus({ preventScroll: true });
    else setProblem({ id, unanswered: result === "unanswered" });
  }
  // A lost answer matters only while the board still shows the reminder.
  const failed = problem && dueReminders.some(item => item.id === problem.id) ? problem : undefined;
  return <ReminderPanel title={`Pending${!saves.rows.length && total > 1 ? ` · ${total}` : ""}`} rows={total > 2 ? "close" : undefined} foot={<>
    <small>{total > 0 && "Settling an item keeps the current turn."}</small>
    {saves.rows.some(row => row.projected) && <button type="button" className={reminderStyles.secondary} disabled={nextTurnDisabled}
      onClick={handleNextTurn.request}>Review turn end</button>}
    {saves.rows.some(row => !row.projected) && <button type="button" className={reminderStyles.secondary} disabled={saves.busy}
      onClick={saves.open}>Resolve saves</button>}
    <button ref={closeButton} type="button" className={reminderStyles.secondary} onClick={close}>Close</button>
  </>}>
    {/* Saves are not known until the board is current again, so nothing is called empty. */}
    {disabled ? <p role="status" className={reminderStyles.empty}>The board cannot be changed right now.{savesHidden && " Saves show again once connected."}</p>
      : !total && <p className={reminderStyles.empty}>Nothing pending.</p>}
    {failed && <div role="alert" className={reminderStyles.changed}>{failed.unanswered ? NO_ANSWER_NOTICE : "Not cleared. Check the board and try again."}</div>}
    {saves.rows.map(row => <div key={row.identity} className={reminderStyles.event} data-save-group><SaveLine row={row} /></div>)}
    {board && dueReminders.map(item => <ReminderRow key={item.id} item={item} board={board} link={item.id}>
      <button type="button" className={reminderStyles.secondary} disabled={disabled || held || !!sending} aria-label={`Done · ${item.text}`}
        onClick={() => void done(item.id)}>Done</button>
    </ReminderRow>)}
  </ReminderPanel>;
}

function PlayerPending({ controller }: { controller: LiveEncounterController }) {
  const { saves, handleNextTurn, nextTurnDisabled, canEndTurn } = controller;
  const stored = saves.rows.some(row => !row.projected);
  const projected = saves.rows.some(row => row.projected);
  return <div className={styles.checks}>
    <div className={styles.line}>
      {stored && <Button size="sm" disabled={saves.busy} onClick={saves.open}>Resolve saves</Button>}
      {projected && (canEndTurn
        ? <Button size="sm" disabled={nextTurnDisabled} onClick={handleNextTurn.request}>Review turn end</Button>
        : <span>Turn-end saves can be settled when the turn advances.</span>)}
    </div>
    {!saves.rows.length && <p>No pending saves</p>}
    {saves.rows.map(({ prompt, label, projected, rule }) => <p key={prompt.id}>
      <strong>{projected ? "Turn end" : prompt.status === "deferred" ? "Deferred" : "Due"}</strong>
      {" · "}{label} · {rule}
    </p>)}
  </div>;
}
