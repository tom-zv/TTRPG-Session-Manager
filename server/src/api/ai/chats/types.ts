export interface AgentChatDB {
  id: string;
  user_id: number;
  area: string;
  title: string | null;
  provider: string;
  provider_session_id: string | null;
  details: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface AgentMessageDB {
  position: number;
  id: string;
  role: "user" | "answer" | "switch";
  content: unknown;
}
