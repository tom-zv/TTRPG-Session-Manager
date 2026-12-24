import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { mergePlayViews, playViewOf, type PlayView, type PlayViewsPatch } from "shared/domain/users/playViews.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { PreferencesRefusedError, preferenceSession, preferencesQuery, saveUserPreferences } from "../userPreferencesApi.js";

type Session = ReturnType<typeof preferenceSession>;

/**
 * `refused`: the server said no. `unknown`: no answer came, so the last choice may or may not be saved.
 * `read` says whether the saved choices were read again since.
 */
type Problem = { kind: "refused" | "unknown"; message: string; read: "reading" | "done" | "failed" };

type Writes = { sending?: PlayViewsPatch; queued: readonly PlayViewsPatch[]; problem?: Problem };

/**
 * Choices on their way to the server, per sign-in. They live outside the menu, so closing it or opening another
 * character neither loses nor repeats one. One request at a time; what is chosen meanwhile waits as few patches as their order allows.
 */
class PlayViewWrites {
  private state: Writes = { queued: [] };
  private listeners = new Set<() => void>();
  constructor(private readonly client: QueryClient, private readonly session: Session) {}

  readonly read = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(state: Writes) {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether a choice can be made now: not while it is unknown what the last one did. */
  get open() {
    return !this.state.problem || this.state.problem.read === "done";
  }

  choose(patch: PlayViewsPatch) {
    if (!this.open) return;
    this.set({ sending: this.state.sending, queued: queue(this.state.queued, patch) });
    if (!this.state.sending) void this.send();
  }

  private async send() {
    for (let patch = this.state.queued[0]; patch; patch = this.state.queued[0]) {
      this.set({ sending: patch, queued: this.state.queued.slice(1) });
      try {
        await saveUserPreferences(this.client, this.session, { playViews: patch });
        this.set({ queued: this.state.queued });
      } catch (error) {
        // What was chosen after the lost one was chosen on a view that may be wrong: it is dropped, never sent on.
        this.set({ queued: [], problem: {
          kind: error instanceof PreferencesRefusedError ? "refused" : "unknown",
          message: error instanceof Error ? error.message : "", read: "reading",
        } });
        await this.reread();
        return;
      }
    }
  }

  /** Reads the saved choices. Never sends one. */
  readonly reread = async () => {
    const { problem } = this.state;
    if (problem) this.set({ ...this.state, problem: { ...problem, read: "reading" } });
    await this.client.invalidateQueries({ queryKey: this.session.queryKey });
    const current = this.state.problem;
    if (current) {
      const failed = this.client.getQueryState(this.session.queryKey)?.status !== "success";
      this.set({ ...this.state, problem: { ...current, read: failed ? "failed" : "done" } });
    }
  };
}

/** The later choice of one entry wins. What follows a character's reset stays behind it, as one patch cannot hold both. */
function queue(waiting: readonly PlayViewsPatch[], next: PlayViewsPatch): PlayViewsPatch[] {
  const last = waiting.at(-1);
  if (!last || Object.keys(next).some(id => last[id] === null && next[id] !== null)) return [...waiting, next];
  const joined = { ...last };
  for (const [id, entries] of Object.entries(next)) joined[id] = entries && { ...joined[id], ...entries };
  return [...waiting.slice(0, -1), joined];
}

const stores = new WeakMap<QueryClient, WeakMap<Session, PlayViewWrites>>();
function writesOf(client: QueryClient, session: Session): PlayViewWrites {
  const bySession = stores.get(client) ?? new WeakMap<Session, PlayViewWrites>();
  stores.set(client, bySession);
  const writes = bySession.get(session) ?? new PlayViewWrites(client, session);
  bySession.set(session, writes);
  return writes;
}

export type PlayViewControl = {
  /** The GM's choices for this character as saved, with those still on their way. */
  view: PlayView;
  /** Whether the saved choices are known. */
  loaded: boolean;
  loadFailed: boolean;
  saving: boolean;
  problem?: Problem;
  /** False while a choice cannot be made: nothing is known yet, or it is unknown what the last one did. */
  open: boolean;
  choose: (key: string, shown: boolean | null) => void;
  followPlayer: () => void;
  /** Reads the saved choices again and never sends one. */
  reread: () => void;
};

/** The signed-in GM's own Play choices for one character. Undefined for a player, whose Play has none. */
export function usePlayView(entityId: number): PlayViewControl | undefined {
  const { currentUser, sessionToken } = useAuth();
  const client = useQueryClient();
  const gm = currentUser?.isGm && sessionToken ? currentUser : undefined;
  const session = useMemo(() => gm && sessionToken ? preferenceSession(gm, sessionToken) : undefined, [gm, sessionToken]);
  const query = useQuery({ ...preferencesQuery(session ?? NO_SESSION), enabled: !!session });
  const writes = session && writesOf(client, session);
  const state = useSyncExternalStore(writes?.subscribe ?? noSubscription, writes?.read ?? noWrites);
  const choose = useCallback((key: string, shown: boolean | null) => writes?.choose({ [entityId]: { [key]: shown } }), [writes, entityId]);
  const followPlayer = useCallback(() => writes?.choose({ [entityId]: null }), [writes, entityId]);
  const reread = useCallback(() => { void writes?.reread(); }, [writes]);
  const saved = query.data?.playViews;
  const view = useMemo(() => playViewOf(
    [...state.sending ? [state.sending] : [], ...state.queued].reduce(mergePlayViews, saved ?? {}), entityId), [saved, state, entityId]);
  const loaded = query.data !== undefined;
  return useMemo(() => writes && {
    view, loaded, loadFailed: query.isError, saving: !!state.sending, problem: state.problem, open: loaded && writes.open, choose, followPlayer, reread,
  }, [writes, view, loaded, query.isError, state, choose, followPlayer, reread]);
}

const NO_SESSION: Session = { token: "", isGm: false, scope: 0, queryKey: ["preferences", "none"] };
const NOTHING: Writes = { queued: [] };
const noWrites = () => NOTHING;
const noSubscription = () => () => {};
