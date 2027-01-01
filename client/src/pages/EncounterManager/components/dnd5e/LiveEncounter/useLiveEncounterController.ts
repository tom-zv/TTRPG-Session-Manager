import { creditAt } from "shared/domain/encounters/dnd5e/combat/credit.js";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ENCOUNTER_KEYS } from "../../../api/dnd5e/encounters/query/keys.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { additionReceipt } from "../Shared/Prep/partyAdditions.js";
import type { PartyRecord } from "../Shared/Prep/usePartyAdditions.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterDetails } from "shared/domain/encounters/dnd5e/encounter.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
import {
  type ActingContext,
  controlsEntity,
  hasControlledCombatant,
  hpDisplayFor,
  isInPlay,
  isVisibleTo,
  mayAdjustHp,
  mayRunEntity,
  turnAccess,
  turnRunId,
} from "shared/domain/encounters/dnd5e/view.js";
import { linkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { ApplicationIntent, SaveResolution } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { boardSeen, forecastReminders, pendingReminders, scheduleOf, type ReminderAnswer, type ScheduleCommand } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { useImmunityFeedback } from "../Shared/Effects/immunity.js";
import { saveRows } from "./Console/saveRows.js";
import { isImmediate } from "./Console/useCorrections.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { SlotId, TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot, isExtraTurn, scheduledSuccessor, turnSlots, turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { sharedTurn } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { PlayerSelectionState } from "../../../api/dnd5e/encounters/query/useEncounterListState.js";
import { useHistory } from "../../../api/dnd5e/encounters/query/useHistory.js";
import { UNCONFIRMED_ACTION } from "../../../hooks/useGenericLiveEncounter.js";
import { useCombatTargets } from "../../../hooks/useCombatTargets.js";
import { useLiveEncounter } from "src/pages/EncounterManager/hooks/useLiveEncounter.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useOrderedEntities } from "src/pages/EncounterManager/hooks/dnd5e/useOrderedEntities.js";
import { useInspectorPins } from "./useInspectorPins.js";
import { useEntitySelection } from "src/pages/EncounterManager/hooks/dnd5e/useEntitySelection.js";
import type { SourceOption } from "./TurnDock.js";
import { parseEncounterPath } from "src/app/campaignSelection.js";
import { focusIsHandedOn } from "src/services/keyboard/handOnFocus.js";
import { useMyCharacterSummaries } from "src/pages/Compendium/api/query/useMyCharacterQueries.js";
import { quickSheetEligibility } from "./QuickSheet/quickSheetEligibility.js";
import { useQuickSheetRoute } from "./QuickSheet/useQuickSheetRoute.js";
import { useReminderNotice } from "./useReminderNotice.js";
import { useNamedUses } from "./useNamedUses.js";
import { useTurnMoves } from "./useTurnMoves.js";
import { useTurnReview } from "./useTurnReview.js";
import { useCheckNotice } from "./useCheckNotice.js";
import { useQuickSheetDock } from "./QuickSheet/useQuickSheetDock.js";

export type LiveEncounterProps = {
  selection?: PlayerSelectionState;
  includeParty?: boolean;
  /** The GM just created this encounter from the library. Calling it gives up the permission to send its setup. */
  onLibraryArrival?: () => void;
  onJoined?: () => void;
  system: SystemType;
  /** The campaign the encounter was opened in; its details are read from that campaign. */
  campaignId: number;
  encounterId: number;
  isGm: boolean;
  /** The GM's direct, campaign-validated read for this visit. */
  gmDetails?: DnD5eEncounterDetails;
  /** Absent on the player board, which has no prep list to return to. */
  onExit?: () => void;
  /**
   * The player board: the encounter's metadata comes with the campaign's current encounter or its
   * history, so the campaign's encounter list is not read. No prep, reset or exit controls.
   * On the current board a player acts by the table policy (`mayAdjustHp`, `mayRunEntity`); a
   * `history` board is read-only.
   */
  playerBoard?: { details: DnD5eEncounterDetails; history?: boolean; runId?: string | null; endedAt?: string | null };
};

// Player copies already carry their public ordinals from encounter composition.
const memberName = (entity: DnD5eEntity) => entity.privateLabel || entity.displayName || entity.name;

/** Which of a combatant's turns this is, for the row that stands for it. */
const turnRef = (turn: { slot: TurnSlot; extra: boolean } | undefined) => turn && { slotId: turn.slot.id, extra: turn.extra };

export function useLiveEncounterController({
  system,
  campaignId,
  encounterId,
  isGm: gmVisit,
  selection,
  gmDetails,
  includeParty,
  onJoined,
  onExit,
  playerBoard,
}: LiveEncounterProps) {
  const { currentUser, sessionToken } = useAuth();
  const [visit, setVisit] = useState({ sessionToken, revision: 0 });
  if (visit.sessionToken !== sessionToken) setVisit({ sessionToken, revision: visit.revision + 1 });
  const isGm = !!(gmVisit && currentUser?.isGm && !playerBoard);
  const immunity = useImmunityFeedback(isGm
    ? `${currentUser.id}/${campaignId}/${encounterId}` : undefined);
  const reminders = useReminderNotice(isGm ? `${currentUser.id}/${campaignId}/${encounterId}` : undefined);
  const { receive: receiveReminders, receiveOwn: receiveOwnTurn } = reminders;
  const { moves: turnMoves, receive: receiveTurn } = useTurnMoves(`${currentUser?.id}/${campaignId}/${encounterId}`);
  // A queue drain can apply several operations before React displays the board.
  // Capture control at entry so a later reveal or grant cannot create a cue.
  const controlled = useRef(new Set<number>());
  // The turn last seen on any state the board got, null when nobody had one. A snapshot comes before any operation.
  const seenTurn = useRef<number | null>(null);
  const [cue, setCue] = useState<{ version: number; turn: number; members: number[] }>();
  const observeTurn = useCallback<NonNullable<typeof immunity.receive>>((state, operation) => {
    const live = state.phase === "running" ? rosterState(state) : undefined;
    const turn = live?.roster.schedule.occurrence?.id ?? null;
    const previous = seenTurn.current;
    seenTurn.current = turn;
    if (!operation || !live || document.hidden ||
      operation.appliedEvents.some(event => event.type === "restoreCombat" || event.type === "resetEncounter")) {
      setCue(undefined);
      return;
    }
    if (turn === null || turn === previous) {
      setCue(last => last?.turn === turn ? last : undefined);
      return;
    }
    const slot = currentSlot(live);
    const members = live.entityStates.filter(entity => slot?.memberIds.includes(entity.instanceId) &&
      controlled.current.has(entity.instanceId) && isInPlay(entity)).map(entity => entity.instanceId);
    setCue(members.length ? { version: operation.version, turn, members } : undefined);
  }, []);
  // A replacement snapshot can skip an entire Reset and Start. Do not revive
  // an earlier action until history has identified the run of that snapshot.
  const observedVersion = useRef<number | undefined>(undefined);
  const [checkVersion, setCheckVersion] = useState<number>();
  // The latest party addition this page asked for, read from the operation that request caused.
  const [partyRecord, setPartyRecord] = useState<PartyRecord>();
  const partyReceived = useRef(false);
  // The last effect command this page sent alone and saw applied, with the version it became.
  const [ownEffect, setOwnEffect] = useState<{ command: ApplicationIntent; version: number }>();
  const receiveOwn = useCallback((operation: EncounterOperation<DnD5eEncounterEvent>, requested: readonly DnD5eEncounterEvent[],
    state: DnD5eEncounterState) => {
    receiveOwnTurn(operation, requested);
    const [only] = requested;
    if (requested.length === 1 && only.type === "effect") setOwnEffect({ command: only.values, version: operation.version });
    const receipt = additionReceipt(operation, requested, state);
    if (!receipt) return;
    partyReceived.current = true;
    if (receipt.ids.length) setPartyRecord({ attribution: "exact", receipt });
  }, [receiveOwnTurn]);
  const receive = playerBoard && !playerBoard.history && !isGm ? observeTurn : immunity.receive;
  const observeBoard = useCallback<NonNullable<typeof receive>>((state, operation) => {
    if (!operation && observedVersion.current !== undefined && state.version !== observedVersion.current) {
      setCheckVersion(state.phase === "running" ? state.version : undefined);
    }
    observedVersion.current = state.version;
    receive?.(state, operation);
    receiveReminders(state, operation);
    receiveTurn(state, operation);
  }, [receive, receiveReminders, receiveTurn]);
  const {
    encounter,
    hold,
    retryDetails,
    isLoading,
    isLifecycleReady,
    lifecycleError,
    commandError, privateNotes, dismissNotes,
    encounterEnded,
    lastOperation,
    rejoin,
    reconnect,
    reconnectOverdue,
    lastSendUnconfirmed,
    lastSendUnsent,
    lastSendOperation,
    losses,
    syncs,
    readFailed,
    accessRefused,
    actions,
  } = useLiveEncounter(system, campaignId, encounterId, playerBoard?.details ?? gmDetails,
    observeBoard, receiveOwn);
  const isPlayerBoard = playerBoard !== undefined;
  const isHistory = playerBoard?.history === true;
  // The Activity log shows what a send without an answer did. Each request brings it to the front.
  const [activityRequest, setActivityRequest] = useState(0);
  const showActivity = useCallback(() => setActivityRequest(count => count + 1), []);
  // Work a dropped connection canceled, said once the board is back too.
  // `kept`: it comes back with the board.
  const [{ text: retiredNote, kept: unsentKept } = {}, setRetired] = useState<{ text: string; kept: boolean }>();
  const noteRetired = useCallback((text?: string, kept = false) => setRetired(text === undefined ? undefined : { text, kept }), []);
  useEffect(() => {
    if (!retiredNote) return;
    const timer = setTimeout(() => setRetired(undefined), 8000);
    return () => clearTimeout(timer);
  }, [retiredNote]);

  const phase = encounter?.phase;
  const isRunning = phase === "running";
  // A board that was shown stays shown when the connection drops; only an encounter that never
  // loaded gets the failure screen.
  const [shownEncounterId, setShownEncounterId] = useState<number>();
  const boardReady = isLifecycleReady && !isLoading && !!encounter && !!actions;
  if (boardReady && shownEncounterId !== encounterId) setShownEncounterId(encounterId);
  const boardShown = shownEncounterId === encounterId && !!encounter && !!actions;
  const connectionLost = boardShown && !isLifecycleReady && !encounterEnded;
  const connectionFailed = !isLifecycleReady && lifecycleError !== null && !boardShown;
  const hasDataError = (isLifecycleReady && !isLoading && !encounter) || connectionFailed;
  // Everything interactive still waits for the session; only the views keep drawing a lost board.
  const isBootstrapping = isLoading || !isLifecycleReady || !actions;
  // A refused join is not a dropped connection, and not yet proof that the campaign was lost: the board, sheet
  // and Activity stay hidden, whichever read met the refusal, until a later join commits the state again.
  const unavailable = accessRefused && !isGm;
  const connected = !!currentUser && !isHistory && isLifecycleReady && !encounterEnded && !unavailable;
  /** Reads are open to them. Past fights are read like the current one. */
  const mayRead = !!currentUser && isLifecycleReady && !encounterEnded && !unavailable;
  const canReset = connected && isGm && (isRunning || phase === "ended");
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
  const participates = hasControlledCombatant(acting, allEntities ?? []);
  const history = useHistory({ userId: viewer.userId ?? 0, campaignId, encounterId },
    viewer.userId !== undefined && (isHistory ? boardReady && phase === "ended" && playerBoard.runId !== undefined
      : isRunning && (isGm || participates)), undefined, isGm ? "hide" : undefined);
  const run = history.first;
  // One known action, taken back from where it was made. The console reviews and sends it, as it does its own.
  const [undoing, setUndoing] = useState<{ entry: HistoryEntry; count: number }>();
  // The rows above leave out what was undone, which is just what has to be known about this one.
  const made = useHistory({ userId: viewer.userId ?? 0, campaignId, encounterId }, isGm && isRunning && !!ownEffect, undefined, isGm ? "show" : undefined);
  /** What Activity says about an effect command of this page. Undefined while it is not known for certain. */
  const undoOf = (command: ApplicationIntent) => {
    if (!isGm || ownEffect?.command !== command) return undefined;
    const entry = made.entries?.find(row => row.version === ownEffect.version);
    if (!entry) return undefined;
    return {
      undone: !entry.isEffective,
      /** What it would change is shown in Activity first. */
      review: !isImmediate(entry),
      run: entry.isEffective && entry.correction?.ok && made.first?.version === encounter?.version && isWritable && !made.busy
        ? () => setUndoing(last => ({ entry, count: (last?.count ?? 0) + 1 })) : undefined,
    };
  };
  // A first history read identifies this visit. Only a replacement run expires its drafts.
  const [knownRun, setKnownRun] = useState({ id: run?.runId, revision: 0 });
  if (run && run.runId !== knownRun.id) {
    setKnownRun({ id: run.runId, revision: knownRun.revision + Number(knownRun.id !== undefined) });
    // The details still loading are of another fight than the board on screen.
    if (knownRun.id !== undefined) hold?.drop();
  }
  const checkingRun = checkVersion !== undefined && isRunning && !isHistory && (isGm || participates) && (!run || run.version < checkVersion);
  if (checkVersion !== undefined && boardReady && !checkingRun) setCheckVersion(undefined);
  const boardScope = `${currentUser?.id}/${campaignId}/${encounterId}/${isGm}/${isPlayerBoard}/${isHistory}/${encounterEnded}/${knownRun.revision}/${visit.revision}`;
  // The board shown is the last confirmed one: the session is gone, or the run is still being read again.
  const outOfDate = connectionLost || checkingRun;
  // A player's one "Reconnecting… Changes paused." line stays until the run is read again, so nothing under it moves.
  // Only a rejoin or reread asks for that check, never the first load.
  const reconnecting = connectionLost || isPlayerBoard && checkingRun && !unavailable;
  const isWritable = connected && !checkingRun && (isGm || isPlayerBoard) && phase !== "ended";
  // GM powers: membership, phases, turns, settings, the grave.
  const canMutate = isGm && isWritable;
  // Initiative of one entity. Its HP editors also require exact HP visibility.
  const canControlEntity = useCallback(
    (entity: DnD5eEntity) => isWritable && !entity.inReserve && mayRunEntity(acting, entity),
    [isWritable, acting]
  );
  // Whose turn reminders these are, which a dropped connection does not change.
  const runsEntity = useCallback((entity: DnD5eEntity) => !entity.inReserve && mayRunEntity(acting, entity), [acting]);
  // Damage and healing: the GM, or during the fight any player with a combatant in play.
  const canAdjustHpOf = useCallback(
    (entity: DnD5eEntity) => isWritable && !entity.inReserve && mayAdjustHp(acting, allEntities ?? [], entity),
    [isWritable, acting, allEntities]
  );
  // A player who may not deal damage (an observer, or outside the fight) gets no HP controls at all.
  const observer = isPlayerBoard && !isHistory && isRunning && boardReady && !participates && !unavailable;
  const hideHpActions = checkingRun || phase === "ended" || isPlayerBoard && (!isWritable || !isRunning || !boardReady || observer);
  // One opening keeps its ID while it is put aside, so its own answer closes it and no later one.
  const openings = useRef(0);
  const [picker, setPicker] = useState<{ id: number; board: NonNullable<typeof encounter>; scope: string; parked?: boolean }>();
  // A reset can arrive directly or as a setup snapshot after a missed End.
  if (picker && (picker.scope !== boardScope || phase === "ended" || (picker.board.phase === "running" && phase === "setup" && !isBootstrapping))) {
    setPicker(undefined);
  }
  // Opening it again brings back the picks it was put aside with.
  const openPicker = () => { if (canMutate && encounter) setPicker(picker ? { ...picker, parked: false } : { id: ++openings.current, board: encounter, scope: boardScope }); };
  const parkPicker = () => setPicker(current => current && { ...current, parked: true });
  const closePicker = () => setPicker(current => current?.id === picker?.id ? undefined : current);
  // Everything below draws from this list, so a hidden entity never reaches a player's screen.
  const visibleEntities = useMemo(
    () => encounter?.entities.filter((entity) => !entity.inReserve && isVisibleTo(viewer, entity)) ?? [],
    [encounter?.entities, viewer]
  );

  const [peek, setPeek] = useState<{ id: number; scope: string }>();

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

  // Resolve both occurrences before filtering. A hidden representative can share
  // its slot with visible members, and the scheduled successor can be an insert.
  const board = useMemo(() => isRunning && encounter
    ? rosterState({ ...encounter, entityStates: encounter.entities }) : undefined, [isRunning, encounter]);
  const { active, next, turnOwner } = useMemo(() => {
    if (!board) return {};
    const visible = new Map(orderedEntities.map(entity => [entity.instanceId, entity]));
    const describe = (slot: TurnSlot | undefined) => {
      if (!slot) return;
      const members = slot.memberIds.flatMap(memberId => visible.get(memberId) ?? []);
      const group = isGm && sharedTurn(board.roster.groups, slot.id);
      const who = members.map(memberName).join(", ") || "Hidden combatant";
      // A hidden combatant's second turn says no more than any other hidden turn.
      const extra = members.length > 0 && isExtraTurn(slot.id);
      const names = extra ? `${who} (extra turn)` : who;
      // Partial deployments keep the original group name on both slots.
      const duplicate = group && board.roster.groups.some(other => other.id !== group.id && other.name === group.name);
      const label = duplicate ? `${group.name} · ${names}` : group ? group.name : names;
      return { slot, members, label, extra };
    };
    const slots = turnSlots(board);
    return { active: describe(currentSlot(board)), next: describe(scheduledSuccessor(board)),
      /** Whose turn a check names. Undefined for one that is no longer in the order or that this viewer is not shown. */
      turnOwner: (slotId: SlotId) => {
        const turn = describe(slots.find(slot => slot.id === slotId));
        return turn?.members.length ? { name: isGm ? turn.label.replace(/ \(extra turn\)$/, "") : turn.members.map(memberName).join(", "), memberIds: turn.slot.memberIds } : undefined;
      } };
  }, [board, orderedEntities, isGm]);
  const activeEntity = active?.members[0];
  const activeTurnIndex = activeEntity && encounter ? encounter.initiativeOrder.indexOf(activeEntity.instanceId) : undefined;
  const boardResolved = !!encounter && !isBootstrapping && !checkingRun;
  const [sidePanelElement, setSidePanelElement] = useState<HTMLDivElement | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const sourceScope = `${boardScope}:${phase}:${board?.currentRound}:${board?.turnGeneration}:${active?.slot.id}`;
  const [sourceOverride, setSourceOverride] = useState<{ scope: string; key: string }>();
  const sourceCombatants = orderedEntities.filter((entity) => canMutate || (isInPlay(entity) && acting.controls(entity)));
  // A player who had Activity and Alerts on the last confirmed board keeps them in place, disabled, while it is
  // out of date. Nothing is read or sounded through them, and a player who did not have them is never offered one.
  const [hadControls, setHadControls] = useState<string>();
  const controlsScope = isPlayerBoard && isRunning && !isHistory && !unavailable && sourceCombatants.length > 0 ? boardScope : undefined;
  if (!outOfDate && !isBootstrapping && hadControls !== controlsScope) setHadControls(controlsScope);
  const controlsHeld = outOfDate && controlsScope !== undefined && hadControls === controlsScope;
  // The representative, roller, inspector and inline target have no claim to credit.
  const eligible = new Set(sourceCombatants.map(entity => entity.instanceId));
  const activeSources = active?.members.filter(entity => eligible.has(entity.instanceId)) ?? [];
  // A player's off-turn default is the one character they run, never a pick among several.
  const fallback = !isGm && !activeSources.length && sourceCombatants.length === 1 ? sourceCombatants[0] : undefined;
  const fallbackGroup = fallback && board?.roster.groups.find(group => group.memberIds.includes(fallback.instanceId));
  const ambiguous = activeSources.length > 1 ||
    (fallbackGroup && fallbackGroup.memberIds.some(id => id !== fallback.instanceId && eligible.has(id)));
  const autoCombatant = ambiguous ? undefined : activeSources[0] ?? fallback;
  const profiles = new Map(allEntities?.map(entity => [entity.templateId, entity]));
  const pools = canMutate && board ? board.roster.groups.flatMap((group): SourceOption[] => {
    const source = { kind: "group", groupId: group.id } as const;
    const credit = creditAt({ members: board.entityStates, groups: board.roster.groups }, source, profiles);
    return group.memberIds.length > 1 && credit?.group?.memberIds.some(id => eligible.has(id))
      ? [{ key: `group-${group.id}`, label: `${group.name} (group)`, source }] : [];
  }) : [];
  const pool = activeSources.length > 1 && pools.find(option => option.source.kind === "group" &&
    board?.roster.groups.some(group => option.key === `group-${group.id}` &&
      activeSources.every(member => member.role !== "pc" && group.memberIds.includes(member.instanceId))));
  const autoSource: CombatEventSource = autoCombatant
    ? { kind: "combatant", instanceId: autoCombatant.instanceId }
    : pool ? pool.source : { kind: "unknown" };
  const sourceOptions: SourceOption[] = [
    { key: "auto", label: pool ? `Automatic (${pool.label})` : ambiguous ? "Automatic (no credit)" : isGm ? "Current Turn (Auto)" : "Automatic", source: autoSource },
    ...pools,
    ...sourceCombatants.map((entity): SourceOption => ({
      key: String(entity.instanceId),
      label: memberName(entity),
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
  // A disconnected GM temporarily has no GM options. Validate credit on the resolved turn.
  if (sourceOverride && !selectedSource && (boardResolved || !sourceOverride.scope.startsWith(`${boardScope}:`))) {
    setSourceOverride(undefined);
  }
  const sourceKey = selectedSource?.key ?? "auto";
  const actionSource = selectedSource?.source ?? autoSource;
  const actingAs = sourceKey === "auto"
    ? autoCombatant
      ? `${memberName(autoCombatant)}${activeSources.includes(autoCombatant) ? " (Turn)" : ""}`
      : pool ? pool.label : "Unattributed"
    : selectedSource?.label;

  // Quick sheet (surfaces U7). A player's openable PCs need their authorized My Characters list; the
  // private sheet is read only while the panel is open.
  const controlledPcs = isGm ? [] : visibleEntities.filter(entity => entity.role === "pc" && controlsEntity(viewer, entity));
  const controlsVisiblePc = controlledPcs.length > 0;
  const myCharacters = useMyCharacterSummaries(currentUser?.id ?? 0, campaignId, {
    enabled: currentUser !== undefined && currentUser !== null && controlsVisiblePc && !isHistory,
  });
  // A revoked watch refreshes My Characters to an empty list. Once the PC is
  // reassigned there is no watch left to invalidate that cached answer, even
  // if this is the first grant after returning from a past fight.
  const grants = controlledPcs.map(pc => `${pc.templateId}/${pc.controllerRevision}`).sort().join(",");
  const previousGrants = useRef<string | undefined>(undefined);
  const { refetch: refreshCharacters } = myCharacters;
  useEffect(() => {
    if (!boardResolved || isGm || isHistory) return;
    if (grants && grants !== previousGrants.current) {
      void refreshCharacters();
    }
    previousGrants.current = grants;
  }, [boardResolved, grants, isGm, isHistory, refreshCharacters]);
  const authorizedTemplateIds = useMemo(
    () => (myCharacters.data ? new Set(myCharacters.data.map((summary) => summary.templateId)) : undefined),
    [myCharacters.data]
  );
  // A past, ended or deleted board offers no sheet; the URL is dropped without waiting for the board.
  const boardClosed = isHistory || encounterEnded || phase === "ended" || unavailable;
  const eligibilityNow = !isGm && !boardClosed && !!encounter && !isBootstrapping && authorizedTemplateIds !== undefined;
  // The last PC this player opened in this encounter; the default only while that PC stays eligible.
  const [lastSheet, setLastSheet] = useState<{ scope: string; id: number }>();
  // A refused sheet is not offered, nor remembered again from a stale list, until a fresh list arrives.
  const [refused, setRefused] = useState<{ id: number; readAt: number }>();
  const listReadAt = myCharacters.dataUpdatedAt;
  const currentRead = useRef(listReadAt);
  useLayoutEffect(() => {
    currentRead.current = listReadAt;
  });
  const forgetSheet = useCallback((instanceId?: number) => {
    setLastSheet(undefined);
    if (instanceId !== undefined) setRefused({ id: instanceId, readAt: currentRead.current });
  }, []);
  const refusedNow = refused && refused.readAt === listReadAt ? refused : undefined;
  if (refused && !refusedNow) setRefused(undefined);
  const offered = refusedNow ? visibleEntities.filter(entity => entity.instanceId !== refusedNow.id) : visibleEntities;
  const quickSheet = quickSheetEligibility({
    viewer,
    isGm,
    visibleEntities: offered,
    actionSource,
    authorizedTemplateIds,
    isHistory: boardClosed,
    activeIds: isGm ? undefined : active?.members.map(member => member.instanceId) ?? [],
    lastChosenId: lastSheet?.scope === boardScope ? lastSheet.id : undefined,
  });
  // A choice that lost its eligibility is forgotten, so regaining access starts from the default again.
  if (lastSheet && eligibilityNow && !quickSheet.openable.some(entity => entity.instanceId === lastSheet.id)) setLastSheet(undefined);
  const isBoardPath = useCallback((pathname: string) => {
    const route = parseEncounterPath(pathname);
    return route?.campaignId === campaignId && route.encounterId === (isPlayerBoard && !isHistory ? null : encounterId);
  }, [campaignId, encounterId, isPlayerBoard, isHistory]);
  const rawSheetRoute = useQuickSheetRoute(encounterId, isBoardPath);
  const eligibilityResolved = boardClosed || (!!encounter && !isBootstrapping
    && (isGm || !controlsVisiblePc || authorizedTemplateIds !== undefined));
  // A connected socket or a watch that answered does not admit anyone to this board: its own join does, with
  // the eligibility read after it. Until then no sheet opens or switches, and an open one only stays readable.
  const sheetAdmitted = !boardClosed && isLifecycleReady && !!encounter && eligibilityResolved;
  // A reference and a temporary inspection have independent lifetimes.
  const references = useInspectorPins(boardScope, isGm ? `ttrpg.pins.${currentUser?.id}.${campaignId}.${encounterId}` : undefined,
    selectableEntities, boardResolved && phase !== "setup");
  const inspectionScope = isPlayerBoard ? boardScope : sourceScope;
  if (boardResolved && peek && (peek.scope !== inspectionScope ||
    !selectableEntities.some(entity => entity.instanceId === peek.id))) setPeek(undefined);
  const inspecting = peek?.scope === inspectionScope;
  const effectiveIsPinned = !!references.active && !inspecting;
  const effectiveUserSelectedId = inspecting ? peek.id : effectiveIsPinned ? references.active?.instanceId : undefined;
  // A player's pane starts on the sole acting controlled combatant (a companion counts), otherwise the first
  // controlled one, and keeps it while it stays controlled. Inspection and My Sheet leave it alone.
  const [entryChoice, setEntryChoice] = useState<{ scope: string; id: number }>();
  const watching = sourceCombatants.length === 0;
  const entryId = entryChoice?.scope === boardScope &&
    (watching ? selectableEntities : sourceCombatants).some(entity => entity.instanceId === entryChoice.id)
    ? entryChoice.id : undefined;
  if (isPlayerBoard && boardResolved && entryId === undefined) {
    // A watcher starts on the first visible member of the current turn, else the first public row.
    const first = watching ? [...(active?.members ?? []), ...orderedEntities].find(entity => selectableEntities.includes(entity)) : undefined;
    const acting = sourceCombatants.filter(entity => activeSources.includes(entity));
    const id = watching ? first?.instanceId : (acting.length === 1 ? acting[0] : sourceCombatants[0]).instanceId;
    if (id !== undefined && (entryChoice?.scope !== boardScope || entryChoice.id !== id)) setEntryChoice({ scope: boardScope, id });
  }
  const selectedEntityId = useEntitySelection(
    selectableEntities,
    effectiveUserSelectedId ?? (isPlayerBoard ? entryId : undefined),
    active ? activeEntity?.instanceId ?? null : undefined
  );

  const selectedEntity = selectableEntities.find((entity) => entity.instanceId === selectedEntityId);
  const selectedSheetable = isGm && selectedEntity !== undefined && quickSheet.openable.includes(selectedEntity);
  const activeEntityName = active?.label ?? "No active entity";
  const selectedEntityIsRedacted = selectedEntity !== undefined && hpDisplayForEntity(selectedEntity) !== "exact";

  // Explicit links and Forward choose an instance once. Leaving that instance releases
  // its watch, but returning to it restores the reader without pushing a history entry.
  const [reading, setReading] = useState<{ scope: string; route?: number; peeked?: number }>({ scope: boardScope });
  const requested = rawSheetRoute.requestedId;
  if (reading.scope !== boardScope) setReading({ scope: boardScope });
  else if (isGm && sheetAdmitted && requested !== reading.route) {
    // An explicit inspection (Q, ?sheet=) is tracked apart from the peek it made, so Back or close returns to
    // the previous pin or Current instead of leaving that PC inspected.
    let peeked = reading.peeked;
    if (requested !== undefined && quickSheet.openable.some(member => member.instanceId === requested) && requested !== selectedEntityId) {
      setPeek({ scope: sourceScope, id: requested });
      peeked = requested;
    } else if (requested === undefined && peeked !== undefined) {
      if (peek?.id === peeked) setPeek(undefined);
      peeked = undefined;
    }
    setReading({ ...reading, route: requested, peeked });
  }
  const departing = isGm && sheetAdmitted && requested !== undefined && requested === reading.route &&
    selectedEntityId !== requested && quickSheet.openable.some(member => member.instanceId === requested);
  const closeRoute = rawSheetRoute.close;
  useEffect(() => {
    if (departing) closeRoute();
  }, [departing, closeRoute]);
  // An eligible PC the GM inspects, pins or follows opens its sheet with no history entry and no focus move.
  const restored = rawSheetRoute.boardActive && requested === undefined && selectedEntityId !== undefined && selectedSheetable;
  const sheetRoute = {
    ...rawSheetRoute,
    requestedId: departing ? undefined : restored ? selectedEntityId : requested,
    close: restored ? () => {} : closeRoute,
    open: (instanceId: number) => { if (sheetAdmitted) rawSheetRoute.open(instanceId); },
    switchTo: (instanceId: number) => { if (sheetAdmitted) rawSheetRoute.switchTo(instanceId); },
  };
  useLayoutEffect(() => {
    controlled.current = isPlayerBoard && sheetRoute.boardActive && isWritable && isRunning && !isBootstrapping
      ? eligible : new Set();
  });
  // A turn whose board could not be read is not announced when a later read brings it.
  if (cue && hold?.failed) setCue(undefined);
  const feedbackTurnVersion = cue && cue.turn === board?.roster.schedule.occurrence?.id &&
    activeSources.some(member => cue.members.includes(member.instanceId)) ? cue.version : undefined;
  const quickSheetEntity = sheetRoute.requestedId === undefined
    ? undefined
    : quickSheet.openable.find((entity) => entity.instanceId === sheetRoute.requestedId);
  if (quickSheetEntity && !isGm && (lastSheet?.id !== quickSheetEntity.instanceId || lastSheet.scope !== boardScope)) {
    setLastSheet({ scope: boardScope, id: quickSheetEntity.instanceId });
  }
  const { foreign: foreignSheet, requestedId: requestedSheetId, close: closeSheet, discard: discardSheet } = sheetRoute;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const partyQuery = useCampaignParty(campaignId, { enabled: isGm, refetchOnMount: true });
  const targetingEnabled = canMutate && !isPlayerBoard && boardResolved;
  const combatTargets = useCombatTargets({
    gm: { campaignId, encounterId, runId: run?.runId, sidePanelElement, advancing, retryRun: history.retry,
      partyRevision: partyQuery.dataUpdatedAt, automation: encounter?.settings.automation,
      graves: graveEntities.map((entity): SourceOption => ({
        key: String(entity.instanceId), label: memberName(entity), source: { kind: "combatant", instanceId: entity.instanceId },
      })),
      buried: targetingEnabled ? graveEntities : [],
      spends: encounter?.spends,
      linked: link => boardResolved ? { now: linkedDamage(encounter.effects, { entityStates: encounter.entities }, link),
        settled: link.dueId === null ? [] : encounter.effects?.settlements?.filter(row => row.dueId === link.dueId) ?? [] } : undefined,
      nameOf: id => {
        const entity = allEntities?.find(member => member.instanceId === id);
        return entity ? memberName(entity) : "Unavailable combatant";
      },
      options: sourceOptions.slice(1), turnName: active?.label ?? "" },
    scope: boardScope,
    active: sheetRoute.boardActive,
    turn: boardResolved ? board?.turnGeneration : undefined,
    phase: boardResolved ? phase : undefined,
    members: targetingEnabled ? orderedEntities.filter(canAdjustHpOf) : undefined,
    seen: boardSeen(encounter),
    actions, actionSource,
    guardedDamageTargetId: canMutate && sourceKey === "auto" ? autoCombatant?.instanceId : undefined,
    heading: headingRef,
    lastSendUnconfirmed, lastSendUnsent, paused: !!hold, syncs, recheck: rejoin, readFailed, showActivity,
  });
  const targets = targetingEnabled ? combatTargets : undefined;
  const uses = useNamedUses({ scope: boardScope, actions, syncs, held: !!hold, readFailed, lastSendUnconfirmed, lastSendUnsent, rejoin });
  const targeting = !!targets?.draft;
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
  // A panel is created or switched only on fresh admission, whether by a click or by history (Forward, a
  // pasted URL). One that stayed open for this same character through a drop stays, read-only.
  const keepsOpenPanel = quickSheetEntity !== undefined && heldQuickSheet?.entity.instanceId === quickSheetEntity.instanceId;
  if (quickSheetEntity && (sheetAdmitted || keepsOpenPanel)) {
    openQuickSheetPanel = { entity: quickSheetEntity, openable: quickSheet.openable };
    if (heldQuickSheet?.entity !== quickSheetEntity) setHeldQuickSheet(openQuickSheetPanel);
  } else if (eligibilityResolved || hasDataError || heldQuickSheet?.entity.instanceId !== requestedSheetId) {
    openQuickSheetPanel = undefined;
    if (heldQuickSheet) setHeldQuickSheet(undefined);
  }
  const quickSheetShown = openQuickSheetPanel !== undefined && currentUser !== undefined && currentUser !== null;
  const [boardAreaElement, setBoardAreaElement] = useState<HTMLDivElement | null>(null);
  const quickSheetDock = useQuickSheetDock(boardAreaElement, sidePanelElement, !isGm && quickSheetShown);
  const [playerRows, setPlayerRows] = useState<HTMLDivElement | null>(null);
  const quickSheetWasShown = useRef(false);
  // Focus returns to the opening trigger, else My sheet, else the encounter heading; only when the
  // panel took focus with it (Back, Escape, Close or a loss), never while another section shows. The GM's panel also
  // closes when Next Turn leaves a PC; that button takes the focus back itself.
  useEffect(() => {
    const wasShown = quickSheetWasShown.current;
    quickSheetWasShown.current = quickSheetShown;
    if (!wasShown || quickSheetShown || !sheetRoute.boardActive || focusIsHandedOn()) return;
    const active = document.activeElement;
    if (active && active !== document.body && !(isGm && active.matches("[data-separator]"))) return;
    [sheetTriggerRef.current, mySheetRef.current, headingRef.current].find((element) => element?.isConnected)?.focus();
  });
  const openQuickSheet = (instanceId: number | undefined, trigger: HTMLElement | null) => {
    if (instanceId === undefined) return;
    sheetTriggerRef.current = trigger;
    if (quickSheetShown) sheetRoute.switchTo(instanceId);
    else sheetRoute.open(instanceId);
  };

  const canViewStats = !encounterEnded && !unavailable && (phase === "ended" || (isGm && isRunning));
  const [statsEncounterId, setStatsEncounterId] = useState<number | null>(null);
  if (statsEncounterId !== null && (!canViewStats || statsEncounterId !== encounterId)) {
    setStatsEncounterId(null);
  }
  const openStats = () => setStatsEncounterId(encounterId);

  const followReference = (id?: number) => {
    if (targeting) return;
    setPeek(undefined);
    references.select(id);
  };

  const handleSelectEntity = useCallback((entityId: number) => {
    if (targeting) return;
    setPeek({ id: entityId, scope: inspectionScope });
  }, [inspectionScope, targeting]);

  const handleTogglePin = () => {
    if (targeting || selectedEntityId === undefined) return;
    setPeek(undefined);
    if (effectiveIsPinned) references.remove(selectedEntityId);
    else references.pin(selectedEntityId);
  };
  const jumpToActive = () => {
    if (targeting || !activeEntity) return;
    followReference();
    boardAreaElement?.querySelector<HTMLElement>(`[data-entity-instance-id="${activeEntity.instanceId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const turn = useMemo(() => {
    if (!isWritable || !encounter || !board) return null;
    const profiles = new Map(encounter.entities.map(entity => [entity.templateId, entity]));
    const access = turnAccess(board, viewer, id => profiles.get(id));
    return access?.eligible ? { state: board, controllers: access.controllers } : null;
  }, [board, encounter, isWritable, viewer]);
  const retryRun = checkingRun && (history.failed || (!!run && !history.refreshing));
  const canEndTurn = canMutate || !!turn || retryRun;
  // While the board is out of date, an actor eligible on the last confirmed state keeps End Turn, disabled.
  const endTurnHeld = isPlayerBoard && !canEndTurn && !unavailable && outOfDate && !!board && !!encounter
    && !!turnAccess(board, viewer, id => encounter.entities.find(entity => entity.templateId === id))?.eligible;
  const token = turn && run?.encounterId === encounterId && run.phase === "running"
    ? turnToken(turn.state, turnRunId(encounterId, run.runId)) : null;
  const sendingTurn = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setAdvancing(false);
    return () => { sendingTurn.current = null; };
  }, [boardScope, phase]);
  // A failed refresh keeps the last known run. The server refuses the token if that run is over.
  const nextTurnDisabled = !!hold || !token || advancing || checkingRun;
  const immunityWarning = isWritable && encounter && encounter.settings.automation.immunityWarnings !== false
    ? immunity.feedback(visibleEntities, encounter.version) : undefined;
  // An operation is known before the board that shows it, while details of a newcomer load.
  const shownOperation = lastOperation && lastOperation.version <= (encounter?.version ?? 0) ? lastOperation : undefined;
  const deathAnnouncement = shownOperation?.appliedEvents.flatMap((event) => {
    if (event.type !== "moveToGrave" && event.type !== "restoreFromGrave") return [];
    const entity = visibleEntities.find((candidate) => candidate.instanceId === event.values.targetId);
    if (!entity) return [];
    const name = memberName(entity);
    return [`${name} ${event.type === "moveToGrave" ? "moved to the grave" : "returned to initiative"}.`];
  }).join(" ");

  // Project on the complete roster. Only controlled checks may contribute to a
  // player-facing label, count, dialog or explicit result.
  const due = useMemo(() => board ? pendingForTurn(board) : [], [board]);
  const rows = useMemo(() => board?.effects && isWritable
    ? saveRows(board.effects, due, orderedEntities.filter(canControlEntity), isGm,
      member => hpDisplayForEntity(member) === "exact", board.settings.automation.concentrationLoss, visibleEntities, viewer, turnOwner) : [],
  [board, due, orderedEntities, canControlEntity, isGm, hpDisplayForEntity, isWritable, visibleEntities, viewer, turnOwner]);
  const turnRows = rows.filter(row => row.prompt.status === "due");
  // What the next advance passes. Only the GM is ever shown it.
  const forecast = useMemo(() => isGm && board ? forecastReminders(board) : [], [isGm, board]);
  const version = encounter?.version ?? 0;
  const storedRows = rows.filter(row => !row.projected);
  // Player pages remain mounted behind other routes. A portal belongs only
  // to the board or sheet where the player opened it.
  const place = sheetRoute.boardActive ? requestedSheetId ?? "board" : "away";

  const submit = async (advance: boolean, results: SaveResolution[], reminded: ReminderAnswer[] = [], draftKey?: symbol) => {
    if (hold || !board || !isWritable || !actions || sendingTurn.current || advancing) return "unsent";
    const eligible = advance ? turnRows : storedRows;
    if (results.some(r => !eligible.some(({ prompt }) => prompt.id === r.pendingId && prompt.revision === r.revision))) {
      return "unsent";
    }
    const request = Symbol();
    sendingTurn.current = request;
    setAdvancing(true);
    try {
      let accepted: boolean;
      if (advance) {
        if (!turn || !token || nextTurnDisabled) return "unsent";
        // Leave a check for someone else due. Only its controller is shown it.
        const shown = new Set(turnRows.map(row => row.prompt.id));
        const settled = due.filter(p => shown.has(p.id) || active?.slot.memberIds.includes(p.instanceId));
        accepted = await actions.effects.advance(turn.state.version, {
          token, controllers: turn.controllers, pendingIds: settled.map(p => String(p.id)),
          defer: results.length < settled.length, ...(results.length ? { resolutions: results } : {}),
          ...(reminded.length ? { reminders: reminded } : {}),
        }, draftKey);
      } else {
        if (!results.length) return "unsent";
        accepted = await actions.effects.apply(version, { type: "resolve", resolutions: results }, draftKey);
      }
      if (sendingTurn.current !== request) return "unsent";
      if (accepted) return true;
      // Read this save's own outcome now: the rejoin can settle other requests that overwrite it.
      const unanswered = lastSendUnconfirmed();
      await rejoin();
      return unanswered ? "unanswered" : false;
    } finally {
      if (sendingTurn.current === request) {
        sendingTurn.current = null;
        setAdvancing(false);
      }
    }
  };

  const turnReview = useTurnReview({
    enabled: !phase || isRunning, gm: isGm, ready: isWritable && isRunning && !isBootstrapping, scope: boardScope, runId: run?.runId, board, entities: encounter?.entities ?? [],
    held: !!hold, syncs, moves: turnMoves, whose: active?.label ?? "", losses, rows, reminders: forecast, busy: advancing,
    advance: (results, reminded, key) => submit(true, results, reminded, key), save: (results, key) => submit(false, results, [], key),
  });
  const checkNotice = useCheckNotice({ scope: `${currentUser?.id}/${campaignId}/${encounterId}/${isGm}`, runId: run?.runId, phase,
    ready: isGm && isWritable && isRunning && !isBootstrapping, shown: !!turnReview.view, rows: storedRows });
  const playerSaves = turnReview.player;
  const [openedAt, setOpenedAt] = useState(place);
  // Another page or sheet closes it, also without a connection, while nothing of it is on screen. The answers stay.
  if (openedAt !== place) {
    setOpenedAt(place);
    if (!isGm) turnReview.leave();
  }
  // So does a turn that is no longer this player's to end, or nothing left to ask.
  if (playerSaves?.shown && (playerSaves.shown.mode === "turn" && !turn
    || !playerSaves.shown.rows.length && !playerSaves.shown.problem && !advancing)) playerSaves.leave();
  const savesNote = playerSaves?.note, forgetNote = useEffectEvent(() => playerSaves?.dismiss());
  useEffect(() => {
    if (!savesNote) return;
    const timer = setTimeout(() => forgetNote(), 8000);
    return () => clearTimeout(timer);
  }, [savesNote]);
  const requestTurn = () => {
    if (nextTurnDisabled || sendingTurn.current || turnReview.view) return;
    if (turnRows.length || forecast.length) turnReview.open();
    else if (isGm) void submit(true, []);
    else turnReview.advance();
  };
  const handleNextTurn = { request: requestTurn, reviews: turnRows.length > 0 };
  const saves = { rows, stored: storedRows, open: playerSaves?.openSaves, shown: playerSaves?.shown, close: playerSaves?.leave, note: savesNote };

  // One private reminder change. A lost answer reads the board again, which shows whether it was saved.
  const changeSchedule = async (command: ScheduleCommand) => {
    if (hold || !canMutate || !actions) return "refused" as const;
    if (await actions.global.schedule(command)) return "accepted" as const;
    const unanswered = lastSendUnconfirmed();
    if (unanswered) await rejoin();
    return unanswered ? "unanswered" as const : "refused" as const;
  };
  const dueReminders = useMemo(() => isGm && board ? pendingReminders(scheduleOf(board)) : [], [isGm, board]);

  // The cached party is a preview. The command uses the current party and board on the server.
  const client = useQueryClient();
  const { data: party, error: partyError, isFetching: readingParty } = partyQuery;
  const [sendingParty, setSendingParty] = useState(false);
  const [partyFailed, setPartyFailed] = useState(false);
  const [partyVersion, setPartyVersion] = useState<number>();
  const [checkingParty, setCheckingParty] = useState(false);
  const needsPartySync = checkingParty && !!lifecycleError;
  const addingParty = sendingParty || Boolean(includeParty && phase === "setup") ||
    (partyVersion !== undefined && (!encounter || encounter.version < partyVersion));
  const handledCreation = useRef(false);
  const missingPartyMembers = useMemo(() => {
    const present = new Set(encounter?.entities.map(entity => entity.templateId));
    return (party ?? []).filter(member => !present.has(member.entityId));
  }, [party, encounter?.entities]);

  const handleAddParty = useCallback(async () => {
    if (hold || !canMutate || !actions || sendingParty || partyError || missingPartyMembers.length === 0) return;
    setSendingParty(true);
    setPartyFailed(false);
    setCheckingParty(false);
    partyReceived.current = false;
    try {
      const added = await actions.global.addParty();
      if (!added) setPartyFailed(true);
      // Accepted, but no operation of its own reached this page: the removal review cannot say which copies it added.
      else if (!partyReceived.current) setPartyRecord({ attribution: "unknown", encounterId });
      // An acknowledgement can precede its operation when a version gap holds it back.
      // Reconcile before releasing the builder or offering a second party request.
      const state = client.getQueryData<{ encounterState: DnD5eEncounterState }>(ENCOUNTER_KEYS.state(encounterId));
      const present = new Set(state?.encounterState.entityStates.map(entity => entity.templateId));
      if (added ? missingPartyMembers.some(member => !present.has(member.entityId)) : lastSendUnconfirmed()) {
        setCheckingParty(true);
        await rejoin();
      }
      // Query observers may still be rendering the previous roster after the cache commit.
      setPartyVersion(client.getQueryData<{ encounterState: DnD5eEncounterState }>(
        ENCOUNTER_KEYS.state(encounterId))?.encounterState.version);
    } finally {
      setSendingParty(false);
    }
  }, [actions, canMutate, client, encounterId, hold, lastSendUnconfirmed, missingPartyMembers, partyError, rejoin, sendingParty]);

  useEffect(() => {
    if (!boardReady || hold || !onJoined || handledCreation.current) return;
    const add = includeParty && phase === "setup" && canMutate;
    if (add && readingParty) return;
    handledCreation.current = true;
    onJoined();
    if (add) void handleAddParty();
  }, [boardReady, canMutate, handleAddParty, hold, includeParty, onJoined, phase, readingParty]);

  let addPartyTitle = "Every party member is already here.";
  if (addingParty) addPartyTitle = "Adding the party…";
  else if (missingPartyMembers.length) addPartyTitle = `Add ${missingPartyMembers.map(member => member.name).join(", ")}`;
  else if (partyError) addPartyTitle = "Failed to load the party.";
  else if (!party) addPartyTitle = "Loading the party…";
  else if (!party.length) addPartyTitle = "This campaign has no party yet. Add player characters to it on the Campaigns page.";

  // An End or Reset that got no answer stays on the board, in its own phase and run, until it is looked at.
  // The timed error line is gone by then, and a changed version can close the dialog that asked.
  const [unresolved, setUnresolved] = useState<{ action: "endCombat" | "resetEncounter"; scope: string; phase?: string; since: number }>();
  const lifecycleUnresolved = unresolved?.scope === boardScope && unresolved.phase === phase ? unresolved.action : undefined;
  // Whether the read that follows it came back. Until it has, nothing about the run is known.
  const lifecycleRead = !lifecycleUnresolved || !unresolved ? undefined
    : syncs > unresolved.since && !hold ? "done" as const : readFailed ? "failed" as const : "reading" as const;
  const confirmLifecycle = async (action: "endCombat" | "resetEncounter", review: string) => {
    if (hold || !canReset || checkingRun || !actions || (action === "endCombat" && !isRunning)) return "refused" as const;
    if (await actions.global.confirmLifecycle(action, review)) {
      setUnresolved(undefined);
      return "accepted" as const;
    }
    const unknown = lastSendUnconfirmed();
    if (unknown) {
      setUnresolved({ action, scope: boardScope, phase, since: syncs });
      await rejoin();
    }
    return unknown ? "unknown" as const : "refused" as const;
  };

  const stepSelectedEntity = (delta: 1 | -1) => {
    if (targeting) return false;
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

  const toggleQuickSheetByKey = () => {
    if (quickSheetShown) {
      // The GM's automatic sheet has nothing to close: Q brings the reader's heading into focus instead.
      if (restored) sidePanelElement?.querySelector<HTMLElement>('[role="dialog"][data-placement="inspector"] h2')?.focus();
      else sheetRoute.close();
      return;
    }
    // Use the player button, including the phone's remembered place.
    if (!isGm && mySheetRef.current) {
      mySheetRef.current.click();
      return;
    }
    const targetId = isGm && selectedSheetable ? selectedEntity.instanceId : quickSheet.defaultInstanceId;
    if (targetId === undefined) return false;
    const trigger = headingRef.current;
    if (trigger) openQuickSheet(targetId, trigger);
    else sheetRoute.open(targetId);
  };

  useKeyboardShortcuts({
    id: `live-encounter-${encounterId}`,
    title: "Live Encounter",
    priority: 10,
    enabled: sheetRoute.boardActive && !encounterEnded && !isBootstrapping && !hasDataError,
    shortcuts: [
      ...(targets && (targeting || targets.selected.length)
        ? [{
            id: "enc-cancel-targets",
            bindings: [{ key: "Escape", allowInInput: targeting }],
            label: targeting ? "Cancel targeting" : "Clear selection",
            section: "view" as const,
            action: (event: KeyboardEvent) => {
              if (!event.repeat && (!quickSheetShown || restored) && !(event.target instanceof Element &&
                event.target.closest(restored ? '[role="dialog"]:not([data-placement="inspector"])' : '[role="dialog"]'))) targets.dismiss();
            },
          }]
        : []),
      ...(!targeting && canMutate && isRunning && !nextTurnDisabled
        ? [
            {
              id: "enc-next-turn",
              bindings: [{ key: "t" }],
              label: "Next turn",
              section: "view" as const,
              action: (event: KeyboardEvent) => {
                if (!event.repeat) requestTurn();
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
      ...(!targeting && selectedEntity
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
      ...(isGm && !targeting && references.pins.length ? [-1, 1].map(step => ({
        id: step < 0 ? "enc-prev-reference" : "enc-next-reference",
        bindings: [{ key: step < 0 ? "[" : "]" }],
        label: step < 0 ? "Previous inspector reference" : "Next inspector reference",
        section: "view" as const,
        action: () => {
          const tabs = [undefined, ...references.pins.map(member => member.instanceId)];
          const index = tabs.indexOf(references.active?.instanceId);
          followReference(tabs[(index + step + tabs.length) % tabs.length]);
        },
      })) : []),
      ...(!targeting && isRunning && activeEntity
        ? [
            {
              id: "enc-jump-active",
              bindings: [{ key: "0" }],
              label: "Jump to active turn combatant",
              section: "view" as const,
              action: jumpToActive,
            },
          ]
        : []),
      ...(!targeting && canMutate && encounter && actions
        ? [
            {
              id: "enc-add-entity",
              bindings: [{ key: "a" }],
              label: "Add combatants",
              section: "view" as const,
              // Setup has popups that are not modal, and "a" must not open search over one.
              action: () => {
                if (phase === "setup" && [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]')]
                  .some(popup => !popup.closest("[hidden], [inert]"))) return;
                openPicker();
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

  return {
    system, campaignId, encounterId, isGm, onExit, currentUser,
    encounter, actions, phase, isPlayerBoard, isHistory, pastEndedAt: playerBoard?.endedAt, isRunning, encounterEnded,
    /** The board is the last complete one while details of a newer one are missing. `BoardHoldProvider` tells the rest. */
    hold,
    /** Reads the missing details again, whether or not an old board is still shown. */
    retryDetails,
    // Details that could not be read are no connection problem.
    isBootstrapping, hasDataError, lifecycleError: hold ? null : lifecycleError, connectionLost,
    // Reconnecting is taking long, or the join after the last reconnect failed.
    reconnect: connectionFailed || unavailable || (connectionLost && (reconnectOverdue || lifecycleError !== null)) ? reconnect : undefined,
    // A use without an answer has its own words, which stay until they are read.
    privateNotes, dismissNotes,
    commandError: uses.lost && commandError === UNCONFIRMED_ACTION ? null : commandError && commandError !== UNCONFIRMED_ACTION ? `Action failed: ${commandError}` : commandError,
    undoing, undoOf, mayRead, losses, lastSendOperation, lastSendUnconfirmed, lastSendUnsent, syncs, activityRequest, showActivity, refreshBoard: rejoin, unavailable, retiredNote, noteRetired,
    /** What a reconnecting board says of work that was not sent. */
    pausedText: !retiredNote ? "Changes paused." : unsentKept ? "Your unsent action comes back." : "Unsent actions canceled.",
    playerRows, setPlayerRows, boardAreaElement, boardScope, checkingRun, viewer, selection, run, runFailed: history.failed, runDenied: history.denied, canReset, advancing, isWritable, canMutate, canControlEntity, runsEntity, outOfDate, controlsHeld, reconnecting, canAdjustHpOf, hpDisplayForEntity, hideHpActions,
    observer, targets, uses, saves, turnReview: turnReview.view, pendingSaves: turnReview.pending, movedNote: turnReview.moved, newChecks: checkNotice.checks,
    /** Everything the notice over the bar says has been read. The work itself stays. */
    pendingSeen: () => { reminders.dismiss(); checkNotice.dismiss(); },
    dismissNotice: () => { reminders.dismiss(); checkNotice.dismiss(); turnReview.dismissMoved(); },
    turnOwner, changeSchedule, dueReminders, reminderNotice: reminders.notice && reminders.notice.version <= version ? reminders.notice : undefined, board, lastOperation, feedbackTurnVersion, hasActiveSlot: !!active, turnLabel: active?.label, activeMembers: active?.members ?? [], activeTurn: turnRef(active), nextTurn: turnRef(next), visibleEntities, orderedEntities, graveEntities,
    activeEntity, activeTurnIndex, activeIds: active?.members.map(member => member.instanceId) ?? [], activeEntityName, nextEntityName: next?.label, nextMembers: next?.members ?? [],
    deathAnnouncement, immunityWarning,
    selectedEntity, selectedEntityId, openedEntityId: effectiveUserSelectedId, selectedEntityIsRedacted, effectiveIsPinned,
    references, inspecting, followReference, jumpToActive,
    handleSelectEntity, handleTogglePin, canEndTurn, endTurnHeld, nextTurnDisabled, handleNextTurn,
    refreshRun: history.retry,
    retryTurn: retryRun || (history.failed && turn && !token) ? history.retry : undefined,
    actionSource, autoCombatant, sourceCombatants, sourceScope, sourceOptions, sourceKey, actingAs, setSourceOverride,
    restored, quickSheet, authorizedTemplateIds, forgetSheet, sheetRoute, openQuickSheet, openQuickSheetPanel, quickSheetShown, quickSheetDock,
    headingRef, mySheetRef, setBoardAreaElement, setSidePanelElement,
    canViewStats, statsEncounterId, setStatsEncounterId, openStats,
    pickerBoard: picker?.board, pickerId: picker?.id, pickerParked: !!picker?.parked, openPicker, closePicker, parkPicker,
    partyFailed: partyFailed && missingPartyMembers.length > 0,
    retryPartySync: needsPartySync ? reconnect : undefined,
    retryPartyLookup: partyError ? () => void partyQuery.refetch() : undefined,
    addingParty, missingPartyMembers, addPartyTitle, handleAddParty, partyRecord,
    confirmLifecycle, lifecycleUnresolved, lifecycleRead, readFailed, sheetAdmitted, dismissLifecycle: () => { if (lifecycleRead === "done") setUnresolved(undefined); },
  };
}

export type LiveEncounterController = ReturnType<typeof useLiveEncounterController>;
