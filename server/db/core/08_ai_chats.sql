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
