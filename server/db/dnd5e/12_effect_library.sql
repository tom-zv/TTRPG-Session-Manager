-- A personal preset belongs to one user. A catalog preset has no owner and may have
-- an immutable import key. Names and source candidates are deliberately not unique.
CREATE TABLE IF NOT EXISTS dnd5e.effects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_id INT NULL,
    derived_from_id INT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    -- Includes ordered source links (opaque candidate IDs and reviewed disambiguators).
    preset JSON NOT NULL,
    import_key VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NULL UNIQUE,
    import_revision VARCHAR(128) NULL,
    official JSON NULL,
    locally_edited BOOLEAN NOT NULL DEFAULT FALSE,
    -- Server-only provenance, including installation-specific source bindings.
    metadata JSON NOT NULL,
    availability ENUM('all','listed') NOT NULL DEFAULT 'all',
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMP NULL,
    FOREIGN KEY (owner_id) REFERENCES core.users (id) ON DELETE CASCADE,
    FOREIGN KEY (derived_from_id) REFERENCES dnd5e.effects (id) ON DELETE SET NULL,
    CHECK (owner_id IS NULL OR (availability = 'listed' AND import_key IS NULL))
);

-- Catalog: listed campaigns or overrides to the library default.
-- Homebrew: the campaigns a GM shared it with. An empty list leaves it to its maker and the GMs.
CREATE TABLE IF NOT EXISTS dnd5e.effect_campaigns (
    effect_id INT NOT NULL,
    campaign_id INT NOT NULL,
    is_hidden BOOLEAN NOT NULL,
    PRIMARY KEY (effect_id, campaign_id),
    FOREIGN KEY (effect_id) REFERENCES dnd5e.effects (id) ON DELETE CASCADE,
    FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
);

-- Effects a GM gave a player character. Whoever runs the character reads the effect, also a hidden one,
-- and it is listed for the character with or without a matching source.
CREATE TABLE IF NOT EXISTS dnd5e.effect_characters (
    effect_id INT NOT NULL,
    entity_id INT NOT NULL,
    PRIMARY KEY (effect_id, entity_id),
    FOREIGN KEY (effect_id) REFERENCES dnd5e.effects (id) ON DELETE CASCADE,
    FOREIGN KEY (entity_id) REFERENCES dnd5e.entities (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS dnd5e.effect_choices (
    user_id INT NOT NULL,
    campaign_id INT NOT NULL,
    entity_id INT NOT NULL,
    effect_id INT NOT NULL,
    settings JSON NOT NULL,
    PRIMARY KEY (user_id, campaign_id, entity_id, effect_id),
    FOREIGN KEY (user_id) REFERENCES core.users (id) ON DELETE CASCADE,
    FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE,
    FOREIGN KEY (entity_id) REFERENCES dnd5e.entities (id) ON DELETE CASCADE,
    FOREIGN KEY (effect_id) REFERENCES dnd5e.effects (id) ON DELETE CASCADE
);
