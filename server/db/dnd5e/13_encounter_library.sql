-- A null campaign is a global definition. References inside the configuration
-- are resolved in that scope on every use, independently of any live encounter.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_compositions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    campaign_id INT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1,
    definition JSON NOT NULL,
    FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
);

-- Keep private text separate from encounter details, activity and snapshots.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_notes (
    encounter_id INT PRIMARY KEY,
    revision INT UNSIGNED NOT NULL,
    body MEDIUMTEXT NOT NULL,
    FOREIGN KEY (encounter_id) REFERENCES core.encounters (id) ON DELETE CASCADE
);
