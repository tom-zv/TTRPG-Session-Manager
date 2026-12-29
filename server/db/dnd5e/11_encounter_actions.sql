-- Only the current generation survives. Reset replaces this row, including for an empty run.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_action_runs (
    encounter_id INT NOT NULL,
    run_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    latest_version INT NOT NULL DEFAULT 0,
    PRIMARY KEY (encounter_id),
    UNIQUE KEY uq_action_run (encounter_id, run_id),
    CONSTRAINT fk_action_run_encounter
        FOREIGN KEY (encounter_id) REFERENCES core.encounters (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The operation UUID is the action ID. Reusable request IDs are only metadata in the payload.
-- Reversals append their own outcomes and update only the target's effective state and backlink.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_actions (
    encounter_id INT NOT NULL,
    run_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    operation_version INT NOT NULL,
    operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    actor_user_id INT NULL,
    payload JSON NOT NULL,
    is_effective TINYINT(1) NOT NULL DEFAULT 1,
    last_reversal_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    PRIMARY KEY (encounter_id, run_id, operation_version),
    UNIQUE KEY uq_action_operation (operation_id),
    CONSTRAINT fk_action_run
        FOREIGN KEY (encounter_id, run_id) REFERENCES dnd5e.encounter_action_runs (encounter_id, run_id) ON DELETE CASCADE,
    CONSTRAINT fk_action_actor
        FOREIGN KEY (actor_user_id) REFERENCES core.users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The two seats share a revision, never a board operation until the GM applies it.
-- Keep closed IDs through Undo. Reset retires them with their run.
CREATE TABLE IF NOT EXISTS dnd5e.encounter_action_proposals (
    encounter_id INT NOT NULL,
    run_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    use_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    requester_id INT NOT NULL,
    revision INT UNSIGNED NOT NULL,
    status ENUM('pending','returned','withdrawn','applied') NOT NULL,
    payload JSON NOT NULL,
    PRIMARY KEY (encounter_id, run_id, use_id),
    CONSTRAINT fk_action_proposal_run
        FOREIGN KEY (encounter_id, run_id)
        REFERENCES dnd5e.encounter_action_runs (encounter_id, run_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
