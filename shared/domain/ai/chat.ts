/** The chat as both sides see it. Nothing here comes from a provider's protocol: the server translates. */

export type AiAreaId = "notes";

// ===== Messages =====

export type AiToolKind = "read" | "edit" | "delete" | "move" | "search" | "run" | "think" | "fetch" | "other";

export interface AiDiff {
  /** Relative to the area's folder when it lies in it. */
  path: string;
  /** Null for a new file. */
  before: string | null;
  after: string;
}

export interface AiToolCall {
  id: string;
  kind: AiToolKind;
  title: string;
  state: "waiting" | "running" | "done" | "failed";
  command?: string;
  places?: { path: string; line?: number }[];
  diffs?: AiDiff[];
  output?: string;
}

/** A note sent along by its path; the agent reads the file. */
export interface AiNoteContext {
  path: string;
}

export interface AiPlanEntry {
  text: string;
  state: "waiting" | "running" | "done";
}

export type AiMessagePart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; call: AiToolCall };

export interface AiUserMessage {
  /** Made by the client, so the same prompt sent twice is known. */
  id: string;
  role: "user";
  text: string;
  activeNote?: AiNoteContext;
}

export type AiOutcome = "done" | "stopped" | "interrupted" | "failed";

/** A note an answer changed, whatever wrote it. The texts are asked for by the id. */
export interface AiNoteChange {
  /** Rises with time: of two changes to one note the higher one is undone first. */
  id: number;
  path: string;
  kind: "changed" | "new" | "deleted";
  /**
   * `edited`: the note is not as the agent left it, so Undo wrote nothing. `lost`: a text of it is too
   * large or no text, so it was not kept.
   */
  state: "open" | "undone" | "kept" | "edited" | "lost";
  /** Lines. */
  added: number;
  removed: number;
}

export interface AiAnswer {
  id: string;
  role: "answer";
  parts: AiMessagePart[];
  state: "running" | AiOutcome;
  /** Known once it is over. */
  changes?: AiNoteChange[];
  /** The server ended in the middle of it, or the notes could not be read at the end: more may have changed. */
  isMissingChanges?: boolean;
  plan?: AiPlanEntry[];
  /** What went wrong and what to do about it. */
  notice?: AiNotice;
}

/** From here on another session of the agent answers. */
export interface AiSwitchMark {
  id: string;
  role: "switch";
  label: string;
  /** The conversation so far was given to it as a text. */
  carried: boolean;
}

export type AiMessage = AiUserMessage | AiAnswer | AiSwitchMark;

/** A card above the input. */
export interface AiNotice {
  title: string;
  message: string;
  /** A command to run on the PC. */
  command?: string;
  /** The last lines the agent's program wrote about it. */
  detail?: string;
  tone: "error" | "info";
  /** Offers to send the last message again. */
  canRetry?: boolean;
}

// ===== Chats =====

export interface AiApproval {
  id: string;
  title: string;
  kind: AiToolKind;
  command?: string;
  diffs?: AiDiff[];
  choices: { id: string; label: string; kind: "always" | "once" | "no" | "never" }[];
}

export type AiChatState = "idle" | "connecting" | "working" | "asking" | "failed";

export interface AiChatSummary {
  id: string;
  /** Null until the first message. */
  title: string | null;
  providerId: string;
  /** ISO time. */
  updatedAt: string;
}

/** The provider's own defaults, as it names them. */
export interface AiModelInfo {
  name: string;
  effort?: string;
}

export interface AiUsage {
  used: number;
  size: number;
}

export interface AiChat extends AiChatSummary {
  state: AiChatState;
  messages: AiMessage[];
  /** The first is shown, the rest wait behind it. */
  approvals: AiApproval[];
  model: AiModelInfo | null;
  usage: AiUsage | null;
}

/** One change to a chat. `applyAiUpdate` applies it on the server and in every browser that watches. */
export type AiChatUpdate =
  | { type: "prompt"; message: AiUserMessage; answerId: string; title: string; at: string }
  /** Goes in front of the last message of the user. */
  | { type: "switch"; mark: AiSwitchMark }
  | { type: "working" }
  | { type: "text" | "thinking"; text: string }
  /** What is left out stays as it is. */
  | { type: "tool"; call: Partial<AiToolCall> & { id: string } }
  | { type: "plan"; entries: AiPlanEntry[] }
  | { type: "asks"; approval: AiApproval }
  | { type: "answered"; approvalId: string }
  | { type: "model"; model: AiModelInfo }
  | { type: "usage"; usage: AiUsage }
  /** All changes of an answer as they are now, also long after its end. */
  | { type: "changes"; answerId: string; changes: AiNoteChange[]; isMissingChanges?: boolean }
  | { type: "end"; outcome: AiOutcome; notice?: AiNotice };

/** A chat and the number of the last update in it. `run` changes when the server counts anew. */
export interface AiChatSnapshot {
  run: string;
  number: number;
  chat: AiChat;
}

export interface AiNumberedUpdate {
  chatId: string;
  run: string;
  number: number;
  update: AiChatUpdate;
}

export const MAX_AI_PROMPT_LENGTH = 50_000;
