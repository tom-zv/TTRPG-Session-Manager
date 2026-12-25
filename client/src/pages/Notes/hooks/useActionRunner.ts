import { CancelledError, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { NoteAction } from "shared/domain/notes/types.js";
import { encounterPaths } from "src/app/campaignSelection.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import DnD5eEncounterApi from "src/pages/EncounterManager/api/dnd5e/encounters/dnd5eEncounterApi.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import {
  ensureAmbiencePlaying,
  ensurePlaylistPlaying,
  retriggerMacro,
  retriggerSfxFile,
} from "src/pages/SoundManager/services/AudioService/index.js";
import { collectionKeys } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { isAudioFile, type AudioCollection } from "src/pages/SoundManager/types/AudioItem.js";
import { runAction, type EffectOutcome } from "../services/actionRunner.js";

let checks = 0;

/**
 * Whether the campaign lists this encounter, read for the session that opened the page. The read has
 * its own key among the campaign's lists: it never fills the list other views show, and a change to
 * the campaign cancels it too. It then starts again, so an answer from before the change never decides.
 */
async function listsEncounter(
  queryClient: QueryClient, userId: number, campaignId: number, sessionToken: string | null, id: number,
): Promise<boolean> {
  const queryFn = ({ signal }: { signal: AbortSignal }) => DnD5eEncounterApi.getEncounterSummaries(campaignId, sessionToken, signal);
  for (;;) {
    try {
      const encounters = await queryClient.fetchQuery({
        queryKey: [...ENCOUNTER_KEYS.campaignSummaries(userId, campaignId), "marker", ++checks],
        queryFn,
        gcTime: 0,
      });
      return encounters.some(encounter => encounter.id === id);
    } catch (error) {
      // After a sign-out the next read refuses, which ends this.
      if (!(error instanceof CancelledError)) throw error;
    }
  }
}

/** Runs a note action with the app's audio, encounters of the selected campaign, and router. */
function useActionRunner(): (action: NoteAction) => Promise<EffectOutcome[]> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id ?? 0;
  const { campaignId } = useCampaignScope();

  return useCallback(
    (action: NoteAction) =>
      runAction(action, {
        ensurePlaylistPlaying,
        ensureAmbiencePlaying,
        retriggerSfxFile,
        retriggerMacro,
        // `dnd5e` is the only system today, so the marker's system does not choose the lookup.
        encounterExists: async (_system, id) => {
          if (campaignId === null) throw new Error("Select a campaign to open encounters");
          return listsEncounter(queryClient, userId, campaignId, sessionToken, id);
        },
        // Only reached after `encounterExists`, which refuses a run without a campaign.
        encounterPath: id => encounterPaths.encounter(campaignId!, id),
        navigate: to => {
          void navigate(to);
        },
        // The command has just read the collection into this key.
        silentAmbience: id => {
          const ambience = queryClient.getQueryData<AudioCollection>(collectionKeys.collection("ambience", id));
          if (!ambience || ambience.items?.some(item => isAudioFile(item) && item.active)) return undefined;
          return `${ambience.name} is on, but every layer is off`;
        },
        isSameSession: () => localStorage.getItem("sessionToken") === sessionToken,
      }),
    [queryClient, navigate, userId, campaignId, sessionToken],
  );
}

/** One button's runs: `run` resolves null, and starts nothing, while the previous run is pending. */
export function useRunState() {
  const runner = useActionRunner();
  const [pending, setPending] = useState(false);
  // State lags behind a second call made before the next render.
  const running = useRef(false);

  const run = async (action: NoteAction): Promise<EffectOutcome[] | null> => {
    if (running.current) return null;
    running.current = true;
    setPending(true);
    try {
      return await runner(action);
    } finally {
      running.current = false;
      setPending(false);
    }
  };

  return { pending, run };
}
