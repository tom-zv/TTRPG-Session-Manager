import { useMemo } from "react";
import type { PcCatalogWriteResult } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { PcCatalogApi, PcCatalogDependantsError, PcCatalogHttpError } from "../../../api/pcCatalogApi.js";
import { OFFICIAL_KEYS } from "../../../api/query/keys.js";
import {
  useCreatePcCatalogOption, useDeletePcCatalogOption, useDuplicatePcCatalogOption, usePcCatalogDetail, usePcCatalogList, usePcCatalogUsage,
  useResetPcCatalogOption, useSetPcCatalogCampaigns, useSetPcCatalogVisibility, useUpdatePcCatalogOption,
} from "../../../api/query/usePcCatalog.js";
import { DependantsError } from "../../provenance/DeleteRecordDialog.js";
import { useSpell, useSpellIndex } from "../../../api/query/useSpellQueries.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import type { ItemMutationScope } from "../../../api/query/itemCache.js";
import type { PcCatalogAdapter, PcCatalogLoad, PcCatalogWriteOutcome, PcSpellSearch } from "../catalogAdapter.js";

function catalogLoad<T>(query: {
  data: T | null | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: () => unknown;
}): PcCatalogLoad<T> {
  return {
    data: query.data ?? undefined,
    status: query.error ? "error" : query.isLoading ? "loading" : "ready",
    error: query.error?.message,
    retry: () => { void query.refetch(); },
  };
}

const useSearch: PcCatalogAdapter["useSearch"] = (query, options) =>
  catalogLoad(usePcCatalogList(useItemViewer(), query, options?.enabled));

const useDetail: PcCatalogAdapter["useDetail"] = id => catalogLoad(usePcCatalogDetail(useItemViewer(), id));

const useUsage: NonNullable<PcCatalogAdapter["lifecycle"]>["useUsage"] = id => catalogLoad(usePcCatalogUsage(useItemViewer(), id));

function useSpellSearch(query: PcSpellSearch, options?: { enabled?: boolean }): PcCatalogLoad<SpellSummary[]> {
  const index = useSpellIndex(options);
  const text = query.q.trim().toLowerCase();
  const classes = query.classes?.map(value => value.toLowerCase());
  const damageTypes = query.damageTypes?.map(value => value.toLowerCase());
  const data = index.data?.filter(spell =>
    [spell.name, ...spell.aliases].some(name => name.toLowerCase().includes(text))
    && (!query.levels?.length || query.levels.includes(spell.level))
    && (!classes?.length || spell.classes.some(value => classes.includes(value.toLowerCase())))
    && (!query.sources?.length || query.sources.includes(spell.source))
    && (!damageTypes?.length || spell.damageTypes.some(value => damageTypes.includes(value.toLowerCase()))),
  ).slice(0, query.limit ?? 25);
  return catalogLoad({ ...index, data });
}

const useSpellDetail: PcCatalogAdapter["useSpellDetail"] = id => catalogLoad(useSpell(id));

async function catalogWrite(
  scope: ItemMutationScope, write: () => Promise<PcCatalogWriteResult>,
): Promise<PcCatalogWriteOutcome> {
  if (!scope.viewer.isGm || !scope.isCurrent() || scope.isCampaignCurrent?.() === false) return { kind: "unavailable" };
  try {
    const detail = await write();
    return scope.isCurrent() && scope.isCampaignCurrent?.() !== false ? { kind: "ok", detail } : { kind: "unavailable" };
  } catch (error) {
    if (error instanceof PcCatalogHttpError) {
      if (error.status === 400) return { kind: "invalid", issues: error.issues ?? [{ path: "", message: error.message }] };
      if ([401, 403, 404].includes(error.status)) return { kind: "unavailable" };
    }
    return { kind: "failed", message: error instanceof Error ? error.message : "Could not save the option." };
  }
}

/** Keep the hook implementations stable, with writes captured for this viewer and campaign. */
export function useCompendiumPcCatalog(scope: ItemMutationScope): PcCatalogAdapter {
  const { mutateAsync: create } = useCreatePcCatalogOption();
  const { mutateAsync: update } = useUpdatePcCatalogOption();
  const { mutateAsync: setVisibility } = useSetPcCatalogVisibility();
  const { mutateAsync: reset } = useResetPcCatalogOption();
  const { mutateAsync: duplicate } = useDuplicatePcCatalogOption();
  const { mutateAsync: remove } = useDeletePcCatalogOption();
  const { mutateAsync: setCampaigns } = useSetPcCatalogCampaigns();
  return useMemo(() => ({
    campaignId: scope.viewer.campaignId,
    canAuthor: scope.viewer.isGm,
    useSearch, useDetail, useSpellSearch, useSpellDetail,
    create: input => catalogWrite(scope, () => create({ scope, input })),
    update: (id, input) => catalogWrite(scope, () => update({ scope, id, input })),
    setVisibility: (id, hidden) => catalogWrite(scope, () => setVisibility({ scope, id, input: { hidden } })),
    lifecycle: scope.viewer.isGm ? {
      officialKey: id => OFFICIAL_KEYS.option(scope.viewer, id),
      official: id => PcCatalogApi.official(scope.viewer.campaignId, id),
      useUsage,
      reset: id => reset({ scope, id }),
      duplicate: (id, input) => duplicate({ scope, id, input }),
      remove: async (id, cascade) => {
        try {
          await remove({ scope, id, cascade });
        } catch (error) {
          throw error instanceof PcCatalogDependantsError ? new DependantsError(error.count) : error;
        }
      },
      campaigns: async id => (await PcCatalogApi.campaigns(scope.viewer.campaignId, id)).campaignIds,
      setCampaigns: async (id, campaignIds) => ({ inCampaign: (await setCampaigns({ scope, id, campaignIds })).option !== null }),
    } : undefined,
  }), [scope, create, update, setVisibility, reset, duplicate, remove, setCampaigns]);
}
