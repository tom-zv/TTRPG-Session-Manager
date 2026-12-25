-- A GM's conversation with an AI agent.
CREATE TABLE
  IF NOT EXISTS core.agent_chats (
    id CHAR(36) PRIMARY KEY,
    user_id INT NOT NULL,
    -- The part of the app it belongs to ("notes").
    area VARCHAR(20) NOT NULL,
    -- NULL until the first message.
    title VARCHAR(120) NULL,
    provider VARCHAR(20) NOT NULL,
    -- The provider's own name for the conversation, with which its program goes on after a restart.
    provider_session_id VARCHAR(200) NULL,
    -- { model, usage } as the provider told them last.
    details JSON NULL,
    created_at TIMESTAMP(3) NOT NULL,
    updated_at TIMESTAMP(3) NOT NULL,
    KEY idx_agent_chats_recent (user_id, area, updated_at),
    CONSTRAINT fk_agent_chats_user FOREIGN KEY (user_id) REFERENCES core.users (id) ON DELETE CASCADE
  );

CREATE TABLE
  IF NOT EXISTS core.agent_messages (
    chat_id CHAR(36) NOT NULL,
    -- Order in the chat, with gaps.
    position INT UNSIGNED NOT NULL,
    -- Made by the browser for a prompt. Unique, so a prompt sent twice is kept and run once.
    id CHAR(36) NOT NULL,
    role ENUM('user', 'answer', 'switch') NOT NULL,
    -- The rest of the message (shared/domain/ai/chat.ts).
    content JSON NOT NULL,
    PRIMARY KEY (chat_id, position),
    UNIQUE KEY uq_agent_messages_id (id),
    CONSTRAINT fk_agent_messages_chat FOREIGN KEY (chat_id) REFERENCES core.agent_chats (id) ON DELETE CASCADE
  );

-- What an answer changed in the notes. Undo depends on this table alone.
CREATE TABLE
  IF NOT EXISTS core.agent_changes (
    -- In the order they were found; undone the other way round.
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    answer_id CHAR(36) NOT NULL,
    -- The vault the path is of (NoteTreeDTO.vaultId).
    vault_id CHAR(64) NOT NULL,
    path VARCHAR(1024) NOT NULL,
    kind ENUM('changed', 'new', 'deleted') NOT NULL,
    -- draft: the agent named the note and nothing was seen to change yet. edited: an Undo found another
    -- text than the agent left. lost: a text is too large or no text, so it was not kept.
    state ENUM('draft', 'open', 'undone', 'kept', 'edited', 'lost') NOT NULL,
    -- The files' exact bytes. NULL where there was no note, or its text was not kept.
    before_text MEDIUMBLOB NULL,
    after_text MEDIUMBLOB NULL,
    -- sha256 of the file the agent left. NULL for a deleted note, and when that is not known.
    after_hash CHAR(64) NULL,
    added INT UNSIGNED NOT NULL,
    removed INT UNSIGNED NOT NULL,
    KEY idx_agent_changes_answer (answer_id),
    CONSTRAINT fk_agent_changes_answer FOREIGN KEY (answer_id) REFERENCES core.agent_messages (id) ON DELETE CASCADE
  );

-- What each agent's program told last of its models, options and commands, so that a chat without a session can show them.
CREATE TABLE
  IF NOT EXISTS core.agent_catalogs (
    provider VARCHAR(20) PRIMARY KEY,
    -- ai/catalog/catalogStore.ts
    content JSON NOT NULL,
    updated_at TIMESTAMP(3) NOT NULL
  );

-- Pictures of the messages of a chat. They are read only through the AI's own route.
CREATE TABLE
  IF NOT EXISTS core.agent_images (
    id CHAR(36) PRIMARY KEY,
    chat_id CHAR(36) NOT NULL,
    -- What the first bytes say it is.
    mime VARCHAR(20) NOT NULL,
    name VARCHAR(200) NOT NULL,
    data MEDIUMBLOB NOT NULL,
    -- Part of a message. One that no message took within a day is removed.
    is_sent BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP(3) NOT NULL,
    KEY idx_agent_images_unsent (is_sent, created_at),
    CONSTRAINT fk_agent_images_chat FOREIGN KEY (chat_id) REFERENCES core.agent_chats (id) ON DELETE CASCADE
  );
