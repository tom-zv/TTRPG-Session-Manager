-- Combat log of a DnD5e encounter: one row per HP or survival change recorded while combat runs.
-- Names and roles are copied at record time so the log reads the same after an entity is deleted.
-- A name may be as long as a public or group name (PC_LIMITS.label).
-- Side and group are those at the event, NULL when a row predates them. A PC the board calls an enemy only
-- by default has no side either, and a correction leaves out a role or side that no record tells. A group is
-- {id, name, publicName, templateId, memberIds, pooled}. Later regrouping never rewrites it.
-- The source_* columns are the statistical credit, which a GM can correct. `actor` is the attacker
-- named when the action was sent and `corrected_from` the first credit. Neither follows a correction.
-- Statistics aggregate the rows that are not voided; a GM voids a typo instead of deleting it.
CREATE TABLE IF NOT EXISTS dnd5e.combat_events (
    id BIGINT NOT NULL AUTO_INCREMENT,
    encounter_id INT NOT NULL,
    campaign_id INT NOT NULL,
    operation_version INT NOT NULL,
    round_num SMALLINT NOT NULL,
    turn_index SMALLINT NOT NULL,
    event_type ENUM(
        'damage',
        'heal',
        'temp_hp',
        'downed',
        'killed',
        'revived',
        'death_save'
    ) NOT NULL,
    target_instance_id INT NOT NULL,
    target_entity_id INT NULL,
    target_name VARCHAR(512) NOT NULL,
    target_role ENUM('pc', 'npc', 'creature') NOT NULL,
    target_side ENUM('party', 'ally', 'neutral', 'enemy') NULL,
    target_group JSON NULL,
    source_kind ENUM('combatant', 'group', 'environment', 'unknown') NOT NULL DEFAULT 'unknown',
    source_instance_id INT NULL,
    source_entity_id INT NULL,
    source_name VARCHAR(512) NULL,
    source_role ENUM('pc', 'npc', 'creature') NULL,
    source_side ENUM('party', 'ally', 'neutral', 'enemy') NULL,
    source_group JSON NULL,
    actor JSON NULL,
    corrected_from JSON NULL,
    recorded_by_user_id INT NULL,
    raw_amount INT NOT NULL DEFAULT 0,
    effective_amount INT NOT NULL DEFAULT 0,
    temp_hp_absorbed INT NOT NULL DEFAULT 0,
    overkill_amount INT NOT NULL DEFAULT 0,
    caused_down TINYINT(1) NOT NULL DEFAULT 0,
    caused_kill TINYINT(1) NOT NULL DEFAULT 0,
    death_save_outcome ENUM('success', 'failure') NULL,
    is_voided TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    INDEX idx_combat_events_encounter (encounter_id, id),
    INDEX idx_combat_events_campaign_type (campaign_id, is_voided, event_type),
    INDEX idx_combat_events_campaign_target (campaign_id, target_entity_id),
    INDEX idx_combat_events_campaign_source (campaign_id, source_entity_id),
    CONSTRAINT fk_combat_events_encounter
        FOREIGN KEY (encounter_id) REFERENCES core.encounters (id) ON DELETE CASCADE,
    CONSTRAINT fk_combat_events_campaign
        FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE RESTRICT,
    CONSTRAINT fk_combat_events_target_entity
        FOREIGN KEY (target_entity_id) REFERENCES core.entities (id) ON DELETE SET NULL,
    CONSTRAINT fk_combat_events_source_entity
        FOREIGN KEY (source_entity_id) REFERENCES core.entities (id) ON DELETE SET NULL,
    CONSTRAINT fk_combat_events_recorded_by
        FOREIGN KEY (recorded_by_user_id) REFERENCES core.users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
