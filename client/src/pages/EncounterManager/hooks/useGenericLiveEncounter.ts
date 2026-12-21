import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type InfiniteData, QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  EncounterSocketService,
  EncounterDataCallbacks,
  EncounterRoomRequest,
} from "src/services/SocketService/namespaces/encounters.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import {
  EncounterBySystem,
  EncounterDetailsbySystem,
  EncounterStateBySystem,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { EncounterError } from "shared/sockets/encounters/errors.js";
import type { EncounterActions, TransmitBatch } from "../services/EncounterActions.js";
import type { QueryKeyProvider } from "../services/LocalStateManager.js";
import { LiveOperationQueue } from "../services/LiveOperationQueue.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey, isEncounterHistoryKey } from "src/api/query/keys.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";

const COMMAND_ERROR_DISPLAY_MS = 6000;
/** The `commandError` of a request without an acknowledgement, which is no refusal. */
/** What a control beside its own field says when its request got no answer. */
export const NO_ANSWER_NOTICE = "No answer. It may have applied. Check the board before repeating it.";
export const UNCONFIRMED_ACTION = "The server did not answer. The action may have applied. Check the board before repeating it.";

export interface LiveEncounterConfig<
  T extends SystemType,
  TEncounter extends EncounterBySystem<T>,
  TState extends EncounterStateBySystem<T>,
  TEvent,
  TActions extends EncounterActions<TState, TEvent>
> {
  system: T;
  /** Called once per applied operation, or without an operation on a replacing snapshot. */
  onLiveChange?: (state: TState, operation?: EncounterOperation<TEvent>) => void;
  /** Bring the cached entity templates of this state up to date; all of them, or just one. */
  refreshTemplates?: (queryClient: QueryClient, encounterState: TState, templateId?: number) => Promise<void>;
  /**
   * The cached state moved from `before` to `after`, through an operation or through a snapshot
   * that replaced it (a resync or a reconnect may skip operations): refresh what the change wrote
   * outside the board, which only the system can tell (a DnD5e End writes carried HP to the characters).
   * For a snapshot, `overtaken` holds the events this session received or had accepted but never
   * applied because the snapshot already held them, in order: a later change may hide what they did.
   */
  afterStateChange?: (
    queryClient: QueryClient,
    before: TState,
    after: TState,
    overtaken?: readonly TEvent[]
  ) => Promise<void> | undefined;
  /**
   * The server accepted a request after its session ended, so the operation never reached it:
   * refresh what the request wrote outside the board, judged from the state it was sent against.
   */
  afterDetachedRequest?: (queryClient: QueryClient, before: TState | undefined, events: readonly TEvent[]) => Promise<void> | undefined;
  queryKeys: QueryKeyProvider & {
    stats?: (encounterId: number) => readonly unknown[];
    history?: (userId: number, campaignId: number, encounterId: number) => readonly unknown[];
  };
  /** Both roles can supply metadata. Only the GM may see private labels. */
  useComposedEncounter: (encounterId: number, campaignId: number, isGm: boolean, details?: EncounterDetailsbySystem<T>) => {
    encounter: TEncounter | null;
    isLoading: boolean;
  };
  createActions: (
    queryClient: QueryClient,
    encounterId: number,
    transmit: (event: TEvent) => Promise<void>,
    transmitBatch: TransmitBatch<TEvent>
  ) => TActions;
}

/**
 * One session with an encounter, used for preparing it and for running it.
 *
 * The server owns the state. Joining the encounter's socket room returns the current state;
 * after that the cache only changes through the operations the server broadcasts. Every action
 * is sent as a request and shows up when its operation arrives.
 */
/** A request and the state it was sent against. */
type SentRequest<TState, TEvent> = { before: TState | undefined; events: TEvent[] };

/**
 * One session's accepted requests. The server broadcasts an operation before acknowledging its
 * request, so an acknowledgement normally finds its operation applied. When the board was left
 * first, the operation reached no listener: the acknowledgement then refreshes what it changed
 * outside the board instead. An operation still buffered when the session ends counts the same.
 */
type RequestLedger<TState, TEvent> = {
  sent: (requestId: string) => void;
  refused: (requestId: string) => void;
  accepted: (requestId: string, request: SentRequest<TState, TEvent>) => void;
};

export function useGenericLiveEncounter<
  T extends SystemType,
  TEncounter extends EncounterBySystem<T>,
  TState extends EncounterStateBySystem<T>,
  TEvent,
  TActions extends EncounterActions<TState, TEvent>
>(
  encounterId: number,
  campaignId: number,
  config: LiveEncounterConfig<T, TEncounter, TState, TEvent, TActions>,
  details?: EncounterDetailsbySystem<T>
) {
  const queryClient = useQueryClient();
  const { currentUser } = useAuth();
  const isGm = currentUser?.isGm ?? false;
  const userId = currentUser?.id;
  const {
    createActions,
    queryKeys,
    useComposedEncounter,
    refreshTemplates,
    afterStateChange,
    afterDetachedRequest,
    onLiveChange,
  } = config;

  const { encounter, isLoading } = useComposedEncounter(encounterId, campaignId, isGm, details);
  // Connection problems (join failed, sync failed) stay until the session recovers.
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  // A rejected action says nothing about the connection, so it is reported separately and fades.
  const [commandError, setCommandError] = useState<string | null>(null);
  // Whether the request that failed last got no answer, for a control that words its own failure.
  const unconfirmedRef = useRef(false);
  const lastSendUnconfirmed = useCallback(() => unconfirmedRef.current, []);
  const [isLifecycleReady, setIsLifecycleReady] = useState(false);
  // Automatic reconnection gave up; only the Reconnect button gets the session back.
  const [reconnectGaveUp, setReconnectGaveUp] = useState(false);
  // The encounter was deleted while this session was open.
  const [encounterEnded, setEncounterEnded] = useState(false);
  const [lastOperation, setLastOperation] = useState<EncounterOperation<TEvent> | null>(null);

  const actionsRef = useRef<TActions | null>(null);
  const socketServiceRef = useRef<EncounterSocketService<TEvent> | null>(null);
  const lifecycleSessionRef = useRef<symbol | null>(null);
  const isLifecycleReadyRef = useRef(false);
  const requestLedgerRef = useRef<RequestLedger<TState, TEvent> | null>(null);

  const rejoinRef = useRef<(() => Promise<void>) | null>(null);
  const rejoin = useCallback(() => rejoinRef.current?.(), []);
  const reconnectRef = useRef<(() => void) | null>(null);
  const reconnect = useCallback(() => reconnectRef.current?.(), []);

  const transmitEvents = useCallback<TransmitBatch<TEvent>>(
    async (events, expectedVersion, openingVersion) => {
      unconfirmedRef.current = false;
      const socketService = socketServiceRef.current;
      if (!socketService || !isLifecycleReadyRef.current) {
        const error = "Not connected to the encounter";
        setLifecycleError(error);
        throw new Error(error);
      }

      const requestId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

      const before = queryClient.getQueryData<{ encounterState: TState }>(queryKeys.state(encounterId))?.encounterState;
      if (expectedVersion !== undefined && expectedVersion !== before?.version) {
        const error = "The encounter changed. Review the targets and try again.";
        setCommandError(error);
        throw new Error(error);
      }
      const request: EncounterRequest<TEvent> = {
        encounterId,
        requestId,
        baseVersion: expectedVersion ?? openingVersion ?? before?.version,
        createdAt: new Date().toISOString(),
        requestedEvents: events,
      };

      // The session that sent it, which may have ended by the time the server answers.
      const ledger = requestLedgerRef.current;
      ledger?.sent(requestId);
      const ack = await socketService.sendMessage(EncounterSocketEvents.REQUEST, request);

      if (!ack.success) {
        ledger?.refused(requestId);
        unconfirmedRef.current = "unconfirmed" in ack;
        const error = unconfirmedRef.current ? UNCONFIRMED_ACTION : ack.error;
        setCommandError(error);
        throw new Error(error);
      }

      ledger?.accepted(requestId, { before, events });
      setCommandError(null);
    },
    [encounterId, queryClient, queryKeys]
  );

  useEffect(() => {
    if (!commandError) return;
    const timer = setTimeout(() => setCommandError(null), COMMAND_ERROR_DISPLAY_MS);
    return () => clearTimeout(timer);
  }, [commandError]);

  const currentActions = useMemo(
    // eslint-disable-next-line react-hooks/refs -- transmitEvents is only invoked by action handlers, not during render
    () => createActions(queryClient, encounterId, event => transmitEvents([event]), transmitEvents),
    [createActions, encounterId, queryClient, transmitEvents]
  );

  useEffect(() => {
    actionsRef.current = currentActions;

    return () => {
      if (actionsRef.current === currentActions) {
        actionsRef.current = null;
      }
    };
  }, [currentActions]);

  useEffect(() => {
    const sessionId = Symbol("live-encounter-session");
    lifecycleSessionRef.current = sessionId;

    const isCurrentSession = () => lifecycleSessionRef.current === sessionId;
    const reportRefresh = (refresh: Promise<void> | undefined) => {
      void refresh?.catch((error: unknown) => {
        if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to refresh entity templates");
      });
    };
    const isHistoryKey = ({ queryKey }: { queryKey: readonly unknown[] }) => isEncounterHistoryKey(queryKey, campaignId);
    const stateKey = queryKeys.state(encounterId);
    const getState = () => queryClient.getQueryData<{ encounterState: TState }>(stateKey)?.encounterState;
    const statsKey = queryKeys.stats?.(encounterId);
    const activityKey = userId === undefined ? undefined : queryKeys.history?.(userId, campaignId, encounterId);
    const refreshActivity = () => {
      if (!activityKey) return;
      void queryClient.cancelQueries({ queryKey: activityKey });
      void queryClient.invalidateQueries({ queryKey: activityKey });
    };
    /** What the players see. Its details carry the status label, so an End changes it too. */
    const refreshCurrent = () => {
      if (userId !== undefined) void readAgain(queryClient, { queryKey: CAMPAIGN_KEYS.currentEncounter(userId, campaignId), exact: true });
    };
    const refreshLists = () => {
      void readAgain(queryClient, { queryKey: queryKeys.summaries() });
      refreshCurrent();
    };
    // A replacement can hide a Reset and Start. The turn controls still need the run, so keep that.
    const dropActivityRows = () => {
      if (!activityKey) return;
      queryClient.setQueryData<InfiniteData<EncounterHistory>>(activityKey, data => data && {
        pages: data.pages.slice(0, 1).map(page => ({ ...page, entries: [], nextCursor: null })),
        pageParams: data.pageParams.slice(0, 1),
      });
    };
    const invalidateStats = (phase: TState["phase"], runningOnly?: true) => {
      if (!statsKey) return;
      if (phase === "setup") {
        // Reset discarded these events. A later fight must start with an empty cache.
        queryClient.removeQueries({ queryKey: statsKey });
      } else {
        // Cancel an in-flight read too, including a first load with no cached answer yet.
        void queryClient.cancelQueries({ queryKey: statsKey });
        void queryClient.invalidateQueries({ queryKey: statsKey, refetchType: phase === "ended" || isGm ? "active" : "none" });
        if (phase === "running" && !isGm) refreshActivity();
      }
      const campaignFilter = { predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        isCampaignStatsKey(queryKey, campaignId, runningOnly) };
      void queryClient.cancelQueries(campaignFilter);
      void queryClient.invalidateQueries(campaignFilter);
    };

    // Requests this session sent and has no answer for, and the operations of those it applied.
    const sent = new Set<string>();
    const applied = new Set<string>();
    // Accepted requests whose operation is not applied yet (a gap holds it back).
    const awaiting = new Map<string, SentRequest<TState, TEvent>>();
    const reconcileDetached = ({ before, events }: SentRequest<TState, TEvent>) => {
      // The list's counts and status, and the campaign's history (an End adds the fight).
      refreshLists();
      void queryClient.invalidateQueries({ predicate: isHistoryKey });
      if (before?.phase === "running") invalidateStats(before.phase);
      // No session is left to report a failed refresh to.
      void afterDetachedRequest?.(queryClient, before, events)?.catch(() => {});
    };
    const ledger: RequestLedger<TState, TEvent> = {
      sent: (requestId) => { sent.add(requestId); },
      refused: (requestId) => {
        sent.delete(requestId);
        applied.delete(requestId);
      },
      accepted: (requestId, request) => {
        sent.delete(requestId);
        if (applied.delete(requestId)) return;
        if (isCurrentSession()) awaiting.set(requestId, request);
        else reconcileDetached(request);
      },
    };
    requestLedgerRef.current = ledger;

    // Deletion is final for this visit, even if the shared socket reconnects or a join is in flight.
    let deleted = false;
    /** Join (or re-join) the encounter's room; the acknowledgement carries the current state. */
    const joinEncounter = async (): Promise<TState | undefined> => {
      const socketService = socketServiceRef.current;
      if (!socketService || deleted || !isCurrentSession()) return undefined;

      const joinAck = await socketService.join<TState>(encounterId);
      if (deleted || !isCurrentSession()) return undefined;
      if (!joinAck.success) throw new Error(joinAck.error);
      return joinAck.encounterState;
    };

    /**
     * Replace the cached state with the server's. The server's state always wins, also when the
     * cache holds a higher version: that can only mean the server lost changes, and the cache
     * would otherwise never agree with it again.
     */
    const commitServerState = (encounterState: TState): void => {
      const before = getState();
      // Operations received but still buffered that the snapshot already holds, and requests
      // acknowledged so far, whose operations it holds too (it is answered after them).
      const overtakenOperations = operationQueue.takeThrough(encounterState.version);
      const overtaken = overtakenOperations.flatMap(operation => operation.appliedEvents);
      const overtakenRequests = new Set<string>();
      for (const { causedByRequestId: requestId } of overtakenOperations) {
        if (requestId === undefined) continue;
        overtakenRequests.add(requestId);
        // Not acknowledged yet: its acknowledgement must not count it as never applied.
        if (sent.has(requestId)) applied.add(requestId);
      }
      for (const [requestId, { events }] of awaiting) {
        if (!overtakenRequests.has(requestId)) overtaken.push(...events);
      }
      awaiting.clear();
      dropActivityRows();
      queryClient.setQueryData<{ encounterState: TState }>(stateKey, { encounterState });
      onLiveChange?.(encounterState);
      // A join or resync may skip operations that changed the combat log.
      invalidateStats(encounterState.phase);
      // Or operations that released PCs, which a later one may hide (a reset after a Start).
      if (before) reportRefresh(afterStateChange?.(queryClient, before, encounterState, overtaken));
      // Or a phase or copy change that the lists show.
      if (before && before.version !== encounterState.version) refreshLists();
    };

    const syncFromServer = async (): Promise<void> => {
      const encounterState = await joinEncounter();
      if (encounterState) {
        setLifecycleError(null);
        commitServerState(encounterState);
      }
    };

    const operationQueue = new LiveOperationQueue<TEvent>({
      getVersion: () => getState()?.version,
      isReady: () => isCurrentSession() && isLifecycleReadyRef.current,
      apply: (operation) => {
        const before = getState();
        const phaseBefore = before?.phase;
        actionsRef.current?.applyOperation(operation.appliedEvents, operation.version);
        setLastOperation(operation);
        const requestId = operation.causedByRequestId;
        if (requestId !== undefined && !awaiting.delete(requestId) && sent.has(requestId)) applied.add(requestId);
        const after = getState();
        if (before && after && after !== before) {
          reportRefresh(afterStateChange?.(queryClient, before, after));
          onLiveChange?.(after, operation);
        }
        // The encounter list shows the phase, and a Start or Reset changes what players see.
        const phaseAfter = after?.phase;
        if (phaseAfter !== phaseBefore) {
          refreshLists();
          // An End adds the fight to the campaign's history, a reset takes it out.
          void queryClient.invalidateQueries({ predicate: isHistoryKey });
        }
        // Running operations can change the log, or advance the round without adding a row.
        if (phaseAfter !== undefined && (phaseBefore === "running" || phaseAfter !== phaseBefore)) {
          invalidateStats(phaseAfter, phaseBefore === phaseAfter ? true : undefined);
        }
      },
      resync: syncFromServer,
      onError: (error) => {
        if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to synchronize encounter");
      },
    });

    const applyOperation = (operation: EncounterOperation<TEvent>) => {
      if (isCurrentSession() && operation.encounterId === encounterId) operationQueue.receive(operation);
    };

    const handleError = (error: EncounterError) => {
      // An error tied to a request is also delivered through that request's acknowledgement.
      if (isCurrentSession() && !error.requestId) {
        setLifecycleError(error.message);
      }
    };

    const handleEncounterEnd = (payload: EncounterRoomRequest) => {
      if (isCurrentSession() && payload.encounterId === encounterId) {
        deleted = true;
        isLifecycleReadyRef.current = false;
        setIsLifecycleReady(false);
        setEncounterEnded(true);
        // Also refresh the selection if the board notice arrives before the campaign signal.
        refreshCurrent();
      }
    };

    // A refused control can reveal a missed operation or a changed template without a version gap.
    rejoinRef.current = async () => {
      if (!isCurrentSession() || !isLifecycleReadyRef.current) return;
      try {
        await syncFromServer();
        operationQueue.flush();
        const state = getState();
        if (isCurrentSession() && state) await refreshTemplates?.(queryClient, state);
      } catch (error) {
        if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to synchronize encounter");
      }
    };

    // A dropped connection took its room with it: a join begun on it must not open the board.
    let connection = 0;
    const markDisconnected = () => {
      connection += 1;
      if (isCurrentSession()) {
        isLifecycleReadyRef.current = false;
        setIsLifecycleReady(false);
      }
    };

    const connectToEncounter = async () => {
      if (!socketServiceRef.current || deleted || !isCurrentSession()) {
        return;
      }

      const joining = connection;
      const isCurrentJoin = () => !deleted && isCurrentSession() && joining === connection;
      try {
        setLifecycleError(null);
        // The reconnect that follows a lost answer must not hide that it was lost.
        setCommandError(current => current === UNCONFIRMED_ACTION ? current : null);
        setLastOperation(null);
        setEncounterEnded(false);
        setIsLifecycleReady(false);
        isLifecycleReadyRef.current = false;

        const encounterState = await joinEncounter();
        if (!encounterState) return;

        // Templates first: once the state is cached the view composes entities from them.
        await refreshTemplates?.(queryClient, encounterState);
        if (!isCurrentJoin()) return;
        commitServerState(encounterState);

        isLifecycleReadyRef.current = true;
        setIsLifecycleReady(true);
        operationQueue.flush();
      } catch (error) {
        if (isCurrentJoin()) {
          isLifecycleReadyRef.current = false;
          setIsLifecycleReady(false);
          setLifecycleError(
            error instanceof Error ? error.message : "Failed to connect to the encounter"
          );
        }
      }
    };

    const dataCallbacks: EncounterDataCallbacks<TEvent> = {
      onTemplateUpdated: ({ templateId }) => {
        const encounterState = getState();
        if (!encounterState) return;
        // Controller and visibility changes can alter eligibility without a new board version.
        if (encounterState.phase !== "setup") refreshActivity();
        void refreshTemplates?.(queryClient, encounterState, templateId).catch((error) => {
          if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to refresh NPC settings");
        });
      },
      applyOperation,
      onError: handleError,
      onEncounterEnd: handleEncounterEnd,
      onDisconnect: markDisconnected,
      onReconnect: () => {
        if (isCurrentSession()) {
          setReconnectGaveUp(false);
          void connectToEncounter();
        }
      },
      onReconnectFailed: () => {
        if (isCurrentSession()) setReconnectGaveUp(true);
      },
    };
    const socketService = new EncounterSocketService<TEvent>(dataCallbacks);
    socketServiceRef.current = socketService;

    // Opens the connection again when it was given up, or joins again over a live one.
    reconnectRef.current = () => {
      if (!isCurrentSession()) return;
      setReconnectGaveUp(false);
      if (!socketService.reconnect()) void connectToEncounter();
    };

    void connectToEncounter();

    return () => {
      operationQueue.dispose();
      if (isCurrentSession()) {
        lifecycleSessionRef.current = null;
        rejoinRef.current = null;
        reconnectRef.current = null;
      }
      if (requestLedgerRef.current === ledger) requestLedgerRef.current = null;
      // Accepted, but their operations were never applied here.
      for (const request of awaiting.values()) reconcileDetached(request);
      awaiting.clear();

      isLifecycleReadyRef.current = false;
      if (socketServiceRef.current === socketService) {
        socketServiceRef.current = null;
      }

      void socketService.sendMessage(EncounterSocketEvents.LEAVE, { encounterId });
      socketService.dispose();
      // Without a session nothing keeps the cached state current, so it must not be shown again.
      queryClient.removeQueries({ queryKey: stateKey, exact: true });
    };
  }, [encounterId, campaignId, isGm, userId, queryClient, queryKeys, refreshTemplates, afterStateChange, afterDetachedRequest, onLiveChange]);

  return {
    encounter,
    isLoading,
    isLifecycleReady,
    lifecycleError,
    commandError,
    lastSendUnconfirmed,
    encounterEnded,
    lastOperation,
    actions: currentActions,
    rejoin,
    reconnect,
    reconnectGaveUp,
  };
}
