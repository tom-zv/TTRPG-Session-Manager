-- A campaign is one table of players: a long campaign, a one-shot or a separate group. Every
-- encounter belongs to exactly one campaign. The GM role is installation-wide (core.users.is_gm):
-- any GM administers every campaign and is never a member row. A player reaches a campaign only
-- through a row in campaign_members. Archiving keeps every row that refers to the campaign (roster,
-- party, encounters, catalog choices, Drive link) and only clears its current encounter.
CREATE TABLE
  IF NOT EXISTS core.campaigns (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    description TEXT,
    drive_url VARCHAR(2048) NULL COMMENT 'Optional shared Google Drive folder link; Drive decides who can open it',
    archived_at TIMESTAMP NULL DEFAULT NULL COMMENT 'Set while archived: hidden from players and refused by campaign reads and joins; restoring clears it',
    created_by INT NULL COMMENT 'The GM who created it; informational, grants nothing',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_campaigns_created_by FOREIGN KEY (created_by) REFERENCES core.users (id) ON DELETE SET NULL
  );

-- Which registered players belong to a campaign. Admission only: which entities a player controls
-- stays in core.user_entities.
CREATE TABLE
  IF NOT EXISTS core.campaign_members (
    campaign_id INT NOT NULL,
    user_id INT NOT NULL,
    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (campaign_id, user_id),
    KEY idx_campaign_members_user (user_id),
    CONSTRAINT fk_campaign_members_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE,
    CONSTRAINT fk_campaign_members_user FOREIGN KEY (user_id) REFERENCES core.users (id) ON DELETE CASCADE
  );

-- The campaign's party: the player characters "Add party" puts in its encounters and its players
-- open in My Characters. Independent of the roster: which accounts run a PC stays in
-- core.user_entities, and a party PC whose controller is not a member is shown to nobody. Only a
-- player character (dnd5e role 'pc') is added; reads skip a row whose entity has since changed role,
-- and it counts again if the role changes back.
CREATE TABLE
  IF NOT EXISTS core.campaign_party (
    campaign_id INT NOT NULL,
    entity_id INT NOT NULL,
    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (campaign_id, entity_id),
    KEY idx_campaign_party_entity (entity_id),
    CONSTRAINT fk_campaign_party_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE,
    CONSTRAINT fk_campaign_party_entity FOREIGN KEY (entity_id) REFERENCES core.entities (id) ON DELETE CASCADE
  );

-- An 'all' entity's per-campaign visibility overrides, or a 'listed' entity's campaigns with their
-- visibility (see core.entities). Imports and template edits never write these rows.
CREATE TABLE
  IF NOT EXISTS core.entity_campaigns (
    entity_id INT NOT NULL,
    campaign_id INT NOT NULL,
    is_hidden TINYINT(1) NOT NULL,
    PRIMARY KEY (entity_id, campaign_id),
    KEY idx_entity_campaigns_campaign (campaign_id),
    CONSTRAINT fk_entity_campaigns_entity FOREIGN KEY (entity_id) REFERENCES core.entities (id) ON DELETE CASCADE,
    CONSTRAINT fk_entity_campaigns_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE
  );
