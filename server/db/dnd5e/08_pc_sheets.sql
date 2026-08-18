-- Player character sheet: the PC-only build and play documents, keyed by the character's entity.
-- One row per character across campaigns. No row, or a NULL section, reads as that section's legacy
-- defaults at revision 0; reading never creates a row, and a first write fills only the sections it
-- owns. Shared fields (name, image, scores, AC, max/current HP, traits, ...) stay on the entity
-- tables and carried gear stays in dnd5e.entities.inventory with its own revision.
-- Lock order: the dnd5e.entities row FOR UPDATE first, then this row (see dnd5eInventoryModel.ts).
CREATE TABLE
    IF NOT EXISTS dnd5e.pc_sheets (
        entity_id INT PRIMARY KEY,
        build JSON NULL,                             -- PcBuild: classes, species, background, features, spells per source, story; NULL = legacy defaults
        build_revision INT UNSIGNED NOT NULL DEFAULT 0, -- advances on every persisted build change, through the sheet or a legacy template save
        play JSON NULL,                              -- PcPlayState: XP, inspiration, resources, slots, preparation, coins, temp HP, lasting conditions; NULL = defaults
        play_revision INT UNSIGNED NOT NULL DEFAULT 0, -- advances on every persisted play, carry or binding change
        carry_revision INT UNSIGNED NOT NULL DEFAULT 0, -- advances only when carried vitals (HP, temp HP, lasting conditions) change, so a staged
                                                     -- encounter can tell a rest or another fight since staging from unrelated play commands
        authority_initialized_at TIMESTAMP NULL,     -- set once when authority was recovered from a board running before sheets existed; kept on release
        bound_encounter_id INT NULL,                 -- the running encounter whose instance owns this PC's live vitals; NULL = not bound
        bound_instance_id INT NULL,                  -- that encounter's entityStates[].instanceId; meaningful only while bound_encounter_id is set
        INDEX idx_pc_sheets_bound_encounter (bound_encounter_id, bound_instance_id),
        CONSTRAINT fk_pc_sheets_entity FOREIGN KEY (entity_id) REFERENCES dnd5e.entities (id) ON DELETE CASCADE,
        -- Releases run in the encounter's own transaction; this only keeps a deleted encounter from leaving a binding behind.
        CONSTRAINT fk_pc_sheets_bound_encounter FOREIGN KEY (bound_encounter_id) REFERENCES core.encounters (id) ON DELETE SET NULL
    );
