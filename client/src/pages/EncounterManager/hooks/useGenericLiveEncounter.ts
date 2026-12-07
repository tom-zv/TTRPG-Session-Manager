import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  EncounterSocketService,
  EncounterDataCallbacks,
  EncounterRoomRequest,
} from "src/services/SocketService/namespaces/encounters.js";
import { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import {
  EncounterBySystem,
  EncounterDetailsbySystem,
  EncounterStateBySystem,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { EncounterError } from "shared/sockets/encounters/errors.js";
import { EncounterActions } from "../services/EncounterActions.js";
import type { QueryKeyProvider } from "../services/LocalStateManager.js";
import { LiveOperationQueue } from "../services/LiveOperationQueue.js";
import { isCampaignStatsKey, isEncounterHistoryKey } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";

const COMMAND_ERROR_DISPLAY_MS = 6000;

export interface LiveEncounterConfig<
  T extends SystemType,
  TEncounter extends EncounterBySystem<T>,
  TState extends EncounterStateBySystem<T>,
  TEvent,
  TActions extends EncounterActions<TState, TEvent>
> {
  system: T;
  /** Bring the cached entity templates of this state up to date; all of them, or just one. */
  refreshTemplates?: (queryClient: QueryClient, encounterState: TState, templateId?: number) => Promise<void>;
  /**
   * After an accepted operation changed the state: refresh what the operation changed outside it,
   * which only the system can tell (a DnD5e End writes carried HP to the characters).
   */
  afterOperation?: (queryClient: QueryClient, before: TState, after: TState, events: readonly TEvent[]) => Promise<void> | undefined;
  queryKeys: QueryKeyProvider & { stats?: (encounterId: number) => readonly unknown[] };
  /**
   * `details`: the encounter's metadata when the caller already has it (the player board gets it
   * with the current encounter); otherwise it is read from the campaign's encounter list.
   */
  useComposedEncounter: (encounterId: number, campaignId: number, details?: EncounterDetailsbySystem<T>) => {
    encounter: TEncounter | null;
    isLoading: boolean;
  };
  createActions: (
    queryClient: QueryClient,
    encounterId: number,
    transmit: (event: TEvent) => Promise<void>
  ) => TActions;
}

/**
 * One session with an encounter, used for preparing it and for running it.
 *
 * The server owns the state. Joining the encounter's socket room returns the current state;
 * after that the cache only changes through the operations the server broadcasts. Every action
 * is sent as a request and shows up when its operation arrives.
 */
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
  const isGm = useAuth().currentUser?.isGm ?? false;
  const {
    createActions,
    queryKeys,
    useComposedEncounter,
    refreshTemplates,
    afterOperation,
  } = config;

  const { encounter, isLoading } = useComposedEncounter(encounterId, campaignId, details);
  // Connection problems (join failed, sync failed) stay until the session recovers.
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  // A rejected action says nothing about the connection, so it is reported separately and fades.
  const [commandError, setCommandError] = useState<string | null>(null);
  const [isLifecycleReady, setIsLifecycleReady] = useState(false);
  // The encounter was deleted while this session was open.
  const [encounterEnded, setEncounterEnded] = useState(false);
  const [lastOperation, setLastOperation] = useState<EncounterOperation<TEvent> | null>(null);

  const actionsRef = useRef<TActions | null>(null);
  const socketServiceRef = useRef<EncounterSocketService<TEvent> | null>(null);
  const lifecycleSessionRef = useRef<symbol | null>(null);
  const isLifecycleReadyRef = useRef(false);

  const transmitEvent = useCallback(
    async (event: TEvent): Promise<void> => {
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

      const request: EncounterRequest<TEvent> = {
        encounterId,
        requestId,
        baseVersion: queryClient.getQueryData<{ encounterState: TState }>(queryKeys.state(encounterId))?.encounterState.version,
        createdAt: new Date().toISOString(),
        requestedEvents: [event],
      };

      const ack = await socketService.sendMessage(EncounterSocketEvents.REQUEST, request);

      if (!ack.success) {
        setCommandError(ack.error);
        throw new Error(ack.error);
      }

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
    // eslint-disable-next-line react-hooks/refs -- transmitEvent is only invoked by action handlers, not during render
    () => createActions(queryClient, encounterId, transmitEvent),
    [createActions, encounterId, queryClient, transmitEvent]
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
    const stateKey = queryKeys.state(encounterId);
    const getState = () => queryClient.getQueryData<{ encounterState: TState }>(stateKey)?.encounterState;
    const statsKey = queryKeys.stats?.(encounterId);
    const invalidateStats = (phase: TState["phase"], runningOnly?: true) => {
      if (!statsKey) return;
      if (phase === "setup") {
        // Reset discarded these events. A later fight must start with an empty cache.
        queryClient.removeQueries({ queryKey: statsKey });
      } else {
        // Cancel an in-flight read too, including a first load with no cached answer yet.
        void queryClient.cancelQueries({ queryKey: statsKey });
        void queryClient.invalidateQueries({ queryKey: statsKey, refetchType: phase === "ended" || isGm ? "active" : "none" });
      }
      const campaignFilter = { predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        isCampaignStatsKey(queryKey, campaignId, runningOnly) };
      void queryClient.cancelQueries(campaignFilter);
      void queryClient.invalidateQueries(campaignFilter);
    };

    /** Join (or re-join) the encounter's room; the acknowledgement carries the current state. */
    const joinEncounter = async (): Promise<TState | undefined> => {
      const socketService = socketServiceRef.current;
      if (!socketService || !isCurrentSession()) return undefined;

      const joinAck = await socketService.join<TState>(encounterId);
      if (!isCurrentSession()) return undefined;
      if (!joinAck.success) throw new Error(joinAck.error);
      return joinAck.encounterState;
    };

    /**
     * Replace the cached state with the server's. The server's state always wins, also when the
     * cache holds a higher version: that can only mean the server lost changes, and the cache
     * would otherwise never agree with it again.
     */
    const commitServerState = (encounterState: TState): void => {
      queryClient.setQueryData<{ encounterState: TState }>(stateKey, { encounterState });
      // A join or resync may skip operations that changed the combat log.
      invalidateStats(encounterState.phase);
    };

    const syncFromServer = async (): Promise<void> => {
      const encounterState = await joinEncounter();
      if (encounterState) commitServerState(encounterState);
    };

    const operationQueue = new LiveOperationQueue<TEvent>({
      getVersion: () => getState()?.version,
      isReady: () => isCurrentSession() && isLifecycleReadyRef.current,
      apply: (operation) => {
        const before = getState();
        const phaseBefore = before?.phase;
        actionsRef.current?.applyOperation(operation.appliedEvents, operation.version);
        setLastOperation(operation);
        const after = getState();
        if (before && after && after !== before) {
          void afterOperation?.(queryClient, before, after, operation.appliedEvents)?.catch((error: unknown) => {
            if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to refresh entity templates");
          });
        }
        // The encounter list shows a status derived from the phase.
        const phaseAfter = after?.phase;
        if (phaseAfter !== phaseBefore) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.summaries() });
          // An End adds the fight to the campaign's history, a reset takes it out.
          void queryClient.invalidateQueries({ predicate: ({ queryKey }) => isEncounterHistoryKey(queryKey, campaignId) });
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
        isLifecycleReadyRef.current = false;
        setIsLifecycleReady(false);
        setEncounterEnded(true);
      }
    };

    const markDisconnected = () => {
      if (isCurrentSession()) {
        isLifecycleReadyRef.current = false;
        setIsLifecycleReady(false);
      }
    };

    const connectToEncounter = async () => {
      if (!socketServiceRef.current || !isCurrentSession()) {
        return;
      }

      try {
        setLifecycleError(null);
        setCommandError(null);
        setLastOperation(null);
        setEncounterEnded(false);
        setIsLifecycleReady(false);
        isLifecycleReadyRef.current = false;

        const encounterState = await joinEncounter();
        if (!encounterState) return;

        // Templates first: once the state is cached the view composes entities from them.
        await refreshTemplates?.(queryClient, encounterState);
        if (!isCurrentSession()) return;
        commitServerState(encounterState);

        isLifecycleReadyRef.current = true;
        setIsLifecycleReady(true);
        operationQueue.flush();
      } catch (error) {
        if (isCurrentSession()) {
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
          void connectToEncounter();
        }
      },
    };
    const socketService = new EncounterSocketService<TEvent>(dataCallbacks);
    socketServiceRef.current = socketService;

    void connectToEncounter();

    return () => {
      operationQueue.dispose();
      if (isCurrentSession()) {
        lifecycleSessionRef.current = null;
      }

      isLifecycleReadyRef.current = false;
      if (socketServiceRef.current === socketService) {
        socketServiceRef.current = null;
      }

      void socketService.sendMessage(EncounterSocketEvents.LEAVE, { encounterId });
      socketService.dispose();
      // Without a session nothing keeps the cached state current, so it must not be shown again.
      queryClient.removeQueries({ queryKey: stateKey, exact: true });
    };
  }, [encounterId, campaignId, isGm, queryClient, queryKeys, refreshTemplates, afterOperation]);

  return {
    encounter,
    isLoading,
    isLifecycleReady,
    lifecycleError,
    commandError,
    encounterEnded,
    lastOperation,
    actions: currentActions,
  };
}
