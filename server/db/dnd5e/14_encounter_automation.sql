-- Absence means revision zero with the system defaults. Live encounters keep their own settings.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_automation (
    campaign_id INT PRIMARY KEY,
    revision INT UNSIGNED NOT NULL,
    automation JSON NOT NULL,
    FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
);
