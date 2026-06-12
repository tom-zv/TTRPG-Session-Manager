-- Campaigns: an entity with availability 'all' is in every campaign; its is_hidden is the library
-- default, which a core.entity_campaigns row may override per campaign. A 'listed' entity is in
-- exactly the campaigns its entity_campaigns rows name, each with its own visibility. Players browse
-- only the visible ones; encounters, My Characters and inventories do not consult these columns.
CREATE TABLE
  IF NOT EXISTS core.entities (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    image_url VARCHAR(256),
    -- 'all': every campaign. 'listed': only the campaigns in entity_campaigns (at least one); the GM can change the list.
    availability ENUM('all','listed') NOT NULL DEFAULT 'all',
    is_hidden TINYINT(1) NOT NULL DEFAULT 0,  -- hidden from players ('all': the library default; 'listed': the default for a campaign added later)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

CREATE TABLE
  IF NOT EXISTS core.user_entities (
    user_id INT NOT NULL,
    entity_id INT NOT NULL,
    PRIMARY KEY (user_id, entity_id),
    CONSTRAINT fk_user_entities_user_id FOREIGN KEY (user_id) REFERENCES core.users (id) ON DELETE CASCADE,
    CONSTRAINT fk_user_entities_entity_id FOREIGN KEY (entity_id) REFERENCES core.entities (id) ON DELETE CASCADE
  );
