/**
 * Saves the open drafts by themselves, two seconds after their last edit. The countdown belongs to the
 * edit session: hiding its tab, moving it to another pane or closing the view does not lose it.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { isWriting, writesSettled } from "./noteWrites.js";
import { autosaveProblem, type EditHandle, type NoteSaver } from "./noteSaver.js";
import { isEditDirty, type NoteEditSession, type NoteTabSession } from "./noteTabSession.js";

export const AUTOSAVE_DELAY_MS = 2000;
/** The waits before another try, after a failure without an answer; the last one repeats. */
const RETRY_SECONDS = [5, 15, 60];
const BUSY_SECONDS = 5;
/** How often a draft that has to wait for a dialog, an upload or a composition is looked at again. */
const HELD_MS = 250;
/** How long leaving a note waits for its save before the GM is asked. */
export const LEAVE_WAIT_MS = 2000;

interface Entry {
  handle: EditHandle;
  /** The text the countdown is for. */
  text: string;
  dueAt: number;
  /** After a failure nothing is sent before then, whatever is typed. */
  notBefore: number;
  failures: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  sending: Promise<void> | null;
}

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export function createAutosave(queryClient: QueryClient, saver: NoteSaver, vaultId: () => string | null) {
  let isOn = false;
  let isActive = true;
  let sessions: ReadonlyMap<string, NoteTabSession> = new Map();
  let unsubscribe: (() => void)[] = [];
  const entries = new Map<symbol, Entry>();
  /** Edits whose editor asks autosave to wait: a dialog is open or a picture is on its way. */
  const held = new Set<symbol>();

  const problemOf = (edit: NoteEditSession) =>
    autosaveProblem(edit, vaultId(), queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(edit.path)));
  const isHeld = (edit: NoteEditSession) =>
    held.has(edit.id) || edit.busy !== null || edit.place.surface?.isComposing() === true;
  const canSend = (edit: NoteEditSession) => entries.has(edit.id) && isOn && isActive && isEditDirty(edit) && problemOf(edit) === null && !isHeld(edit);

  function stop(entry: Entry) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }

  function arm(entry: Entry, at: number) {
    stop(entry);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void look(entry);
    }, Math.max(0, at - Date.now()));
  }

  function send(entry: Entry): Promise<void> {
    // Set before anything is sent: the first change the save makes to the session asks for it.
    entry.sending ??= Promise.resolve().then(async () => {
      const outcome = await saver.save(entry.handle, "autosave", canSend);
      if (outcome.kind === "saved") {
        entry.failures = 0;
        entry.notBefore = 0;
      } else if (outcome.kind === "busy" || outcome.kind === "failed") {
        const seconds = outcome.kind === "busy" ? BUSY_SECONDS : RETRY_SECONDS[Math.min(entry.failures, RETRY_SECONDS.length - 1)]!;
        if (outcome.kind === "failed") entry.failures += 1;
        entry.notBefore = Date.now() + seconds * 1000;
        entry.handle.update(current => ({ ...current, retry: { reason: outcome.reason, seconds } }));
      }
    }).finally(() => {
      entry.sending = null;
      follow(entry);
    });
    return entry.sending;
  }

  /** The countdown ended. */
  async function look(entry: Entry) {
    const edit = entry.handle.read();
    // What stands in the way is looked at again when the session, the vault or the switch changes.
    if (!edit || !isOn || !isActive || !isEditDirty(edit) || problemOf(edit) !== null) return;
    if (Date.now() < entry.notBefore) return arm(entry, entry.notBefore);
    if (isHeld(edit)) return arm(entry, Date.now() + HELD_MS);
    if (isWriting(queryClient, edit.path)) {
      await writesSettled(queryClient, edit.path);
      return follow(entry);
    }
    await send(entry);
  }

  /** Starts, restarts or ends the countdown after the session changed. */
  function follow(entry: Entry) {
    const edit = entry.handle.read();
    if (!edit || !entries.has(edit.id) || !isOn || !isActive || !isEditDirty(edit)) return stop(entry);
    const isEdited = edit.draft.draft !== entry.text;
    if (isEdited) {
      entry.text = edit.draft.draft;
      entry.dueAt = Date.now() + AUTOSAVE_DELAY_MS;
    }
    if (entry.sending || (entry.timer !== undefined && !isEdited) || problemOf(edit) !== null) return;
    arm(entry, Math.max(entry.dueAt, entry.notBefore));
  }

  function followSession(session: NoteTabSession) {
    const { edit } = session.getSnapshot();
    if (!edit) return;
    let entry = entries.get(edit.id);
    if (!entry) {
      const { id } = edit;
      entry = {
        handle: {
          read: () => {
            const current = session.getSnapshot().edit;
            return current?.id === id ? current : null;
          },
          update: change => session.updateEdit(current => (current?.id !== id
            ? current
            : typeof change === "function" ? change(current) : change)),
        },
        // Nothing is typed in a session that just began, unless it starts with a draft.
        text: edit.draft.saved,
        dueAt: Date.now() + AUTOSAVE_DELAY_MS,
        notBefore: 0,
        failures: 0,
        timer: undefined,
        sending: null,
      };
      entries.set(id, entry);
    }
    follow(entry);
  }

  /** Forgets the edits that are over. */
  function sweep() {
    const open = new Set([...sessions.values()].map(session => session.getSnapshot().edit?.id));
    for (const [id, entry] of entries) {
      if (open.has(id)) continue;
      stop(entry);
      entries.delete(id);
      held.delete(id);
    }
  }

  const followAll = () => sessions.forEach(followSession);
  const drafts = (tabIds: Iterable<string>) => [...tabIds].flatMap(tabId => {
    const edit = sessions.get(tabId)?.getSnapshot().edit;
    const entry = edit && isEditDirty(edit) ? entries.get(edit.id) : undefined;
    return edit && entry ? [{ edit, entry }] : [];
  });

  function flushTabs(asked: string[]): Promise<boolean> | null {
    const waiting = drafts(asked);
    if (!isOn || !isActive || waiting.some(({ edit }) => problemOf(edit) !== null || edit.retry !== null)) return null;
    const until = Date.now() + LEAVE_WAIT_MS;
    const finish = async (entry: Entry) => {
      for (;;) {
        const edit = entry.handle.read();
        const left = until - Date.now();
        if (!edit || !entries.has(edit.id) || !isEditDirty(edit) || left <= 0 || !isOn || !isActive || problemOf(edit) !== null || edit.retry !== null) return;
        if (isHeld(edit)) await wait(Math.min(50, left));
        else await Promise.race([entry.sending ?? send(entry), wait(left)]);
      }
    };
    return Promise.all(waiting.map(({ entry }) => finish(entry))).then(() => drafts(asked).length === 0);
  }

  return {
    setSessions(next: ReadonlyMap<string, NoteTabSession>) {
      unsubscribe.forEach(end => end());
      sessions = next;
      unsubscribe = [...next.values()].map(session => session.subscribe(() => {
        sweep();
        followSession(session);
      }));
      sweep();
      followAll();
    },
    /** Switching it off drops the countdowns and keeps the drafts. A save already sent goes on. */
    setOn(on: boolean) {
      if (on === isOn) return;
      isOn = on;
      for (const entry of entries.values()) {
        stop(entry);
        entry.dueAt = Date.now() + AUTOSAVE_DELAY_MS;
      }
      followAll();
    },
    /** Something outside the sessions changed, such as the vault or a file. */
    wake: followAll,
    hold(id: symbol, isHolding: boolean) {
      if (isHolding) held.add(id);
      else held.delete(id);
    },
    /**
     * Saves the drafts of these tabs now. True once none of them has unsaved changes, false when one is
     * left after `LEAVE_WAIT_MS`. Null at once when a draft waits for the GM or its last save failed.
     */
    flush: (tabIds: Iterable<string>): Promise<boolean> | null => flushTabs([...tabIds]),
    flushEdit(id: symbol): Promise<boolean> | null {
      const tab = [...sessions].find(([, session]) => session.getSnapshot().edit?.id === id);
      return tab ? flushTabs([tab[0]]) : null;
    },
    activate() {
      isActive = true;
      followAll();
    },
    /** The page is going away: nothing waiting is sent. The drafts are in the browser's recovery store. */
    dispose() {
      isActive = false;
      entries.forEach(stop);
      unsubscribe.forEach(end => end());
      unsubscribe = [];
    },
  };
}

export type Autosave = ReturnType<typeof createAutosave>;
