import { useState } from "react";
import { inSession, SessionChangedError } from "src/api/campaignsApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignList, useCampaignLoadFailure, useCampaignScope, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import DnD5eEncounterApi from "src/pages/EncounterManager/api/dnd5e/encounters/dnd5eEncounterApi.js";
import { getApiForType } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { getAllAudioFiles } from "src/pages/SoundManager/api/files/fileApi.js";
import { checkCues, scanCues, type CueRow } from "../services/cueCheck.js";

interface Run {
  path: string;
  text: string;
  campaignId: number | null;
  sessionToken: string | null;
  count: number;
  rows: CueRow[] | null;
  error?: string;
}

export function useCueCheck(path: string | null, shown: string | undefined) {
  const { sessionToken } = useAuth();
  const { ready, campaignId } = useCampaignScope();
  const selected = useSelectedCampaign();
  const all = useCampaignList();
  const failure = useCampaignLoadFailure();
  const [run, setRun] = useState<Run | null>(null);
  if (run && (run.path !== path || run.sessionToken !== sessionToken)) setRun(null);

  const start = async (text: string) => {
    if (path === null) return;
    const cues = scanCues(text);
    const pending = { path, text, campaignId, sessionToken, count: cues.length, rows: null };
    setRun(pending);
    // Only this exact press can finish its own run. Close and note changes retire it too.
    const finish = (rows: CueRow[], error?: string) =>
      setRun(current => current === pending ? { ...pending, rows, error } : current);
    const campaigns = ready && !failure ? all.filter(campaign => !campaign.archived) : undefined;
    try {
      // A detail refetch could advance the playing track. Direct list reads also settle offline.
      const rows = await inSession(sessionToken, () => checkCues(text, {
        selected, campaigns, hasArchived: all.some(campaign => campaign.archived),
      }, {
        collections: type => inSession(sessionToken, () => getApiForType(type).getAllCollections()),
        sounds: () => inSession(sessionToken, getAllAudioFiles),
        encounters: id => DnD5eEncounterApi.getEncounterSummaries(id, sessionToken),
      }, cues));
      finish(rows);
    } catch (error) {
      finish([], error instanceof SessionChangedError ? error.message : "Cues could not be checked");
    }
  };

  return {
    run,
    stale: run !== null && (run.text !== shown || run.campaignId !== campaignId),
    start,
    close: () => setRun(null),
  };
}
