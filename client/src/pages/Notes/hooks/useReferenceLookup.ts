import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import type { ItemSummary } from "shared/domain/dnd5e/item.js";
import type { EntityIdentity } from "shared/domain/dnd5e/references.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import type { CompendiumReference, CompendiumReferenceKind } from "shared/domain/notes/types.js";
import { useCampaignLoadFailure } from "src/app/contexts/CampaignSelectionContext.js";
import type { ItemViewer } from "src/pages/Compendium/api/query/itemKeys.js";
import { itemBatches, itemBatchQuery, itemRefKey } from "src/pages/Compendium/api/query/useItemQueries.js";
import { useSpellIndex } from "src/pages/Compendium/api/query/useSpellQueries.js";
import { ReferenceVisit } from "src/pages/Compendium/hooks/ReferenceVisit.js";
import { creatureBatches, creatureBatchQuery, creatureRefKey } from "src/pages/Compendium/hooks/useCreatureResolver.js";
import { useItemViewer } from "src/pages/Compendium/hooks/useItemViewer.js";
import { onlySpell } from "src/pages/Compendium/hooks/useSpellResolver.js";

/** What the Compendium of the selected campaign says to one reference of a note. */
export type ReferenceLookup =
  | { status: "loading" }
  | { status: "no-campaign" }
  /** Nothing has that name and source, or several records do. */
  | { status: "missing" }
  | { status: "failed"; message: string; isRetrying: boolean; retry: () => void }
  | { status: "found"; viewer: ItemViewer } & (
    | { kind: "creature"; record: EntityIdentity }
    | { kind: "item"; record: ItemSummary }
    | { kind: "spell"; record: SpellSummary }
  );

const NONE: readonly CompendiumReference[] = [];

/** The answer of a read, or why there is none. A read that failed is asked again, never taken for "missing". */
function answerOf<Data, Found>(
  { data, error, isError, isPending, isFetching, errorUpdateCount, refetch }: Pick<
    UseQueryResult<Data>, "data" | "error" | "isError" | "isPending" | "isFetching" | "errorUpdateCount" | "refetch"
  >,
  find: (data: Data) => Found | null,
): { found: Found } | Extract<ReferenceLookup, { status: "loading" | "missing" | "failed" }> {
  const found = data === undefined ? null : find(data);
  if (found !== null) return { found };
  // Asking again clears the error of a read that never succeeded.
  if (isError || (isPending && errorUpdateCount > 0)) {
    return { status: "failed", message: error?.message ?? "", isRetrying: isFetching, retry: () => void refetch() };
  }
  return isPending ? { status: "loading" } : { status: "missing" };
}

/**
 * Looks up one reference together with all others of its note: every reference builds the same
 * reads, which the query cache runs once. They belong to the viewer and campaign, so another
 * campaign's answer is never shown.
 */
export function useReferenceLookup(reference: CompendiumReference, all: readonly CompendiumReference[]): ReferenceLookup {
  const viewer = useItemViewer();
  const campaignFailure = useCampaignLoadFailure();
  const visit = useContext(ReferenceVisit);
  const { kind } = reference;
  const hasCampaign = viewer !== null && viewer.campaignId !== null;
  const ofKind = (wanted: CompendiumReferenceKind) => hasCampaign && kind === wanted ? all : NONE;
  const [forCreatures, forItems] = [ofKind("creature"), ofKind("item")];
  const creatures = useMemo(() => creatureBatches(forCreatures.filter(other => other.kind === "creature")), [forCreatures]);
  const items = useMemo(() => itemBatches(forItems.filter(other => other.kind === "item")), [forItems]);

  const creatureAnswers = useQueries({ queries: viewer ? creatures.map(batch => creatureBatchQuery(viewer, visit, batch)) : [] });
  const itemAnswers = useQueries({ queries: viewer ? items.map(batch => itemBatchQuery(viewer, visit, batch)) : [] });
  const spells = useSpellIndex({ enabled: hasCampaign && kind === "spell" });

  if (campaignFailure) return { status: "failed", ...campaignFailure };
  if (!viewer) return { status: "loading" };
  if (!hasCampaign) return { status: "no-campaign" };
  switch (kind) {
    case "creature": {
      const key = creatureRefKey(reference);
      const index = creatures.findIndex(batch => batch.keys.includes(key));
      // Longer than any name of the Compendium.
      if (index < 0) return { status: "missing" };
      const answer = answerOf(creatureAnswers[index]!, ({ results }) => results[creatures[index]!.keys.indexOf(key)]?.entity ?? null);
      return "found" in answer ? { status: "found", viewer, kind, record: answer.found } : answer;
    }
    case "item": {
      const key = itemRefKey(reference);
      const index = items.findIndex(batch => batch.keys.includes(key));
      if (index < 0) return { status: "missing" };
      const answer = answerOf(itemAnswers[index]!, ({ results }) => results[items[index]!.keys.indexOf(key)]?.item ?? null);
      return "found" in answer ? { status: "found", viewer, kind, record: answer.found } : answer;
    }
    case "spell": {
      const answer = answerOf(spells, index => onlySpell(index, reference));
      return "found" in answer ? { status: "found", viewer, kind, record: answer.found } : answer;
    }
  }
}
