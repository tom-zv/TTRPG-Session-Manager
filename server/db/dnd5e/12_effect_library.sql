-- What a table made itself. An effect belongs to who made it. Names and source links are deliberately not unique.
CREATE TABLE IF NOT EXISTS dnd5e.effects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_id INT NOT NULL,
    derived_from_id INT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    -- Includes ordered source links to records of this installation.
    preset JSON NOT NULL,
    deleted_at TIMESTAMP NULL,
    FOREIGN KEY (owner_id) REFERENCES core.users (id) ON DELETE CASCADE,
    FOREIGN KEY (derived_from_id) REFERENCES dnd5e.effects (id) ON DELETE SET NULL
);

-- The campaigns a GM shared it with. Without any it is left to its maker and the GMs.
CREATE TABLE IF NOT EXISTS dnd5e.effect_campaigns (
    effect_id INT NOT NULL,
    campaign_id INT NOT NULL,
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
