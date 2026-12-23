CREATE TABLE IF NOT EXISTS dnd5e.rules_glossary (
    kind ENUM('condition', 'status', 'action', 'skill', 'sense', 'hazard', 'itemProperty', 'itemMastery', 'term') NOT NULL,
    name VARCHAR(64) COLLATE utf8mb4_0900_as_ci NOT NULL,
    source VARCHAR(32) COLLATE utf8mb4_0900_as_ci NOT NULL,
    detail VARCHAR(64) NULL,          -- an action's time or a skill's ability
    page SMALLINT UNSIGNED NULL,
    body TEXT NOT NULL,
    import_revision VARCHAR(64) NOT NULL,
    PRIMARY KEY (kind, name, source)
) DEFAULT CHARACTER SET utf8mb4;
