-- Characters keep a snapshot of what they acquire and link rows here by id, so the app soft-deletes
-- options (deleted_at) and never hard-deletes them.
CREATE TABLE IF NOT EXISTS dnd5e.pc_catalog_options (
    id INT AUTO_INCREMENT PRIMARY KEY,
    -- Immutable import identity, NULL for homebrew. Renames never change it.
    import_key VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    kind ENUM('class','subclass','classFeature','subclassFeature','species','lineage','background','feat','optionalFeature') NOT NULL,
    name VARCHAR(255) NOT NULL,
    source VARCHAR(32) NOT NULL DEFAULT 'homebrew',
    edition ENUM('2014','2024') NULL,
    page SMALLINT UNSIGNED NULL,
    level TINYINT UNSIGNED NULL,
    families JSON NOT NULL,
    search_text TEXT NOT NULL,
    content JSON NOT NULL,
    -- 'all': every campaign. 'listed': only the campaigns in pc_catalog_campaigns.
    availability ENUM('all','listed') NOT NULL DEFAULT 'all',
    is_hidden TINYINT(1) NOT NULL DEFAULT 0,       -- 'all': the library default; 'listed': the default for a campaign added later
    -- Import provenance. Every import refreshes these three, also when it leaves the live columns alone.
    upstream JSON NULL,                            -- raw 5etools record
    official JSON NULL,                            -- the option as last imported, with link targets by import key; restored by a reset
    import_revision VARCHAR(64) NULL,
    locally_edited TINYINT(1) NOT NULL DEFAULT 0,  -- an imported option edited in the app; imports keep its live columns unless --force
    deleted_at TIMESTAMP NULL,                     -- soft deletion; a re-import never resurrects the row
    derived_from_id INT NULL,                      -- the option this one was duplicated from
    revision INT UNSIGNED NOT NULL DEFAULT 1,      -- bumped when the rules, text or links change
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_pc_catalog_import_key (import_key),
    INDEX idx_pc_catalog_name (name, id),
    INDEX idx_pc_catalog_kind_name (kind, name, id),
    INDEX idx_pc_catalog_source (source),
    CONSTRAINT fk_pc_catalog_derived_from FOREIGN KEY (derived_from_id) REFERENCES dnd5e.pc_catalog_options (id) ON DELETE SET NULL
);

-- An option in one campaign, as dnd5e.item_campaigns: an override of the library default for an
-- 'all' option, the list of campaigns (each with its visibility) for a 'listed' one. Re-imports and
-- edits leave these alone.
CREATE TABLE IF NOT EXISTS dnd5e.pc_catalog_campaigns (
    option_id INT NOT NULL,
    campaign_id INT NOT NULL,
    is_hidden TINYINT(1) NOT NULL,
    PRIMARY KEY (option_id, campaign_id),
    INDEX idx_pc_catalog_campaigns_campaign (campaign_id),
    CONSTRAINT fk_pc_catalog_campaigns_option FOREIGN KEY (option_id) REFERENCES dnd5e.pc_catalog_options (id) ON DELETE CASCADE,
    CONSTRAINT fk_pc_catalog_campaigns_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
);

-- The import target key is retained independently of the resolved row ID. A later partial import
-- can resolve pending keys without replacing their owner's content or relationships.
CREATE TABLE IF NOT EXISTS dnd5e.pc_catalog_relations (
    option_id INT NOT NULL,
    position SMALLINT UNSIGNED NOT NULL,
    relation ENUM('parent','progression','feature','variant','grant','mention') NOT NULL,
    target_kind ENUM('class','subclass','classFeature','subclassFeature','species','lineage','background','feat','optionalFeature') NOT NULL,
    target_key VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    target_id INT NULL,
    level TINYINT UNSIGNED NULL,
    grants_subclass TINYINT(1) NOT NULL DEFAULT 0,
    PRIMARY KEY (option_id, position),
    INDEX idx_pc_catalog_target (target_id, relation),
    INDEX idx_pc_catalog_target_key (target_key),
    CONSTRAINT fk_pc_catalog_relation_owner FOREIGN KEY (option_id) REFERENCES dnd5e.pc_catalog_options (id) ON DELETE CASCADE,
    CONSTRAINT fk_pc_catalog_relation_target FOREIGN KEY (target_id) REFERENCES dnd5e.pc_catalog_options (id) ON DELETE SET NULL
);
