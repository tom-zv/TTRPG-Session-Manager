import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { PC_XP_THRESHOLDS } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { DETAILS_SECTIONS, PcBuildEditor, type BuildLeaveGuard, type DetailsSectionKey } from "../host/PcBuildEditor.js";
import { SheetHeaderBar } from "../PcSheetFrame.js";
import { PcCommandScope, useCommand } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { BuildLayoutContext, DetailsNav, ModeBar, StopEffectsContext, type StopEffect } from "./BuildShell.js";
import styles from "./BuildView.module.css";
import { LevelStop } from "./LevelStop.js";
import { LevelTrack, type LockedStop, type OpenStop } from "./LevelTrack.js";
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
 * The Build mode (design §4, §7, D1): a mode of the sheet. The sheet's header stays; one bar replaces
 * the tabs; the rail holds the track (the path) and, at its foot, Details (editing by hand); the main
 * area shows the open stop (Origin or the next level) or one Details section. Like the sheet, it fills
 * the reader edge to edge. One command gate for the stops and the GM's grant.
 */
export function BuildView(props: BuildViewProps) {
  return <PcCommandScope><BuildViewBody {...props} /></PcCommandScope>;
}

function BuildViewBody({ onClose, leaveGuard, onGuardedChange, onRetryChange, layout }: BuildViewProps) {
  const { sheet, context } = usePcSheetAdapter();
  const status = useBuildStatus();
  const grant = useCommand();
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
  // A Details section shown in the main area in place of the stop.
  const [section, setSection] = useState<DetailsSectionKey | null>(null);
  const [marked, setMarked] = useState<Partial<Record<DetailsSectionKey, boolean>>>({});
  const railRef = useRef<HTMLDivElement>(null);
  // The leave (Back to sheet, or one from outside) waiting on Details' question; a newer one replaces it.
  const leaving = useRef<object | null>(null);
  // Discard for a waiting leave closed Build already, so Back to sheet's own leave does not close it twice.
  const closedByDiscard = useRef(false);
  /**
   * Details closes. Its own Close, or Discard after its own Cancel, returns to the stop (X29), with
   * focus on the section's entry in the rail; Discard for a waiting leave closes Build as the leave asked.
   */
  const closeDetails = () => {
    if (leaving.current) {
      leaving.current = null;
      closedByDiscard.current = true;
      onClose();
      return;
    }
    const entry = railRef.current?.querySelector<HTMLElement>("nav [aria-current]");
    setSection(null);
    entry?.focus();
  };
  /** Asks Details about a leave, marking it as waiting until it goes on, stays or is withdrawn. */
  const askDetails = (ask: LeaveGuard, onLeave: () => void, onStay?: () => void) => {
    const token = {};
    leaving.current = token;
    closedByDiscard.current = false;
    // Only the leave still waiting is cleared: declining an older one must not clear a newer one.
    const settle = () => {
      if (leaving.current === token) leaving.current = null;
    };
    const withdraw = ask(() => {
      settle();
      onLeave();
    }, () => {
      settle();
      onStay?.();
    });
    return withdraw && (() => {
      settle();
      withdraw();
    });
  };
  const [stopEffects, setStopEffects] = useState<StopEffect[]>();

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
    return askDetails(ask, onLeave, onStay);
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
    // After Discard, closeDetails has already closed Build; a clean Details lets the leave go on at once.
    if (ask) {
      askDetails(ask, () => {
        if (!closedByDiscard.current) onClose();
        closedByDiscard.current = false;
      });
    } else onClose();
  };

  const canGrant = hasClass && nextLevel === undefined && canRun(context, "grantLevel") && status.total < PC_LIMITS.level;
  const grantLevel = status.total + 1;
  // The next level when nobody can take it yet: the GM's grant, or the XP it comes at.
  const locked: LockedStop | undefined = hasClass && nextLevel === undefined && status.total < PC_LIMITS.level ? {
    level: grantLevel,
    note: canGrant ? "Not granted yet"
      : sheet.build.advancement === "xp" ? `At ${PC_XP_THRESHOLDS[grantLevel - 1].toLocaleString()} XP` : "The GM grants it",
  } : undefined;

  const current: StopEffect[] = [
    { label: "Level", now: String(status.total) },
    { label: "Max HP", now: String(sheet.vitals.maxHp) },
  ];
  const showStop = section === null;
  const effects = showStop && stopEffects ? stopEffects : current;
  const chips = [
    ...(status.open > 0 ? [<Badge key="open" tone="accent">{status.open} open</Badge>] : []),
    ...(status.offPath > 0 ? [<Badge key="off" tone="warning">{status.offPath} off path</Badge>] : []),
  ];

  const stop = open === "level" && nextLevel !== undefined ? (canEdit
    ? <LevelStop key={sheet.entity.templateId} level={nextLevel} blocked={blocked} onPendingChange={onStopPending} />
    : <p className={styles.note}>Level {nextLevel} is available. Only someone who can edit this build can take it.</p>
  ) : canEdit
    ? <OriginStop key={sheet.entity.templateId} blocked={blocked} onPendingChange={onStopPending} />
    : <p className={styles.note}>Only someone who can edit this build can change its origin.</p>;

  return (
    <BuildLayoutContext.Provider value={layout}>
      <StopEffectsContext.Provider value={setStopEffects}>
        <article className={styles.view} data-layout={layout} aria-label={`${sheet.entity.name} build`}>
          <SheetHeaderBar
            nameAside={chips.length > 0 ? chips : undefined}
            actions={<>
              {canGrant && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={grant.locked}
                  loading={grant.pending}
                  onClick={() => {
                    setChosen(null);
                    setSection(null);
                    void grant.submit(
                      { kind: "grantLevel", level: grantLevel, expected: { play: sheet.revisions.play } },
                      { describe: () => `Level ${grantLevel} granted to ${sheet.entity.name}.` },
                    );
                  }}
                >
                  Grant level {grantLevel}
                </Button>
              )}
              <span className={styles.back}>
                <Button ref={backRef} size="sm" variant="ghost" disabled={stopPending} onClick={close}>Back to sheet</Button>
                {/* The discard question asked by Back to sheet (or a leave) opens under it (X21). */}
                <div ref={setPromptSlot} className={styles.promptSlot} />
              </span>
            </>}
          />
          <div className={styles.notice}><CommandNote command={grant} /></div>
          <ModeBar effects={effects} label={showStop && stopEffects ? "After this stop" : "Now"} />

          <div className={styles.panel}>
            <div ref={railRef} className={styles.rail}>
              <div className={styles.railTrack}>
                <h3 className={styles.railHeading}>Stops</h3>
                <LevelTrack
                  stops={[status.origin, ...status.stops]}
                  layout={layout}
                  open={showStop ? open : undefined}
                  originDone={sheet.build.background !== undefined && sheet.build.species !== undefined}
                  locked={locked}
                  onOpen={next => {
                    if (stopPending) return;
                    setChosen(next);
                    setSection(null);
                  }}
                />
              </div>
              {/* The Off the path list (step 09) goes here, above Details. Collapsing Details while a
                  section is shown brings back the open stop, as the track does. */}
              <DetailsNav
                entries={DETAILS_SECTIONS}
                current={section}
                marked={marked}
                onOpen={setSection}
                onCollapse={stopPending ? undefined : () => setSection(null)}
              />
            </div>
            <div className={styles.main}>
              {/* Both stay mounted: a stop's save in flight and Details' one draft outlive switching. */}
              <div className={styles.stopArea} hidden={!showStop}>{stop}</div>
              <PcBuildEditor
                onClose={closeDetails}
                leaveGuard={detailsGuard}
                onGuardedChange={setDetailsGuarded}
                details={{
                  onDirtyChange: setDetailsDirty,
                  onRetryChange,
                  saveLocked: stopPending,
                  leavePrompt: { slot: promptSlot, focus: backRef },
                  section,
                  onMarksChange: setMarked,
                }}
              />
            </div>
          </div>
        </article>
      </StopEffectsContext.Provider>
    </BuildLayoutContext.Provider>
  );
}
