import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { PC_XP_THRESHOLDS } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { PcBuildEditor, type BuildLeaveGuard } from "../host/PcBuildEditor.js";
import { PcCommandScope, useCommand } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import styles from "./BuildView.module.css";
import { LevelStop } from "./LevelStop.js";
import { LevelTrack, type OpenStop } from "./LevelTrack.js";
import { OriginStop } from "./OriginStop.js";
import { useBuildStatus } from "./useBuildStatus.js";

type BuildViewProps = {
  onClose: () => void;
  /** The host's leave guard: answered by Details, or declined while a stop's save is in flight. */
  leaveGuard?: BuildLeaveGuard;
  onGuardedChange?: (guarded: boolean) => void;
  /** Whether Details offers its own Retry after a failed save or refresh; false once unmounted. */
  onRetryChange?: (offered: boolean) => void;
  layout: PcSheetLayout;
};

/**
 * The Build mode (design §4, D1): the track, the open stop (Origin or the next level) and Details (the
 * build editor), collapsed to its sections. One command gate for the stops and the GM's grant, as on
 * the sheet.
 */
export function BuildView(props: BuildViewProps) {
  return <PcCommandScope><BuildViewBody {...props} /></PcCommandScope>;
}

function BuildViewBody({ onClose, leaveGuard, onGuardedChange, onRetryChange, layout }: BuildViewProps) {
  const { sheet, context } = usePcSheetAdapter();
  const status = useBuildStatus();
  const grant = useCommand();
  const originHeadingId = useId();
  const detailsGuard = useRef<LeaveGuard>(null);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [detailsGuarded, setDetailsGuarded] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const stopSaving = useRef(false);
  // The discard question of a leave is drawn beside Back to sheet, and Keep editing returns there.
  const backRef = useRef<HTMLButtonElement>(null);
  const [promptSlot, setPromptSlot] = useState<HTMLDivElement | null>(null);
  // The stop the viewer opened from the track; otherwise the next level when one is available.
  const [chosen, setChosen] = useState<OpenStop | null>(null);

  const hasClass = sheet.build.classes.length > 0;
  // A character without a class takes Level 1 here (creation), so the stop is not gated on a class.
  const nextLevel = status.nextLevel;
  const canEdit = context.capabilities.editBuild;
  const open: OpenStop = chosen === "origin" || nextLevel === undefined ? "origin" : "level";
  const blocked = detailsDirty ? "Save or discard your changes under Details first." : undefined;

  // The stop's answers survive leaving on their own (LevelStop), so only Details asks; a stop's save
  // in flight declines without asking, as a Details save does. Details' withdraw function passes on.
  useImperativeHandle(leaveGuard, () => (onLeave, onStay) => {
    if (stopSaving.current) {
      onStay?.();
      return;
    }
    const ask = detailsGuard.current;
    if (!ask) {
      onLeave();
      return;
    }
    return ask(onLeave, onStay);
  });
  const guarded = detailsGuarded || stopPending;
  useEffect(() => {
    onGuardedChange?.(guarded);
  }, [onGuardedChange, guarded]);
  useEffect(() => () => onGuardedChange?.(false), [onGuardedChange]);
  const onStopPending = useCallback((pending: boolean) => {
    stopSaving.current = pending;
    setStopPending(pending);
  }, []);

  // Close with unsaved Details asks Details' own question; Discard closes the view.
  const close = () => {
    if (stopSaving.current) return;
    const ask = detailsGuard.current;
    if (ask) ask(onClose);
    else onClose();
  };

  const canGrant = hasClass && nextLevel === undefined && canRun(context, "grantLevel") && status.total < PC_LIMITS.level;
  const grantLevel = status.total + 1;
  const nothingNote = hasClass && nextLevel === undefined && status.total < PC_LIMITS.level && !canGrant
    ? sheet.build.advancement === "xp"
      ? `Level ${grantLevel} comes at ${PC_XP_THRESHOLDS[grantLevel - 1].toLocaleString()} XP.`
      : `The GM grants level ${grantLevel}.`
    : undefined;

  return (
    <div className={styles.view} data-layout={layout}>
      <header className={styles.header}>
        <h2 className={styles.title}>Build · {sheet.entity.name}</h2>
        <div className={styles.actions}>
          {canGrant && (
            <Button
              size="sm"
              variant="secondary"
              disabled={grant.locked}
              loading={grant.pending}
              onClick={() => {
                setChosen(null);
                void grant.submit(
                  { kind: "grantLevel", level: grantLevel, expected: { play: sheet.revisions.play } },
                  { describe: () => `Level ${grantLevel} granted to ${sheet.entity.name}.` },
                );
              }}
            >
              Grant level {grantLevel}
            </Button>
          )}
          <Button ref={backRef} size="sm" variant="ghost" disabled={stopPending} onClick={close}>Back to sheet</Button>
          <div ref={setPromptSlot} className={styles.promptSlot} />
        </div>
      </header>
      <CommandNote command={grant} />

      <LevelTrack
        stops={[status.origin, ...status.stops]}
        layout={layout}
        open={open}
        onOpen={stop => { if (!stopPending) setChosen(stop); }}
      />
      {nothingNote && <p className={styles.note}>{nothingNote}</p>}

      {open === "level" && nextLevel !== undefined && (canEdit ? (
        <LevelStop key={sheet.entity.templateId} level={nextLevel} blocked={blocked} onPendingChange={onStopPending} />
      ) : <p className={styles.note}>Level {nextLevel} is available. Only someone who can edit this build can take it.</p>)}
      {open === "origin" && (canEdit ? (
        <section className={styles.stop} aria-labelledby={originHeadingId}>
          <h3 id={originHeadingId} className={styles.stopHeading}>Origin</h3>
          <OriginStop key={sheet.entity.templateId} blocked={blocked} onPendingChange={onStopPending} />
        </section>
      ) : <p className={styles.note}>Only someone who can edit this build can change its origin.</p>)}

      <PcBuildEditor
        onClose={onClose}
        leaveGuard={detailsGuard}
        onGuardedChange={setDetailsGuarded}
        details={{
          onDirtyChange: setDetailsDirty, onRetryChange, saveLocked: stopPending, leavePrompt: { slot: promptSlot, focus: backRef },
        }}
      />
    </div>
  );
}
