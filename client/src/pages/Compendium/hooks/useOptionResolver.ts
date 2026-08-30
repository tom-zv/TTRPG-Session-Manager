import { useCallback, useContext, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { OPTION_RESOLVE_LIMIT, type OptionRef, type OptionResolveResult } from "shared/domain/dnd5e/references.js";
import { PcCatalogApi } from "../api/pcCatalogApi.js";
import { canReadItems } from "../api/query/itemKeys.js";
import { PC_CATALOG_KEYS } from "../api/query/pcSheetKeys.js";
import { ReferenceVisit } from "./ReferenceVisit.js";
import { useItemViewer } from "./useItemViewer.js";

/** undefined: not answered yet; null: hidden from this viewer, missing, or several options fit. */
export type Resolved<T> = T | null | undefined;

/** One key per reference the server answers alike: it trims the parts and ignores their case. */
const optionRefKey = (ref: OptionRef) =>
  [ref.name, ref.source ?? "", ref.kind ?? ""].map(part => part.trim().toLowerCase()).join("|");

const fitsLimits = (ref: OptionRef) => ref.name.trim() !== "" && ref.name.trim().length <= PC_CATALOG_LIMITS.name
  && (ref.source?.trim().length ?? 0) <= PC_CATALOG_LIMITS.source;

const resolvedData = (results: UseQueryResult<OptionResolveResult>[]) => results.map(result => result.data);

/**
 * Looks up a document's {@option} references together, in bounded batches, as `useItemReferences`
 * does for items: per visit and dropped with the last document that shows them, so an option hidden
 * meanwhile never stays a link.
 */
export function useOptionResolver(refs: readonly OptionRef[]): (ref: OptionRef) => Resolved<PcCatalogOptionIdentity> {
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  const batches = useMemo(() => {
    const unique = new Map<string, OptionRef>();
    for (const ref of refs) {
      if (!fitsLimits(ref)) continue;
      const source = ref.source?.trim();
      unique.set(optionRefKey(ref), { name: ref.name.trim(), ...(source ? { source } : {}), ...(ref.kind ? { kind: ref.kind } : {}) });
    }
    const keys = [...unique.keys()].sort();
    return Array.from({ length: Math.ceil(keys.length / OPTION_RESOLVE_LIMIT) }, (_, index) => {
      const batch = keys.slice(index * OPTION_RESOLVE_LIMIT, (index + 1) * OPTION_RESOLVE_LIMIT);
      return { keys: batch, refs: batch.map(key => unique.get(key)!) };
    });
  }, [refs]);

  const answers = useQueries({
    queries: viewer && canReadItems(viewer)
      ? batches.map(batch => ({
        queryKey: PC_CATALOG_KEYS.resolve(viewer, visit, batch.keys),
        queryFn: ({ signal }: { signal: AbortSignal }) => PcCatalogApi.resolve(viewer.campaignId, batch.refs, signal),
        staleTime: Infinity,
        gcTime: 0,
      }))
      : [],
    combine: resolvedData,
  });

  const resolved = useMemo(() => {
    const options = new Map<string, PcCatalogOptionIdentity | null>();
    answers.forEach((answer, index) => answer?.results.forEach((result, position) => {
      const key = batches[index]?.keys[position];
      if (key !== undefined) options.set(key, result.option);
    }));
    return options;
  }, [answers, batches]);

  return useCallback((ref: OptionRef) => (fitsLimits(ref) ? resolved.get(optionRefKey(ref)) : null), [resolved]);
}
