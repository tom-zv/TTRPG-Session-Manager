import { Link, Navigate } from "react-router-dom";
import { TurnMarks } from "../Shared/TurnMarks.js";
import { boardReaction, LostUseNote } from "./boardReaction.js";
import { linkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { HeaderArt, HeaderShield } from "./HeaderArt.js";
import { encounterPaths } from "src/app/campaignSelection.js";
import { PlayerPreferences } from "./PlayerPreferences.js";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FiActivity, FiBookOpen, FiList, FiLock } from "react-icons/fi";
import { FiCrosshair, FiMaximize } from "react-icons/fi";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { usePartyAdditions } from "../Shared/Prep/usePartyAdditions.js";
import { Reserves } from "./Console/Reserves.js";
import { InspectorReferences } from "./InspectorReferences.js";
import { TurnAnnouncement, TurnDock } from "./TurnDock.js";
import { Overview } from "./Console/Overview.js";
import { PlayerSaves, SavesButton } from "./Console/PlayerSaves.js";
import { Pending } from "./Console/Pending.js";
import { PlayerProposals } from "./PlayerProposals.js";
import { ProposalUpdates, useProposals } from "../../../api/dnd5e/encounters/query/useProposals.js";
import { TurnReview } from "./Console/TurnReview.js";
import { ReminderCue } from "./Console/ReminderCue.js";
import { Schedule } from "./Console/Schedule.js";
import { NotesMark, ScheduleMark } from "./Console/DraftMarks.js";
import { TurnReminders } from "../Shared/Effects/TurnReminders.js";
import { Console } from "./Console/Console.js";
import { hasPlayerActivity, PlayerActivityProvider, usePlayerActivityState } from "./Console/PlayerActivity.js";
import { EncounterNotes } from "./Console/EncounterNotes.js";
import { EncounterStatsModal } from "../../Stats/EncounterStatsModal.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { GraveMove } from "../Shared/graveMove.js";
import { combatantName } from "../Shared/turnText.js";
import { GraveTool } from "./GraveTool.js";
import { MoveReview } from "./MoveReview.js";
import { useGraveDesk } from "./useGraveDesk.js";
import { EncounterLifecycle } from "../Lifecycle/EncounterLifecycle.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import styles from "./LiveEncounterView.module.css";
import linkStyles from "../Shared/SelectionLink.module.css";
import layoutStyles from "../../shared/EncounterLayout.module.css";
import { reopeningOn } from "../Shared/Effects/reopening.js";
import { draftKind, TargetBar } from "../Shared/TargetBar.js";
import { OpenMySheet, PlayerActions, PublicSummary } from "../Shared/PlayerActions/PlayerActions.js";
import { PlayerBar, useOutsideLeave, useSecondPress } from "../Shared/PlayerActions/PlayerDraftParts.js";
import { PlayerActionNotice, PlayerActionNoticeProvider } from "../Shared/PlayerActions/PlayerActionNotice.js";
import { CauseDialog } from "../Shared/Effects/CauseDialog.js";
import { StatusBadges, statusEntries } from "../Shared/Effects/StatusBadges.js";
import { type Board, EffectBoard, useEffectPicker } from "../Shared/Effects/useEffectPicker.js";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { CreatureReader } from "./CreatureReader/CreatureReader.js";
import { DnD5eEntityCard, PlayerDetails } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { MobilePlayerEncounterView } from "./MobilePlayerEncounterView.js";
import { BoardLabel, FinalRosterLabel, GmEndedStrip, PlayerEndedStrip } from "./EndedBoard.js";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import { handOnFocus } from "src/services/keyboard/handOnFocus.js";
import { useLocate } from "./useLocate.js";
import { UNCONFIRMED_ACTION } from "../../../hooks/useGenericLiveEncounter.js";
import type { PrepTools } from "./GmLiveEncounter.js";
import { QuickSheetPanel, type SheetPlace } from "./QuickSheet/QuickSheetPanel.js";
import { SheetLossNotice, useSheetLoss } from "./SheetLossNotice.js";
import { useLiveEncounterController, type LiveEncounterController, type LiveEncounterProps } from "./useLiveEncounterController.js";
import { BoardHoldNotice, BoardHoldProvider } from "../Shared/BoardHold.js";

type BoardProps = LiveEncounterProps & {
  /** A GM's setup, library and picker, from `GmLiveEncounter`. This file is in every player's download, so it must not import them. */
  prepTools?: PrepTools;
};

export const LiveEncounter: React.FC<BoardProps> = (props) => {
  const controller = useLiveEncounterController(props);
  return <BoardHoldProvider hold={controller.connectionLost || controller.unavailable || controller.encounterEnded ? undefined : controller.hold} heading={controller.headingRef}>
    <EncounterBoard {...props} controller={controller} />
  </BoardHoldProvider>;
};

function EncounterBoard({ controller, ...props }: BoardProps & { controller: LiveEncounterController }) {
  // The join has no run ID. Check its version against Activity before revealing the final roster.
  if (props.playerBoard?.history && props.playerBoard.runId !== undefined) {
    const { run, encounter, phase, isBootstrapping, runFailed, unavailable, encounterEnded } = controller;
    if (unavailable || controller.runDenied || encounterEnded || (!isBootstrapping && phase && phase !== "ended") ||
        (run && (run.runId !== props.playerBoard.runId || run.encounterId !== props.encounterId || run.phase !== "ended"))) {
      return <Navigate replace to={encounterPaths.campaign(props.campaignId) + `?past=1&removed=${props.encounterId}`} />;
    }
    if (runFailed) return <p role="alert">Could not check this fight. <button type="button" onClick={controller.refreshRun}>Retry</button></p>;
    if (!controller.hasDataError && (!run || isBootstrapping || run.version !== encounter?.version)) {
      return <p role="status">Checking past fight… {controller.reconnect && <button type="button" onClick={controller.reconnect}>Reconnect</button>}</p>;
    }
  }
  const updates = <ProposalUpdates syncs={controller.syncs} />;
  const wide = <WideBoard controller={controller} prepTools={props.prepTools} visitName={props.gmDetails?.name} onLibraryArrival={props.onLibraryArrival} />;
  return <>{updates}{controller.isPlayerBoard ? <PlayerActivityProvider controller={controller}>
    {typeof window.matchMedia === "function" ? <PlayerBoard controller={controller} /> : wide}
  </PlayerActivityProvider> : wide}</>;
}

function WideBoard(props: Omit<DesktopProps, "effectBoard">) {
  useSecondPress();
  return <DesktopEncounter {...props} effectBoard={useEffectPicker(props.controller)} />;
}

function PlayerBoard({ controller }: { controller: LiveEncounterController }) {
  const phone = usePlayerLayoutMode() === "mobile";
  useSecondPress();
  // Turning a phone changes the layout. What the player selected, opened and set aside lives above both.
  const board = useEffectPicker(controller, phone && (controller.quickSheetShown || !controller.sheetRoute.boardActive));
  return phone ? <MobilePlayerEncounterView controller={controller} effectBoard={board} />
    : <DesktopEncounter controller={controller} effectBoard={board} />;
}

/**
 * Focus for the GM's board: its heading when it opens, after a visit to another section, and when a
 * deletion removes the control that had focus.
 */
function useBoardFocus(
  shown: boolean,
  deleted: boolean,
  shell: React.RefObject<HTMLElement | null>,
  heading: React.RefObject<HTMLElement | null>,
) {
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!shown) {
      wasHidden.current = true;
      return;
    }
    // The page stops being inert only after this commit.
    const frame = requestAnimationFrame(() => {
      const returned = wasHidden.current;
      wasHidden.current = false;
      const active = document.activeElement;
      const lost = !active || active === document.body;
      if (!hasOpenModalDialog() && (lost || (returned && !shell.current?.contains(active)))) heading.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, deleted, shell, heading]);
}

/** The roster's one line for a failed Add party, with the reason the page line would have given. */
function partyFailure(said: string | null) {
  if (said === UNCONFIRMED_ACTION) return "No answer came, so it is unknown whether the party was added.";
  const reason = said?.replace(/^Action failed: /, "").replace(/\.$/, "");
  return reason ? `Party addition failed: ${reason}.` : "Party addition failed or was unconfirmed.";
}

type DesktopProps = {
  controller: LiveEncounterController;
  prepTools?: PrepTools;
  effectBoard: Board;
  /** The name the GM's visit was validated with. A deletion can come before there is a board to name. */
  visitName?: string;
  onLibraryArrival?: () => void;
};

const DesktopEncounter = ({ controller, prepTools, effectBoard, visitName, onLibraryArrival }: DesktopProps) => {
  const {
    system, campaignId, encounterId, isGm, onExit, currentUser,
    encounter, actions, phase, isPlayerBoard, isHistory, isRunning, encounterEnded,
    isBootstrapping, hasDataError, lifecycleError, connectionLost, reconnect, commandError, lastSendUnconfirmed,
    isWritable, canReset, canMutate, canControlEntity, canAdjustHpOf, hpDisplayForEntity, hideHpActions,
    visibleEntities, graveEntities, activeEntityName, deathAnnouncement,
    selectedEntity, selectedEntityId, selectedEntityIsRedacted, effectiveIsPinned,
    handleSelectEntity, handleTogglePin, canEndTurn, endTurnHeld, nextTurnDisabled, handleNextTurn,
    actionSource, sourceScope, sourceOptions, sourceKey, actingAs, setSourceOverride,
    quickSheet, sheetRoute, openQuickSheet, openQuickSheetPanel, quickSheetShown, quickSheetDock,
    headingRef, mySheetRef, setBoardAreaElement, setSidePanelElement,
    canViewStats, statsEncounterId, setStatsEncounterId, openStats,
    pickerBoard, pickerId, pickerParked, openPicker, closePicker, parkPicker,
    partyFailed, retryPartyLookup, retryPartySync, addingParty, missingPartyMembers, addPartyTitle, handleAddParty,
  } = controller;

  const gmBoard = isGm && !isPlayerBoard;
  const players = gmBoard && controller.selection?.status === "selected" ? controller.selection.encounter : undefined;
  const [focused, setFocused] = useState<string>();
  const focusMode = focused === controller.boardScope && isRunning && gmBoard && sheetRoute.boardActive;
  if (focused && !focusMode) setFocused(undefined);
  const reader = useRef<HTMLDivElement>(null);
  const places = useMemo(() => ({
    scope: controller.boardScope,
    cards: new Map<number, number>(),
    sheets: new Map<number, SheetPlace>(),
  }), [controller.boardScope]);
  useLayoutEffect(() => {
    const node = reader.current;
    if (!gmBoard || !node || selectedEntityId === undefined || quickSheetShown) return;
    node.scrollTop = places.cards.get(selectedEntityId) ?? 0;
  }, [gmBoard, places, selectedEntityId, quickSheetShown, isBootstrapping]);
  const sheetLoss = useSheetLoss({
    scope: controller.boardScope, admitted: isPlayerBoard && controller.sheetAdmitted, openable: quickSheet.openable,
    open: isPlayerBoard ? openQuickSheetPanel?.entity : undefined,
  });
  const forgetSheet = controller.forgetSheet;
  const refused = sheetLoss.refused;
  const onAccessLost = useCallback((instanceId: number) => { refused(instanceId); forgetSheet(instanceId); }, [refused, forgetSheet]);
  useEffect(() => {
    if (!isPlayerBoard || !controller.sheetAdmitted) return;
    const eligible = new Set(quickSheet.openable.map(pc => pc.instanceId));
    for (const id of places.sheets.keys()) {
      if (!eligible.has(id)) places.sheets.delete(id);
    }
  }, [isPlayerBoard, controller.sheetAdmitted, quickSheet.openable, places]);
  const [renamed, setRenamed] = useState<{ id: number; name: string }>();
  // Setup places the encounter library's button in its roster.
  const [librarySlot, setLibrarySlot] = useState<HTMLSpanElement | null>(null);
  const name = (renamed?.id === encounterId ? renamed.name : undefined) || encounter?.name || (encounterEnded ? visitName : undefined);
  // Kept here, not in setup, so a rejoin that remounts the setup board does not lose which copies the party action brought.
  const additions = usePartyAdditions(encounter, controller.partyRecord);
  const { targets } = effectBoard;

  // Setup has its own roster heading, so the header gives up the controls that move there.
  const prepShown = !!(prepTools && gmBoard && phase === "setup" && encounter && actions && currentUser) && !hasDataError &&
    !(addingParty && encounter?.entities.length === 0) && !(isBootstrapping && !connectionLost) &&
    !controller.unavailable && !encounterEnded && !isHistory;

  const shellRef = useRef<HTMLDivElement>(null);
  useOutsideLeave(isPlayerBoard ? effectBoard : undefined, shellRef, controller.boardAreaElement);
  // Back leaves the open action, as Escape does, before it leaves the board. A sheet that was opened
  // is a history entry over the board, so that one goes first.
  useHistoryButtons("view", direction => {
    if (direction === "forward") return false;
    effectBoard.leave();
    return true;
  }, sheetRoute.boardActive && !!targets?.draft && (!controller.quickSheetShown || controller.restored));
  const openReactions = (id: number) => {
    if (gmBoard) return handleSelectEntity(id);
    openQuickSheet(id, shellRef.current?.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`) ?? null);
  };
  const canOpenReactions = (id: number) => gmBoard || controller.sheetAdmitted && quickSheet.openable.some(entity => entity.instanceId === id);
  const { found, locate } = useLocate(encounter, shellRef, handleSelectEntity);
  const desk = useGraveDesk(controller);
  const libraryLink = { unconfirmed: lastSendUnconfirmed, reread: controller.refreshBoard, readFailed: controller.readFailed, syncs: controller.syncs, problem: commandError };

  const statsButton = canViewStats && (
    <button type="button" className="btn btn-secondary" aria-keyshortcuts="s" title="Stats & Log (s)" onClick={openStats}>Stats &amp; Log</button>
  );
  const [playerToolbar, setPlayerToolbar] = useState<HTMLDivElement | null>(null);
  const turnDock = isRunning && encounter && (
    <>
      <TurnDock
        bar={gmBoard}
        toolbar={playerToolbar}
        player={isPlayerBoard ? controller : undefined}
        currentRound={encounter.currentRound}
        activeEntityName={activeEntityName}
        nextEntityName={controller.nextEntityName}
        correction={gmBoard ? <button className="btn btn-ghost btn-sm" type="button" aria-keyshortcuts="0"
          disabled={!!targets?.draft || !controller.activeEntity} onClick={controller.jumpToActive}
          aria-label="Jump to active" title="Jump to active (0)"><FiCrosshair aria-hidden="true" /></button> : undefined}
        onNextTurn={canEndTurn || endTurnHeld ? handleNextTurn.request : undefined}
        retry={controller.retryTurn}
        disabled={nextTurnDisabled}
        canMutate={gmBoard}
        sourceSelector={canMutate
          ? {
            scope: sourceScope,
            label: actingAs ?? "Unattributed",
            options: sourceOptions,
            selectedKey: sourceKey,
            onSelect: (key) => setSourceOverride(key === "auto" ? undefined : { scope: sourceScope, key }),
          }
          : undefined}
      />
      <TurnReminders key={encounterId} controller={controller} effectBoard={effectBoard} />
    </>
  );

  const grave = actions && !gmBoard && (
    <GraveSection
      encounterId={encounterId}
      entities={graveEntities}
      hpDisplayFor={hpDisplayForEntity}
      selectedEntityId={selectedEntityId}
      isPinned={effectiveIsPinned}
      onTogglePin={handleTogglePin}
      onSelectEntity={handleSelectEntity}
    />
  );
  const activity = usePlayerActivityState();
  const sent = useProposals({ campaignId, encounterId, runId: gmBoard && isRunning && !isHistory ? controller.run?.runId : undefined });
  const tools = gmBoard && currentUser && !encounterEnded && !hasDataError && (isRunning || phase === "ended") && (
    <Console key={`${currentUser.id}/${campaignId}/${encounterId}`} userId={currentUser.id}
      campaignId={campaignId} encounterId={encounterId}
      reveal={controller.activityRequest}
      review={controller.turnReview && { node: <TurnReview review={controller.turnReview} next={controller.nextEntityName ?? "the next turn"} />, close: controller.turnReview.close }}
      cue={gmBoard && isRunning && encounter ? openPending => <ReminderCue encounter={encounter} notice={controller.reminderNotice}
        checks={controller.newChecks} moved={controller.movedNote} dismiss={controller.dismissNotice} open={openPending} /> : undefined}
      pendingSeen={controller.pendingSeen}
      marks={gmBoard ? { Schedule: <ScheduleMark userId={currentUser.id} encounterId={encounterId} />,
        Notes: <NotesMark userId={currentUser.id} campaignId={campaignId} encounterId={encounterId} /> } : undefined}
      damageDue={gmBoard && isRunning && !!controller.board?.effects?.dueDamage?.some(({ id, applicationId }) =>
        linkedDamage(controller.board!.effects, controller.board!, { applicationId, dueId: id })?.open.length)}
      show={found?.place === "reserve" ? { tab: "Reserves", count: found.count } : found?.place === "grave" ? { tab: "Grave", count: found.count } : undefined}
      pendingCount={isRunning ? controller.saves.stored.length + controller.dueReminders.length
        + sent.proposals.filter(row => row.status === "pending").length : 0}
      toolbarEnd={gmBoard && isRunning && <button type="button" aria-pressed={focusMode}
        onClick={() => setFocused(focusMode ? undefined : controller.boardScope)}><FiMaximize aria-hidden="true" />{focusMode ? "Exit focus" : "Focus"}</button>}
      counts={{
        Reserves: encounter?.entities.filter(member => member.inReserve).length,
        Effects: (controller.board?.effects?.applications.filter(app => app.recipients.some(r => !r.dormant)).length ?? 0)
          + (controller.board?.effects?.legacy.length ?? 0),
        Grave: graveEntities.length,
      }}
      drafts={[draftKind(targets?.draft), draftKind(targets?.held)]}
      slots={{
        Grave: gmBoard && actions && encounter && <GraveTool desk={desk} entities={encounter.entities} canMutate={canMutate}
          selectedId={selectedEntityId} pinned={effectiveIsPinned} togglePin={handleTogglePin}
          inspect={handleSelectEntity} remove={id => actions.global.removeEntity(id)}
          // A linked effect can block removal. The inspector is behind this popup.
          links={desk.buried.flatMap(member => {
            const status = statusEntries(member, effectBoard).map(entry => entry.name).join(", ");
            // The same deliberate inspection as a grave row click admits link repairs.
            return status ? <div key={member.instanceId} onClickCapture={event => {
              if (event.currentTarget.contains(event.target as Node)) handleSelectEntity(member.instanceId);
            }}>
              <StatusBadges member={member} manage={`Manage · ${status} · ${combatantName(encounter, member.instanceId)}`} />
            </div> : [];
          })} />,
        Notes: gmBoard && (isWritable || canReset) && <EncounterNotes
          userId={currentUser.id} campaignId={campaignId} encounterId={encounterId} />,
        // The GM's stays open and read-only through a disconnect, so a reminder notice still leads to its reminder.
        Pending: gmBoard && isRunning && !isHistory && <Pending controller={controller} disabled={!isWritable} />,
        // Its links and place outlast a short disconnect, so nobody is sent to another tool while the board is read again.
        Effects: gmBoard && isRunning && !isHistory && <Overview controller={controller} />,
        Schedule: gmBoard && isRunning && !isHistory && encounter && <Schedule encounter={encounter} userId={currentUser.id} disabled={!isWritable || !!controller.hold}
          send={controller.changeSchedule} />,
        // It stays open and read-only while the board cannot be changed, so a draft outlives a short disconnect.
        Reserves: gmBoard && isRunning && !isHistory && actions && encounter && <Reserves encounter={encounter} disabled={!isWritable}
          apply={(version, command) => actions.roster.apply(version, command)} />,
      }}
      find={desk.search} undoing={controller.undoing} reopening={gmBoard && isRunning && !isHistory ? reopeningOn(effectBoard) : undefined} abandoned={gmBoard ? targets?.abandoned : undefined} reviewTurn={handleNextTurn.request} version={encounter?.version} confirm={isRunning && isWritable && !controller.observer && actions
        ? preview => actions.history.confirm(preview) : undefined} unanswered={lastSendUnconfirmed} unsent={controller.lastSendUnsent}
      now={gmBoard && isRunning && encounter ? [`Round ${encounter.currentRound}`, controller.turnLabel && `${controller.turnLabel}’s turn`].filter(Boolean).join(" · ") : undefined} />
  );
  // With several characters the button names where it goes.
  // It counts the characters the player controls, not the sheets they may open, and a lone Grave sheet says so.
  const sheetDestination = !gmBoard && !quickSheetShown
    ? quickSheet.openable.find(pc => pc.instanceId === quickSheet.defaultInstanceId) : undefined;
  const nameDestination = !!sheetDestination && (controller.sourceCombatants.length > 1 || sheetDestination.inGrave);
  // One visible connection status: with a sheet shown it carries the line (and Reconnect); the board's line yields.
  const sheetOwnsStatus = controller.reconnecting && quickSheetShown && !!openQuickSheetPanel;
  const sheet = openQuickSheetPanel && currentUser && (
    <QuickSheetPanel
      key={gmBoard ? `${places.scope}/${openQuickSheetPanel.entity.instanceId}` : undefined}
      places={gmBoard ? places.sheets : undefined}
      onAccessLost={onAccessLost}
      onRetired={controller.noteRetired}
      playerPlaces={isPlayerBoard ? places.sheets : undefined}
      restored={controller.restored}
      entity={openQuickSheetPanel.entity}
      reaction={boardReaction(controller, openQuickSheetPanel.entity)}
      turnMarks={<TurnMarks controller={controller} member={openQuickSheetPanel.entity} />}
      openable={openQuickSheetPanel.openable}
      userId={currentUser.id}
      isGm={isGm}
      campaignId={campaignId}
      encounterId={encounterId}
      dock={quickSheetDock}
      onSwitch={sheetRoute.switchTo}
      activeIds={controller.activeIds}
      severalControlled={controller.sourceCombatants.length > 1}
      boardOffline={isPlayerBoard ? controller.reconnecting : connectionLost}
      onReconnect={reconnect}
      pausedText={controller.pausedText}
      admitted={controller.sheetAdmitted}
      paused={isPlayerBoard && controller.outOfDate}
      onUse={effectBoard.openSheetUse(openQuickSheetPanel.entity)}
      onClose={sheetRoute.close}
    />
  );

  useBoardFocus(gmBoard && sheetRoute.boardActive, encounterEnded, shellRef, headingRef);
  // Start round 1 leaves with the preparation; the keyboard goes on to Next Turn. Only after this page's own Start:
  // in a second tab the next key pressed would pass the first turn.
  const ownStart = useRef(false);
  const seenPhase = useRef({ encounterId, phase });
  useEffect(() => {
    const before = seenPhase.current;
    if (!phase) return;
    seenPhase.current = { encounterId, phase };
    if (before.encounterId === encounterId && before.phase === phase) return;
    const own = ownStart.current;
    ownStart.current = false;
    if (own && gmBoard && before.encounterId === encounterId && before.phase === "setup" && phase === "running") {
      handOnFocus(null, () => document.querySelector<HTMLElement>("[data-next-turn]"));
    }
  }, [gmBoard, encounterId, phase]);

  // The turn review says its failed advance, the roster its failed Add party, the Grave its failed move or restore. The page line leaves out that
  // message alone, until it expires or another replaces it. Every other error is shown, also beside them.
  const ownWaiting = desk.sending || !!controller.turnReview?.busy || controller.pendingSaves.sending || phase === "setup" && addingParty;
  const ownFailed = desk.failed || !!(controller.turnReview?.problem ?? controller.pendingSaves.problem) || phase === "setup" && partyFailed;
  const [own, setOwn] = useState({ waiting: false, failed: false, before: commandError, said: null as string | null, roster: null as string | null });
  if (own.waiting !== ownWaiting || own.failed !== ownFailed || (own.said !== null && own.said !== commandError)) {
    // What already stood when the request began is not its answer: an addition that never left has none.
    const before = ownWaiting && !own.waiting ? commandError : own.before;
    const answered = ownFailed && (!own.failed || own.waiting && !ownWaiting);
    const said = answered && commandError !== before ? commandError : own.said === commandError ? own.said : null;
    setOwn({ waiting: ownWaiting, failed: ownFailed, before, said, roster: answered ? said : ownFailed ? own.roster : null });
  }
  const saidInPlace = commandError !== null && (commandError === own.said || ownWaiting && commandError !== own.before);

  // Adding disables the pressed button, and "Remove added PCs" goes with the last added copy.
  // Either way Add party is what comes next, so focus that would be left on the page goes there.
  const addPartyButton = useRef<HTMLButtonElement>(null);
  const addedLeft = additions.review.length;
  const hadAdded = useRef(addedLeft);
  useEffect(() => {
    const emptied = hadAdded.current > 0 && !addedLeft;
    hadAdded.current = addedLeft;
    if ((emptied || partyFailed && !addingParty) && (!document.activeElement || document.activeElement === document.body)) {
      addPartyButton.current?.focus({ preventScroll: true });
    }
  }, [partyFailed, addingParty, addedLeft]);

  // Setup shows these in the roster panel, where they belong to what they are about.
  const partyNotices = <>
    {addingParty && <p role="status">Adding campaign party…</p>}
    {gmBoard && phase === "setup" && retryPartyLookup && <p role="alert">Could not load the party. Retry the lookup before adding PCs.</p>}
    {partyFailed && !addingParty && phase === "setup" && <p role="alert">{partyFailure(own.roster)} Check the roster and use Add party for missing PCs.</p>}
  </>;

  return (
    <EncounterCampaignId.Provider value={campaignId}>
    <EffectBoard value={effectBoard}>
    <GraveMove value={gmBoard ? desk.pressMove : undefined}>
    <MoveReview desk={desk} />
    <CauseDialog board={effectBoard} />
    <PlayerActionNoticeProvider epoch={controller.syncs}>
    <PlayerSaves controller={controller} board={effectBoard} />
    <div className="page-container">
      <div ref={shellRef} data-gm-board={gmBoard || undefined} data-focus={focusMode || undefined} data-prep={prepShown || undefined} className={`${layoutStyles.encounterShell} ${styles.liveEncounterShell}`}>
        <div className={`${layoutStyles.encounterHeader} ${styles.stickyEncounterHeader}`}>
          <div className={layoutStyles.encounterTitle}>
            {onExit && !gmBoard && <button type="button" className={`btn btn-ghost ${styles.backToList}`} onClick={onExit}>← Encounters</button>}
            {gmBoard && <HeaderShield />}
            <div className={isPlayerBoard ? styles.name : styles.plainName}>
              {isPlayerBoard && phase === "ended" && !encounterEnded && !controller.unavailable && <BoardLabel past={isHistory} />}
              <h1 title={controller.unavailable ? undefined : name} ref={headingRef} tabIndex={-1}>
                {(controller.unavailable ? undefined : name) ||
                  (hasDataError
                    ? "Error Loading Encounter"
                    : "Loading Encounter...")}
              </h1>
            </div>
            {prepTools && prepShown && <prepTools.Rename key={encounterId} campaignId={campaignId} encounterId={encounterId} name={name ?? ""}
              disabled={!canMutate || isBootstrapping || addingParty} onRenamed={next => setRenamed({ id: encounterId, name: next })}
              onUnanswered={() => setRenamed(undefined)} />}
            {prepShown && <span className={styles.prepChip}><FiLock aria-hidden="true" /> Preparation · GM only</span>}
            {players && players.id !== encounterId && (
              <Link className={styles.players} title={`Open as GM · ${players.name}`}
                to={encounterPaths.encounter(campaignId, players.id)}>Players see · {players.name}</Link>
            )}
          </div>
          <HeaderArt />
          <div className={layoutStyles.encounterHeaderActions}>
            <SavesButton controller={controller} />
            {isPlayerBoard && isRunning && !controller.unavailable && <span className={styles.round}>Round <b>{encounter?.currentRound}</b></span>}
            {canMutate && phase !== "ended" && encounter && actions && !prepShown && (
              <button type="button" className="btn btn-secondary" aria-keyshortcuts="a" title="Add combatants (a)" onClick={openPicker}>
                + Add combatants
              </button>
            )}
            {statsButton}
            {canMutate && encounter && actions && phase === "setup" && (
              <button
                ref={addPartyButton}
                type="button"
                className="btn btn-secondary"
                onClick={retryPartySync ?? retryPartyLookup ?? handleAddParty}
                disabled={addingParty || !!controller.hold || (!retryPartySync && !retryPartyLookup && missingPartyMembers.length === 0)}
                title={addPartyTitle}
              >
                {retryPartySync ? "Rejoin to check party" : retryPartyLookup ? "Retry party lookup" : "+ Add party"}
              </button>
            )}

            {prepTools && gmBoard && currentUser && actions && !encounterEnded && !hasDataError && (!phase || phase === "setup") && (
              <prepTools.Library key={`library/${currentUser.id}/${campaignId}/${encounterId}`}
                campaignId={campaignId} userId={currentUser.id} encounter={encounter}
                slot={prepShown ? librarySlot : undefined}
                prep={actions.prep} disabled={addingParty || !canMutate || isBootstrapping || !!controller.hold}
                locate={locate} link={libraryLink} arrive={onLibraryArrival}
                party={{ names: missingPartyMembers.map(member => member.name), adding: addingParty, failed: partyFailed,
                  add: () => void handleAddParty(), retry: retryPartySync ?? retryPartyLookup }} />
            )}
            {gmBoard && actions && encounter && (canReset || (currentUser && !encounterEnded && phase !== "ended")) && (
              <EncounterLifecycle key={`${controller.boardScope}/${phase}`} controller={controller} name={name ?? encounter.name}
                settings={currentUser && !encounterEnded && phase !== "ended" ? {
                  unanswered: lastSendUnconfirmed, unsent: controller.lastSendUnsent, syncs: controller.syncs, recheck: controller.refreshBoard,
                  readFailed: controller.readFailed, userId: currentUser.id, campaignId, settings: encounter.settings, actions, canMutate,
                } : undefined} />
            )}
            {gmBoard && onExit && <>
              <i className={styles.headerBarrier} aria-hidden="true" />
              <button type="button" className={`btn btn-ghost ${styles.backToList}`} onClick={onExit}>← Encounters</button>
            </>}
          </div>
        </div>

        {controller.reconnecting && isPlayerBoard && !controller.unavailable && !sheetOwnsStatus ? (
          <p role="status" className={styles.reconnecting}>
            <span>Reconnecting… {controller.pausedText}</span>
            {reconnect && <button type="button" className="btn btn-secondary" onClick={reconnect}>Reconnect</button>}
          </p>
        ) : connectionLost && !(sheetOwnsStatus) ? (
          <p role="alert" className={`${styles.liveMessageError} ${styles.connectionLost}`}>
            <span>Connection lost. The board is read-only.</span>
            {reconnect && <button type="button" className="btn btn-secondary" onClick={reconnect}>Reconnect</button>}
          </p>
        ) : lifecycleError && !encounterEnded && (
          <p role="alert" className={styles.liveMessageError}>
            Connection error: {lifecycleError}
          </p>
        )}

        <BoardHoldNotice />
        {controller.checkingRun && !isPlayerBoard && <p role="status">Checking the current run…</p>}
        {gmBoard && controller.lifecycleUnresolved && (
          <p role="alert" className={styles.liveMessageError}>
            {controller.lifecycleUnresolved === "endCombat" ? "End combat" : "Reset to setup"} got no reply.{" "}
            {controller.lifecycleRead === "reading" ? "Reading the board again…"
              : controller.lifecycleRead === "failed" ? "The board could not be read again."
              : "The board was read again. Check Activity before trying it again."}
            {controller.lifecycleRead === "failed" && <button type="button" className="btn btn-secondary" onClick={controller.refreshBoard}>Read the board again</button>}
            <button type="button" className="btn btn-secondary" onClick={controller.showActivity}>Open Activity</button>
            {controller.lifecycleRead === "done" && <button type="button" className="btn btn-ghost" onClick={controller.dismissLifecycle}>Dismiss</button>}
          </p>
        )}
        {!prepShown && partyNotices}
        {gmBoard && controller.privateNotes && <div className={styles.liveMessageStatus} role="status">
          <details open={controller.privateNotes.length < 4}><summary>Initiative rolls ({controller.privateNotes.length})</summary>
            {controller.privateNotes.map((text, index) => <div key={index}>{text}</div>)}</details>
          <button type="button" className="btn btn-sm btn-ghost" onClick={controller.dismissNotes}>Dismiss</button>
        </div>}
        {/* A turn review that is sending, or was refused, says so itself. */}
        {commandError && !saidInPlace && (
          <p role="alert" className={styles.liveMessageError}>
            {commandError}
          </p>
        )}
        {(desk.notice || desk.waiting) && <p role="alert" className={styles.liveMessageStatus}>
          {desk.waiting ? <>{desk.waiting.text} {desk.waiting.failed
            ? <>The board could not be read again. <button type="button" className="btn btn-sm btn-secondary" onClick={desk.readAgain}>Read the board again</button></>
            : "Reading the board again…"}</>
            : <>{desk.notice} <button type="button" className="btn btn-sm btn-ghost" onClick={desk.dismissNotice}>Dismiss</button></>}
        </p>}
        {controller.retiredNote && !(controller.reconnecting && isPlayerBoard) && <p role="status" className={styles.liveMessageStatus}>{controller.retiredNote}</p>}
        <LostUseNote uses={controller.uses} className={styles.liveMessageStatus} />
        {controller.saves.note && <p role="status" className={styles.liveMessageStatus}>{controller.saves.note}</p>}

        {gmBoard && controller.immunityWarning && (
          <p role="status" className={styles.liveMessageStatus} key={controller.immunityWarning.version}>
            Possible immunity · {controller.immunityWarning.text}
          </p>
        )}

        {encounterEnded && (
          <p role="status" className={styles.liveMessageStatus}>
            This encounter was deleted.
          </p>
        )}

        {phase === "ended" && !encounterEnded && !controller.unavailable && (
          gmBoard ? <GmEndedStrip round={encounter?.currentRound} />
            : isPlayerBoard && <PlayerEndedStrip controller={controller} />
        )}

        {isHistory && phase !== undefined && phase !== "ended" && (
          <p role="status" className={styles.liveMessageStatus}>
            The GM reopened this encounter, so it is no longer a past fight.
          </p>
        )}

        {/* Kept mounted so screen readers pick up each change; the grave itself is the visual cue. */}
        <p role="status" aria-live="polite" className="visually-hidden">{deathAnnouncement}</p>
        <TurnAnnouncement controller={controller} />

        {/* A deleted encounter has no board left to show or to wait for. */}
        {controller.unavailable ? (
          <>
            <p role="alert">This encounter is no longer available to you. Checking your access…</p>
            {reconnect && !connectionLost && <button type="button" className="btn btn-secondary" onClick={reconnect}>Reconnect</button>}
          </>
        ) : encounterEnded || (isHistory && phase !== undefined && phase !== "ended") ? null : (
          <>
          {isPlayerBoard && turnDock && <div className={styles.playerTurn}>{turnDock}</div>}
          <div ref={setBoardAreaElement} className={styles.boardArea}>
            {hasDataError ? (
              <div className={layoutStyles.encounterLoading}>
                <p>Failed to load encounter data.</p>
                {controller.retryDetails && <button type="button" className="btn btn-primary" onClick={controller.retryDetails}>Retry</button>}
                {gmBoard && reconnect && <button type="button" className="btn btn-primary" onClick={reconnect}>
                  Retry joining encounter #{encounterId}
                </button>}
              </div>
            ) : addingParty && encounter?.entities.length === 0 ? (
              <div className={layoutStyles.encounterLoading}>Preparing the roster…</div>
            ) : isBootstrapping && !connectionLost ? (
              <div className={layoutStyles.encounterLoading}>
                <p>Connecting to encounter...</p>
              </div>
            ) : prepTools && gmBoard && phase === "setup" && encounter && actions && currentUser ? (
              <prepTools.Workspace key={`${controller.boardScope}/${encounterId}`} encounter={encounter} name={name ?? ""} actions={actions}
                userId={currentUser.id} campaignId={campaignId} editable={canMutate && !isBootstrapping} addingParty={addingParty}
                additions={additions} unanswered={lastSendUnconfirmed} onStart={sent => { ownStart.current = sent; }}
                changeSchedule={controller.changeSchedule}
                showReserves={found?.place === "reserve" ? found.count : undefined}
                addCombatants={openPicker} canAdd={canMutate} librarySlot={setLibrarySlot} banner={partyNotices}
                playersSee={controller.selection?.status === "selected"
                  ? { id: controller.selection.encounter.id, name: controller.selection.encounter.name } : null} />
            ) : (
              // The library hit-tests every press on the document by position, so a hidden board's handle would catch it.
              <Group
                orientation="horizontal"
                disabled={!sheetRoute.boardActive}
                className={`${layoutStyles.encounterPanels} ${styles.panelsLocked}`}
              >
                <Panel
                  defaultSize={gmBoard ? "63%" : "62%"}
                  minSize={gmBoard ? "570px" : "360px"}
                  className={`${layoutStyles.panelMinHeight} ${styles.entityListPanel}`}
                >
                  <div className={styles.initiative}>
                    {isPlayerBoard && isRunning && <div ref={setPlayerToolbar} />}
                    {gmBoard && turnDock}
                    {targets && <TargetBar targets={targets} running={isRunning} />}
                    <DnD5eEntityList
                      topAdornment={isPlayerBoard && phase === "ended" ? <FinalRosterLabel /> : undefined}
                      playerRows={isPlayerBoard ? controller.setPlayerRows : undefined}
                      targets={targets}
                      nominateSource={gmBoard && isRunning ? id => setSourceOverride({ scope: sourceScope, key: String(id) }) : undefined}
                      key={`${controller.boardScope}/${phase}`}
                      rosterVersion={gmBoard && canMutate && !addingParty ? encounter!.version : undefined}
                      scoresHeld={gmBoard && isRunning && !canMutate}
                      gmView={gmBoard}
                      groups={gmBoard ? encounter!.roster?.groups : undefined}
                      entities={visibleEntities}
                      initiativeOrder={encounter!.initiativeOrder}
                      encounter={encounter!}
                      currentTurn={controller.activeTurnIndex}
                      playerActiveIds={isPlayerBoard ? controller.activeIds : undefined}
                      mode={phase === "setup" && !isPlayerBoard ? "edit" : "live"}
                      actions={actions}
                      canMutate={canMutate}
                      canControlEntity={canControlEntity}
                      canAdjustHpOf={canAdjustHpOf}
                      hpDisplayFor={hpDisplayForEntity}
                      readOnly={hideHpActions}
                      watching={controller.observer}
                      actionSource={actionSource}
                      selectedEntityId={selectedEntityId}
                      onSelectEntity={handleSelectEntity}
                      onOpenReactions={openReactions}
                      canOpenReactions={canOpenReactions}
                      boardActive={sheetRoute.boardActive}
                      isPinned={effectiveIsPinned}
                      onTogglePin={handleTogglePin}
                      bottomAdornment={!gmBoard && grave}
                    />
                  </div>
                </Panel>

                <Separator className={layoutStyles.panelResizeHandle} aria-label="Resize roster and combatant reader" />

                <Panel
                  elementRef={setSidePanelElement}
                  defaultSize={gmBoard ? "37%" : "38%"}
                  minSize={gmBoard ? "300px" : "340px"}
                  className={
                    selectedEntity
                      ? layoutStyles.sidePanel
                      : layoutStyles.panelMinHeight
                  }
                >
                  <aside aria-label="Stat block" className={`${layoutStyles.sidePanelContent} ${styles.inspector}`}>
                    {gmBoard && <InspectorReferences controller={controller} />}
                    <div ref={reader} className={styles.reader} data-sheet={gmBoard && quickSheetShown || undefined}
                      role={gmBoard ? "region" : undefined} aria-label={gmBoard ? "Combatant reader" : undefined}
                      onScroll={event => {
                        if (gmBoard && selectedEntityId !== undefined && !quickSheetShown) {
                          places.cards.set(selectedEntityId, event.currentTarget.scrollTop);
                        }
                      }}>
                      <div className={linkStyles.sidepanelSelectionAnchor}>
                        {isPlayerBoard && (
                          <div className={styles.playerActions}>
                            {selectedEntity && !targets?.draft && <PublicSummary controller={controller} member={selectedEntity} />}
                            {!isHistory && isRunning && <PlayerActions controller={controller} board={effectBoard} member={selectedEntity}
                              onSelect={id => shellRef.current?.querySelector<HTMLElement>(`[data-player-rows] [data-entity-instance-id="${id}"]`)?.focus({ preventScroll: true })}
                              onEffect={id => effectBoard.open(id)} />}
                          </div>
                        )}
                        <div className={styles.sidePanelCardContainer}>
                          {selectedEntity && (
                            <button
                              className={`${styles.pinButton}${effectiveIsPinned ? " " + styles.pinButtonActive : ""}`}
                              disabled={!!targets?.draft}
                              onClick={handleTogglePin}
                              aria-keyshortcuts="p"
                              title={
                                effectiveIsPinned
                                  ? "Pinned — click to follow active turn (p)"
                                  : "Following active turn — click to pin (p)"
                              }
                              aria-label={
                                effectiveIsPinned
                                  ? "Unpin entity: return to following active turn"
                                  : "Pin entity: keep in sidebar across turns"
                              }
                            >
                              {effectiveIsPinned ? <BsPinAngleFill /> : <BsPinAngle />}
                            </button>
                          )}
                          {isPlayerBoard && selectedEntity
                            ? !targets?.draft && <>
                              <PlayerDetails key={selectedEntity.instanceId} member={selectedEntity} exact={!selectedEntityIsRedacted} />
                              {!isHistory && isRunning && <OpenMySheet board={effectBoard} controller={controller} member={selectedEntity} />}
                            </>
                            : gmBoard && selectedEntity
                            ? !quickSheetShown && <CreatureReader choosingUse={targets?.draft?.action === "use"} key={selectedEntity.instanceId} entity={selectedEntity} turnMarks={<TurnMarks controller={controller} member={selectedEntity} />}
                              onOpenDamage={targets && isRunning ? hit => targets.beginPrinted(selectedEntity.instanceId, hit) : undefined}
                              onUse={targets && isRunning && !selectedEntity.inGrave && !selectedEntity.inReserve ? pick => effectBoard.openUse({
                                // The copy that is read acts, on turn or not, and a queued next source stays queued.
                                use: { actor: { instanceId: selectedEntity.instanceId, templateId: selectedEntity.templateId,
                                  controllerRevision: selectedEntity.controllerRevision ?? 0 }, pick },
                                ids: [...targets.selected], source: { kind: "combatant", instanceId: selectedEntity.instanceId },
                              }) : undefined} />
                            : <DnD5eEntityCard
                              entity={selectedEntity && (selectedEntity.privateLabel || selectedEntity.displayName)
                                ? { ...selectedEntity, name: selectedEntity.privateLabel || selectedEntity.displayName || selectedEntity.name }
                                : selectedEntity}
                              redactedName={
                                selectedEntity && selectedEntityIsRedacted
                                  ? selectedEntity.displayName ?? selectedEntity.name
                                  : undefined
                              }
                              className={
                                gmBoard && selectedEntity ? linkStyles.linkedEntityCard : undefined
                              }
                            />}
                        </div>
                      </div>
                    </div>
                    {gmBoard && sheet}
                  </aside>
                </Panel>
              </Group>
            )}
            {gmBoard ? tools : sheet}
            {isPlayerBoard && <PlayerActionNotice visible={visibleEntities} hpDisplayFor={hpDisplayForEntity} scope={controller.boardScope} />}
          </div>
          {isPlayerBoard && isRunning && <SheetLossNotice loss={sheetLoss.loss} onDismiss={() => { sheetLoss.dismiss(); headingRef.current?.focus(); }} />}
          {isPlayerBoard && <PlayerProposals controller={controller} board={effectBoard} />}
          {isPlayerBoard && <PlayerBar board={effectBoard} onClear={() => headingRef.current?.focus()} />}
          {isPlayerBoard && <nav className={styles.playerNav} aria-label="Encounter views">
            <button type="button" aria-pressed={!quickSheetShown} onClick={() => { if (quickSheetShown) sheetRoute.close(); }}><FiList aria-hidden="true" /> Board</button>
            {quickSheet.openable.length > 0 && (
              <button
                ref={mySheetRef}
                type="button"
                className="btn btn-secondary"
                aria-haspopup="dialog"
                aria-expanded={quickSheetShown} aria-pressed={quickSheetShown}
                aria-keyshortcuts="q"
                title="My Sheet (q)"
                aria-label={nameDestination && sheetDestination ? `My Sheet · ${sheetDestination.displayName ?? sheetDestination.name}${sheetDestination.inGrave ? " · Grave" : ""}` : undefined}
                disabled={!quickSheetShown && !controller.sheetAdmitted}
                onClick={(event) => quickSheetShown
                  ? sheetRoute.close()
                  : openQuickSheet(quickSheet.defaultInstanceId, event.currentTarget)}
              >
                {nameDestination && sheetDestination ? <>
                  <span>My Sheet</span>
                  <b className={styles.sheetName}>{sheetDestination.displayName ?? sheetDestination.name}{sheetDestination.inGrave ? " · Grave" : ""}</b>
                </> : <><FiBookOpen aria-hidden="true" /> My Sheet</>}
              </button>
            )}
            {activity && (hasPlayerActivity(controller) || controller.controlsHeld) && <button type="button" aria-haspopup="dialog" disabled={controller.controlsHeld}
              onClick={activity.show}><FiActivity aria-hidden="true" /> Activity</button>}
            <PlayerPreferences controller={controller} />
          </nav>}
          </>
        )}

        {canViewStats && statsEncounterId === encounterId && (
          <EncounterStatsModal
            campaignId={campaignId} expectedRun={isGm || isHistory ? controller.run?.runId : undefined}
            system={system}
            encounterId={encounterId}
            isGm={isGm}
            combatants={visibleEntities}
            onClose={() => setStatsEncounterId(null)}
          />
        )}
        {prepTools && phase !== "ended" && !encounterEnded && pickerBoard && actions && isGm && currentUser && pickerBoard.id === encounterId && (
          <prepTools.Picker key={pickerId} prep={actions.prep} campaignId={campaignId} userId={currentUser.id} encounter={encounter ?? pickerBoard}
            library={libraryLink} parked={pickerParked} close={closePicker} park={parkPicker} locate={locate}
            settlingParty={addingParty || !!retryPartySync} disabled={!canMutate || isBootstrapping || !encounter}
            add={(version, picks) => actions.prep.add(version, picks)} />
        )}
      </div>
    </div>
    </PlayerActionNoticeProvider>
    </GraveMove>
    </EffectBoard>
    </EncounterCampaignId.Provider>
  );
};
