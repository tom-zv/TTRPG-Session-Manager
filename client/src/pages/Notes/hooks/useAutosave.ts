import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createAutosave, type Autosave } from "../services/autosave.js";
import { useAutosaveMode } from "../services/autosaveMode.js";
import { createNoteSaver, type NoteSaver, type SaverRecovery } from "../services/noteSaver.js";
import type { NoteTabSession } from "../services/noteTabSession.js";
import { useDraftRecoveryContext } from "./useDraftRecovery.js";

/** What an editor needs to have its text saved. */
export interface NoteSaving {
  saver: NoteSaver;
  autosave: Autosave;
}

export const NoteSavingContext = createContext<NoteSaving | null>(null);

/** The page's one saver, or one of its own for a view that stands alone; nothing is saved by itself there. */
export function useNoteSaving(): { saver: NoteSaver; autosave: Autosave | null } {
  const queryClient = useQueryClient();
  const shared = useContext(NoteSavingContext);
  const recovery = useDraftRecoveryContext();
  const latestRecovery = useRef(recovery);
  useLayoutEffect(() => { latestRecovery.current = recovery; });
  const [own] = useState(() => ({ saver: createNoteSaver(queryClient, () => latestRecovery.current), autosave: null }));
  return shared ?? own;
}

interface AutosaveOptions extends SaverRecovery {
  tabSessions: ReadonlyMap<string, NoteTabSession>;
  /** The tabs shown now, none while another page is. A draft whose tab goes out of sight is saved at once. */
  shownTabIds: readonly string[];
}

/** Saves the drafts of all tabs, also of those out of sight. */
export function useAutosave({ tabSessions, shownTabIds, currentVaultId, beginSave }: AutosaveOptions): NoteSaving {
  const queryClient = useQueryClient();
  const [isOn] = useAutosaveMode();
  const recovery = useRef<SaverRecovery>({ currentVaultId, beginSave });
  const [saving] = useState((): NoteSaving => {
    const saver = createNoteSaver(queryClient, () => recovery.current);
    return { saver, autosave: createAutosave(queryClient, saver, () => recovery.current.currentVaultId) };
  });
  const { autosave } = saving;
  useLayoutEffect(() => {
    recovery.current = { currentVaultId, beginSave };
    autosave.wake();
  }, [autosave, beginSave, currentVaultId]);
  useLayoutEffect(() => autosave.setSessions(tabSessions), [autosave, tabSessions]);
  useEffect(() => autosave.setOn(isOn), [autosave, isOn]);
  useEffect(() => {
    autosave.activate();
    return () => autosave.dispose();
  }, [autosave]);

  const shown = shownTabIds.join("\n");
  const sessions = useRef(tabSessions);
  useLayoutEffect(() => { sessions.current = tabSessions; });
  useEffect(() => {
    const visible = new Set(shown.split("\n"));
    // One by one, so that a draft that waits for the GM does not hold up the others.
    for (const tabId of sessions.current.keys()) if (!visible.has(tabId)) void autosave.flush([tabId]);
  }, [autosave, shown]);
  return saving;
}
