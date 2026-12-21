import { PlayerPreferences } from "./PlayerPreferences.js";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { GiWarlockEye } from "react-icons/gi";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { PrepOverview } from "../Shared/Prep/PrepOverview.js";
import { Reserves } from "./Console/Reserves.js";
import { InitiativeEditor } from "../Shared/Prep/InitiativeEditor.js";
import { TurnDock } from "./TurnDock.js";
import { Overview } from "./Console/Overview.js";
import { SaveGrid } from "./Console/SaveGrid.js";
import { Pending } from "./Console/Pending.js";
import { TurnReminders } from "../Shared/Effects/TurnReminders.js";
import { Console } from "./Console/Console.js";
import { EncounterNotes } from "./Console/EncounterNotes.js";
import { EncounterStatsModal } from "../../Stats/EncounterStatsModal.js";
import { EncounterSettingsPanel } from "./EncounterSettingsPanel.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { InlineConfirm } from "../Shared/DnD5eEntityRow/InlineConfirm.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import styles from "./LiveEncounterView.module.css";
import linkStyles from "../Shared/SelectionLink.module.css";
import layoutStyles from "../../shared/EncounterLayout.module.css";
import { TargetBar } from "../Shared/TargetBar.js";
import { EffectBoard, useEffectPicker } from "../Shared/Effects/useEffectPicker.js";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { DnD5eEntityCard } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { Group, Panel, Separator } from "react-resizable-panels";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { MobilePlayerEncounterView } from "./MobilePlayerEncounterView.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import { Builder } from "../Shared/Prep/Builder.js";
import { SetupLibrary } from "../Shared/Prep/CompositionLibrary.js";
import { QuickSheetPanel } from "./QuickSheet/QuickSheetPanel.js";
import { useLiveEncounterController, type LiveEncounterController, type LiveEncounterProps } from "./useLiveEncounterController.js";

export const LiveEncounter: React.FC<LiveEncounterProps> = (props) => {
  const controller = useLiveEncounterController(props);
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
    isWritable, canMutate, canControlEntity, canAdjustHpOf, hpDisplayForEntity, hideHpActions,
    visibleEntities, graveEntities, activeEntityName, deathAnnouncement,
    selectedEntity, selectedEntityId, selectedEntityIsRedacted, effectiveIsPinned,
    handleSelectEntity, handleTogglePin, canEndTurn, nextTurnDisabled, handleNextTurn,
    actionSource, autoCombatant, sourceCombatants, sourceScope, sourceOptions, sourceKey, actingAs, setSourceOverride,
    quickSheet, sheetRoute, openQuickSheet, openQuickSheetPanel, quickSheetShown, quickSheetDock,
    headingRef, mySheetRef, setBoardAreaElement, setSidePanelElement,
    canViewStats, statsEncounterId, setStatsEncounterId, openStats,
    pickerBoard, openPicker, closePicker,
    partyFailed, retryPartyLookup, retryPartySync, addingParty, missingPartyMembers, addPartyTitle, handleAddParty,
    confirmingReset, setConfirmingReset, handleResetEncounter,
  } = controller;
  const sideCardSheetable = selectedEntity !== undefined && controller.sideCardSheetable;

  const saveReview = handleNextTurn.review ?? controller.saves.review;
  const gmBoard = isGm && !isPlayerBoard;
  const name = encounter?.name || (encounterEnded ? visitName : undefined);
  const effectBoard = useEffectPicker(controller);
  const { targets } = effectBoard;
  const [turnSlot, setTurnSlot] = useState<HTMLSpanElement | null>(null);
  const statsButton = canViewStats && (
    <button type="button" className="btn btn-secondary" aria-keyshortcuts="s" title="Stats & Log (s)" onClick={openStats}>Stats &amp; Log</button>
  );
  const turnDock = isRunning && encounter && (
    <>
      <TurnDock
        currentRound={encounter.currentRound}
        activeEntityName={activeEntityName}
        nextEntityName={controller.nextEntityName}
        correction={gmBoard ? <><span ref={setTurnSlot} style={{ display: "contents" }} />{statsButton}</> : undefined}
        onNextTurn={canEndTurn ? handleNextTurn.request : undefined}
        retry={controller.retryTurn}
        disabled={nextTurnDisabled}
        canMutate={canMutate}
        sourceSelector={canMutate || (isWritable && sourceCombatants.length > 1)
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

  const shellRef = useRef<HTMLDivElement>(null);
  useBoardFocus(gmBoard && sheetRoute.boardActive, encounterEnded, shellRef, headingRef);

  return (
    <EncounterCampaignId.Provider value={campaignId}>
    <EffectBoard value={effectBoard}>
    {phase !== "ended" && !encounterEnded && saveReview && <SaveGrid {...saveReview} />}
    <div className="page-container">
      <div ref={shellRef} data-gm-board={gmBoard || undefined} className={`${layoutStyles.encounterShell} ${styles.liveEncounterShell}`}>
        <div className={`${layoutStyles.encounterHeader} ${styles.stickyEncounterHeader}`}>
          <div className={layoutStyles.encounterTitle}>
            {onExit && <button type="button" className={`btn btn-ghost ${styles.backToList}`} onClick={onExit}>← Encounters</button>}
            <h1 title={name} ref={headingRef} tabIndex={-1}>
              {name ||
                (hasDataError
                  ? "Error Loading Encounter"
                  : "Loading Encounter...")}
            </h1>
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
                onClick={(event) => quickSheetShown
                  ? sheetRoute.close()
                  : openQuickSheet(quickSheet.defaultInstanceId, event.currentTarget)}
              >
                My sheet
              </button>
            )}
            {isPlayerBoard && <PlayerPreferences controller={controller} />}
            {(!gmBoard || !isRunning) && statsButton}
            {gmBoard && currentUser && encounter && actions && !encounterEnded && (
              <EncounterSettingsPanel key={`settings/${currentUser.id}/${campaignId}/${encounterId}`}
                unanswered={lastSendUnconfirmed} userId={currentUser.id} campaignId={campaignId} settings={encounter.settings} actions={actions} canMutate={canMutate && phase !== "ended"} />
            )}
            {canMutate && phase !== "ended" && encounter && actions && (
              <button type="button" className="btn btn-secondary" aria-keyshortcuts="a" title="Add entity (a)" onClick={openPicker}>
                + Add Entity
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
            {gmBoard && canMutate && !addingParty && encounter && actions && currentUser && phase === "setup" && (
              <PrepOverview key={encounterId} encounter={encounter} userId={currentUser.id}
                apply={(version, command) => actions.roster.apply(version, command)} unanswered={lastSendUnconfirmed} />
            )}
            {canMutate && encounter && actions && phase === "setup" && (
              <InitiativeEditor encounter={encounter} actions={actions} disabled={addingParty || isBootstrapping} unanswered={lastSendUnconfirmed} />
            )}
            {canMutate && actions && isRunning && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => actions.global.endCombat()}
                title="Stop advancing turns and mark the encounter as completed"
              >
                End combat
              </button>
            )}
            {!phase || phase === "setup" || isPlayerBoard || encounterEnded ? null : confirmingReset && canMutate ? (
              <InlineConfirm
                label="Reset encounter?"
                confirmLabel="Confirm reset: return to setup, return everyone from the grave, and restore all HP"
                cancelLabel="Cancel reset"
                onConfirm={handleResetEncounter}
                onCancel={() => setConfirmingReset(false)}
                className={styles.resetConfirm}
              />
            ) : (
              <button
                type="button"
                className={`btn btn-danger-ghost ${styles.resetButton}`}
                onClick={() => setConfirmingReset(true)}
                disabled={
                  !canMutate || !encounter || encounter.entities.length === 0
                }
                title={
                  canMutate
                    ? "Return to setup: reset round and turn, return everyone from the grave, and restore HP to max"
                    : "Only the GM can reset encounters"
                }
              >
                reset
              </button>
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

        {addingParty && <p role="status">Adding campaign party…</p>}
        {gmBoard && phase === "setup" && retryPartyLookup && <p role="alert">Could not load the party. Retry the lookup before adding PCs.</p>}
        {partyFailed && !addingParty && phase === "setup" && <p role="alert">Party addition failed or was unconfirmed. Check the roster and use Add party for missing PCs.</p>}
        {commandError && (
          <p role="alert" className={styles.liveMessageError}>
            {commandError}
          </p>
        )}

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
              Combat has ended.{isGm ? " Reset the encounter to run it again." : isHistory ? " This is a past fight; nothing here can be changed." : ""}
            </span>
            <button type="button" className="btn btn-secondary" onClick={openStats}>View Combat Summary</button>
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
        {encounterEnded || (isHistory && phase !== undefined && phase !== "ended") ? null : (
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
            ) : (
              <Group
                orientation="horizontal"
                className={`${layoutStyles.encounterPanels} ${styles.panelsLocked}`}
              >
                <Panel
                  defaultSize={gmBoard ? "60%" : 72}
                  minSize={gmBoard ? "570px" : 20}
                  className={`${layoutStyles.panelMinHeight} ${styles.entityListPanel}`}
                >
                  <div className={styles.initiative}>
                    {gmBoard && turnDock}
                    {targets && <TargetBar targets={targets} running={isRunning} />}
                    <DnD5eEntityList
                      targets={targets}
                      key={encounterId}
                      rosterVersion={gmBoard && canMutate && !addingParty ? encounter!.version : undefined}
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
                      bottomAdornment={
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
                      }
                    />
                    {currentUser && !encounterEnded && (isRunning || phase === "ended") && (
                      <Console key={`${currentUser.id}/${campaignId}/${encounterId}`} userId={currentUser.id}
                        campaignId={campaignId} encounterId={encounterId} isGm={gmBoard} turnSlot={turnSlot}
                        pendingCount={controller.saves.rows.length}
                        slots={{
                          Notes: gmBoard && isWritable && <EncounterNotes
                            userId={currentUser.id} campaignId={campaignId} encounterId={encounterId} />,
                          ...(isRunning && isWritable ? {
                            Pending: controller.saves.rows.length > 0 && <Pending controller={controller} />,
                            Overview: gmBoard && <Overview controller={controller} />,
                            Reserves: gmBoard && actions && encounter && <Reserves encounter={encounter}
                              apply={(version, command) => actions.roster.apply(version, command)}
                              unanswered={lastSendUnconfirmed} />,
                          } : {}),
                        }}
                        version={encounter?.version} confirm={isRunning && isWritable && actions
                          ? preview => actions.history.confirm(preview) : undefined} unanswered={lastSendUnconfirmed} />
                    )}
                  </div>
                </Panel>

                <Separator className={layoutStyles.panelResizeHandle} />

                <Panel
                  elementRef={setSidePanelElement}
                  defaultSize={gmBoard ? "40%" : 28}
                  minSize={gmBoard ? "300px" : 28}
                  className={
                    selectedEntity
                      ? layoutStyles.sidePanel
                      : layoutStyles.panelMinHeight
                  }
                >
                  <aside aria-label="Stat block" className={`${layoutStyles.sidePanelContent} ${styles.inspector}`}>
                    <div className={linkStyles.sidepanelSelectionAnchor}>
                      {selectedEntity && (
                        <div
                          className={`${linkStyles.selectionMarker} ${linkStyles.sidepanelSelectionMarker}`}
                          aria-hidden="true"
                        >
                          <GiWarlockEye />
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
                            title="Open quick sheet (q)"
                            aria-label={`Open ${selectedEntity.displayName ?? selectedEntity.name}'s quick sheet`}
                            onClick={(event) => openQuickSheet(selectedEntity.instanceId, event.currentTarget)}
                          >
                            Sheet
                          </button>
                        )}
                        <DnD5eEntityCard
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
                        />
                      </div>
                    </div>
                  </aside>
                </Panel>
              </Group>
            )}
            {openQuickSheetPanel && currentUser && (
              <QuickSheetPanel
                entity={openQuickSheetPanel.entity}
                openable={openQuickSheetPanel.openable}
                userId={currentUser.id}
                isGm={isGm}
                campaignId={campaignId}
                encounterId={encounterId}
                dock={quickSheetDock}
                onSwitch={sheetRoute.switchTo}
                onClose={sheetRoute.close}
              />
            )}
          </div>
        )}

        {canViewStats && statsEncounterId === encounterId && (
          <EncounterStatsModal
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
    </EffectBoard>
    </EncounterCampaignId.Provider>
  );
};
