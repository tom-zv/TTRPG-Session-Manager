-- The AI lock of a GM, set up only on the PC (npm run ai:lock -- setup). No row: AI stays shut.
-- The tries here are those of browsers without a trusted device; each device counts its own.
CREATE TABLE
  IF NOT EXISTS core.ai_locks (
    user_id INT PRIMARY KEY,
    password_hash VARCHAR(128) NOT NULL,
    -- Key of the authenticator app (RFC 6238).
    code_secret VARBINARY(32) NOT NULL,
    -- The 30-second step of the last accepted code. Only a later one is accepted.
    last_code_step INT UNSIGNED NOT NULL,
    -- Wrong tries since the last right one.
    failed_tries INT UNSIGNED NOT NULL DEFAULT 0,
    closed_until TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ai_locks_user FOREIGN KEY (user_id) REFERENCES core.users (id) ON DELETE CASCADE
  );

-- A browser that gave the password and a code. It holds a random secret in a cookie.
CREATE TABLE
  IF NOT EXISTS core.ai_devices (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    -- sha256 hex of the secret.
    secret_hash CHAR(64) NOT NULL,
    label VARCHAR(80) NOT NULL,
    failed_tries INT UNSIGNED NOT NULL DEFAULT 0,
    closed_until TIMESTAMP NULL,
    added_at TIMESTAMP NOT NULL,
    last_used_at TIMESTAMP NOT NULL,
    trusted_until TIMESTAMP NOT NULL,
    UNIQUE KEY uq_ai_devices_secret (secret_hash),
    CONSTRAINT fk_ai_devices_lock FOREIGN KEY (user_id) REFERENCES core.ai_locks (user_id) ON DELETE CASCADE
  );

-- One session unlocked on one device. Ending the session, the device or the lock ends it.
CREATE TABLE
  IF NOT EXISTS core.ai_unlocks (
    session_token VARCHAR(64) PRIMARY KEY,
    device_id INT NOT NULL,
    unlocked_until TIMESTAMP NOT NULL,
    CONSTRAINT fk_ai_unlocks_session FOREIGN KEY (session_token) REFERENCES core.sessions (token) ON DELETE CASCADE,
    CONSTRAINT fk_ai_unlocks_device FOREIGN KEY (device_id) REFERENCES core.ai_devices (id) ON DELETE CASCADE
  );
