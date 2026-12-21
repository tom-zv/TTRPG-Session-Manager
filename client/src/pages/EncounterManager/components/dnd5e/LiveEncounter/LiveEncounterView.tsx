import { Link, Navigate } from "react-router-dom";
import { encounterPaths } from "src/app/campaignSelection.js";
import { PlayerPreferences } from "./PlayerPreferences.js";
import type React from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GiWarlockEye } from "react-icons/gi";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { PrepWorkspace } from "../Shared/Prep/PrepWorkspace.js";
import { usePartyAdditions } from "../Shared/Prep/usePartyAdditions.js";
import { Reserves } from "./Console/Reserves.js";
import { InspectorReferences } from "./InspectorReferences.js";
import { TurnDock } from "./TurnDock.js";
import { Overview } from "./Console/Overview.js";
import { SaveGrid } from "./Console/SaveGrid.js";
import { Pending } from "./Console/Pending.js";
import { TurnReminders } from "../Shared/Effects/TurnReminders.js";
import { Console } from "./Console/Console.js";
import { EncounterNotes } from "./Console/EncounterNotes.js";
import { EncounterStatsModal } from "../../Stats/EncounterStatsModal.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { EncounterLifecycle } from "../Lifecycle/EncounterLifecycle.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import styles from "./LiveEncounterView.module.css";
import linkStyles from "../Shared/SelectionLink.module.css";
import layoutStyles from "../../shared/EncounterLayout.module.css";
import { TargetBar } from "../Shared/TargetBar.js";
import { PlayerActions } from "../Shared/PlayerActions/PlayerActions.js";
import { PlayerActionNotice, PlayerActionNoticeProvider } from "../Shared/PlayerActions/PlayerActionNotice.js";
import { StatusBadges, statusEntries } from "../Shared/Effects/StatusBadges.js";
import { EffectBoard, memberLabel, useEffectPicker } from "../Shared/Effects/useEffectPicker.js";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { CreatureReader } from "./CreatureReader/CreatureReader.js";
import { DnD5eEntityCard } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { Group, Panel, Separator } from "react-resizable-panels";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { MobilePlayerEncounterView } from "./MobilePlayerEncounterView.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import { Builder } from "../Shared/Prep/Builder.js";
import { SetupLibrary } from "../Shared/Prep/CompositionLibrary.js";
import { QuickSheetPanel, type SheetPlace } from "./QuickSheet/QuickSheetPanel.js";
import { useLiveEncounterController, type LiveEncounterController, type LiveEncounterProps } from "./useLiveEncounterController.js";

export const LiveEncounter: React.FC<LiveEncounterProps> = (props) => {
  const controller = useLiveEncounterController(props);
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
  if (controller.isPlayerBoard && typeof window.matchMedia === "function") {
    return <PlayerBoard controller={controller} />;
  }
  return <DesktopEncounter controller={controller} visitName={props.gmDetails?.name} />;
};

function PlayerBoard({ controller }: { controller: LiveEncounterController }) {
  return usePlayerLayoutMode() === "mobile"
    ? <MobilePlayerEncounterView controller={controller} />
    : <DesktopEncounter controller={controller} />;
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

const DesktopEncounter = ({ controller, visitName }: {
  controller: LiveEncounterController;
  /** The name the GM's visit was validated with. A deletion can come before there is a board to name. */
  visitName?: string;
}) => {
  const {
    system, campaignId, encounterId, isGm, onExit, currentUser,
    encounter, actions, phase, isPlayerBoard, isHistory, isRunning, encounterEnded,
    isBootstrapping, hasDataError, lifecycleError, connectionLost, reconnect, commandError, lastSendUnconfirmed,
    isWritable, canReset, canMutate, canControlEntity, canAdjustHpOf, hpDisplayForEntity, hideHpActions,
    visibleEntities, graveEntities, activeEntityName, deathAnnouncement,
    selectedEntity, selectedEntityId, selectedEntityIsRedacted, effectiveIsPinned,
    handleSelectEntity, handleTogglePin, canEndTurn, nextTurnDisabled, handleNextTurn,
    actionSource, autoCombatant, sourceScope, sourceOptions, sourceKey, actingAs, setSourceOverride,
    quickSheet, sheetRoute, openQuickSheet, openQuickSheetPanel, quickSheetShown, quickSheetDock,
    headingRef, mySheetRef, setBoardAreaElement, setSidePanelElement,
    canViewStats, statsEncounterId, setStatsEncounterId, openStats,
    pickerBoard, openPicker, closePicker,
    partyFailed, retryPartyLookup, retryPartySync, addingParty, missingPartyMembers, addPartyTitle, handleAddParty,
  } = controller;
  const sideCardSheetable = selectedEntity !== undefined && controller.sideCardSheetable;

  const saveReview = handleNextTurn.review ?? controller.saves.review;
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
  const [renamed, setRenamed] = useState<{ id: number; name: string }>();
  const name = (renamed?.id === encounterId ? renamed.name : undefined) || encounter?.name || (encounterEnded ? visitName : undefined);
  // Kept here, not in setup, so a rejoin that remounts the setup board does not lose which copies the party action brought.
  const additions = usePartyAdditions(encounter, controller.partyRecord);
  const effectBoard = useEffectPicker(controller);
  const { targets } = effectBoard;

  const statsButton = canViewStats && (
    <button type="button" className="btn btn-secondary" aria-keyshortcuts="s" title="Stats & Log (s)" onClick={openStats}>Stats &amp; Log</button>
  );
  const turnDock = isRunning && encounter && (
    <>
      <TurnDock
        currentRound={encounter.currentRound}
        activeEntityName={activeEntityName}
        nextEntityName={controller.nextEntityName}
        correction={gmBoard ? <button className="btn btn-ghost btn-sm" type="button" aria-keyshortcuts="0"
          disabled={!!targets?.draft || !controller.activeEntity} onClick={controller.jumpToActive}>Jump to active</button> : undefined}
        onNextTurn={canEndTurn ? handleNextTurn.request : undefined}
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
      <TurnReminders key={encounterId} controller={controller} />
    </>
  );

  const grave = actions && (
    <GraveSection
      encounterId={encounterId}
      entities={graveEntities}
      actions={actions}
      canMutate={canMutate}
      hpDisplayFor={hpDisplayForEntity}
      selectedEntityId={selectedEntityId}
      isPinned={effectiveIsPinned}
      onTogglePin={handleTogglePin}
      onSelectEntity={handleSelectEntity}
    />
  );
  const tools = currentUser && !encounterEnded && !hasDataError && (isRunning || phase === "ended") && (
    <Console key={`${currentUser.id}/${campaignId}/${encounterId}`} userId={currentUser.id}
      campaignId={campaignId} encounterId={encounterId} isGm={gmBoard}
      reveal={controller.activityRequest}
      pendingCount={isRunning ? controller.saves.rows.length : 0}
      toolbarEnd={gmBoard && isRunning && <button type="button" aria-pressed={focusMode}
        onClick={() => setFocused(focusMode ? undefined : controller.boardScope)}>Focus</button>}
      counts={{
        Reserves: encounter?.entities.filter(member => member.inReserve).length,
        Effects: (controller.board?.effects?.applications.filter(app => app.recipients.some(r => !r.dormant)).length ?? 0)
          + (controller.board?.effects?.legacy.length ?? 0),
        Grave: graveEntities.length,
      }}
      drafts={[targets?.draft?.action, targets?.held?.action]}
      slots={{
        Grave: gmBoard && (graveEntities.length ? <>
          {grave}
          {/* A linked effect can block removal. The inspector is behind this popup. */}
          {graveEntities.map(member => {
            const status = statusEntries(member, effectBoard).map(entry => entry.name).join(", ");
            // The same deliberate inspection as a grave row click admits link repairs.
            return status && <div key={member.instanceId} onClickCapture={event => {
              if (event.currentTarget.contains(event.target as Node)) handleSelectEntity(member.instanceId);
            }}>
              <StatusBadges member={member} manage={`Manage · ${status} · ${memberLabel(member, true)}`} />
            </div>;
          })}
        </> : <p>No combatants in the grave.</p>),
        Notes: gmBoard && (isWritable || canReset) && <EncounterNotes
          userId={currentUser.id} campaignId={campaignId} encounterId={encounterId} />,
        ...(isRunning && isWritable ? {
          Pending: controller.saves.rows.length > 0 && <Pending controller={controller} />,
          Effects: gmBoard && <Overview controller={controller} />,
          Reserves: gmBoard && actions && encounter && <Reserves encounter={encounter}
            apply={(version, command) => actions.roster.apply(version, command)}
            unanswered={lastSendUnconfirmed} />,
        } : {}),
      }}
      version={encounter?.version} confirm={isRunning && isWritable && actions
        ? preview => actions.history.confirm(preview) : undefined} unanswered={lastSendUnconfirmed} />
  );
  const sheet = openQuickSheetPanel && currentUser && (
    <QuickSheetPanel
      key={gmBoard ? `${places.scope}/${openQuickSheetPanel.entity.instanceId}` : undefined}
      places={gmBoard ? places.sheets : undefined}
      restored={controller.restored}
      entity={openQuickSheetPanel.entity}
      openable={openQuickSheetPanel.openable}
      userId={currentUser.id}
      isGm={isGm}
      campaignId={campaignId}
      encounterId={encounterId}
      dock={quickSheetDock}
      onSwitch={sheetRoute.switchTo}
      admitted={controller.sheetAdmitted}
      onClose={sheetRoute.close}
    />
  );

  const shellRef = useRef<HTMLDivElement>(null);
  useBoardFocus(gmBoard && sheetRoute.boardActive, encounterEnded, shellRef, headingRef);

  return (
    <EncounterCampaignId.Provider value={campaignId}>
    <EffectBoard value={effectBoard}>
    <PlayerActionNoticeProvider epoch={controller.syncs}>
    {phase !== "ended" && !encounterEnded && saveReview && <SaveGrid {...saveReview} />}
    <div className="page-container">
      <div ref={shellRef} data-gm-board={gmBoard || undefined} data-focus={focusMode || undefined} className={`${layoutStyles.encounterShell} ${styles.liveEncounterShell}`}>
        <div className={`${layoutStyles.encounterHeader} ${styles.stickyEncounterHeader}`}>
          <div className={layoutStyles.encounterTitle}>
            {onExit && <button type="button" className={`btn btn-ghost ${styles.backToList}`} onClick={onExit}>← Encounters</button>}
            <h1 title={controller.unavailable ? undefined : name} ref={headingRef} tabIndex={-1}>
              {(controller.unavailable ? undefined : name) ||
                (hasDataError
                  ? "Error Loading Encounter"
                  : "Loading Encounter...")}
            </h1>
            {players && players.id !== encounterId && (
              <Link className={styles.players} title={`Open as GM · ${players.name}`}
                to={encounterPaths.encounter(campaignId, players.id)}>Players see · {players.name}</Link>
            )}
          </div>
          <div className={layoutStyles.encounterHeaderActions}>
            {!isGm && quickSheet.openable.length > 0 && (
              <button
                ref={mySheetRef}
                type="button"
                className="btn btn-secondary"
                aria-haspopup="dialog"
                aria-expanded={quickSheetShown}
                aria-keyshortcuts="q"
                title="My sheet (q)"
                disabled={!quickSheetShown && !controller.sheetAdmitted}
                onClick={(event) => quickSheetShown
                  ? sheetRoute.close()
                  : openQuickSheet(quickSheet.defaultInstanceId, event.currentTarget)}
              >
                My sheet
              </button>
            )}
            {controller.observer && <span role="status">Watching</span>}
            {isPlayerBoard && <PlayerPreferences controller={controller} />}
            {statsButton}
            {canMutate && phase !== "ended" && encounter && actions && (
              <button type="button" className="btn btn-secondary" aria-keyshortcuts="a" title="Add entity (a)" onClick={openPicker}>
                + Add combatants
              </button>
            )}
            {canMutate && encounter && actions && phase === "setup" && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={retryPartySync ?? retryPartyLookup ?? handleAddParty}
                disabled={addingParty || (!retryPartySync && !retryPartyLookup && missingPartyMembers.length === 0)}
                title={addPartyTitle}
              >
                {retryPartySync ? "Rejoin to check party" : retryPartyLookup ? "Retry party lookup" : "+ Add party"}
              </button>
            )}

            {gmBoard && currentUser && actions && !encounterEnded && !hasDataError && (!phase || phase === "setup") && (
              <SetupLibrary key={`library/${currentUser.id}/${campaignId}/${encounterId}`}
                campaignId={campaignId} userId={currentUser.id} encounter={encounter}
                prep={actions.prep} disabled={addingParty || !canMutate || isBootstrapping} />
            )}
            {gmBoard && actions && encounter && (canReset || (currentUser && !encounterEnded && phase !== "ended")) && (
              <EncounterLifecycle key={`${controller.boardScope}/${phase}`} controller={controller} name={name ?? encounter.name}
                settings={currentUser && !encounterEnded && phase !== "ended" ? {
                  unanswered: lastSendUnconfirmed, unsent: controller.lastSendUnsent, syncs: controller.syncs, recheck: controller.refreshBoard,
                  readFailed: controller.readFailed, userId: currentUser.id, campaignId, settings: encounter.settings, actions, canMutate,
                } : undefined} />
            )}
          </div>
        </div>

        {connectionLost ? (
          <p role="alert" className={`${styles.liveMessageError} ${styles.connectionLost}`}>
            <span>Connection lost. The board is read-only.</span>
            {reconnect && <button type="button" className="btn btn-secondary" onClick={reconnect}>Reconnect</button>}
          </p>
        ) : lifecycleError && !encounterEnded && (
          <p role="alert" className={styles.liveMessageError}>
            Connection error: {lifecycleError}
          </p>
        )}

        {controller.checkingRun && <p role="status">Checking the current run…</p>}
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
        {addingParty && <p role="status">Adding campaign party…</p>}
        {gmBoard && phase === "setup" && retryPartyLookup && <p role="alert">Could not load the party. Retry the lookup before adding PCs.</p>}
        {partyFailed && !addingParty && phase === "setup" && <p role="alert">Party addition failed or was unconfirmed. Check the roster and use Add party for missing PCs.</p>}
        {commandError && (
          <p role="alert" className={styles.liveMessageError}>
            {commandError}
          </p>
        )}
        {controller.retiredNote && <p role="status" className={styles.liveMessageStatus}>{controller.retiredNote}</p>}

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

        {phase === "ended" && !encounterEnded && (
          <div className={`${styles.liveMessageStatus} ${styles.endedBanner}`}>
            <span role="status">
              Combat has ended. Final round {encounter?.currentRound}.{isGm ? " Final board locked. Activity, GM notes and statistics are available." : isHistory ? " This is a past fight; nothing here can be changed." : ""}
            </span>
          </div>
        )}

        {isHistory && phase !== undefined && phase !== "ended" && (
          <p role="status" className={styles.liveMessageStatus}>
            The GM reopened this encounter, so it is no longer a past fight.
          </p>
        )}

        {/* Kept mounted so screen readers pick up each change; the grave itself is the visual cue. */}
        <p role="status" aria-live="polite" className="visually-hidden">{deathAnnouncement}</p>

        {/* A deleted encounter has no board left to show or to wait for. */}
        {controller.unavailable ? (
          <>
            <p role="alert">This encounter is no longer available to you. Checking your access…</p>
            {reconnect && !connectionLost && <button type="button" className="btn btn-secondary" onClick={reconnect}>Reconnect</button>}
          </>
        ) : encounterEnded || (isHistory && phase !== undefined && phase !== "ended") ? null : (
          <div ref={setBoardAreaElement} className={styles.boardArea}>
            {hasDataError ? (
              <div className={layoutStyles.encounterLoading}>
                <p>Failed to load encounter data.</p>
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
            ) : gmBoard && phase === "setup" && encounter && actions && currentUser ? (
              <PrepWorkspace key={`${controller.boardScope}/${encounterId}`} encounter={encounter} name={name ?? ""} actions={actions}
                userId={currentUser.id} campaignId={campaignId} editable={canMutate && !isBootstrapping} addingParty={addingParty}
                additions={additions} unanswered={lastSendUnconfirmed} onRenamed={next => setRenamed({ id: encounterId, name: next })}
                addCombatants={openPicker}
                playersSee={controller.selection?.status === "selected"
                  ? { id: controller.selection.encounter.id, name: controller.selection.encounter.name } : null} />
            ) : (
              <Group
                orientation="horizontal"
                className={`${layoutStyles.encounterPanels} ${styles.panelsLocked}`}
              >
                <Panel
                  defaultSize={gmBoard ? "63%" : "72%"}
                  minSize={gmBoard ? "570px" : 20}
                  className={`${layoutStyles.panelMinHeight} ${styles.entityListPanel}`}
                >
                  <div className={styles.initiative}>
                    {gmBoard && turnDock}
                    {targets && <TargetBar targets={targets} running={isRunning} />}
                    <DnD5eEntityList
                      targets={targets}
                      nominateSource={gmBoard && isRunning ? id => setSourceOverride({ scope: sourceScope, key: String(id) }) : undefined}
                      key={`${controller.boardScope}/${phase}`}
                      rosterVersion={gmBoard && canMutate && !addingParty ? encounter!.version : undefined}
                      gmView={gmBoard}
                      groups={gmBoard ? encounter!.roster?.groups : undefined}
                      entities={visibleEntities}
                      initiativeOrder={encounter!.initiativeOrder}
                      currentTurn={controller.activeTurnIndex}
                      mode={phase === "setup" && !isPlayerBoard ? "edit" : "live"}
                      actions={actions}
                      canMutate={canMutate}
                      canControlEntity={canControlEntity}
                      canAdjustHpOf={canAdjustHpOf}
                      hpDisplayFor={hpDisplayForEntity}
                      readOnly={hideHpActions}
                      actionSource={actionSource}
                      guardedDamageTargetId={canMutate && sourceKey === "auto" ? autoCombatant?.instanceId : undefined}
                      selectedEntityId={selectedEntityId}
                      onSelectEntity={handleSelectEntity}
                      isPinned={effectiveIsPinned}
                      onTogglePin={handleTogglePin}
                      topAdornment={!gmBoard && turnDock}
                      bottomAdornment={!gmBoard && grave}
                    />
                    {!gmBoard && tools}
                  </div>
                </Panel>

                <Separator className={layoutStyles.panelResizeHandle} />

                <Panel
                  elementRef={setSidePanelElement}
                  defaultSize={gmBoard ? "37%" : "28%"}
                  minSize="300px"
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
                        {!controller.references.pins.length && selectedEntity && !(gmBoard && quickSheetShown) && (
                          <div
                            className={`${linkStyles.selectionMarker} ${linkStyles.sidepanelSelectionMarker}`}
                            aria-hidden="true"
                          >
                            <GiWarlockEye />
                          </div>
                        )}
                        {isPlayerBoard && !isHistory && isRunning && (
                          <div className={styles.playerActions}>
                            <PlayerActions controller={controller} board={effectBoard} member={selectedEntity}
                              onEffect={id => effectBoard.open(id)} />
                            <PlayerActionNotice visible={visibleEntities} hpDisplayFor={hpDisplayForEntity} scope={controller.boardScope} />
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
                          {sideCardSheetable && (
                            <button
                              type="button"
                              className={styles.sheetButton}
                              aria-haspopup="dialog"
                              aria-keyshortcuts="q"
                              title={quickSheetShown ? "Show stat block (q)" : "Open quick sheet (q)"}
                              aria-label={quickSheetShown ? "Show stat block" : `Open ${selectedEntity.displayName ?? selectedEntity.name}'s quick sheet`}
                              onClick={(event) => quickSheetShown ? sheetRoute.close() : openQuickSheet(selectedEntity.instanceId, event.currentTarget)}
                            >
                              {quickSheetShown ? "Stat block" : "Sheet"}
                            </button>
                          )}
                          {gmBoard && selectedEntity
                            ? !quickSheetShown && <CreatureReader key={selectedEntity.instanceId} entity={selectedEntity} />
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
                                selectedEntity ? linkStyles.linkedEntityCard : undefined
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
          </div>
        )}

        {canViewStats && statsEncounterId === encounterId && (
          <EncounterStatsModal
            campaignId={campaignId} expectedRun={isHistory ? controller.run?.runId : undefined}
            system={system}
            encounterId={encounterId}
            isGm={isGm}
            combatants={visibleEntities}
            onClose={() => setStatsEncounterId(null)}
          />
        )}
        {phase !== "ended" && !encounterEnded && pickerBoard && actions && isGm && currentUser && pickerBoard.id === encounterId && (
          <Dialog isOpen title="Add Entity to Encounter" onClose={closePicker}>
            <Builder prep={actions.prep} campaignId={campaignId} userId={currentUser.id} encounter={encounter ?? pickerBoard}
              settlingParty={addingParty || !!retryPartySync}
              disabled={!canMutate || isBootstrapping || !encounter} close={closePicker}
              add={(version, picks) => actions.prep.add(version, picks)} unanswered={lastSendUnconfirmed} />
          </Dialog>
        )}
      </div>
    </div>
    </PlayerActionNoticeProvider>
    </EffectBoard>
    </EncounterCampaignId.Provider>
  );
};
