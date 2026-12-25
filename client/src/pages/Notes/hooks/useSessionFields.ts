import { useMemo } from "react";
import { fillSessionFields, sessionFieldsIn, type FilledFields } from "shared/domain/notes/sessionFields.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useCampaignLoadFailure, useCampaignScope, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { useNoteTree } from "../api/query/useNoteQueries.js";

export interface SessionFields extends FilledFields {
  /** A value the template needs is still being read. */
  isLoading: boolean;
  /** Asks again for what failed. */
  retry: () => void;
}

const NONE: FilledFields = { values: {}, gaps: [] };

/** Values for the party, campaign and last session a template names, for a note at `path`. Asks only for what it uses. */
export function useSessionFields(source: string | null, path: string): SessionFields {
  const used = useMemo(() => (source === null ? [] : sessionFieldsIn(source)), [source]);
  const { ready } = useCampaignScope();
  const campaign = useSelectedCampaign();
  const failure = useCampaignLoadFailure();
  const tree = useNoteTree({ enabled: false }).data;
  const needsParty = used.includes("party");
  const party = useCampaignParty(campaign?.id ?? null, { enabled: needsParty, refetchOnMount: true });

  const isLoading = used.some(field => field !== "last session") && (!ready || failure?.isRetrying === true)
    || needsParty && campaign !== null && party.isFetching;
  const filled = useMemo(() => {
    if (used.length === 0 || isLoading) return NONE;
    return fillSessionFields(used, {
      campaign: failure ? { failure: failure.message } : { value: campaign },
      party: party.isError ? { failure: party.error.message } : party.data ? { value: party.data.map(({ name }) => name) } : null,
      path,
      vault: { notePaths: tree?.notes.map(note => note.path) ?? [], assetPaths: tree?.assets ?? [] },
      isCut: tree?.truncated,
    });
  }, [campaign, failure, isLoading, party.data, party.error, party.isError, path, tree, used]);

  return {
    ...filled,
    isLoading,
    retry: () => {
      if (failure) failure.retry();
      else void party.refetch();
    },
  };
}
