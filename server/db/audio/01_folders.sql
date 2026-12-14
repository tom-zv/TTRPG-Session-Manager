CREATE TABLE
  IF NOT EXISTS audio.folders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    -- One directory name, compared like the Linux host's disk compares names (case-sensitive).
    name VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    parent_id INT,
    folder_type ENUM ('music', 'sfx', 'ambience', 'root', 'any') NOT NULL DEFAULT 'any',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_folders_parent_name (parent_id, name),
    CONSTRAINT fk_folders_parent_id FOREIGN KEY (parent_id) REFERENCES audio.folders (id) ON DELETE CASCADE
  );