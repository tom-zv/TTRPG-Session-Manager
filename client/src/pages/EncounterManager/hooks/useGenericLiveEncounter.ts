import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type InfiniteData, QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  EncounterSocketService,
  EncounterDataCallbacks,
  EncounterRoomRequest,
} from "src/services/SocketService/namespaces/encounters.js";
import { canonicalJson } from "shared/domain/sameJson.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import {
  EncounterBySystem,
  EncounterDetailsbySystem,
  EncounterStateBySystem,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { EncounterError, EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import type { EncounterActions, TransmitBatch } from "../services/EncounterActions.js";
import type { QueryKeyProvider } from "../services/LocalStateManager.js";
import { LiveOperationQueue } from "../services/LiveOperationQueue.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey, isEncounterHistoryKey, isCampaignPartyKey } from "src/api/query/keys.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";

const COMMAND_ERROR_DISPLAY_MS = 6000;
const refusesAccess = (code: EncounterErrorCode) =>
  code === EncounterErrorCode.ENCOUNTER_NOT_FOUND ||
  code === EncounterErrorCode.NOT_AUTHENTICATED ||
  code === EncounterErrorCode.NOT_AUTHORIZED;
/** What a control beside its own field says when its request got no answer. */
export const NO_ANSWER_NOTICE = "No answer. It may have applied. Check the board before repeating it.";
/** The `commandError` of a request without an acknowledgement, which is no refusal. */
export const UNCONFIRMED_ACTION = "The server did not answer. The action may have applied. Check the board before repeating it.";

/**
 * Why the board on screen is not the newest one: details of the newer one are loading, or could not be read. It is not
 * a lost connection. Views, drafts and rights stay as they are, and nothing can be sent.
 */
export interface BoardHold {
  failed: boolean;
  /** Reads the missing details again, and sends nothing. */
  retry: () => void;
  /** Gives the old board up, for what only its reader can tell, such as another run. */
  drop: () => void;
}

/** The `commandError` of a request that stayed here because the board on screen is not the newest one. */
export const HELD_BOARD = "The board is updating. Nothing was sent.";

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
  /**
   * The operation this session's own request caused has been applied, with the events that request
   * asked for. The server expands a request into the events it recorded, so only this tells what
   * one request did apart from what other sessions did in the meantime.
   */
  onOwnOperation?: (operation: EncounterOperation<TEvent>, requested: readonly TEvent[], state: TState) => void;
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
  /**
   * Both roles can supply metadata. Only the GM may see private labels. `refused`: the server refused the last join,
   * so no earlier board may be held.
   */
  useComposedEncounter: (encounterId: number, campaignId: number, isGm: boolean, details: EncounterDetailsbySystem<T> | undefined,
    refused: boolean) => {
    encounter: TEncounter | null;
    /** `encounter` is the last complete board, while the details of the newest one are missing. Nothing is sent from it. */
    hold?: BoardHold;
    /** How often a newer state took something away from what this viewer could see. */
    losses?: number;
    /** The details could not be read. Reads only them again. */
    retryDetails?: () => void;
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
/** The operation that a request of this page became. */
export type SentOperation = { operationId: string; version: number; replayed?: true };

/** A request and the state it was sent against. */
type SentRequest<TState, TEvent> = { before: TState | undefined; events: TEvent[] };

/**
 * One session's accepted requests. The server broadcasts an operation before acknowledging its
 * request, so an acknowledgement normally finds its operation applied. When the board was left
 * first, the operation reached no listener: the acknowledgement then refreshes what it changed
 * outside the board instead. An operation still buffered when the session ends counts the same.
 */
type RequestLedger<TState, TEvent> = {
  sent: (requestId: string, request: SentRequest<TState, TEvent>) => void;
  /** `unanswered`: no acknowledgement came, so the server may still have applied it. */
  refused: (requestId: string, unanswered: boolean) => void;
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
    onOwnOperation,
  } = config;
  // Read when an operation arrives, so a new callback never restarts the session.
  const ownOperationRef = useRef(onOwnOperation);
  useEffect(() => { ownOperationRef.current = onOwnOperation; }, [onOwnOperation]);

  // The server refused a join for access. That is not a dropped connection, and not yet proof that the
  // campaign was lost either: the board is hidden while the selection and membership are read again.
  const [accessRefused, setAccessRefused] = useState(false);
  // The visit the cached state was joined for. After a change of user or campaign the old state is still cached for
  // one more render, and with every detail cached too it would be composed for the new one.
  const visit = JSON.stringify([encounterId, campaignId, isGm, userId]);
  const [joinedVisit, setJoinedVisit] = useState<string>();
  const foreign = joinedVisit !== undefined && joinedVisit !== visit;
  const composed = useComposedEncounter(encounterId, campaignId, isGm, details, accessRefused || foreign);
  const { hold, retryDetails, losses = 0 } = composed;
  const encounter = foreign ? null : composed.encounter;
  const isLoading = foreign || composed.isLoading;
  const holding = useRef(false);
  useLayoutEffect(() => { holding.current = !!hold; }, [hold]);
  // Connection problems (join failed, sync failed) stay until the session recovers.
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);
  // A rejected action says nothing about the connection, so it is reported separately and fades.
  const [privateNotes, setPrivateNotes] = useState<string[]>();
  const [commandError, setCommandError] = useState<string | null>(null);
  // Whether the request that failed last got no answer, for a control that words its own failure.
  const unconfirmedRef = useRef(false);
  const lastSendUnconfirmed = useCallback(() => unconfirmedRef.current, []);
  // Whether it never left: no connection to send it on. Nothing reached the server, so it is no refusal either.
  const unsentRef = useRef(false);
  const lastSendUnsent = useCallback(() => unsentRef.current, []);
  // What the request that was accepted last became. Unknown while a gap holds its operation back.
  const ownOperations = useRef(new Map<string, SentOperation>());
  const operationRef = useRef<SentOperation>(undefined);
  const lastSendOperation = useCallback(() => operationRef.current, []);
  // Server states committed this visit, so a control can tell whether it was read again after a failure.
  const [syncs, setSyncs] = useState(0);
  // The last read of the board after a failed send did not finish, so no state came back from it.
  const [readFailed, setReadFailed] = useState(false);
  const [isLifecycleReady, setIsLifecycleReady] = useState(false);
  // Reconnection is taking long: offer the Reconnect button while tries go on.
  const [reconnectOverdue, setReconnectOverdue] = useState(false);
  // The encounter was deleted while this session was open.
  const [encounterEnded, setEncounterEnded] = useState(false);
  const [lastOperation, setLastOperation] = useState<EncounterOperation<TEvent> | null>(null);

  const actionsRef = useRef<TActions | null>(null);
  const socketServiceRef = useRef<EncounterSocketService<TEvent> | null>(null);
  const lifecycleSessionRef = useRef<symbol | null>(null);
  const isLifecycleReadyRef = useRef(false);
  const requestLedgerRef = useRef<RequestLedger<TState, TEvent> | null>(null);

  const rejoinRef = useRef<(() => Promise<boolean>) | null>(null);
  /** Reads the board whole. Answers whether that came through. */
  const rejoin = useCallback(() => rejoinRef.current?.() ?? Promise.resolve(false), []);
  const reconnectRef = useRef<(() => void) | null>(null);
  const reconnect = useCallback(() => reconnectRef.current?.(), []);

  // A held draft and the one open beside it may have sent identical hits. Only that draft
  // can retry its unanswered request. Dropping the draft releases the payload as well.
  const unanswered = useRef(new WeakMap<symbol, { encounterId: number; events: TEvent[]; contents: string; requestId: string }>());
  const transmitEvents = useCallback<TransmitBatch<TEvent>>(
    async (proposed, expectedVersion, openingVersion, draft) => {
      unconfirmedRef.current = false;
      unsentRef.current = false;
      operationRef.current = undefined;
      const socketService = socketServiceRef.current;
      if (!socketService || !isLifecycleReadyRef.current) {
        const error = "Not connected to the encounter";
        unsentRef.current = true;
        setLifecycleError(error);
        throw new Error(error);
      }
      // Every control waits for the newer board by itself. This is the last stop for whatever does not.
      if (holding.current) {
        unsentRef.current = true;
        setCommandError(HELD_BOARD);
        throw new Error(HELD_BOARD);
      }

      const before = queryClient.getQueryData<{ encounterState: TState }>(queryKeys.state(encounterId))?.encounterState;
      if (expectedVersion !== undefined && expectedVersion !== before?.version) {
        const error = "The encounter changed. Review the targets and try again.";
        setCommandError(error);
        throw new Error(error);
      }
      // Compare exactly the ordered events sent to the server. A rejoin can change the
      // envelope's baseVersion and timestamp without changing anything in the draft.
      const draftKey = typeof draft === "object" ? draft.retryOriginal : draft;
      const previous = draftKey && unanswered.current.get(draftKey);
      const events = typeof draft === "object" && previous?.encounterId === encounterId ? previous.events : proposed;
      const contents = draftKey && canonicalJson([encounterId, events]);
      const requestId = previous && previous.contents === contents ? previous.requestId
        : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const request: EncounterRequest<TEvent> = {
        encounterId,
        requestId,
        baseVersion: expectedVersion ?? openingVersion ?? before?.version,
        createdAt: new Date().toISOString(),
        requestedEvents: events,
      };

      // The session that sent it, which may have ended by the time the server answers.
      const ledger = requestLedgerRef.current;
      ledger?.sent(requestId, { before, events });
      const ack = await socketService.sendMessage(EncounterSocketEvents.REQUEST, request);
      if (draftKey && contents) {
        if ("unconfirmed" in ack) {
          unanswered.current.set(draftKey, { encounterId, events: structuredClone(events), contents, requestId });
        } else if (ack.success || (typeof draft === "object" && !("unsent" in ack) && draft.rejected(ack.error))) {
          // What never left says nothing about the request before it.
          unanswered.current.delete(draftKey);
        }
      }
      operationRef.current = ownOperations.current.get(requestId);
      ownOperations.current.delete(requestId);

      if (!ack.success) {
        unsentRef.current = "unsent" in ack && !!ack.unsent;
        unconfirmedRef.current = "unconfirmed" in ack;
        ledger?.refused(requestId, unconfirmedRef.current);
        const error = unconfirmedRef.current ? UNCONFIRMED_ACTION : ack.error;
        if (unsentRef.current) setLifecycleError(error);
        else setCommandError(error);
        throw new Error(error);
      }

      if ("privateNotes" in ack && socketServiceRef.current === socketService) setPrivateNotes(ack.privateNotes);
      if ("recovered" in ack && ack.recovered) {
        // A retry matched an earlier commitment. No operation is coming for this transport ID.
        ledger?.refused(requestId, false);
        if (socketServiceRef.current === socketService) await rejoin();
      } else {
        ledger?.accepted(requestId, { before, events });
      }
      setCommandError(null);
    },
    [encounterId, queryClient, queryKeys, rejoin]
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
    const refreshLifecycle = () => {
      void readAgain(queryClient, { predicate: ({ queryKey }) => isEncounterHistoryKey(queryKey, campaignId) ||
        (isCampaignPartyKey(queryKey) && queryKey[3] === campaignId) });
    };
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
      // One action read by its ID has no pages. Its reader compares versions.
      // A player's own list compares boards itself, and keeps what is not taken away.
      queryClient.setQueriesData<InfiniteData<EncounterHistory>>({ queryKey: activityKey, predicate: ({ meta }) => !meta?.keepsRows }, data => !data || !("pages" in data) ? data : {
        pages: data.pages.slice(0, 1).map(page => ({ ...page, entries: [], nextCursor: null, ...(page.undone && { undone: { count: 0, last: null } }) })),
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
    // What each of those asked for, until its operation is applied or refused.
    const requested = new Map<string, TEvent[]>();
    // And the state it was sent against, for the one that never gets an answer here.
    const inFlight = new Map<string, SentRequest<TState, TEvent>>();
    const applied = new Set<string>();
    // Accepted requests whose operation is not applied yet (a gap holds it back).
    const awaiting = new Map<string, SentRequest<TState, TEvent>>();
    // Requests that got no answer while this session was current. Until a read covers them, ending
    // the session reconciles what they may have written.
    const unansweredRequests = new Map<string, SentRequest<TState, TEvent>>();
    const reconcileDetached = ({ before, events }: SentRequest<TState, TEvent>) => {
      // The list's counts and status, and the campaign's history (an End adds the fight).
      refreshLists();
      refreshLifecycle();
      if (before && before.phase !== "setup") invalidateStats(before.phase);
      // No session is left to report a failed refresh to.
      void afterDetachedRequest?.(queryClient, before, events)?.catch(() => {});
    };
    const ledger: RequestLedger<TState, TEvent> = {
      sent: (requestId, request) => {
        sent.add(requestId);
        requested.set(requestId, request.events);
        inFlight.set(requestId, request);
      },
      refused: (requestId, isUnanswered) => {
        sent.delete(requestId);
        requested.delete(requestId);
        applied.delete(requestId);
        const request = inFlight.get(requestId);
        inFlight.delete(requestId);
        // No answer: the server may have applied it, so refresh what it would have written. A plain
        // refusal wrote nothing. While the session is current a covering read does that, or its end.
        if (isUnanswered && request) {
          if (isCurrentSession()) unansweredRequests.set(requestId, request);
          else reconcileDetached(request);
        }
      },
      accepted: (requestId, request) => {
        inFlight.delete(requestId);
        sent.delete(requestId);
        if (applied.delete(requestId)) return;
        if (isCurrentSession()) awaiting.set(requestId, request);
        else reconcileDetached(request);
      },
    };
    requestLedgerRef.current = ledger;

    // Deletion is final for this visit, even if the shared socket reconnects or a join is in flight.
    let deleted = false;
    // A reconnect or recovery read supersedes every older join, including its failure.
    let joinGeneration = 0;
    const isCurrentJoin = (joining: number) => !deleted && isCurrentSession() && joining === joinGeneration;

    /** Join (or re-join) the encounter's room; the acknowledgement carries the current state. */
    const joinEncounter = async (joining: number): Promise<TState | undefined> => {
      const socketService = socketServiceRef.current;
      if (!socketService || deleted || !isCurrentSession()) return undefined;

      const joinAck = await socketService.join<TState>(encounterId);
      if (!isCurrentJoin(joining)) return undefined;
      if (!joinAck.success) {
        // Older servers give no reason for an explicit failure. Withhold player details until readmitted.
        if (!("unconfirmed" in joinAck) && ("code" in joinAck ? refusesAccess(joinAck.code) : !isGm)) {
          setAccessRefused(true);
          // What players are shown, and which campaigns this account may open, decide what comes next.
          if (userId !== undefined) {
            void readAgain(queryClient, { queryKey: CAMPAIGN_KEYS.currentEncounter(userId, campaignId), exact: true });
            void readAgain(queryClient, { queryKey: CAMPAIGN_KEYS.list(userId), exact: true });
          }
        }
        throw new Error(joinAck.error);
      }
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
      // A snapshot read after the board was left holds what an unanswered request did.
      unansweredRequests.clear();
      dropActivityRows();
      queryClient.setQueryData<{ encounterState: TState }>(stateKey, { encounterState });
      // Admission is proven by the state itself, never by the join answering before its templates and state arrive.
      setAccessRefused(false);
      setJoinedVisit(JSON.stringify([encounterId, campaignId, isGm, userId]));
      setReadFailed(false);
      setSyncs(count => count + 1);
      onLiveChange?.(encounterState);
      // A join or resync may skip operations that changed the combat log.
      invalidateStats(encounterState.phase);
      // A replaced final snapshot also needs a fresh Activity run, even at the same version.
      if (encounterState.phase === "ended" && !isGm) refreshActivity();
      // Or operations that released PCs, which a later one may hide (a reset after a Start).
      if (before) reportRefresh(afterStateChange?.(queryClient, before, encounterState, overtaken));
      // Or a phase or copy change that the lists show.
      if (before && before.version !== encounterState.version) {
        refreshLists();
        refreshLifecycle();
      }
    };

    const syncFromServer = async (joining: number): Promise<boolean> => {
      try {
        const encounterState = await joinEncounter(joining);
        if (!encounterState || !isCurrentJoin(joining)) return false;
        setLifecycleError(null);
        commitServerState(encounterState);
        return true;
      } catch (error) {
        // A gap can overtake a recovery read. Its failure must offer the waiting draft a retry too.
        if (isCurrentJoin(joining)) setReadFailed(true);
        throw error;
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
        const own = requestId === undefined ? undefined : requested.get(requestId);
        if (requestId !== undefined) requested.delete(requestId);
        if (own && sent.has(requestId!)) ownOperations.current.set(requestId!, { operationId: operation.operationId, version: operation.version });
        if (own && after) ownOperationRef.current?.(operation, own, after);
        if (before && after && after !== before) {
          reportRefresh(afterStateChange?.(queryClient, before, after));
          onLiveChange?.(after, operation);
        }
        // The encounter list shows the phase, and a Start or Reset changes what players see.
        const phaseAfter = after?.phase;
        if (phaseAfter !== phaseBefore) {
          refreshLists();
          // An End adds the fight to the campaign's history, a reset takes it out.
          refreshLifecycle();
        }
        // Running operations can change the log, or advance the round without adding a row.
        if (phaseAfter !== undefined && (phaseBefore === "running" || phaseAfter !== phaseBefore)) {
          invalidateStats(phaseAfter, phaseBefore === phaseAfter ? true : undefined);
        }
      },
      resync: async () => { await syncFromServer(++joinGeneration); },
      onError: (error) => {
        if (isCurrentSession()) setLifecycleError(error instanceof Error ? error.message : "Failed to synchronize encounter");
      },
    });

    const applyOperation = (operation: EncounterOperation<TEvent>) => {
      if (!isCurrentSession() || operation.encounterId !== encounterId) return;
      const id = operation.causedByRequestId;
      // A retry can return an operation already in the rejoined board. Settle its ledger
      // entry without waiting for a new version or announcing a second HP change.
      if (id && sent.has(id) && !applied.has(id) && operation.version <= (getState()?.version ?? -1)) {
        requested.delete(id);
        applied.add(id);
        ownOperations.current.set(id, { operationId: operation.operationId, version: operation.version, replayed: true });
      }
      operationQueue.receive(operation);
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
        refreshLists();
        refreshLifecycle();
        invalidateStats("setup");
      }
    };

    // A refused control can reveal a missed operation or a changed template without a version gap.
    // Callers that ask while a read is under way share it: one failed send, one read.
    let reading: { joining: number; result: Promise<boolean> } | undefined;
    const readBoard = async (joining: number) => {
      setReadFailed(false);
      let committed = false;
      try {
        committed = await syncFromServer(joining);
        if (!committed || !isCurrentJoin(joining)) return committed;
        operationQueue.flush();
        const state = getState();
        if (isCurrentSession() && state) await refreshTemplates?.(queryClient, state);
      } catch (error) {
        if (isCurrentJoin(joining)) {
          setLifecycleError(error instanceof Error ? error.message : "Failed to synchronize encounter");
        }
      }
      return committed;
    };
    rejoinRef.current = async () => {
      if (!isCurrentSession() || !isLifecycleReadyRef.current) return false;
      if (reading?.joining === joinGeneration) return reading.result;
      const joining = ++joinGeneration;
      const result = readBoard(joining).finally(() => {
        if (reading?.joining === joining) reading = undefined;
      });
      reading = { joining, result };
      return result;
    };

    // A dropped connection took its room with it: a join begun on it must not open the board.
    const markDisconnected = () => {
      joinGeneration += 1;
      if (isCurrentSession()) {
        isLifecycleReadyRef.current = false;
        setIsLifecycleReady(false);
      }
    };

    const connectToEncounter = async () => {
      if (!socketServiceRef.current || deleted || !isCurrentSession()) {
        return;
      }

      const joining = ++joinGeneration;
      try {
        setLifecycleError(null);
        // The reconnect that follows a lost answer must not hide that it was lost.
        setCommandError(current => current === UNCONFIRMED_ACTION ? current : null);
        setLastOperation(null);
        setEncounterEnded(false);
        setIsLifecycleReady(false);
        isLifecycleReadyRef.current = false;

        const encounterState = await joinEncounter(joining);
        if (!encounterState) return;

        // Templates first: once the state is cached the view composes entities from them.
        await refreshTemplates?.(queryClient, encounterState);
        if (!isCurrentJoin(joining)) return;
        commitServerState(encounterState);

        isLifecycleReadyRef.current = true;
        setIsLifecycleReady(true);
        operationQueue.flush();
      } catch (error) {
        if (isCurrentJoin(joining)) {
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
          setReconnectOverdue(false);
          void connectToEncounter();
        }
      },
      onReconnectOverdue: () => {
        if (isCurrentSession()) setReconnectOverdue(true);
      },
    };
    const socketService = new EncounterSocketService<TEvent>(dataCallbacks);
    socketServiceRef.current = socketService;

    // Opens a closed connection, or joins again over a live one. A closed one keeps the button until it connects.
    reconnectRef.current = () => {
      if (!isCurrentSession()) return;
      if (socketService.reconnect()) return;
      setReconnectOverdue(false);
      void connectToEncounter();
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
      // Or got no answer and no read after it, for example a drop before the GM left.
      for (const request of unansweredRequests.values()) reconcileDetached(request);
      unansweredRequests.clear();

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
    hold,
    retryDetails,
    isLoading,
    isLifecycleReady,
    lifecycleError,
    commandError, privateNotes, dismissNotes: () => setPrivateNotes(undefined),
    lastSendUnconfirmed,
    lastSendUnsent,
    lastSendOperation,
    syncs,
    losses,
    readFailed,
    accessRefused,
    encounterEnded,
    lastOperation,
    actions: currentActions,
    rejoin,
    reconnect,
    reconnectOverdue,
  };
}
