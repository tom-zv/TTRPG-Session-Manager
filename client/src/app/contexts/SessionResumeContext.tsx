import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { snapshotSessionNote } from "src/pages/Notes/services/sessionNote.js";
import { useAuth } from "./AuthContext.js";
import { useSelectedCampaign } from "./CampaignSelectionContext.js";

export interface ResumeRequest {
  id: symbol;
  accountId: string;
  campaignId: number;
  homeKey: string;
  isCurrentEntry: () => boolean;
  choice: ReturnType<typeof snapshotSessionNote>;
}

interface Resume {
  request: ResumeRequest | null;
  error: string | null;
  start: () => void;
  finish: (request: ResumeRequest, error?: string) => void;
  unavailable: () => void;
}

const SessionResume = createContext<Resume | null>(null);
export const useSessionResume = () => useContext(SessionResume);
const reload = "Notes could not load. Reload the page and try again.";

// BrowserRouter updates history before its transition renders the new useLocation().
const browserKey = () => (window.history.state as { key?: string } | null)?.key;

export function SessionResumeProvider({ children }: { children: ReactNode }) {
  const { currentUser } = useAuth();
  const accountId = currentUser?.isGm ? String(currentUser.id) : null;
  const campaignId = useSelectedCampaign()?.id;
  const { pathname, key } = useLocation();
  const homeKey = pathname === "/" ? key : null;
  const failed = useRef(false);
  const pending = useRef<ResumeRequest | null>(null);
  const [request, setRequest] = useState<ResumeRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    setError(null);
    setRequest(null);
    return () => { pending.current = null; };
  }, [accountId, campaignId, homeKey]);

  const finish = useCallback((done: ResumeRequest, problem?: string) => {
    if (pending.current?.id !== done.id) return;
    pending.current = null;
    setRequest(null);
    setError(done.isCurrentEntry() ? problem ?? null : null);
  }, []);

  const unavailable = useCallback(() => {
    failed.current = true;
    if (pending.current) finish(pending.current, reload);
  }, [finish]);

  function start() {
    if (!accountId || campaignId === undefined || !homeKey || pending.current) return;
    if (failed.current) return setError(reload);
    const entry = browserKey();
    const next = {
      id: Symbol(), accountId, campaignId, homeKey,
      isCurrentEntry: () => browserKey() === entry,
      choice: snapshotSessionNote(accountId, campaignId),
    };
    pending.current = next;
    setError(null);
    setRequest(next);
  }

  const current = request && request.accountId === accountId && request.campaignId === campaignId && request.homeKey === homeKey;
  return (
    <SessionResume.Provider value={{ request: current ? request : null, error, start, finish, unavailable }}>
      {children}
    </SessionResume.Provider>
  );
}
