-- Spells, imported from 5etools (source 'XPHB', ...) or made in the app (source 'homebrew').
-- Monsters keep a spell's name and source next to its id (dnd5e.entity_spells), and text holds inline
-- {@spell Name|SRC} tags, so either side can be imported first. The app soft-deletes spells
-- (deleted_at) and never hard-deletes them, so stored ids stay valid.
CREATE TABLE IF NOT EXISTS dnd5e.spells (
    id INT AUTO_INCREMENT PRIMARY KEY,
    -- Immutable import identity 'lower(name)|lower(source)', NULL for homebrew. Renames never change it.
    import_key VARCHAR(192) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    name VARCHAR(64) NOT NULL,
    source VARCHAR(16) NOT NULL DEFAULT 'homebrew',
    page SMALLINT NULL,
    level TINYINT NOT NULL,                     -- 0 = cantrip
    school VARCHAR(64) NOT NULL,                -- a 'spellSchool' code in vocabulary_terms
    ritual TINYINT(1) NOT NULL DEFAULT 0,
    concentration TINYINT(1) NOT NULL DEFAULT 0,
    casting_time VARCHAR(64) NOT NULL,          -- display: '1 action', '1 bonus action', '10 minutes'
    casting_unit ENUM('action','bonus action','reaction','minute','hour') NOT NULL,  -- for filtering
    casting_trigger VARCHAR(512) NULL,          -- reactions and some bonus actions: 'which you take when...'
    range_text VARCHAR(64) NOT NULL,            -- 'Self', 'Touch', '150 feet', 'Self (15-foot cone)'
    range_feet INT NULL,                        -- for sorting; NULL for self, touch, sight, unlimited, special
    comp_v TINYINT(1) NOT NULL DEFAULT 0,
    comp_s TINYINT(1) NOT NULL DEFAULT 0,
    comp_m TINYINT(1) NOT NULL DEFAULT 0,
    material VARCHAR(512) NULL,
    material_cost_cp INT NULL,
    material_consumed TINYINT(1) NOT NULL DEFAULT 0,
    duration VARCHAR(64) NOT NULL,              -- 'Instantaneous', 'Concentration, up to 1 minute', 'Until dispelled'
    description TEXT NOT NULL,                  -- rich text: blank-line blocks, **Lead-in.**, '- ' lists, '| a | b |' tables, {@spell} tags
    higher_levels TEXT NULL,                    -- same format; heading depends on level (cantrip upgrade / higher-level slot)
    -- What a cast does and leaves (shared SpellCast). An import, reset or edit replaces it.
    cast_rules JSON NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,   -- advances on every content change, so a reviewed cast notices an edit
    -- Import provenance. Every import refreshes the first two, also when it leaves the live columns alone.
    official JSON NULL,                            -- the spell as last imported, as a SpellInput; restored by a reset
    import_revision VARCHAR(64) NULL,              -- upstream commit SHA (or input hash) of that import
    locally_edited TINYINT(1) NOT NULL DEFAULT 0,  -- edited or made in the app; imports keep its live columns unless --force
    deleted_at TIMESTAMP NULL,                     -- soft deletion; a re-import never resurrects the row
    derived_from_id INT NULL,                      -- the spell this one was duplicated from
    -- 'all': every campaign. 'listed': only the campaigns in spell_campaigns (at least one); the GM can change the list.
    availability ENUM('all','listed') NOT NULL DEFAULT 'all',
    is_hidden TINYINT(1) NOT NULL DEFAULT 0,       -- hidden from players ('all': the library default; 'listed': the default for a campaign added later)
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_spells_import_key (import_key),
    -- One live spell per name and source; a deleted spell does not reserve its name.
    UNIQUE KEY uq_spells_live_name_source ((IF(deleted_at IS NULL, name, NULL)), source),
    INDEX idx_spells_name_source (name, source),
    INDEX idx_spells_level (level),
    CONSTRAINT chk_spells_cast_rules CHECK (JSON_TYPE(cast_rules) = 'OBJECT' AND JSON_TYPE(JSON_EXTRACT(cast_rules, '$.steps')) <=> 'ARRAY'),
    CONSTRAINT fk_spells_derived_from FOREIGN KEY (derived_from_id) REFERENCES dnd5e.spells (id) ON DELETE SET NULL
);

-- Filterable lists per spell: classes, damage types, saving throws, inflicted conditions, attack kind, aliases.
-- Damage, save, condition and attack rows hold what cast_rules says and what a person added.
CREATE TABLE IF NOT EXISTS dnd5e.spell_tags (
    spell_id INT NOT NULL,
    tag_type ENUM('class','damage','save','condition','attack','alias') NOT NULL,
    tag VARCHAR(64) NOT NULL,
    PRIMARY KEY (spell_id, tag_type, tag),
    INDEX idx_spell_tags_tag (tag_type, tag),
    CONSTRAINT fk_spell_tags_spell FOREIGN KEY (spell_id) REFERENCES dnd5e.spells (id) ON DELETE CASCADE
);

-- An 'all' spell's per-campaign visibility overrides, or a 'listed' spell's campaigns with their
-- visibility. Imports and edits never write these rows.
CREATE TABLE IF NOT EXISTS dnd5e.spell_campaigns (
    spell_id INT NOT NULL,
    campaign_id INT NOT NULL,
    is_hidden TINYINT(1) NOT NULL,
    PRIMARY KEY (spell_id, campaign_id),
    INDEX idx_spell_campaigns_campaign (campaign_id),
    CONSTRAINT fk_spell_campaigns_spell FOREIGN KEY (spell_id) REFERENCES dnd5e.spells (id) ON DELETE CASCADE,
    CONSTRAINT fk_spell_campaigns_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
);

-- The tables below reference pc_catalog_options, which 07_pc_catalog.sql creates later.
SET @spells_fk_checks = @@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS = 0;

-- A class's or subclass's spell list, by catalog option. The 'class' tags above stay for names
-- without an option.
CREATE TABLE IF NOT EXISTS dnd5e.spell_list_entries (
    spell_id INT NOT NULL,
    option_id INT NOT NULL,
    PRIMARY KEY (spell_id, option_id),
    INDEX idx_spell_list_entries_option (option_id),
    CONSTRAINT fk_spell_list_entries_spell FOREIGN KEY (spell_id) REFERENCES dnd5e.spells (id) ON DELETE CASCADE,
    CONSTRAINT fk_spell_list_entries_option FOREIGN KEY (option_id) REFERENCES dnd5e.pc_catalog_options (id) ON DELETE CASCADE
);

-- The lists upstream puts a spell on, by the option's import key. A row becomes an entry once, when
-- both sides are imported (linked = 1), so an entry the GM then removes stays removed.
CREATE TABLE IF NOT EXISTS dnd5e.spell_list_imports (
    spell_id INT NOT NULL,
    option_key VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    linked TINYINT(1) NOT NULL DEFAULT 0,
    PRIMARY KEY (spell_id, option_key),
    CONSTRAINT fk_spell_list_imports_spell FOREIGN KEY (spell_id) REFERENCES dnd5e.spells (id) ON DELETE CASCADE
);

SET FOREIGN_KEY_CHECKS = @spells_fk_checks;
