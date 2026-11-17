import { useQueryClient } from "@tanstack/react-query";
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
import { runAction, type EffectOutcome } from "../services/actionRunner.js";

/** Runs a note action with the app's audio, encounters of the selected campaign, and router. */
export function useActionRunner(): (action: NoteAction) => Promise<EffectOutcome[]> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const userId = useAuth().currentUser?.id ?? 0;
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
          const encounters = await queryClient.fetchQuery({
            queryKey: ENCOUNTER_KEYS.campaignSummaries(userId, campaignId),
            queryFn: ({ signal }) => DnD5eEncounterApi.getEncounterSummaries(campaignId, signal),
            staleTime: 0,
          });
          return encounters.some(encounter => encounter.id === id);
        },
        // Only reached after `encounterExists`, which refuses a run without a campaign.
        encounterPath: id => encounterPaths.encounter(campaignId!, id),
        navigate: to => {
          void navigate(to);
        },
      }),
    [queryClient, navigate, userId, campaignId],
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
