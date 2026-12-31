import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import { useCampaigns } from "src/api/query/useCampaignQueries.js";
import { routerIndex, type LeaveGuard } from "src/pages/Compendium/hooks/useCompendiumUrl.js";
import {
  encounterPaths,
  parseEncounterPath,
  readLastCampaign,
  resolveCampaignSelection,
  writeLastCampaign,
} from "../campaignSelection.js";

export interface CampaignLoadFailure {
  message: string;
  isRetrying: boolean;
  retry: () => void;
}

export interface CampaignSelection {
  /** The campaigns this account can open (archived ones never); undefined until loaded. */
  campaigns: CampaignDTO[] | undefined;
  /** A GM's list also has the archived campaigns, which Compendium campaign lists still name. */
  allCampaigns: CampaignDTO[] | undefined;
  isLoading: boolean;
  /** Why there is no list. A later read that failed keeps the list it had. */
  error: Error | null;
  /** The same with a way to ask again. It stays while that runs. */
  loadFailure: CampaignLoadFailure | null;
  /** The resolved campaign, or null while loading and when the account must choose or has none. */
  selected: CampaignDTO | null;
  /** The URL names a campaign this account cannot open. */
  urlUnavailable: boolean;
  /**
   * Record a choice. On the encounter section it also opens that campaign's list. Unsaved work kept
   * under the selected campaign asks first (`useCampaignSwitchGuard`), and a no changes nothing.
   */
  select: (campaignId: number) => void;
}

const CampaignSelectionContext = createContext<CampaignSelection | undefined>(undefined);

type SwitchGuard = {
  /** Asks about the unsaved work, or lets the switch go on at once. */
  setAsk: (ask: LeaveGuard | null) => void;
  /** Whether there is unsaved work a switch would drop, which an address naming another campaign waits for. */
  setKept: (kept: boolean) => void;
};

const SwitchGuardContext = createContext<SwitchGuard | undefined>(undefined);

/** Mount once per signed-in account (keyed by user ID), inside the router. */
export const CampaignSelectionProvider: React.FC<{ userId: number; children: React.ReactNode }> = ({ userId, children }) => {
  const location = useLocation();
  const { pathname } = location;
  const navigate = useNavigate();
  const { data: allCampaigns, isLoading, isFetching, error: readError, errorUpdateCount, refetch } = useCampaigns();
  const error = allCampaigns ? null : readError;
  const failureMessage = readError?.message ?? "";
  // Asking again clears the error of a list that was never read.
  const hasFailed = !allCampaigns && (readError !== null || errorUpdateCount > 0);
  const loadFailure = useMemo(
    () => hasFailed ? { message: failureMessage, isRetrying: isFetching, retry: () => void refetch() } : null,
    [hasFailed, failureMessage, isFetching, refetch],
  );
  // An archived campaign cannot be selected, so a stored or linked choice of it falls back like a
  // campaign the account cannot open.
  const campaigns = useMemo(() => allCampaigns?.filter((campaign) => !campaign.archived), [allCampaigns]);
  const [storedId, setStoredId] = useState(() => readLastCampaign(userId));
  // Reload the stored choice if the account changes without a remount.
  const [storedFor, setStoredFor] = useState(userId);
  if (storedFor !== userId) {
    setStoredFor(userId);
    setStoredId(readLastCampaign(userId));
  }

  const route = parseEncounterPath(pathname);
  const urlId = route?.campaignId ?? null;
  // Unsaved work that a switch would drop. An address naming another campaign (a link, Back) waits for
  // the answer about it with the selection unchanged; the campaign last agreed to no longer waits.
  const ask = useRef<LeaveGuard>(null);
  const [kept, setKept] = useState(false);
  const [agreedId, setAgreedId] = useState<number | null>(null);
  if (!kept && agreedId !== null) setAgreedId(null);
  const canOpen = (id: number | null) => id !== null && campaigns?.some((campaign) => campaign.id === id) === true;
  const heldId = kept && urlId !== storedId && urlId !== agreedId && canOpen(urlId) && canOpen(storedId) ? urlId : null;
  const resolution = campaigns
    ? resolveCampaignSelection(campaigns.map((campaign) => campaign.id), heldId === null ? urlId : storedId, storedId)
    : null;

  // A campaign opened by a valid link becomes the account's last choice, and so does the only one it can open: a
  // second campaign must not take away the one in use. Every choice is remembered for this account in this browser.
  const settled = resolution?.selectedId ?? null;
  if (settled !== null && settled !== storedId) setStoredId(settled);
  useEffect(() => {
    if (storedId !== null) writeLastCampaign(userId, storedId);
  }, [storedId, userId]);

  // The entry before a held address, which a no returns to.
  const stayAt = useRef({ location, index: routerIndex(location.key) });
  useEffect(() => {
    if (heldId === null) stayAt.current = { location, index: routerIndex(location.key) };
  }, [heldId, location]);
  useEffect(() => {
    if (heldId === null) return;
    const withdraw = ask.current?.(() => setAgreedId(heldId), () => {
      // By a step through history, which keeps the entry that was reached: the next Back asks again.
      const { location: { state, ...address }, index } = stayAt.current;
      const at = routerIndex(location.key);
      if (index !== null && at !== null && index !== at) navigate(index - at);
      else navigate(address, { replace: true, state });
    });
    // Left for another address while it was asked: the question asks about nothing.
    return () => withdraw?.();
  }, [heldId, navigate, location.key]);

  const selectedId = resolution?.selectedId ?? null;
  const onEncounterSection = route !== null;
  // A choice can be made or answered after the account moved on (a campaign still being joined).
  const latest = useRef({ selectedId, onEncounterSection, navigate });
  useLayoutEffect(() => {
    latest.current = { selectedId, onEncounterSection, navigate };
  }, [selectedId, onEncounterSection, navigate]);
  const select = useCallback((campaignId: number) => {
    const go = () => {
      // The URL outranks the stored choice, so the encounter section moves to the new campaign, which
      // then becomes the stored one.
      if (latest.current.onEncounterSection) {
        setAgreedId(campaignId);
        latest.current.navigate(encounterPaths.campaign(campaignId));
      } else setStoredId(campaignId);
    };
    if (ask.current && campaignId !== latest.current.selectedId) ask.current(go);
    else go();
  }, []);
  const switchGuard = useMemo<SwitchGuard>(() => ({ setAsk: (next) => { ask.current = next; }, setKept }), []);

  const value = useMemo<CampaignSelection>(() => ({
    campaigns,
    allCampaigns,
    isLoading,
    error,
    loadFailure,
    selected: campaigns?.find((campaign) => campaign.id === selectedId) ?? null,
    urlUnavailable: resolution?.urlUnavailable ?? false,
    select,
  }), [campaigns, allCampaigns, isLoading, error, loadFailure, selectedId, resolution?.urlUnavailable, select]);

  return (
    <SwitchGuardContext.Provider value={switchGuard}>
      <CampaignSelectionContext.Provider value={value}>{children}</CampaignSelectionContext.Provider>
    </SwitchGuardContext.Provider>
  );
};

/**
 * Asks `mayLeave` before the selected campaign changes, by a choice or by an address that names another
 * one. `kept` says there is unsaved work the change would drop. One page guards at a time.
 */
export function useCampaignSwitchGuard(kept: boolean, mayLeave: LeaveGuard) {
  const guard = useContext(SwitchGuardContext);
  useLayoutEffect(() => {
    if (!guard) return;
    guard.setAsk(mayLeave);
    return () => guard.setAsk(null);
  }, [guard, mayLeave]);
  useEffect(() => {
    if (!guard || !kept) return;
    guard.setKept(true);
    return () => guard.setKept(false);
  }, [guard, kept]);
}

export function useCampaignSelection(): CampaignSelection {
  const context = useContext(CampaignSelectionContext);
  if (context === undefined) throw new Error("useCampaignSelection must be used within a CampaignSelectionProvider");
  return context;
}

/**
 * For reads scoped to the selected campaign: its ID (null when none is selected), and whether the
 * selection has resolved, so a read does not start without a campaign and then again with one.
 * Outside a provider there is no campaign.
 */
export function useCampaignScope(): { ready: boolean; campaignId: number | null } {
  const context = useContext(CampaignSelectionContext);
  if (context === undefined) return { ready: true, campaignId: null };
  return { ready: context.campaigns !== undefined || context.error !== null, campaignId: context.selected?.id ?? null };
}

/** Why no campaign is known, which is not the same as none being selected. Null outside a provider. */
export function useCampaignLoadFailure(): CampaignLoadFailure | null {
  return useContext(CampaignSelectionContext)?.loadFailure ?? null;
}

/** The selected campaign, or null when none is selected or outside a provider. */
export function useSelectedCampaign(): CampaignDTO | null {
  return useContext(CampaignSelectionContext)?.selected ?? null;
}

/**
 * Every campaign in this account's list, a GM's archived ones included, for naming and choosing a
 * Compendium record's campaigns (none until loaded, or outside a provider).
 */
export function useCampaignList(): CampaignDTO[] {
  return useContext(CampaignSelectionContext)?.allCampaigns ?? EMPTY_CAMPAIGNS;
}

const EMPTY_CAMPAIGNS: CampaignDTO[] = [];
