import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export const QUICK_SHEET_PARAM = "sheet";

/** The history marker a board leaves on the entry it pushed when opening the panel. */
type QuickSheetMarker = { quickSheet: { encounterId: number } };

const markerOf = (state: unknown): QuickSheetMarker["quickSheet"] | undefined => {
  if (typeof state !== "object" || state === null || !("quickSheet" in state)) return undefined;
  const marker = (state as { quickSheet: unknown }).quickSheet;
  if (typeof marker !== "object" || marker === null || !("encounterId" in marker)) return undefined;
  const { encounterId } = marker as { encounterId: unknown };
  return typeof encounterId === "number" ? { encounterId } : undefined;
};

/** A live instance ID: any non-negative safe integer, `0` included. */
function parseQuickSheetParam(value: string | null): number | undefined {
  if (value === null || !/^(0|[1-9]\d*)$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

export type QuickSheetRoute = {
  /**
   * The instance named by `?sheet=` while this board's URL is showing, or undefined. A value pushed
   * for another encounter is reported as `foreign` instead.
   */
  requestedId: number | undefined;
  /** The `sheet` param belongs to another encounter's panel (the board was replaced under it). */
  foreign: boolean;
  /** This board's URL is the current location (pages stay mounted while another section shows). */
  boardActive: boolean;
  open: (instanceId: number) => void;
  /** Shows another instance in the open panel, replacing its history entry. */
  switchTo: (instanceId: number) => void;
  /** Close/Escape: Back over the entry the panel pushed, otherwise drop `sheet` in place. */
  close: () => void;
  /** Drops `sheet` in place without going Back (a value this viewer may not open). */
  discard: () => void;
};

/**
 * The quick sheet's URL state (surfaces U7). Opening pushes `?sheet=<instanceId>` on the board URL
 * with an encounter-scoped `location.state` marker, so Back closes the panel; switching replaces the
 * entry and keeps the marker. Only the search changes, so the board neither reroutes nor remounts.
 *
 * `isBoardPath` tells whether a pathname is this board's URL. Nothing is read or written while
 * another section is showing.
 */
export function useQuickSheetRoute(encounterId: number, isBoardPath: (pathname: string) => boolean): QuickSheetRoute {
  const location = useLocation();
  const navigate = useNavigate();
  const boardActive = isBoardPath(location.pathname);
  const params = new URLSearchParams(location.search);
  const raw = boardActive ? params.get(QUICK_SHEET_PARAM) : null;
  const marker = markerOf(location.state);
  const foreign = raw !== null && marker !== undefined && marker.encounterId !== encounterId;
  const requestedId = foreign ? undefined : parseQuickSheetParam(raw);
  const ownsEntry = raw !== null && marker?.encounterId === encounterId;
  // One Back per history entry: a repeated close (Escape then a loss) must not go further back.
  const closing = useRef<string | null>(null);
  // A closed panel has no close pending: Forward may revisit the entry whose key the last close used.
  useEffect(() => {
    if (raw === null) closing.current = null;
  }, [raw, location.key]);

  const searchWith = useCallback((instanceId: number | undefined) => {
    const next = new URLSearchParams(location.search);
    if (instanceId === undefined) next.delete(QUICK_SHEET_PARAM);
    else next.set(QUICK_SHEET_PARAM, String(instanceId));
    const search = next.toString();
    return search ? `?${search}` : "";
  }, [location.search]);

  const withoutMarker = useCallback(() => {
    if (typeof location.state !== "object" || location.state === null) return location.state;
    const rest: Record<string, unknown> = { ...(location.state as Record<string, unknown>) };
    delete rest.quickSheet;
    return Object.keys(rest).length > 0 ? rest : null;
  }, [location.state]);

  const open = useCallback((instanceId: number) => {
    if (!boardActive) return;
    const base = typeof location.state === "object" && location.state !== null ? location.state : {};
    navigate(
      { pathname: location.pathname, search: searchWith(instanceId), hash: location.hash },
      { state: { ...base, quickSheet: { encounterId } } satisfies QuickSheetMarker },
    );
  }, [boardActive, encounterId, location.hash, location.pathname, location.state, navigate, searchWith]);

  const switchTo = useCallback((instanceId: number) => {
    if (!boardActive) return;
    navigate(
      { pathname: location.pathname, search: searchWith(instanceId), hash: location.hash },
      { replace: true, state: location.state },
    );
  }, [boardActive, location.hash, location.pathname, location.state, navigate, searchWith]);

  const discard = useCallback(() => {
    if (!boardActive || raw === null || closing.current === location.key) return;
    closing.current = location.key;
    navigate(
      { pathname: location.pathname, search: searchWith(undefined), hash: location.hash },
      { replace: true, state: withoutMarker() },
    );
  }, [boardActive, location.hash, location.key, location.pathname, navigate, raw, searchWith, withoutMarker]);

  const close = useCallback(() => {
    if (!ownsEntry) {
      discard();
      return;
    }
    if (!boardActive || closing.current === location.key) return;
    closing.current = location.key;
    navigate(-1);
  }, [boardActive, discard, location.key, navigate, ownsEntry]);

  return { requestedId, foreign, boardActive, open, switchTo, close, discard };
}
