-- The encounter a campaign's players are shown: the one whose combat the GM last started there,
-- kept after combat ends until the next start replaces it or it is reset or deleted. No row means
-- the players are waiting. Written in the same transaction as the start or reset snapshot.
CREATE TABLE
  IF NOT EXISTS core.campaign_current_encounters (
    campaign_id INT PRIMARY KEY,
    encounter_id INT NOT NULL,
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_campaign_current_encounters_encounter (encounter_id),
    CONSTRAINT fk_campaign_current_encounters_campaign FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id) ON DELETE CASCADE,
    CONSTRAINT fk_campaign_current_encounters_encounter FOREIGN KEY (encounter_id) REFERENCES core.encounters (id) ON DELETE CASCADE
  );
