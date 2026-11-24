import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GiWarlockEye } from "react-icons/gi";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterDetails } from "shared/domain/encounters/dnd5e/encounter.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import {
  type ActingContext,
  controlsEntity,
  hasControlledCombatant,
  hpDisplayFor,
  isInPlay,
  isVisibleTo,
  mayAdjustHp,
  mayRunEntity,
} from "shared/domain/encounters/dnd5e/view.js";
import { ToggleSwitch } from "../Shared/ToggleSwitch/ToggleSwitch.js";
import { useLiveEncounter } from "src/pages/EncounterManager/hooks/useLiveEncounter.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useOrderedEntities } from "src/pages/EncounterManager/hooks/dnd5e/useOrderedEntities.js";
import { useEntitySelection } from "src/pages/EncounterManager/hooks/dnd5e/useEntitySelection.js";
import { TurnDock, type SourceOption } from "./TurnDock.js";
import { EncounterStatsModal } from "../../Stats/EncounterStatsModal.js";
import { EncounterSettingsPanel } from "./EncounterSettingsPanel.js";
import { GraveSection } from "../Shared/GraveSection/GraveSection.js";
import { InlineConfirm } from "../Shared/DnD5eEntityRow/InlineConfirm.js";
import { EncounterCampaignId } from "../Shared/DnD5eEntityRow/PartyMemberToggle.js";
import styles from "./LiveEncounterView.module.css";
import linkStyles from "../Shared/SelectionLink.module.css";
import layoutStyles from "../../shared/EncounterLayout.module.css";
import { DnD5eEntityList } from "../Shared/DnD5eEntityList.js";
import { DnD5eEntityCard } from "../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { Group, Panel, Separator } from "react-resizable-panels";
import Dialog from "src/components/Dialog/Dialog.js";
import { EntityPicker } from "../Shared/EntityPicker/EntityPicker.js";
import { parseEncounterPath } from "src/app/campaignSelection.js";
import { useMyCharacterSummaries } from "src/pages/Compendium/api/query/useMyCharacterQueries.js";
import { quickSheetEligibility } from "./QuickSheet/quickSheetEligibility.js";
import { useQuickSheetRoute } from "./QuickSheet/useQuickSheetRoute.js";
import { QuickSheetPanel } from "./QuickSheet/QuickSheetPanel.js";
import { useQuickSheetDock } from "./QuickSheet/useQuickSheetDock.js";

type LiveEncounterProps = {
  system: SystemType;
  /** The campaign the encounter was opened in; its details are read from that campaign. */
  campaignId: number;
  encounterId: number;
  isGm: boolean;
  /** Absent on the player board, which has no prep list to return to. */
  onExit?: () => void;
  /**
   * The player board: the encounter's metadata comes with the campaign's current encounter or its
   * history, so the campaign's encounter list is not read. No prep, turn, reset or exit controls.
   * On the current board a player acts by the table policy (`mayAdjustHp`, `mayRunEntity`); a
   * `history` board is read-only.
   */
  playerBoard?: { details: DnD5eEncounterDetails; history?: boolean };
};

export const LiveEncounter: React.FC<LiveEncounterProps> = ({
  system,
  campaignId,
  encounterId,
  isGm,
  onExit,
  playerBoard,
}) => {
  const { currentUser } = useAuth();
  const {
    encounter,
    isLoading,
    isLifecycleReady,
    lifecycleError,
    commandError,
    encounterEnded,
    lastOperation,
    actions,
  } = useLiveEncounter(system, campaignId, encounterId, playerBoard?.details);
  const isPlayerBoard = playerBoard !== undefined;
  const isHistory = playerBoard?.history === true;

  const phase = encounter?.phase;
  const isRunning = phase === "running";
  const connectionFailed = !isLifecycleReady && lifecycleError !== null;
  const hasDataError = (isLifecycleReady && !isLoading && !encounter) || connectionFailed;
  const isBootstrapping = isLoading || !isLifecycleReady || !actions;
  const isWritable = !isHistory && isLifecycleReady && !encounterEnded;
  // GM powers: membership, phases, turns, settings, the grave.
  const canMutate = isGm && isWritable;
  const viewer = useMemo(() => ({ userId: currentUser?.id, isGm }), [currentUser?.id, isGm]);
  const settings = encounter?.settings;
  const hpDisplayForEntity = useCallback(
    (entity: DnD5eEntity) => (settings ? hpDisplayFor(viewer, entity, settings) : "exact"),
    [viewer, settings]
  );
  // The same rules the server applies when it executes the command.
  const acting = useMemo<ActingContext<DnD5eEntity>>(
    () => ({ isGm, running: isRunning, controls: (entity) => controlsEntity(viewer, entity), hpDisplay: hpDisplayForEntity }),
    [isGm, isRunning, viewer, hpDisplayForEntity]
  );
  const allEntities = encounter?.entities;
  // Initiative of one entity. Its HP editors also require exact HP visibility.
  const canControlEntity = useCallback(
    (entity: DnD5eEntity) => isWritable && mayRunEntity(acting, entity),
    [isWritable, acting]
  );
  // Damage and healing: the GM, or during the fight any player with a combatant in play.
  const canAdjustHpOf = useCallback(
    (entity: DnD5eEntity) => isWritable && mayAdjustHp(acting, allEntities ?? [], entity),
    [isWritable, acting, allEntities]
  );
  // A player who may not deal damage (an observer, or outside the fight) gets no HP controls at all.
  const hideHpActions = isPlayerBoard && !(isWritable && isRunning && hasControlledCombatant(acting, allEntities ?? []));
  const [isEntityPickerOpen, setIsEntityPickerOpen] = useState(false);
  const [addHidden, setAddHidden] = useState(false);
  // Everything below draws from this list, so a hidden entity never reaches a player's screen.
  const visibleEntities = useMemo(
    () => encounter?.entities.filter((entity) => isVisibleTo(viewer, entity)) ?? [],
    [encounter?.entities, viewer]
  );

  const [userSelectedEntityId, setUserSelectedEntityId] = useState<number | undefined>();
  const [isPinned, setIsPinned] = useState(false);
  // Tracks the round+turn at which the user last clicked a row.
  // The peek expires when either value changes, so wrap-around to the same
  // turn index in a later round does not falsely reactivate the peek.
  const [peekAt, setPeekAt] = useState<{ round: number; turn: number } | undefined>();
  const [confirmingReset, setConfirmingReset] = useState(false);

  const orderedEntities = useOrderedEntities(
    visibleEntities,
    encounter?.initiativeOrder ?? []
  );
  const graveEntities = useMemo(
    () => visibleEntities.filter((entity) => entity.inGrave),
    [visibleEntities]
  );
  // Grave members stay selectable (and pinnable) so the side card can show them.
  const selectableEntities = useMemo(
    () => [...orderedEntities, ...graveEntities],
    [orderedEntities, graveEntities]
  );

  // Nobody holds the turn before combat starts or after it ends.
  const activeEntity = isRunning
    ? encounter?.entities.find((entity) => entity.instanceId === encounter.initiativeOrder[encounter.currentTurn])
    : undefined;
  const currentTurnIndex = encounter?.currentTurn;
  const currentRound = encounter?.currentRound;
  const sourceScope = `${encounterId}:${currentUser?.id}:${phase}:${currentRound}:${currentTurnIndex}:${activeEntity?.instanceId}`;
  const [sourceOverride, setSourceOverride] = useState<{ scope: string; key: string }>();
  const sourceCombatants = orderedEntities.filter((entity) => canMutate || (isInPlay(entity) && acting.controls(entity)));
  const autoCombatant = sourceCombatants.find((entity) => entity.instanceId === activeEntity?.instanceId)
    ?? (isGm ? undefined : sourceCombatants[0]);
  const autoSource: CombatEventSource = autoCombatant
    ? { kind: "combatant", instanceId: autoCombatant.instanceId }
    : { kind: "unknown" };
  const sourceOptions: SourceOption[] = [
    { key: "auto", label: isGm ? "Current Turn (Auto)" : "Automatic", source: autoSource },
    ...sourceCombatants.map((entity): SourceOption => ({
      key: String(entity.instanceId),
      label: entity.displayName ?? entity.name,
      source: { kind: "combatant", instanceId: entity.instanceId },
    })),
    ...(canMutate ? [
      { key: "environment", label: "Environment / Hazard", source: { kind: "environment" } },
      { key: "unknown", label: "Unattributed", source: { kind: "unknown" } },
    ] satisfies SourceOption[] : []),
  ];
  const selectedSource = sourceOverride?.scope === sourceScope
    ? sourceOptions.find((option) => option.key === sourceOverride.key)
    : undefined;
  if (sourceOverride && !selectedSource) setSourceOverride(undefined);
  const sourceKey = selectedSource?.key ?? "auto";
  const actionSource = selectedSource?.source ?? autoSource;
  const actingAs = sourceKey === "auto"
    ? autoCombatant
      ? `${autoCombatant.displayName ?? autoCombatant.name}${autoCombatant === activeEntity ? " (Turn)" : ""}`
      : "Unattributed"
    : selectedSource?.label;

  // Quick sheet (surfaces U7). A player's openable PCs need their authorized My Characters list; the
  // private sheet is read only while the panel is open.
  const controlsVisiblePc = !isGm && visibleEntities.some((entity) => entity.role === "pc" && controlsEntity(viewer, entity));
  const myCharacters = useMyCharacterSummaries(currentUser?.id ?? 0, campaignId, {
    enabled: currentUser !== undefined && currentUser !== null && controlsVisiblePc && !isHistory,
  });
  const authorizedTemplateIds = useMemo(
    () => (myCharacters.data ? new Set(myCharacters.data.map((summary) => summary.templateId)) : undefined),
    [myCharacters.data]
  );
  // A past, ended or deleted board offers no sheet; the URL is dropped without waiting for the board.
  const boardClosed = isHistory || encounterEnded || phase === "ended";
  const quickSheet = quickSheetEligibility({
    viewer,
    isGm,
    visibleEntities,
    actionSource,
    authorizedTemplateIds,
    isHistory: boardClosed,
  });
  const isBoardPath = useCallback((pathname: string) => {
    const route = parseEncounterPath(pathname);
    return route?.campaignId === campaignId && route.encounterId === (isPlayerBoard && !isHistory ? null : encounterId);
  }, [campaignId, encounterId, isPlayerBoard, isHistory]);
  const sheetRoute = useQuickSheetRoute(encounterId, isBoardPath);
  const eligibilityResolved = boardClosed || (!!encounter && !isBootstrapping
    && (isGm || !controlsVisiblePc || authorizedTemplateIds !== undefined));
  const quickSheetEntity = sheetRoute.requestedId === undefined
    ? undefined
    : quickSheet.openable.find((entity) => entity.instanceId === sheetRoute.requestedId);
  const { foreign: foreignSheet, requestedId: requestedSheetId, close: closeSheet, discard: discardSheet } = sheetRoute;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeadingAfterSwitch = useRef(false);
  // Close on loss (removed, hidden, control or eligibility lost, ended, history) and drop a value this
  // viewer may not open, once the board and eligibility are known. Neither reads the private sheet.
  useEffect(() => {
    if (foreignSheet) {
      focusHeadingAfterSwitch.current = true;
      discardSheet();
    } else if (requestedSheetId !== undefined && !quickSheetEntity && eligibilityResolved) closeSheet();
  }, [foreignSheet, requestedSheetId, quickSheetEntity, eligibilityResolved, closeSheet, discardSheet]);

  useEffect(() => {
    if (!focusHeadingAfterSwitch.current || !headingRef.current || !sheetRoute.boardActive) return;
    focusHeadingAfterSwitch.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current.focus();
  });

  const mySheetRef = useRef<HTMLButtonElement>(null);
  const sheetTriggerRef = useRef<HTMLElement | null>(null);
  // While the board reloads (a template change, a reconnect) the open panel keeps its last instance
  // instead of closing and reopening; it closes once the board is known again without it.
  const [heldQuickSheet, setHeldQuickSheet] = useState<{ entity: DnD5eEntity; openable: DnD5eEntity[] }>();
  let openQuickSheetPanel = heldQuickSheet;
  if (quickSheetEntity) {
    openQuickSheetPanel = { entity: quickSheetEntity, openable: quickSheet.openable };
    if (heldQuickSheet?.entity !== quickSheetEntity) setHeldQuickSheet(openQuickSheetPanel);
  } else if (eligibilityResolved || hasDataError || heldQuickSheet?.entity.instanceId !== requestedSheetId) {
    openQuickSheetPanel = undefined;
    if (heldQuickSheet) setHeldQuickSheet(undefined);
  }
  const quickSheetShown = openQuickSheetPanel !== undefined && currentUser !== undefined && currentUser !== null;
  const [boardAreaElement, setBoardAreaElement] = useState<HTMLDivElement | null>(null);
  const [sidePanelElement, setSidePanelElement] = useState<HTMLDivElement | null>(null);
  const quickSheetDock = useQuickSheetDock(boardAreaElement, sidePanelElement, quickSheetShown);
  const quickSheetWasShown = useRef(false);
  // Focus returns to the opening trigger, else My sheet, else the encounter heading; only when the
  // panel took focus with it (Back, Escape, Close or a loss), never while another section shows.
  useEffect(() => {
    const wasShown = quickSheetWasShown.current;
    quickSheetWasShown.current = quickSheetShown;
    if (!wasShown || quickSheetShown || !sheetRoute.boardActive) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    [sheetTriggerRef.current, mySheetRef.current, headingRef.current].find((element) => element?.isConnected)?.focus();
  });
  const openQuickSheet = (instanceId: number | undefined, trigger: HTMLElement) => {
    if (instanceId === undefined) return;
    sheetTriggerRef.current = trigger;
    if (quickSheetShown) sheetRoute.switchTo(instanceId);
    else sheetRoute.open(instanceId);
  };

  const canViewStats = !encounterEnded && (phase === "ended" || (isGm && isRunning));
  const [statsEncounterId, setStatsEncounterId] = useState<number | null>(null);
  if (statsEncounterId !== null && (!canViewStats || statsEncounterId !== encounterId)) {
    setStatsEncounterId(null);
  }
  const openStats = () => setStatsEncounterId(encounterId);

  // Peek is valid only for the exact round+turn at which the user clicked.
  // Using both values ensures wrap-around (same turn index, later round) doesn't
  // falsely reactivate a stale peek.
  const isPeekValid =
    peekAt !== undefined &&
    peekAt.round === currentRound &&
    peekAt.turn === currentTurnIndex;
  const pinnedEntityStillActive = selectableEntities.some((entity) => entity.instanceId === userSelectedEntityId);
  const effectiveIsPinned = isPinned && pinnedEntityStillActive;
  // Clear a lost selection before committing the render, so a later restoration
  // cannot accidentally reactivate an old pin.
  if (encounter && userSelectedEntityId !== undefined && !pinnedEntityStillActive) {
    setIsPinned(false);
    setUserSelectedEntityId(undefined);
    setPeekAt(undefined);
  }
  const effectiveUserSelectedId = effectiveIsPinned
    ? userSelectedEntityId
    : (isPeekValid ? userSelectedEntityId : undefined);

  const selectedEntityId = useEntitySelection(
    selectableEntities,
    effectiveUserSelectedId,
    activeEntity?.instanceId
  );

  const selectedEntity = selectableEntities.find((entity) => entity.instanceId === selectedEntityId);
  const sideCardSheetable = isGm && selectedEntity !== undefined && quickSheet.openable.includes(selectedEntity);
  const activeEntityName = !activeEntity
    ? "No active entity"
    : isVisibleTo(viewer, activeEntity)
      ? activeEntity.displayName ?? activeEntity.name
      : "Hidden combatant";
  const selectedEntityIsRedacted = selectedEntity !== undefined && hpDisplayForEntity(selectedEntity) !== "exact";

  const handleSelectEntity = useCallback((entityId: number) => {
    setUserSelectedEntityId(entityId);
    if (!effectiveIsPinned) {
      setIsPinned(false);
      // Record the current round+turn so the peek expires when either changes.
      if (currentTurnIndex !== undefined && currentRound !== undefined) {
        setPeekAt({ round: currentRound, turn: currentTurnIndex });
      }
    }
    // If already pinned, clicking another row just moves the pin target.
  }, [effectiveIsPinned, currentTurnIndex, currentRound]);

  const handleTogglePin = useCallback(() => {
    if (!effectiveIsPinned) {
      // Pinning: lock the currently displayed entity across turns.
      setUserSelectedEntityId(selectedEntityId);
      setPeekAt(undefined);
      setIsPinned(true);
    } else {
      // Unpinning: snap back to the active turn entity.
      setUserSelectedEntityId(undefined);
      setPeekAt(undefined);
      setIsPinned(false);
    }
  }, [effectiveIsPinned, selectedEntityId]);
  const canEndTurn = canMutate;
  const nextTurnDisabled = !canEndTurn || !encounter || encounter.initiativeOrder.length === 0;
  const deathAnnouncement = lastOperation?.appliedEvents.flatMap((event) => {
    if (event.type !== "moveToGrave" && event.type !== "restoreFromGrave") return [];
    const entity = visibleEntities.find((candidate) => candidate.instanceId === event.values.targetId);
    if (!entity) return [];
    const name = entity.displayName ?? entity.name;
    return [`${name} ${event.type === "moveToGrave" ? "moved to the grave" : "returned to initiative"}.`];
  }).join(" ");

  const handleNextTurn = () => {
    if (!canEndTurn || !encounter || !actions) return;
    actions.global.nextTurn();
  };

  const handleAddEntity = (templateId: number, name: string, hp: number) => {
    setIsEntityPickerOpen(false);
    if (!canMutate || !actions) return;
    actions.global.addEntity(templateId, name, hp, addHidden);
  };

  // The cached party is a preview. The command uses the current party and board on the server.
  const { data: party, error: partyError } = useCampaignParty(campaignId, { enabled: isGm, refetchOnMount: true });
  const [addingParty, setAddingParty] = useState(false);
  const missingPartyMembers = useMemo(() => {
    const present = new Set(encounter?.entities.map(entity => entity.templateId));
    return (party ?? []).filter(member => !present.has(member.entityId));
  }, [party, encounter?.entities]);

  const handleAddParty = async () => {
    if (!canMutate || !actions || addingParty || missingPartyMembers.length === 0) return;
    setAddingParty(true);
    try {
      await actions.global.addParty();
    } finally {
      setAddingParty(false);
    }
  };

  let addPartyTitle = "Every party member is already here.";
  if (addingParty) addPartyTitle = "Adding the party…";
  else if (missingPartyMembers.length) addPartyTitle = `Add ${missingPartyMembers.map(member => member.name).join(", ")}`;
  else if (partyError) addPartyTitle = "Failed to load the party.";
  else if (!party) addPartyTitle = "Loading the party…";
  else if (!party.length) addPartyTitle = "This campaign has no party yet. Add player characters to it on the Campaigns page.";

  const handleResetEncounter = () => {
    setConfirmingReset(false);
    if (!canMutate || !encounter || !actions) return;
    actions.global.resetEncounter();
  };

  const stepSelectedEntity = (delta: 1 | -1) => {
    if (selectableEntities.length === 0) return false;
    const currentIndex = selectableEntities.findIndex((entity) => entity.instanceId === selectedEntityId);
    const nextIndex = currentIndex === -1
      ? (delta > 0 ? 0 : selectableEntities.length - 1)
      : Math.max(0, Math.min(selectableEntities.length - 1, currentIndex + delta));
    const next = selectableEntities[nextIndex];
    if (!next) return false;
    handleSelectEntity(next.instanceId);
    boardAreaElement
      ?.querySelector<HTMLElement>(`[data-entity-instance-id="${next.instanceId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const focusSelectedHpInput = () => {
    if (selectedEntityId === undefined) return false;
    const input = boardAreaElement?.querySelector<HTMLInputElement>(
      `[data-entity-instance-id="${selectedEntityId}"] input[aria-label="HP amount"]`,
    );
    if (!input || input.disabled) return false;
    input.focus();
    input.select();
  };

  const toggleQuickSheetByKey = () => {
    if (quickSheetShown) {
      sheetRoute.close();
      return;
    }
    const targetId = isGm
      ? (sideCardSheetable ? selectedEntity.instanceId : quickSheet.defaultInstanceId)
      : quickSheet.defaultInstanceId;
    if (targetId === undefined) return false;
    const trigger = mySheetRef.current ?? headingRef.current;
    if (trigger) openQuickSheet(targetId, trigger);
    else sheetRoute.open(targetId);
  };

  useKeyboardShortcuts({
    id: `live-encounter-${encounterId}`,
    title: "Live Encounter",
    priority: 10,
    enabled: sheetRoute.boardActive && !isBootstrapping && !hasDataError,
    shortcuts: [
      ...(canEndTurn && isRunning && !nextTurnDisabled
        ? [
            {
              id: "enc-next-turn",
              bindings: [{ key: "t" }],
              label: "Next turn",
              section: "view" as const,
              action: () => {
                handleNextTurn();
              },
            },
          ]
        : []),
      {
        id: "enc-select-next",
        bindings: [{ key: "j" }],
        label: "Select next combatant",
        section: "view",
        action: () => stepSelectedEntity(1),
      },
      {
        id: "enc-select-prev",
        bindings: [{ key: "k" }],
        label: "Select previous combatant",
        section: "view",
        action: () => stepSelectedEntity(-1),
      },
      ...(selectedEntity
        ? [
            {
              id: "enc-pin-selected",
              bindings: [{ key: "p" }],
              label: "Pin / Unpin selected combatant",
              section: "view" as const,
              action: () => {
                handleTogglePin();
              },
            },
          ]
        : []),
      ...(isRunning && activeEntity
        ? [
            {
              id: "enc-jump-active",
              bindings: [{ key: "0" }],
              label: "Jump to active turn combatant",
              section: "view" as const,
              action: () => {
                setUserSelectedEntityId(undefined);
                setPeekAt(undefined);
                setIsPinned(false);
                boardAreaElement
                  ?.querySelector<HTMLElement>(`[data-entity-instance-id="${activeEntity.instanceId}"]`)
                  ?.scrollIntoView({ block: "nearest" });
              },
            },
          ]
        : []),
      ...(isRunning && !hideHpActions && selectedEntity
        ? [
            {
              id: "enc-focus-hp",
              bindings: [{ key: "d" }],
              label: "Quick damage / heal selected (Enter / Shift+Enter)",
              section: "view" as const,
              action: () => focusSelectedHpInput(),
            },
          ]
        : []),
      ...(canMutate && encounter && actions
        ? [
            {
              id: "enc-add-entity",
              bindings: [{ key: "a" }],
              label: "Add entity to encounter",
              section: "view" as const,
              action: () => {
                setIsEntityPickerOpen(true);
              },
            },
          ]
        : []),
      ...(canViewStats
        ? [
            {
              id: "enc-open-stats",
              bindings: [{ key: "s" }],
              label: "Open Stats & Log",
              section: "view" as const,
              action: () => {
                openStats();
              },
            },
          ]
        : []),
      ...(quickSheet.openable.length > 0 || quickSheetShown
        ? [
            {
              id: "enc-toggle-quicksheet",
              bindings: [{ key: "q" }],
              label: isGm ? "Toggle PC quick sheet" : "Toggle My sheet",
              section: "view" as const,
              action: () => toggleQuickSheetByKey(),
            },
          ]
        : []),
    ],
  });

  return (
    <EncounterCampaignId.Provider value={campaignId}>
    <div className="page-container">
      <div className={`${layoutStyles.encounterShell} ${styles.liveEncounterShell}`}>
        <div className={`${layoutStyles.encounterHeader} ${styles.stickyEncounterHeader}`}>
          <div className={layoutStyles.encounterTitle}>
            <h1 ref={headingRef} tabIndex={-1}>
              {encounter?.name ||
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
            {canViewStats && (
              <button type="button" className="btn btn-secondary" aria-keyshortcuts="s" title="Stats & Log (s)" onClick={openStats}>Stats &amp; Log</button>
            )}
            {isGm && encounter && actions && (
              <EncounterSettingsPanel settings={encounter.settings} actions={actions} canMutate={canMutate} />
            )}
            {canMutate && encounter && actions && (
              <button type="button" className="btn btn-secondary" aria-keyshortcuts="a" title="Add entity (a)" onClick={() => setIsEntityPickerOpen(true)}>
                + Add Entity
              </button>
            )}
            {canMutate && encounter && actions && phase === "setup" && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleAddParty}
                disabled={addingParty || missingPartyMembers.length === 0}
                title={addPartyTitle}
              >
                + Add party
              </button>
            )}
            {canMutate && encounter && actions && phase === "setup" && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => actions.global.startCombat()}
                disabled={encounter.initiativeOrder.length === 0}
                title={
                  encounter.initiativeOrder.length === 0
                    ? "Add at least one entity before starting combat"
                    : "Begin round 1 with the current initiative order"
                }
              >
                Start combat
              </button>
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
            {!phase || phase === "setup" || isPlayerBoard ? null : confirmingReset && canMutate ? (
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
            {onExit && <button type="button" className="btn btn-secondary" onClick={onExit}>Exit encounter</button>}
          </div>
        </div>

        {lifecycleError && (
          <p role="alert" className={styles.liveMessageError}>
            Connection error: {lifecycleError}
          </p>
        )}

        {commandError && (
          <p role="alert" className={styles.liveMessageError}>
            Action failed: {commandError}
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

        {isHistory && phase !== undefined && phase !== "ended" ? null : (
          <div ref={setBoardAreaElement} className={styles.boardArea}>
            {hasDataError ? (
              <div className={layoutStyles.encounterLoading}>
                <p>Failed to load encounter data.</p>
              </div>
            ) : isBootstrapping ? (
              <div className={layoutStyles.encounterLoading}>
                <p>Connecting to encounter...</p>
              </div>
            ) : (
              <Group
                orientation="horizontal"
                className={`${layoutStyles.encounterPanels} ${styles.panelsLocked}`}
              >
                <Panel
                  defaultSize={72}
                  minSize={20}
                  className={`${layoutStyles.panelMinHeight} ${styles.entityListPanel}`}
                >
                  {/* <EncounterDetails encounter={encounter!} /> */}
                  <DnD5eEntityList
                    entities={visibleEntities}
                    initiativeOrder={encounter!.initiativeOrder}
                    currentTurn={isRunning ? encounter!.currentTurn : undefined}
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
                    topAdornment={isRunning &&
                      <TurnDock
                        currentRound={encounter!.currentRound}
                        activeEntityName={activeEntityName}
                        onNextTurn={isPlayerBoard ? undefined : handleNextTurn}
                        disabled={nextTurnDisabled}
                        canMutate={canEndTurn}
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
                    }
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
                </Panel>

                <Separator className={layoutStyles.panelResizeHandle} />

                <Panel
                  elementRef={setSidePanelElement}
                  defaultSize={28}
                  minSize={28}
                  className={
                    selectedEntity
                      ? layoutStyles.sidePanel
                      : layoutStyles.panelMinHeight
                  }
                >
                  <aside className={layoutStyles.sidePanelContent}>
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
                          entity={selectedEntity}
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
        <Dialog
          isOpen={isEntityPickerOpen}
          onClose={() => setIsEntityPickerOpen(false)}
          title="Add Entity to Encounter"
        >
          <ToggleSwitch
            checked={addHidden}
            onChange={setAddHidden}
            label="Add hidden from players"
            help="Players will not see the entity until you reveal it from its options."
          />
          <EntityPicker
            campaignId={campaignId}
            onSelect={handleAddEntity}
            onCancel={() => setIsEntityPickerOpen(false)}
            title="Select an entity to add"
          />
        </Dialog>
      </div>
    </div>
    </EncounterCampaignId.Provider>
  );
};
