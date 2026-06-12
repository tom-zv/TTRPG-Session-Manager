import React, { useDeferredValue, useMemo, useState } from "react";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useEntityCatalog, useEntityReference } from "../../api/query/useEntityCatalogQueries.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { EntityFilters } from "./EntityFilters.js";
import { EntityList } from "./EntityList.js";
import { EntitySheet } from "./EntitySheet.js";
import {
  EMPTY_ENTITY_FILTERS,
  collectEntityFilterOptions,
  filterEntities,
  sortEntities,
  type EntityFilterState,
  type EntitySort,
} from "./entityFilters.js";
import browserStyles from "../browser/Browser.module.css";

type PlayerViewer = ItemViewer & { campaignId: number };

type EntityCatalogBrowserProps = {
  /** The signed-in player in the selected campaign; the Compendium keys this browser by both. */
  viewer: PlayerViewer;
  isActive: boolean;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
};

/**
 * A player's read-only browser of the PCs, NPCs and creatures the GM shows in the selected campaign
 * (see shared/domain/compendiumScope.ts). Sheets are reference sheets: no inventory, settings or
 * controllers. Each visit to the tab reads the list and sheets again (see ReferenceVisit), so an
 * entity the GM has since hidden is never drawn. The player's own characters are in My characters.
 */
export const EntityCatalogBrowser: React.FC<EntityCatalogBrowserProps> = ({ viewer, isActive, selectedId, onSelect }) => {
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);
  const { data: entities, isLoading, error } = useEntityCatalog(viewer, { enabled: hasBeenActive });
  const [filters, setFilters] = useState<EntityFilterState>(EMPTY_ENTITY_FILTERS);
  const [sort, setSort] = useState<EntitySort>("name");
  const detailState = useBrowserDetail({ selectedId });

  const deferredFilters = useDeferredValue(filters);
  const visibleEntities = useMemo(
    () => sortEntities(filterEntities(entities ?? [], deferredFilters), sort),
    [entities, deferredFilters, sort]
  );
  const filterOptions = useMemo(() => collectEntityFilterOptions(entities ?? []), [entities]);
  const selectedSummary = entities?.find(entity => entity.templateId === selectedId);

  if (isLoading || !hasBeenActive) return <p className={browserStyles.status}>Loading entities…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  const catalog = entities ?? [];

  return (
    <BrowserLayout
      detailState={detailState}
      toolbar={
        <EntityFilters
          filters={filters}
          onChange={setFilters}
          sort={sort}
          onSortChange={setSort}
          options={filterOptions}
          resultCount={visibleEntities.length}
          total={catalog.length}
        />
      }
      list={
        catalog.length === 0 ? (
          <p className={browserStyles.status}>The GM has not shown any entities in this campaign yet.</p>
        ) : visibleEntities.length === 0 ? (
          <p className={browserStyles.status}>No entities match.</p>
        ) : (
          <EntityList
            entities={visibleEntities}
            label="Entities"
            selectedId={selectedId}
            onSelect={(id, via) => {
              onSelect(id);
              detailState.onRowSelected(id, via);
            }}
            onActivate={detailState.open}
          />
        )
      }
      detail={<EntityReferenceDetail viewer={viewer} selectedId={selectedId} />}
      detailLabel="Entity details"
      dialogTitle={selectedSummary?.name ?? "Entity"}
      // A direct link to an entity not in the list still opens, to show that it is unavailable.
      hasSelection={isActive && selectedId !== null}
    />
  );
};

const EntityReferenceDetail: React.FC<{ viewer: PlayerViewer; selectedId: number | null }> = ({ viewer, selectedId }) => {
  const { data: entity, error, isLoading } = useEntityReference(viewer, selectedId);

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select an entity to see its details.</p>;
  if (isLoading) return <p className={browserStyles.status}>Loading the entity…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  // null: hidden in this campaign, not in it, or missing.
  if (!entity) return <p className={browserStyles.status}>That entity is not available.</p>;
  return <EntitySheet entity={entity} />;
};
