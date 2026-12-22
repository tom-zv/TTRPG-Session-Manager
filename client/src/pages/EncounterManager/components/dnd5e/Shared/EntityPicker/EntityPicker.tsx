import { PrepIdentity } from '../Prep/BuilderRoles.js';
import roleStyles from '../Prep/BuilderRoles.module.css';
import React, { useState, useMemo } from 'react';

import type { EncounterPrepTemplate } from 'shared/DTO/encounterPrep.js';
import styles from './EntityPicker.module.css';
import { Badge, type BadgeTone } from 'src/components/Badge/Badge.js';

const ROLE_TONE: Record<EncounterPrepTemplate['role'], BadgeTone> = { pc: 'accent', npc: 'warning', creature: 'danger' };

interface EntityPickerProps {
  templates: EncounterPrepTemplate[];
  recent: number[];
  roleFilter?: string;
  onSelect: (template: EncounterPrepTemplate) => void;
}

export const EntityPicker: React.FC<EntityPickerProps> = ({ templates, recent, onSelect, roleFilter }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<'all' | 'pc' | 'npc' | 'creature'>('all');

  const filteredEntities = useMemo(() => {
    return templates.filter(entity => {
      // Filter by type
      if (selectedType !== 'all' && entity.role !== selectedType) return false;

      // Filter by search query
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        return entity.name.toLowerCase().includes(query);
      }

      return true;
    });
  }, [templates, selectedType, searchQuery]);

  return (
    <div className={styles.entityPicker}>
      <div className={styles.entityPickerFilters}>
        <input
          type="text"
          aria-label="Search entities"
          placeholder="Search entities..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className={styles.searchInput}
        />

        <select aria-label="Entity type"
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

      {recent.some(id => filteredEntities.some(entity => entity.templateId === id)) && (
        <div className={styles.recents}>Recent
          {recent.map(id => {
            const entity = filteredEntities.find(entry => entry.templateId === id);
            return entity && <button type="button" key={id} className="btn btn-secondary"
              onClick={() => onSelect(entity)}>{entity.name}</button>;
          })}
        </div>
      )}
      <div className={styles.entityPickerList}>
        {filteredEntities.length === 0 ? (
          <div className={styles.entityPickerEmpty}>
            No entities found matching your criteria.
          </div>
        ) : (
          filteredEntities.map(entity => (
            <button
              key={entity.templateId}
              className={`${styles.entityPickerItem} ${roleStyles.record}`}
              onClick={() => onSelect(entity)}
              type="button"
            >
              <PrepIdentity template={entity} filter={roleFilter} />
              <div className={styles.entityItemDetails}>
                <Badge tone={ROLE_TONE[entity.role]}>{entity.role.toUpperCase()}</Badge>
                {entity.cr && (
                  <span className={styles.entityCr}>CR {entity.cr}</span>
                )}
              </div>
            </button>
          ))
        )}
      </div>

    </div>
  );
};
