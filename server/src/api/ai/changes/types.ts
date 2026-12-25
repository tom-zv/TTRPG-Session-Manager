import type { AiNoteChange } from "shared/domain/ai/chat.js";

export interface AgentChangeDB {
  id: number;
  answer_id: string;
  vault_id: string;
  path: string;
  kind: AiNoteChange["kind"];
  state: AiNoteChange["state"] | "draft";
  before_text: Buffer | null;
  after_text: Buffer | null;
  after_hash: string | null;
  added: number;
  removed: number;
}

/** Without the texts, which can be large. */
export type AgentChangeRow = Omit<AgentChangeDB, "vault_id" | "before_text" | "after_text" | "after_hash">;
