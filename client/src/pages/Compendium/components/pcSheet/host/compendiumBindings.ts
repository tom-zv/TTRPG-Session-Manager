import { useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PcCatalogWriteResult } from "shared/DTO/pcCatalog/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { PcCatalogApi, PcCatalogDependantsError, PcCatalogHttpError } from "../../../api/pcCatalogApi.js";
import { PC_CATALOG_KEYS } from "../../../api/query/pcSheetKeys.js";
import { ITEM_KEYS } from "../../../api/query/itemKeys.js";
import { OFFICIAL_KEYS, SPELL_KEYS } from "../../../api/query/keys.js";
import { PcSheetApi } from "../../../api/pcSheetApi.js";
import {
  useCreatePcCatalogOption, useDeletePcCatalogOption, useDuplicatePcCatalogOption, usePcCatalogDetail, usePcCatalogDetails, usePcCatalogEligibility, usePcCatalogList, usePcCatalogUsage,
  useResetPcCatalogOption, useSetPcCatalogCampaigns, useSetPcCatalogVisibility, useUpdatePcCatalogOption,
} from "../../../api/query/usePcCatalog.js";
import { DependantsError } from "../../provenance/DeleteRecordDialog.js";
import { useSpell, useSpellIndex } from "../../../api/query/useSpellQueries.js";
import { useItemIndex, type ItemIndexFilters } from "../../../api/query/useItemQueries.js";
import { useItemViewer } from "../../../hooks/useItemViewer.js";
import type { ItemMutationScope } from "../../../api/query/itemCache.js";
import {
  catalogDetailsFrom, type PcCatalogAdapter, type PcCatalogDetails, type PcCatalogLoad, type PcCatalogWriteOutcome, type PcSpellSearch, type PcToolItem,
} from "../catalogAdapter.js";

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

const useEligible: NonNullable<PcCatalogAdapter["useEligible"]> = (request, options) => {
  const query = usePcCatalogEligibility(useItemViewer(), request, options?.enabled);
  // A cached success can now be hidden or refused. Wait for the fresh assignment read.
  return catalogLoad({ ...query, isLoading: query.isFetching, data: query.isFetching || query.isError ? undefined : query.data });
};

const useDetail: PcCatalogAdapter["useDetail"] = id => catalogLoad(usePcCatalogDetail(useItemViewer(), id));

function useDetails(ids: readonly number[]): PcCatalogDetails {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  const viewer = useItemViewer();
  const client = useQueryClient();
  const results = usePcCatalogDetails(viewer, unique);
  const signature = results.map((result, index) => `${unique[index]}:${result.dataUpdatedAt}:${result.errorUpdatedAt}:${result.isFetching}`).join();
  // One object per change in what was read, so callers can memoize on it.
  const last = useRef<{ signature: string; details: PcCatalogDetails }>(null);
  if (last.current?.signature !== signature) {
    last.current = {
      signature,
      details: catalogDetailsFrom(unique, results, () => {
        results.forEach(result => { void result.refetch(); });
        if (viewer) void client.invalidateQueries({ queryKey: PC_CATALOG_KEYS.eligibility(viewer) });
      }),
    };
  }
  return last.current.details;
}

const useUsage: NonNullable<PcCatalogAdapter["lifecycle"]>["useUsage"] = id => catalogLoad(usePcCatalogUsage(useItemViewer(), id));

/** A class list read when a picker asks for it: GM edits to lists are not pushed to other browsers. */
function useSpellList({ listOptionId: optionId, listOwners }: PcSpellSearch, enabled: boolean) {
  const viewer = useItemViewer();
  return useQuery({
    queryKey: viewer && optionId !== undefined ? [...SPELL_KEYS.viewer(viewer), "pc-sheet-list", optionId, ...(listOwners ? [listOwners] : [])] : ["spells", "dnd5e", "none"],
    queryFn: ({ signal }) => PcSheetApi.spellListIds(viewer?.campaignId ?? null, optionId ?? 0, signal, listOwners),
    enabled: enabled && viewer !== null && optionId !== undefined,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useSpellSearch(query: PcSpellSearch, options?: { enabled?: boolean }): PcCatalogLoad<SpellSummary[]> {
  const index = useSpellIndex(options);
  const list = useSpellList(query, options?.enabled ?? true);
  const listed = list.data ? new Set(list.data) : undefined;
  const text = query.q.trim().toLowerCase();
  const classes = query.classes?.map(value => value.toLowerCase());
  const damageTypes = query.damageTypes?.map(value => value.toLowerCase());
  const data = index.data?.filter(spell =>
    [spell.name, ...spell.aliases].some(name => name.toLowerCase().includes(text))
    && (!query.levels?.length || query.levels.includes(spell.level))
    && (!classes?.length || spell.classes.some(value => classes.includes(value.toLowerCase())))
    && (!query.sources?.length || query.sources.includes(spell.source))
    && (!damageTypes?.length || spell.damageTypes.some(value => damageTypes.includes(value.toLowerCase())))
    && (query.listOptionId === undefined || listed?.has(spell.id) === true),
  ).slice(0, query.limit ?? 25);
  if (query.listOptionId !== undefined && !list.data) {
    return catalogLoad<SpellSummary[]>({ data: undefined, isLoading: list.isLoading || index.isLoading, error: list.error ?? index.error, refetch: () => list.refetch() });
  }
  return catalogLoad({ ...index, data });
}

const useSpellDetail: PcCatalogAdapter["useSpellDetail"] = id => catalogLoad(useSpell(id));

/** Mundane tools, base gear only: what a tool proficiency names (R8). */
const TOOL_FILTERS: ItemIndexFilters = { kinds: ["concrete"], categories: ["tool"], rarities: ["none"], specifics: false };
const NO_VIEWER = { userId: -1, isGm: false, campaignId: null };

/** The tool items the viewer can see, one per name (the first printing in the index's name-then-source order). */
const useArtificer: NonNullable<PcCatalogAdapter["useArtificer"]> = (sheet, craft) => {
  const viewer = useItemViewer();
  const { templateId } = sheet.entity;
  const { campaignId } = sheet.context;
  const query = useQuery({
    queryKey: viewer ? [...ITEM_KEYS.viewer(viewer), "artificer", campaignId, templateId, sheet.revisions.build, craft ?? null] : ["artificer", "none"],
    queryFn: ({ signal }) => PcSheetApi.artificer(campaignId, templateId, craft, signal),
    enabled: viewer?.campaignId === campaignId,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  return catalogLoad({ ...query, isLoading: query.isFetching, data: query.isFetching || query.isError ? undefined : query.data });
};

const POTIONS: ItemIndexFilters = { kinds: ["concrete"], categories: ["potion"], origins: ["imported"], rarities: ["common", "uncommon"] };

const useCauldronPotions: NonNullable<PcCatalogAdapter["useCauldronPotions"]> = enabled => {
  const viewer = useItemViewer();
  const index = useItemIndex(viewer ?? NO_VIEWER, POTIONS, { enabled: !!viewer && enabled });
  const data = index.data?.items.filter(item => !item.gm?.hidden && !item.gm?.hiddenByFamily);
  return catalogLoad({ ...index, data });
};

function useToolItems(options?: { enabled?: boolean }): PcCatalogLoad<PcToolItem[]> {
  const viewer = useItemViewer();
  const index = useItemIndex(viewer ?? NO_VIEWER, TOOL_FILTERS, { enabled: viewer !== null && (options?.enabled ?? true) });
  const data = useMemo(() => {
    if (!index.data) return undefined;
    const seen = new Set<string>();
    return index.data.items.flatMap(item => {
      const key = item.name.trim().toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ name: item.name, source: item.source }];
    });
  }, [index.data]);
  return catalogLoad({ ...index, data });
}

async function catalogWrite(
  scope: ItemMutationScope, write: () => Promise<PcCatalogWriteResult>,
): Promise<PcCatalogWriteOutcome> {
  if (!scope.viewer.isGm || !scope.isCurrent() || scope.isCampaignCurrent?.() === false) return { kind: "unavailable" };
  try {
    const detail = await write();
    return scope.isCurrent() && scope.isCampaignCurrent?.() !== false ? { kind: "ok", detail } : { kind: "unavailable" };
  } catch (error) {
    if (error instanceof PcCatalogHttpError) {
      if (error.conflict) return { kind: "failed", message: error.message, conflict: error.conflict };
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
    useSearch, useEligible, useDetail, useDetails, useSpellSearch, useSpellDetail, useToolItems, useArtificer, useCauldronPotions,
    create: input => catalogWrite(scope, () => create({ scope, input })),
    update: (id, input) => catalogWrite(scope, () => update({ scope, id, input })),
    setVisibility: (id, hidden) => catalogWrite(scope, () => setVisibility({ scope, id, input: { hidden } })),
    lifecycle: scope.viewer.isGm ? {
      officialKey: id => OFFICIAL_KEYS.option(scope.viewer, id),
      official: id => PcCatalogApi.official(scope.viewer.campaignId, id),
      useUsage,
      reset: id => reset({ scope, id }),
      duplicate: (id, input) => duplicate({ scope, id, input }),
      remove: async (id, cascade, expected) => {
        try {
          await remove({ scope, id, cascade, expected });
        } catch (error) {
          throw error instanceof PcCatalogDependantsError ? new DependantsError(error.count) : error;
        }
      },
      campaigns: async id => (await PcCatalogApi.campaigns(scope.viewer.campaignId, id)).campaignIds,
      setCampaigns: async (id, campaignIds) => ({ inCampaign: (await setCampaigns({ scope, id, campaignIds })).option !== null }),
    } : undefined,
  }), [scope, create, update, setVisibility, reset, duplicate, remove, setCampaigns]);
}
