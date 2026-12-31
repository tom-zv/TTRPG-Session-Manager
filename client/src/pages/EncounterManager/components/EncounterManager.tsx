import React, { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { openFocus } from "./EncounterListView/EncounterGroups.js";
import { EncounterListView, useEncounterListPlace } from "./EncounterListView/EncounterListView.js";
import {
  type AnySystemEncounterSummary,
  supportedSystems,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey } from "src/api/query/keys.js";
import { refreshEncounterLists } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { encounterPaths, parseEncounterPath } from "src/app/campaignSelection.js";
import { useCurrentEncounterWatch } from "src/hooks/useCurrentEncounterWatch.js";
import { CampaignChooser, CampaignUnavailable } from "src/components/CampaignChooser/CampaignChooser.js";
import { LIBRARY_KEYS } from "../api/dnd5e/encounters/query/libraryKeys.js";
import { ENCOUNTER_KEYS } from "../api/dnd5e/encounters/query/keys.js";
import { PREP_KEYS } from "../api/dnd5e/encounters/prepApi.js";
import { useDnD5eEncounterDetails, useDnD5eEncounterState } from "../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { usePendingCreation } from "../api/dnd5e/encounters/query/usePendingCreation.js";
import { usePendingDuplicate } from "../api/dnd5e/encounters/query/usePendingDuplicate.js";
import { type PlayerSelectionState, useEncounterListState } from "../api/dnd5e/encounters/query/useEncounterListState.js";
import { GmLiveEncounter } from "./dnd5e/LiveEncounter/GmLiveEncounter.js";
import { EncounterApiError } from "../api/encounterApi.js";

type OpenView = { campaignId: number; encounterId: number | null; showStats?: boolean };

/**
 * GM prep for the selected campaign. `/encounter-manager/:campaignId` lists its encounters and
 * `/encounter-manager/:campaignId/:encounterId` opens one. The page stays mounted while other
 * sections are shown, so it remembers what was open; returning through `/encounter-manager` goes
 * back there, unless another campaign was selected meanwhile.
 */
export const EncounterManager: React.FC = () => {
  const { pathname, search } = useLocation();
  const route = parseEncounterPath(pathname);
  const { selected, urlUnavailable } = useCampaignSelection();
  const [system, setSystem] = useState<SystemType>(supportedSystems[0]);
  const [remembered, setRemembered] = useState<OpenView | null>(null);

  // While this section is shown, a valid URL is what is open.
  const fromUrl: OpenView | null = route && route.campaignId !== null && !urlUnavailable && selected?.id === route.campaignId
    ? {
        campaignId: route.campaignId,
        encounterId: route.encounterId,
        showStats: route.encounterId === null && new URLSearchParams(search).get("tab") === "stats",
      }
    : null;
  if (fromUrl && (remembered?.campaignId !== fromUrl.campaignId || remembered.encounterId !== fromUrl.encounterId
    || remembered.showStats !== fromUrl.showStats)) {
    setRemembered(fromUrl);
  }

  if (route && urlUnavailable) return <div className="page-container"><CampaignUnavailable /></div>;
  if (!selected) return <div className="page-container"><CampaignChooser isGm /></div>;

  // Hidden behind another section, or returning through the bare path: keep what was open only while
  // its campaign is still selected.
  const view: OpenView = fromUrl ?? (remembered?.campaignId === selected.id ? remembered : { campaignId: selected.id, encounterId: null });
  const campaignPath = view.showStats ? encounterPaths.campaignStats(view.campaignId) : encounterPaths.campaign(view.campaignId);

  return (
    <>
      {/* Beside the view, not instead of it: an open encounter stays connected through the redirect. */}
      {route?.campaignId === null && (
        <Navigate replace to={view.encounterId === null ? campaignPath : encounterPaths.encounter(view.campaignId, view.encounterId)} />
      )}
      <CampaignPrep
        key={selected.id}
        campaign={selected}
        encounterId={view.encounterId}
        showStats={view.showStats ?? false}
        isShown={route !== null}
        system={system}
        setSystem={setSystem}
      />
    </>
  );
};

/**
 * Re-reads what other sessions change without telling this one, each time the section is shown
 * again: the encounter list, what players see, statistics and party. The page stays mounted, so nothing else does.
 * Returns whether the latest return still waits for the list and what players see. Until then the
 * answers on screen can be from before it.
 */
function useRefreshOnReturn(isShown: boolean, campaignId: number, encounterId: number | null): boolean {
  const queryClient = useQueryClient();
  const userId = useAuth().currentUser?.id ?? 0;
  // One object per visit, set while rendering: no commit of a return shows it as refreshed too early.
  const [visit, setVisit] = useState({ isShown, refreshing: false });
  if (visit.isShown !== isShown) setVisit({ isShown, refreshing: isShown });
  const started = useRef(visit);
  useEffect(() => {
    if (!visit.refreshing || started.current === visit) return;
    started.current = visit;
    const refresh = (filters: Parameters<typeof queryClient.invalidateQueries>[0]) =>
      void queryClient.invalidateQueries(filters, { cancelRefetch: false });
    void refreshEncounterLists(queryClient, campaignId).then(() =>
      // An earlier return can finish during a later one, which cancels its reads.
      setVisit(last => (last === visit ? { isShown: last.isShown, refreshing: false } : last)));
    refresh({ queryKey: LIBRARY_KEYS.all });
    refresh({ queryKey: PREP_KEYS.campaign(userId, campaignId) });
    refresh({ queryKey: CAMPAIGN_KEYS.party(userId, campaignId) });
    refresh({ queryKey: ENCOUNTER_KEYS.openingHp() });
    refresh({ predicate: ({ queryKey }) => isCampaignStatsKey(queryKey, campaignId) });
    if (encounterId !== null) refresh({ queryKey: ENCOUNTER_KEYS.stats(encounterId) });
  }, [visit, campaignId, encounterId, queryClient, userId]);
  return visit.refreshing;
}

/**
 * Leaving a board for the list (← Encounters, Back or a link) reads the list again: other boards of the
 * campaign change without telling this one.
 */
function useRefreshAfterBoard(campaignId: number, encounterId: number | null) {
  const queryClient = useQueryClient();
  const previous = useRef(encounterId);
  useEffect(() => {
    const left = previous.current !== null && encounterId === null;
    previous.current = encounterId;
    if (left) void refreshEncounterLists(queryClient, campaignId);
  }, [campaignId, encounterId, queryClient]);
}

/**
 * The list's entity counts come from the server. Home can show them while this board stays open, so
 * an operation that adds or removes copies reads the list again. Its own component, so an operation
 * renders nothing else.
 */
function RefreshOnCopyChange({ campaignId, encounterId }: { campaignId: number; encounterId: number }) {
  const queryClient = useQueryClient();
  const copies = useDnD5eEncounterState(encounterId).data?.encounterState.entityStates.length;
  const known = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (copies === undefined) return;
    const changed = known.current !== undefined && known.current !== copies;
    known.current = copies;
    if (changed) void refreshEncounterLists(queryClient, campaignId);
  }, [campaignId, copies, queryClient]);
  return null;
}

const CampaignPrep: React.FC<{
  campaign: CampaignDTO;
  encounterId: number | null;
  showStats: boolean;
  /** The encounter section is the one on screen. */
  isShown: boolean;
  system: SystemType;
  setSystem: (system: SystemType) => void;
}> = ({ campaign, encounterId, showStats, isShown, system, setSystem }) => {
  const navigate = useNavigate();
  const { currentUser, sessionToken } = useAuth();
  // A new login, even by the same GM, must validate the address and join afresh.
  const [session, setSession] = useState({ token: sessionToken, revision: 0 });
  if (session.token !== sessionToken) setSession({ token: sessionToken, revision: session.revision + 1 });
  const isGm = Boolean(currentUser?.isGm);
  const creation = usePendingCreation(currentUser?.id ?? 0, campaign.id);
  const duplicate = usePendingDuplicate(currentUser?.id ?? 0, campaign.id);
  // Only the direct transition from this submission carries permission for its next step: the party of an
  // ordinary encounter, or the setup of one from the library.
  // History, reload and explicit receipt recovery open the saved ID without replaying it.
  const [arrival, setArrival] = useState<{ opened: boolean; id: number; session: number; step: "party" | "library" }>();
  if (arrival && (!isShown || arrival.session !== session.revision ||
    (arrival.opened && encounterId !== arrival.id))) setArrival(undefined);
  else if (arrival && !arrival.opened && encounterId === arrival.id) setArrival({ ...arrival, opened: true });
  const list = useEncounterListState(campaign.id);
  const encounters = list.summaries.status === "unavailable" ? undefined : list.summaries.encounters;
  // Kept here, so a board that replaces the list returns to the same filters and encounter.
  const place = useEncounterListPlace();
  const { focus } = place;
  useEffect(() => {
    if (encounterId !== null) focus.current = openFocus(encounterId);
  }, [encounterId, focus]);
  const isRefreshing = useRefreshOnReturn(isShown, campaign.id, encounterId);
  useRefreshAfterBoard(campaign.id, encounterId);
  // One watch across the list and board, including while Home uses the same answers.
  useCurrentEncounterWatch(isGm ? campaign.id : null);

  if (encounterId !== null) {
    // The creations that wait for a join of this encounter.
    const joining = [creation, duplicate].filter(({ pending }) => pending?.encounterId === encounterId);
    const step = isShown && arrival?.id === encounterId && arrival.session === session.revision ? arrival.step : undefined;
    return (
      <OpenEncounter
        key={`${currentUser?.id}/${session.revision}/${encounterId}`}
        campaign={campaign}
        includeParty={step === "party"}
        onLibraryArrival={step === "library" ? () => setArrival(undefined) : undefined}
        onJoined={joining.length ? () => {
          setArrival(undefined);
          for (const receipt of joining) receipt.remember(null);
        } : undefined}
        selection={list.selection}
        summary={encounters?.find(row => row.id === encounterId && row.campaignId === campaign.id)}
        encounterId={encounterId}
        system={system}
        isGm={isGm}
        onExit={() => navigate(encounterPaths.campaign(campaign.id))}
      />
    );
  }

  return (
    <EncounterListView
      key={session.revision}
      userId={currentUser?.id}
      system={system}
      campaign={campaign}
      setSystem={setSystem}
      onCreated={(id, includeParty) => {
        if (includeParty) setArrival({ opened: false, id, session: session.revision, step: "party" });
        navigate(encounterPaths.encounter(campaign.id, id));
      }}
      onLibraryCreated={(id) => {
        setArrival({ opened: false, id, session: session.revision, step: "library" });
        navigate(encounterPaths.encounter(campaign.id, id));
      }}
      onOpen={(id) => navigate(encounterPaths.encounter(campaign.id, id))}
      list={list}
      place={place}
      isGm={isGm}
      showStats={showStats}
      isShown={isShown}
      isRefreshing={isRefreshing}
    />
  );
};

/** Joins the encounter only after the server confirms it belongs to this campaign. */
const OpenEncounter: React.FC<{
  campaign: CampaignDTO;
  includeParty: boolean;
  onLibraryArrival?: () => void;
  onJoined?: () => void;
  selection: PlayerSelectionState;
  summary?: AnySystemEncounterSummary;
  encounterId: number;
  system: SystemType;
  isGm: boolean;
  onExit: () => void;
}> = ({ campaign, selection, summary, encounterId, system, isGm, onExit, onJoined, includeParty, onLibraryArrival }) => {
  const details = useDnD5eEncounterDetails(campaign.id, encounterId);
  // The list can predate the direct read. Follow later metadata edits, keeping the last name
  // when deletion removes the row. This state lasts only for the validated visit.
  const [metadata, setMetadata] = useState({ direct: details.data, summary, latest: details.data });
  if (metadata.direct !== details.data) {
    setMetadata({ direct: details.data, summary, latest: details.data });
  } else if (metadata.summary !== summary) {
    setMetadata({ direct: details.data, summary, latest: summary ?? metadata.latest });
  }

  if (details.isError) {
    const notInCampaign = details.error instanceof EncounterApiError && details.error.status === 404;
    return (
      <div className="page-container" role="alert">
        {notInCampaign ? (
          <><p>This encounter is not part of {campaign.name}.</p>
            {onJoined && <button type="button" className="btn btn-primary" onClick={() => void details.refetch()} disabled={details.isFetching}>Try again</button>}
          </>
        ) : (
          <>
            <p>Could not open this encounter.</p>
            <p>{details.error instanceof Error ? details.error.message : "The encounter could not be loaded."}</p>
            <button type="button" className="btn btn-primary" onClick={() => void details.refetch()} disabled={details.isFetching}>Try again</button>
          </>
        )}
        <Link to={encounterPaths.campaign(campaign.id)}>Back to {campaign.name}</Link>
      </div>
    );
  }
  // A previous visit's details may still be cached after deletion. Only this visit can admit a join.
  if (!details.isFetchedAfterMount || !details.data) return <div className="page-container">Opening encounter…</div>;

  return (
    <>
      <RefreshOnCopyChange campaignId={campaign.id} encounterId={encounterId} />
      <GmLiveEncounter
        system={system}
        selection={selection}
        gmDetails={metadata.latest ?? details.data}
        campaignId={campaign.id}
        encounterId={encounterId}
        isGm={isGm}
        includeParty={includeParty}
        onLibraryArrival={onLibraryArrival}
        onJoined={onJoined}
        onExit={onExit}
      />
    </>
  );
};
