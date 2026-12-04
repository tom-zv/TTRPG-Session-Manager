CREATE TABLE IF NOT EXISTS dnd5e.pc_catalog_options (
    id INT AUTO_INCREMENT PRIMARY KEY,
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
    campaign_id INT NULL,
    is_hidden TINYINT(1) NOT NULL DEFAULT 0,
    upstream JSON NULL,
    import_revision VARCHAR(64) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_pc_catalog_import_key (import_key),
    INDEX idx_pc_catalog_name (name, id),
    INDEX idx_pc_catalog_kind_name (kind, name, id),
    INDEX idx_pc_catalog_source (source),
    INDEX idx_pc_catalog_scope (campaign_id, is_hidden),
    CONSTRAINT fk_pc_catalog_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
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
