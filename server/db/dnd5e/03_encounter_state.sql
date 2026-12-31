-- Encounter snapshot for persisted encounter state
CREATE TABLE
  IF NOT EXISTS dnd5e.encounter_snapshots (
    encounter_id INT PRIMARY KEY,

    snapshot JSON NULL COMMENT 'Complete encounter state. Its shape is DnD5eEncounterState in shared/domain/encounters/dnd5e/encounter.ts.',

    snapshot_at TIMESTAMP NULL,
    
    CONSTRAINT fk_dnd5e_encounter_snapshots 
      FOREIGN KEY (encounter_id) 
      REFERENCES core.encounters (id) ON DELETE CASCADE
  );
