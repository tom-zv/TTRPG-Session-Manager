import { useMemo } from "react";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";

/**
 * Template facts for the opening estimate, levels and Dexterity. One shared read, refreshed when the
 * workspace opens. A failure or a stale copy is shown at the estimate; roster work never waits on it.
 */
export function usePrepFacts(campaignId: number, userId: number) {
  const query = usePrepTemplates(campaignId, userId);
  const facts = useMemo(() => query.data && new Map(query.data.map(template => [template.templateId, template])), [query.data]);
  return { templates: query.data, facts, error: query.isError, fetching: query.isFetching, retry: () => void query.refetch() };
}
