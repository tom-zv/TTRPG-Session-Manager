import { inCampaign, requestJson } from "src/api/request.js";
import { bearerHeaders, storedSessionToken } from "src/api/requestHeaders.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { CatalogPatch } from "shared/domain/encounters/dnd5e/catalog.js";
import { PREP_KEYS } from "../../encounters/prepApi.js";
import { keepPreviousData, useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import DnD5eEntityApi from '../dnd5eEntityApi.js';
import type { CreateEntityRequest, UpdateEntityRequest } from 'shared/domain/encounters/dnd5e/entityValidation.js';
import type { CompendiumCampaigns, CompendiumPlacement, CompendiumVisibilityInput } from 'shared/domain/compendiumScope.js';
import type { EntitySettings } from 'shared/domain/encounters/dnd5e/settings.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import type { ItemViewer } from 'src/pages/Compendium/api/query/itemKeys.js';
import { overlappingWrites } from 'src/api/query/overlappingWrites.js';
import { ENTITY_KEYS } from './keys.js';
import { refreshAfterRename, refreshUsage } from 'src/pages/Compendium/api/query/referenceRefresh.js';
import { refreshSources } from 'src/pages/Compendium/api/query/useLibrary.js';
import { ENTITY_CATALOG_KEYS } from 'src/pages/Compendium/api/query/entityCatalogKeys.js';
import { entityTemplateQuery } from '../../../../services/dnd5e/entityTemplateLoader.js';
import {
  addCreatedSummary,
  reconcileScopeWrite,
  updateTemplateCache,
  removeTemplateCache,
  updateEntitySettingsCache,
} from '../../../../services/dnd5e/entityTemplateCache.js';

/** Without `enabled` only what is already cached is returned. */
export function useDnD5eEntity(id: number, enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({ ...entityTemplateQuery(queryClient, id), enabled: enabled && !!id });
}

/**
 * The GM's entity list in a campaign (null: the library), with each entity's campaign state there.
 * Other viewers read nothing; players browse through the Compendium's catalog reads.
 * `keepPrevious` keeps the previous campaign's answer as placeholder data (`isPlaceholderData`)
 * while the next one loads, for a browser that keeps its open sheet mounted across a switch.
 */
export function useDnD5eEntitySummaries(campaignId: number | null, options?: { enabled?: boolean; keepPrevious?: boolean }) {
  const { currentUser } = useAuth();
  const viewer: ItemViewer | null = currentUser?.isGm ? { userId: currentUser.id, isGm: true, campaignId } : null;
  return useQuery({
    queryKey: viewer ? ENTITY_KEYS.summaries(viewer) : ENTITY_KEYS.none(),
    queryFn: ({ signal }) => DnD5eEntityApi.getEntitySummaries(viewer?.campaignId ?? null, signal),
    staleTime: Infinity,
    enabled: viewer !== null && (options?.enabled ?? true),
    placeholderData: options?.keepPrevious ? keepPreviousData : undefined,
  });
}

// Writes carry the viewer and campaign they were submitted in, so an answer that arrives after a
// campaign switch lands in the list it belongs to.

/** A write can change which creature a text's mention names, or whether it names one. A first read may predate it, so it starts again. */
function refreshCreatureLinks(queryClient: QueryClient): void {
  void queryClient.cancelQueries({ queryKey: ENTITY_CATALOG_KEYS.all });
  void queryClient.invalidateQueries({ queryKey: ENTITY_CATALOG_KEYS.all });
}

export function useCreateDnD5eEntity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ entity, placement, viewer, derivedFromId }: {
      entity: CreateEntityRequest; placement: CompendiumPlacement; viewer: ItemViewer;
      /** The template a "Duplicate" draft was copied from; see EntityApi.createEntity. */
      derivedFromId?: number;
    }) => DnD5eEntityApi.createEntity(entity, placement, viewer.campaignId, derivedFromId),
    onSuccess: (data, { viewer }) => {
      updateTemplateCache(queryClient, data.entity);
      addCreatedSummary(queryClient, viewer, data.summary);
      refreshCreatureLinks(queryClient);
      refreshUsage(queryClient);
      void refreshSources(queryClient);
    },
  });
}

export function useUpdateDnD5eEntity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data, campaignId }: {
      id: number; data: UpdateEntityRequest; campaignId: number | null;
    }) => DnD5eEntityApi.updateEntity(id, data, campaignId),
    onMutate: () => ({ sentBy: storedSessionToken() }),
    onSuccess: ({ entity, renamed }, _, sent) => {
      // Templates are cached under one key for every account, and this answer is the GM's.
      if (storedSessionToken() === sent?.sentBy) updateTemplateCache(queryClient, entity);
      refreshUsage(queryClient);
      refreshCreatureLinks(queryClient);
      void refreshAfterRename(queryClient, renamed);
      void refreshSources(queryClient);
    },
  });
}

/** Merges the given settings leaves into a template's settings; other leaves stay as stored. */
export function usePatchDnD5eEntitySettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: EntitySettings }) => DnD5eEntityApi.patchSettings(id, patch),
    onSuccess: (settings, { id }) => updateEntitySettingsCache(queryClient, id, settings),
  });
}

/** Restores the upstream version and clears the edited mark. */
export function useResetDnD5eEntity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, campaignId }: { id: number; campaignId: number | null }) => DnD5eEntityApi.resetEntity(id, campaignId),
    onSuccess: ({ entity, renamed }) => {
      updateTemplateCache(queryClient, entity);
      refreshUsage(queryClient);
      void refreshAfterRename(queryClient, renamed);
      refreshCreatureLinks(queryClient);
      void refreshSources(queryClient);
    },
  });
}

/**
 * A soft delete: the entity leaves every cached list (the GM's summaries, a player's catalog) and
 * its template and sheet reads are dropped, since a deleted entity answers 404 everywhere.
 */
export function useDeleteDnD5eEntity() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, campaignId }: { id: number; campaignId: number | null }) => DnD5eEntityApi.deleteEntity(id, campaignId),
    onSuccess: (_, { id }) => {
      removeTemplateCache(queryClient, id);
      refreshUsage(queryClient);
      void refreshSources(queryClient);
      refreshCreatureLinks(queryClient);
    },
  });
}

type ScopeWrite = { id: number; viewer: ItemViewer };
const markScopeWrite = overlappingWrites();

/** A visibility or campaign-list write. Overlapping writes to one entity stay marked until all settle. */
function useScopeWrite<Variables extends ScopeWrite>(
  mutationFn: (variables: Variables) => ReturnType<typeof DnD5eEntityApi.setVisibility>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: ({ id }) => markScopeWrite(queryClient, id),
    onSuccess: ({ entity }, { id, viewer }, write) => {
      reconcileScopeWrite(queryClient, viewer, id, entity, write.hasOverlap());
      // Creatures that use a record are listed among the entities in the GM's campaign.
      refreshUsage(queryClient);
      refreshCreatureLinks(queryClient);
    },
    onSettled: (_answer, _error, _variables, write) => write?.finish(),
  });
}

export function useSetEntityVisibility() {
  return useScopeWrite(({ id, change, viewer }: ScopeWrite & { change: CompendiumVisibilityInput }) =>
    DnD5eEntityApi.setVisibility(id, change, viewer.campaignId));
}

/** Every campaign or only the listed ones; the answer's entity is null once the campaign no longer has it. */
export function useSetEntityCampaigns() {
  return useScopeWrite(({ id, campaignIds, viewer }: ScopeWrite & { campaignIds: CompendiumCampaigns }) =>
    DnD5eEntityApi.setCampaigns(id, campaignIds, viewer.campaignId));
}

export function useSaveCreatureCatalog() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, campaignId, patch, upload }: {
      id: number; campaignId: number | null; patch: CatalogPatch; upload?: File;
    }) => requestJson<{ entity: DnD5eEntityDetails }>(
      inCampaign(`/api/dnd5e/entities/${id}/catalog` + (upload ? "?revision=" + patch.expectedRevision : ""), campaignId),
      "Could not save this choice",
      upload ? { method: "PATCH", headers: { ...bearerHeaders(), "Content-Type": "image/png" }, body: upload }
        : { method: "PATCH", body: JSON.stringify(patch) },
    ),
    onSuccess: ({ entity }) => {
      const current = client.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(entity.templateId));
      if ((current?.catalog?.revision ?? 0) <= (entity.catalog?.revision ?? 0)) {
        updateTemplateCache(client, current ? { ...current, catalog: entity.catalog, iconKey: entity.iconKey } : entity);
      }
      void client.invalidateQueries({ queryKey: PREP_KEYS.all });
    },
    onError: (_error, { id }) => void client.invalidateQueries({ queryKey: ENTITY_KEYS.template(id) }),
  });
}
