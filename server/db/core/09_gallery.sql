-- Files are immutable. Moving an image changes only its album reference.
CREATE TABLE IF NOT EXISTS core.gallery_assets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  storage_key CHAR(36) NOT NULL UNIQUE,
  digest CHAR(64) NOT NULL,
  mime VARCHAR(24) NOT NULL,
  byte_count INT NOT NULL,
  width INT NOT NULL,
  height INT NOT NULL,
  derivative_version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (campaign_id, id),
  UNIQUE (campaign_id, digest),
  FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id)
);

CREATE TABLE IF NOT EXISTS core.gallery_albums (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  parent_id INT,
  parent_key INT GENERATED ALWAYS AS (IFNULL(parent_id, 0)) STORED,
  name VARCHAR(100) NOT NULL,
  revision INT NOT NULL DEFAULT 1,
  UNIQUE (campaign_id, id),
  UNIQUE (campaign_id, parent_key, name),
  FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id),
  FOREIGN KEY (campaign_id, parent_id) REFERENCES core.gallery_albums (campaign_id, id)
);

-- Only the original occupies slot 1. Explicit copies have independent access and metadata.
CREATE TABLE IF NOT EXISTS core.gallery_images (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  asset_id INT NOT NULL,
  canonical_slot TINYINT DEFAULT 1,
  album_id INT,
  title VARCHAR(160),
  tags JSON NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  revision INT NOT NULL DEFAULT 1,
  generation INT NOT NULL DEFAULT 1,
  gm_id INT NOT NULL,
  copy_source INT,
  request_id CHAR(36),
  UNIQUE (campaign_id, id),
  UNIQUE (campaign_id, asset_id, canonical_slot),
  UNIQUE (campaign_id, gm_id, request_id),
  FOREIGN KEY (gm_id) REFERENCES core.users (id),
  FOREIGN KEY (campaign_id, asset_id) REFERENCES core.gallery_assets (campaign_id, id),
  FOREIGN KEY (campaign_id, album_id) REFERENCES core.gallery_albums (campaign_id, id),
  FOREIGN KEY (campaign_id, copy_source) REFERENCES core.gallery_images (campaign_id, id)
);

CREATE TABLE IF NOT EXISTS core.gallery_sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  name VARCHAR(100) NOT NULL,
  revision INT NOT NULL DEFAULT 1,
  UNIQUE (campaign_id, id),
  FOREIGN KEY (campaign_id) REFERENCES core.campaigns (id)
);

-- A share grants access only within the image's current generation.
CREATE TABLE IF NOT EXISTS core.gallery_shares (
  id INT AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT NOT NULL,
  image_id INT NOT NULL,
  generation INT NOT NULL,
  gm_id INT NOT NULL,
  request_id CHAR(36) NOT NULL,
  request_digest CHAR(64) NOT NULL,
  image_revision INT NOT NULL,
  audience ENUM('party','private') NOT NULL,
  mode ENUM('open','notify','quiet') NOT NULL,
  shared_at BIGINT NOT NULL COMMENT 'UTC epoch milliseconds',
  local_day DATE NOT NULL,
  session_id INT,
  UNIQUE (campaign_id, id),
  UNIQUE (campaign_id, gm_id, request_id),
  UNIQUE (campaign_id, image_id, id),
  KEY (campaign_id, image_id, generation, id),
  KEY (campaign_id, local_day),
  FOREIGN KEY (campaign_id, image_id) REFERENCES core.gallery_images (campaign_id, id),
  FOREIGN KEY (campaign_id, session_id) REFERENCES core.gallery_sessions (campaign_id, id),
  FOREIGN KEY (gm_id) REFERENCES core.users (id)
);

CREATE TABLE IF NOT EXISTS core.gallery_share_recipients (
  campaign_id INT NOT NULL,
  share_id INT NOT NULL,
  user_id INT NOT NULL,
  PRIMARY KEY (campaign_id, share_id, user_id),
  KEY (campaign_id, user_id, share_id),
  FOREIGN KEY (campaign_id, share_id) REFERENCES core.gallery_shares (campaign_id, id),
  FOREIGN KEY (user_id) REFERENCES core.users (id)
);

CREATE TABLE IF NOT EXISTS core.gallery_unread (
  campaign_id INT NOT NULL,
  user_id INT NOT NULL,
  image_id INT NOT NULL,
  share_id INT NOT NULL,
  PRIMARY KEY (campaign_id, user_id, image_id),
  FOREIGN KEY (campaign_id, user_id) REFERENCES core.campaign_members (campaign_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (campaign_id, image_id, share_id) REFERENCES core.gallery_shares (campaign_id, image_id, id)
);
