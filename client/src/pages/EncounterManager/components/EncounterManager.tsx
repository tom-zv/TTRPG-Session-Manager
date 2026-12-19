import React, { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import EncounterListView from "./EncounterListView/EncounterListView.js";
import { useDataSummaries } from "../hooks/useDataSummaries.js";
import {
  supportedSystems,
  SystemType,
} from "shared/domain/encounters/coreEncounter.js";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { encounterPaths, parseEncounterPath } from "src/app/campaignSelection.js";
import { CampaignChooser, CampaignUnavailable } from "src/components/CampaignChooser/CampaignChooser.js";
import { LIBRARY_KEYS } from "../api/dnd5e/encounters/query/libraryKeys.js";
import { ENCOUNTER_KEYS } from "../api/dnd5e/encounters/query/keys.js";
import { PREP_KEYS } from "../api/dnd5e/encounters/prepApi.js";
import { useDnD5eEncounterDetails } from "../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { LiveEncounter } from "./dnd5e/LiveEncounter/LiveEncounterView.js";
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
 * again: the encounter list, statistics and party. The page stays mounted, so nothing else does.
 */
function useRefreshOnReturn(isShown: boolean, campaignId: number, encounterId: number | null) {
  const queryClient = useQueryClient();
  const userId = useAuth().currentUser?.id ?? 0;
  const wasShown = useRef(isShown);
  useEffect(() => {
    const returned = isShown && !wasShown.current;
    wasShown.current = isShown;
    if (!returned) return;
    const refresh = (filters: Parameters<typeof queryClient.invalidateQueries>[0]) =>
      void queryClient.invalidateQueries(filters, { cancelRefetch: false });
    refresh({ queryKey: ENCOUNTER_KEYS.summaries() });
    refresh({ queryKey: LIBRARY_KEYS.all });
    refresh({ queryKey: PREP_KEYS.campaign(userId, campaignId) });
    refresh({ queryKey: CAMPAIGN_KEYS.party(userId, campaignId) });
    refresh({ predicate: ({ queryKey }) => isCampaignStatsKey(queryKey, campaignId) });
    if (encounterId !== null) refresh({ queryKey: ENCOUNTER_KEYS.stats(encounterId) });
  }, [isShown, campaignId, encounterId, queryClient, userId]);
}

/**
 * The list's entity counts come from the server, and board operations that add or remove copies
 * without changing the phase do not refresh them. Leaving a board for the list (Exit, Back or a
 * link) reads the list again.
 */
function useRefreshAfterBoard(encounterId: number | null) {
  const queryClient = useQueryClient();
  const previous = useRef(encounterId);
  useEffect(() => {
    const left = previous.current !== null && encounterId === null;
    previous.current = encounterId;
    if (left) void queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.summaries() });
  }, [encounterId, queryClient]);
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
  const { currentUser } = useAuth();
  const isGm = Boolean(currentUser?.isGm);
  const { encounterSummaries } = useDataSummaries(system, campaign.id);
  useRefreshOnReturn(isShown, campaign.id, encounterId);
  useRefreshAfterBoard(encounterId);

  if (encounterId !== null) {
    return (
      <OpenEncounter
        key={encounterId}
        campaign={campaign}
        encounterId={encounterId}
        system={system}
        isGm={isGm}
        onExit={() => navigate(encounterPaths.campaign(campaign.id))}
      />
    );
  }

  return (
    <EncounterListView
      userId={currentUser?.id}
      system={system}
      campaign={campaign}
      setSystem={setSystem}
      onOpen={(id) => navigate(encounterPaths.encounter(campaign.id, id))}
      encounterSummaries={encounterSummaries}
      isGm={isGm}
      showStats={showStats}
      isShown={isShown}
    />
  );
};

/** Joins the encounter only after the server confirms it belongs to this campaign. */
const OpenEncounter: React.FC<{
  campaign: CampaignDTO;
  encounterId: number;
  system: SystemType;
  isGm: boolean;
  onExit: () => void;
}> = ({ campaign, encounterId, system, isGm, onExit }) => {
  const details = useDnD5eEncounterDetails(campaign.id, encounterId);

  if (details.isError) {
    const notInCampaign = details.error instanceof EncounterApiError && details.error.status === 404;
    return (
      <div className="page-container" role="alert">
        {notInCampaign ? (
          <p>This encounter is not part of {campaign.name}.</p>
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
  if (!details.data) return <div className="page-container">Opening encounter…</div>;

  return (
    <LiveEncounter
      system={system}
      campaignId={campaign.id}
      encounterId={encounterId}
      isGm={isGm}
      onExit={onExit}
    />
  );
};
