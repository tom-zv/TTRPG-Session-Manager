import React, { useCallback } from "react";
import type { DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { BrowserList, type SelectVia } from "../browser/BrowserList.js";
import browserStyles from "../browser/Browser.module.css";
import { Badge } from "src/components/Badge/Badge.js";
import { SourceBadge } from "./SourceBadge.js";
import styles from "./Entities.module.css";

type EntityListProps = {
  entities: DnD5eEntitySummary[];
  /** The listbox's accessible name, e.g. "Entities" or "My characters". */
  label: string;
  selectedId: number | null;
  onSelect: (id: number, via: SelectVia) => void;
  onActivate: () => void;
  /** The selected campaign's party, for the Party badge (GM). */
  partyIds?: ReadonlySet<number>;
};

const ROLE_LABELS: Record<DnD5eEntitySummary["role"], string> = { pc: "PC", npc: "NPC", creature: "Creature" };

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const entityId = (entity: DnD5eEntitySummary) => entity.templateId;

const renderEntityRow = (entity: DnD5eEntitySummary, partyIds: ReadonlySet<number> | undefined) => (
  <>
    <span className={browserStyles.rowName}>
      {entity.name}
      <Badge>{ROLE_LABELS[entity.role]}</Badge>
      <SourceBadge entity={entity} />
      {entity.role === "pc" && partyIds?.has(entity.templateId) && <Badge tone="accent">Party</Badge>}
      {entity.role === "npc" && entity.featuredNpc && <Badge tone="accent">Featured</Badge>}
      {entity.gm?.campaignIds !== undefined && <Badge appearance="outline">Some campaigns</Badge>}
      {entity.gm?.hidden && <Badge appearance="outline">Hidden</Badge>}
    </span>
    <span className={browserStyles.rowMeta}>
      {entity.cr && <span>CR {entity.cr}</span>}
      <span>{[capitalize(entity.size), entity.creatureType].filter(Boolean).join(" ")}</span>
      <span className={styles.rowHp}>{entity.hp} HP</span>
    </span>
  </>
);

export const EntityList: React.FC<EntityListProps> = ({ entities, label, selectedId, onSelect, onActivate, partyIds }) => {
  const renderRow = useCallback((entity: DnD5eEntitySummary) => renderEntityRow(entity, partyIds), [partyIds]);
  return (
    <BrowserList
      items={entities}
      getId={entityId}
      renderRow={renderRow}
      label={label}
      idPrefix="entity-option"
      selectedId={selectedId}
      onSelect={onSelect}
      onActivate={onActivate}
    />
  );
};
