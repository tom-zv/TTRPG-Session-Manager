import React, { useState, useMemo } from 'react';
import { useDnD5eEntitySummaries } from 'src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js';
import type { DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import styles from './EntityPicker.module.css';
import { Badge, type BadgeTone } from 'src/components/Badge/Badge.js';

const ROLE_TONE: Record<DnD5eEntitySummary['role'], BadgeTone> = { pc: 'accent', npc: 'warning', creature: 'danger' };

interface EntityPickerProps {
  /** The encounter's campaign: the picker offers the entities it has. */
  campaignId: number;
  onSelect: (templateId: number, name: string, hp: number) => void;
  onCancel?: () => void;
  excludeIds?: number[];
  title?: string;
}

export const EntityPicker: React.FC<EntityPickerProps> = ({ 
  campaignId,
  onSelect, 
  onCancel,
  title = 'Select Entity'
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | 'pc' | 'npc' | 'creature'>('all');
  
  const { data: entitySummaries, isLoading, error } = useDnD5eEntitySummaries(campaignId);

  const filteredEntities = useMemo(() => {
    if (!entitySummaries) return [];
    
    return entitySummaries.filter(entity => {
      
      // Filter by type
      if (selectedType !== 'all' && entity.role !== selectedType) return false;
      
      // Filter by search query
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        return entity.name.toLowerCase().includes(query);
      }
      
      return true;
    });
  }, [entitySummaries, selectedType, searchQuery]);

  const handleSelect = (entity: DnD5eEntitySummary) => {
    onSelect(entity.templateId, entity.name, entity.hp);
  };

  if (isLoading) {
    return (
      <div className={styles.entityPicker}>
        <h2>{title}</h2>
        <div className={styles.entityPickerLoading}>Loading entities...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={styles.entityPicker}>
        <h2>{title}</h2>
        <div className={styles.entityPickerError}>
          Error loading entities: {(error as Error).message}
        </div>
        {onCancel && (
          <button type="button" onClick={onCancel} className="btn btn-secondary">
            Close
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={styles.entityPicker}>
      <h2>{title}</h2>
      
      <div className={styles.entityPickerFilters}>
        <input
          type="text"
          placeholder="Search entities..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className={styles.searchInput}
        />
        
        <select 
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value as typeof selectedType)}
          className={styles.typeFilter}
        >
          <option value="all">All Types</option>
          <option value="pc">Player Characters</option>
          <option value="npc">NPCs</option>
          <option value="creature">Creatures</option>
        </select>
      </div>

      <div className={styles.entityPickerList}>
        {filteredEntities.length === 0 ? (
          <div className={styles.entityPickerEmpty}>
            No entities found matching your criteria.
          </div>
        ) : (
          filteredEntities.map(entity => (
            <button 
              key={entity.templateId}
              className={styles.entityPickerItem}
              onClick={() => handleSelect(entity)}
              type="button"
            >
              <div className={styles.entityItemName}>{entity.name}</div>
              <div className={styles.entityItemDetails}>
                <Badge tone={ROLE_TONE[entity.role]}>{entity.role.toUpperCase()}</Badge>
                {entity.cr !== undefined && entity.cr !== "" && (
                  <span className={styles.entityCr}>CR {entity.cr}</span>
                )}
              </div>
            </button>
          ))
        )}
      </div>

      {onCancel && (
        <div className={styles.entityPickerActions}>
          <button type="button" onClick={onCancel} className="btn btn-secondary">
            Cancel
          </button>
        </div>
      )}
    </div>
  );
};

export default EntityPicker;
