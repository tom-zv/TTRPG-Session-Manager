import { useCallback, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import { PC_XP_THRESHOLDS } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_LIMITS, pcOwnMaximum } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import type { LeaveGuard } from "../../../hooks/useCompendiumUrl.js";
import { canRun, usePcSheetAdapter, type PcSheetTab } from "../adapter.js";
import { StartingGear } from "../gear/StartingGear.js";
import { CommandNote } from "../CommandNote.js";
import { DETAILS_SECTIONS, DetailsDraftContext, PcBuildEditor, useDetailsDraft, type BuildLeaveGuard, type DetailsSectionKey } from "../host/PcBuildEditor.js";
import { SheetHeaderBar } from "../PcSheetFrame.js";
import { PcCommandScope, useCommand } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { BuildLayoutContext, DetailsNav, ModeBar, StopEffectsContext, StopFootnoteContext, type StopEffect } from "./BuildShell.js";
import { originDone, startsAtOrigin, stopKey, type StopKey } from "./buildStatus.js";
import styles from "./BuildView.module.css";
import { FinishedStop } from "./FinishedStop.js";
import { BuildPicksContext } from "./heldPicks.js";
import { LevelStop, openOnClassPicker } from "./LevelStop.js";
import { LevelTrack, type LockedStop, type OpenStop } from "./LevelTrack.js";
import { LooseEnds } from "./LooseEnds.js";
import { CustomChoicesList } from "./CustomChoicesList.js";
import { OriginStop } from "./OriginStop.js";
import { BuildStatusReader, type SheetBuildStatus } from "./BuildStatusScope.js";

/**
 * What holds a sheet that covers the page under it: a dialog, or a phone's full-screen sheet. There
 * Build takes focus and Escape, and gives focus back when it closes.
 */
export const SHEET_SCREEN_SELECTOR = '[role="dialog"], [data-sheet-screen]';

type BuildViewProps = {
  onClose: () => void;
  /** The host's leave guard: answered by Details, or declined while a stop's save is in flight. */
  leaveGuard?: BuildLeaveGuard;
  onGuardedChange?: (guarded: boolean) => void;
  /** Whether Details offers its own Retry after a failed save or refresh; false once unmounted. */
  onRetryChange?: (offered: boolean) => void;
  layout: PcSheetLayout;
  /** Leaves Build for a tab of the sheet (a loose end's link); the view closes first. */
  onOpenTab?: (tab: Extract<PcSheetTab, "spells" | "gear">) => void;
  /**
   * Whether the viewer may edit is not known yet (the sheet's watch is joining again, as after the
   * sheet moved between the pane and the dialog). The open stop stays, with Confirm waiting (X20).
   */
  editPending?: boolean;
};

/**
 * The Build mode (design §4, §7, D1): a mode of the sheet. The sheet's header stays; one bar replaces
 * the tabs; the rail holds the track (the path) and, at its foot, Details (editing by hand); the main
 * area shows the open stop (Origin or the next level) or one Details section. Like the sheet, it fills
 * the reader edge to edge. One command gate for the stops and the GM's grant.
 */
export function BuildView(props: BuildViewProps) {
  return <PcCommandScope><BuildStatusReader>{status => <BuildViewBody {...props} status={status} />}</BuildStatusReader></PcCommandScope>;
}

function BuildViewBody({ status, onClose, leaveGuard, onGuardedChange, onRetryChange, layout, onOpenTab, editPending = false }: BuildViewProps & { status: SheetBuildStatus }) {
  const { sheet, context } = usePcSheetAdapter();
  const grant = useCommand();
  const detailsGuard = useRef<LeaveGuard>(null);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [detailsGuarded, setDetailsGuarded] = useState(false);
  const [touched, setTouched] = useState<number[]>([]);
  const [drops, setDrops] = useState("");
  const [stopPending, setStopPending] = useState(false);
  const stopSaving = useRef(false);
  // The discard question of a leave is drawn beside Back to sheet, and Keep editing returns there.
  const backRef = useRef<HTMLButtonElement>(null);
  const [promptSlot, setPromptSlot] = useState<HTMLDivElement | null>(null);
  // The stop the viewer opened from the track; otherwise the next level when one is available, else
  // the first stop with something open, found once the status is read.
  const [chosen, setChosen] = useState<OpenStop | null>(null);
  const [landing, setLanding] = useState<OpenStop | null>(null);
  // A Details section shown in the main area in place of the stop.
  const localDraft = useDetailsDraft();
  const session = useContext(DetailsDraftContext) ?? localDraft;
  const { section, setSection } = session;
  const [marked, setMarked] = useState<Partial<Record<DetailsSectionKey, boolean>>>({});
  const railRef = useRef<HTMLDivElement>(null);
  // The leave (Back to sheet, or one from outside) waiting on Details' question; a newer one replaces it.
  const leaving = useRef<object | null>(null);
  // Discard for a waiting leave closed Build already, so Back to sheet's own leave does not close it twice.
  const closedByDiscard = useRef(false);
  // A leave waits only on unsaved Details: once those are stored, Details asks nothing and the leave is dropped.
  const onDetailsDirty = useCallback((dirty: boolean) => {
    if (!dirty) leaving.current = null;
    setDetailsDirty(dirty);
  }, []);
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
  // Decisions answered outside the standard whose standard chooser a mark's "Reset to standard" showed again; nothing
  // changes until a standard answer is saved, and clearing the stop's answers closes them.
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  // The decision a pick's "Change at level N" leads to.
  const [arrival, setArrival] = useState<string>();
  const arrived = useCallback(() => setArrival(undefined), []);

  const hasClass = sheet.build.classes.length > 0;
  // A character without a class takes Level 1 here (creation), so the stop is not gated on a class.
  const nextLevel = status.nextLevel;
  // While the capability is only unknown, the stop stays mounted with Confirm waiting (X20).
  const canEdit = context.capabilities.editBuild || editPending;
  const trackStops = [status.origin, ...status.stops];
  const stopKeys = new Set(trackStops.flatMap(stop => stopKey(stop) ?? []));
  if (landing === null && !status.loading) {
    const first = trackStops.flatMap(stop => stopKey(stop) ?? []).find(key => status.decisions.some(decision => decision.stop === key));
    setLanding(first ?? "origin");
  }
  const valid = (stop: OpenStop | null): stop is OpenStop =>
    stop !== null && (stop === "level" ? nextLevel !== undefined : stopKeys.has(stop));
  // A new character starts on Origin; its Confirm goes on to Level 1 (O3).
  const originFirst = startsAtOrigin(sheet.build);
  const open: OpenStop = valid(chosen) ? chosen : originFirst ? "origin" : nextLevel !== undefined ? "level" : valid(landing) ? landing : "origin";
  const blocked = detailsDirty ? "Save or discard your changes under Details first."
    : !context.capabilities.editBuild ? "Reconnecting to the sheet…" : undefined;
  const openCounts: Partial<Record<StopKey, number>> = {};
  for (const decision of status.decisions) openCounts[decision.stop] = (openCounts[decision.stop] ?? 0) + 1;
  const offCounts: Partial<Record<StopKey, number>> = {};
  for (const mark of status.marks) offCounts[mark.stop] = (offCounts[mark.stop] ?? 0) + 1;
  const showStopOf = (target: StopKey) => {
    if (stopPending) return;
    setChosen(target);
    setSection(null);
  };

  const picks = {
    answered: status.answered,
    go: (target: StopKey, decision: string) => {
      if (stopPending) return;
      setArrival(decision);
      showStopOf(target);
    },
  };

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

  // Close with unsaved Details asks Details' own question; Discard closes the view. `then` follows the
  // close, as a loose end's tab does.
  const close = (then?: () => void) => {
    if (stopSaving.current) return;
    const ask = detailsGuard.current;
    // After Discard, closeDetails has already closed Build; a clean Details lets the leave go on at once.
    if (ask) {
      askDetails(ask, () => {
        if (!closedByDiscard.current) onClose();
        closedByDiscard.current = false;
        then?.();
      });
    } else {
      onClose();
      then?.();
    }
  };

  useEffect(() => {
    const back = backRef.current;
    const screen = back?.closest<HTMLElement>(SHEET_SCREEN_SELECTOR);
    if (!screen || !back) return;
    back.focus();
    // Listen within the sheet. Escape in a portal still belongs to the nested dialog.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (!(event.target instanceof Element) || event.target.closest(SHEET_SCREEN_SELECTOR) !== screen) return;
      event.preventDefault();
      event.stopPropagation();
      back.click();
    };
    screen.addEventListener("keydown", escape);
    return () => screen.removeEventListener("keydown", escape);
  }, []);

  const canGrant = hasClass && nextLevel === undefined && canRun(context, "grantLevel") && status.total < PC_LIMITS.level;
  const grantLevel = status.total + 1;
  // The next level when nobody can take it yet: the GM's grant, or the XP it comes at.
  const locked: LockedStop | undefined = hasClass && nextLevel === undefined && status.total < PC_LIMITS.level ? {
    level: grantLevel,
    note: canGrant ? "Not granted yet"
      : sheet.build.advancement === "xp" ? `At ${PC_XP_THRESHOLDS[grantLevel - 1].toLocaleString()} XP` : "The GM grants it",
  } : undefined;

  const current: StopEffect[] = [
    // No level number until Level 1 is confirmed with a class.
    ...(hasClass ? [{ label: "Level", now: String(status.total) }] : []),
    { label: "Max HP", now: String(pcOwnMaximum(sheet.vitals)) },
  ];
  const showStop = section === null;
  const effects = showStop && stopEffects ? stopEffects : current;
  const chips = [
    ...(status.open > 0 ? [<Badge key="open" tone="accent">{status.open} open</Badge>] : []),
    ...(status.custom > 0 ? [<Badge key="off" tone="warning">{status.custom} custom</Badge>] : []),
  ];

  const finished = open !== "level" && open !== "origin"
    ? status.stops.find((candidate): candidate is Extract<typeof candidate, { kind: "recorded" }> => stopKey(candidate) === open)
    : undefined;
  // The starting gear is said where the character starts: Origin and Level 1, not at every stop after.
  const startsHere = open === "origin" || (open === "level" && nextLevel === 1) || (finished?.kind === "recorded" && finished.level === 1);
  const changes = canEdit ? { touch: setTouched, report: setDrops } : undefined;
  const findingStop = !chosen && !landing && status.loading && !originFirst && nextLevel === undefined;
  let stop;
  if (findingStop) {
    stop = <p role="status">Checking choices…</p>;
  } else if (open === "level" && nextLevel !== undefined) {
    stop = canEdit
      ? <LevelStop key={sheet.entity.templateId} level={nextLevel}
          earlierOrigin={status.decisions.filter(row => row.kind === "origin" && (row.row === "languages" || row.row === "scores")).map(row => row.label)}
          onOrigin={() => showStopOf("origin")} blocked={blocked} onPendingChange={onStopPending} />
      : <p className={styles.note}>Level {nextLevel} is available. Only someone who can edit this build can take it.</p>;
  } else if (finished) {
    stop = <FinishedStop changes={changes} key={`${sheet.entity.templateId}:${open}`} stop={finished} status={status} blocked={canEdit ? blocked : "Only someone who can edit this build can answer here."} onPendingChange={onStopPending}
      reopened={reopened} onSettled={() => setReopened(new Set())} arrival={arrival} onArrived={arrived} />;
  } else {
    stop = canEdit
      ? <OriginStop changes={changes} key={sheet.entity.templateId} blocked={blocked} open={[...status.decisions, ...status.setAside.filter(decision => reopened.has(decision.key))].filter(decision => decision.stop === "origin")}
        answered={status.answered.filter(entry => entry.stop === "origin")}
        reopened={reopened} onSettled={() => setReopened(new Set())} onPendingChange={onStopPending}
        onConfirmed={hasClass ? undefined : () => {
          // Level 1 opens with the class picker, as it does after creation.
          openOnClassPicker(sheet.entity.templateId);
          setChosen("level");
        }} />
      : <p className={styles.note}>Only someone who can edit this build can change its origin.</p>;
  }

  /* Below Details in the rail; on a phone, below the stop, where the page scrolls to it. */
  const customChoicesList = canEdit && (
    <CustomChoicesList
      status={status}
      blocked={blocked}
      onShow={showStopOf}
      onReopen={(decision, target) => {
        setReopened(current => new Set([...current, decision]));
        showStopOf(target);
      }}
    />
  );

  return (
    <BuildLayoutContext.Provider value={layout}>
      <StopFootnoteContext.Provider value={<LooseEnds gear={startsHere} onOpenTab={onOpenTab && (tab => close(() => onOpenTab(tab)))} />}>
      <StopEffectsContext.Provider value={setStopEffects}>
        {canEdit && <StartingGear key={sheet.entity.templateId} afterFirstLevel />}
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
                <Button ref={backRef} size="sm" variant="ghost" disabled={stopPending} onClick={() => close()}>Back to sheet</Button>
                {/* The discard question asked by Back to sheet (or a leave) opens under it (X21). */}
                <div ref={setPromptSlot} className={styles.promptSlot} />
              </span>
            </>}
          />
          <div className={styles.notice}>
            <CommandNote command={grant} />
            {drops && (
              <p role="status" className={styles.note}>
                {drops} <Button size="sm" variant="ghost" onClick={() => setDrops("")}>Dismiss</Button>
              </p>
            )}
          </div>
          <ModeBar effects={effects} label={showStop && stopEffects ? "After this stop" : "Now"} />

          <div className={styles.panel}>
            <div ref={railRef} className={styles.rail}>
              <div className={styles.railTrack}>
                <h3 className={styles.railHeading}>Stops</h3>
                <LevelTrack
                  stops={trackStops}
                  touched={showStop ? touched : []}
                  openCounts={openCounts}
                  offCounts={offCounts}
                  layout={layout}
                  open={showStop && !findingStop ? open : undefined}
                  originDone={originDone(sheet.build, status)}
                  locked={locked}
                  onOpen={next => {
                    if (stopPending) return;
                    setChosen(next);
                    setSection(null);
                  }}
                />
              </div>
              {/* Collapsing Details while a section is shown brings back the open stop, as the track does. */}
              <DetailsNav
                entries={DETAILS_SECTIONS}
                current={section}
                marked={marked}
                onOpen={setSection}
                onCollapse={stopPending ? undefined : () => setSection(null)}
              />
              {layout !== "compact" && customChoicesList}
            </div>
            <div className={styles.main}>
              {/* Both stay mounted: a stop's save in flight and Details' one draft outlive switching. */}
              <div className={styles.stopArea} hidden={!showStop}>
                <BuildPicksContext.Provider value={canEdit ? picks : null}>{stop}</BuildPicksContext.Provider>
              </div>
              <PcBuildEditor
                onClose={closeDetails}
                leaveGuard={detailsGuard}
                onGuardedChange={setDetailsGuarded}
                details={{
                  onDirtyChange: onDetailsDirty,
                  onRetryChange,
                  saveLocked: stopPending,
                  leavePrompt: { slot: promptSlot, focus: backRef },
                  session,
                  onMarksChange: setMarked,
                }}
              />
              {layout === "compact" && customChoicesList}
            </div>
          </div>
        </article>
      </StopEffectsContext.Provider>
      </StopFootnoteContext.Provider>
    </BuildLayoutContext.Provider>
  );
}
