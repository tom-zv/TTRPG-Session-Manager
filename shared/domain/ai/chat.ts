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
  /** The lines the reader marked in it, counted from 1. */
  lines?: { from: number; to: number };
  /** The text of those lines, cut at `MAX_AI_MARKED_TEXT`. */
  text?: string;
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
  /** The notes pinned to the chat, by path: they go with every message. */
  pinned?: string[];
  pictures?: AiPicture[];
  /**
   * The prompt of the vault that `text` uses. The words stay as typed and the agent gets the prompt's text,
   * unless it is `reviewed`: then `text` is that text itself, looked over before it was sent.
   */
  prompt?: { name: string; path: string; reviewed?: boolean };
  /** The agent was to change nothing for this message. */
  readOnly?: boolean;
}

/** The profile a chat was started with. Its note is read again when it is needed. */
export interface AiChatProfile {
  path: string;
  name: string;
  readOnly: boolean;
}

/** A model by its id, its name or a part of one. */
export interface AiWantedModel {
  spec: string;
  /** What names it, in words for the GM. */
  from: string;
}

/** Another agent that the chat goes on with from the next message. */
export interface AiNextAgent {
  providerId: string;
  choice: AiModelChoice | null;
}

/** A picture of a message. Its bytes are read from the chat by the id. */
export interface AiPicture {
  id: string;
  name: string;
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

/** What every browser of the GM hears of a chat, also of one it does not show: enough for its mark and its tab. */
export interface AiChatStatus {
  id: string;
  title: string | null;
  providerId: string;
  state: AiChatState;
}

export const MAX_AI_TITLE_LENGTH = 120;

/** The provider's own defaults, as it names them. */
export interface AiModelInfo {
  name: string;
  effort?: string;
}

export interface AiOptionChoice {
  id: string;
  label: string;
  description?: string;
}

/** One setting an agent offers for a model. The effort is drawn as signal bars. */
export type AiModelOption =
  | { id: string; label: string; kind: "effort" | "choice"; choices: AiOptionChoice[]; defaultId: string }
  | { id: string; label: string; kind: "switch"; description?: string };

export interface AiModel {
  id: string;
  name: string;
  description?: string;
  group?: string;
  /** Empty while the agent has not told them: it tells those of the model it works with. */
  options: AiModelOption[];
}

export type AiOptionValue = string | boolean;

/** What the GM wants to be answered with. An option the model does not have is dropped when it is set. */
export interface AiModelChoice {
  modelId: string;
  options: Record<string, AiOptionValue>;
}

export interface AiModelRef {
  providerId: string;
  modelId: string;
}

/** A command the agent offers after a `/` at the start of a message. */
export interface AiCommand {
  name: string;
  description: string;
  /** What to type after it. */
  hint?: string;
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
  /** Set again before each prompt. Null: the agent's own. */
  choice: AiModelChoice | null;
  usage: AiUsage | null;
  /** Fixed with the first message. */
  profile?: AiChatProfile;
  /** Named by the first message's profile or prompt, and not found before the agent told its models. */
  wantedModel?: AiWantedModel;
  /** Chosen and waiting: the next message is answered by it. */
  next?: AiNextAgent;
}

/** One change to a chat. `applyAiUpdate` applies it on the server and in every browser that watches. */
export type AiChatUpdate =
  | { type: "prompt"; message: AiUserMessage; answerId: string; title: string; at: string }
  /** Goes in front of the last message of the user. */
  | { type: "switch"; mark: AiSwitchMark }
  | { type: "working" }
  /** The GM named it. */
  | { type: "title"; title: string }
  | { type: "text" | "thinking"; text: string }
  /** What is left out stays as it is. */
  | { type: "tool"; call: Partial<AiToolCall> & { id: string } }
  | { type: "plan"; entries: AiPlanEntry[] }
  | { type: "asks"; approval: AiApproval }
  | { type: "answered"; approvalId: string }
  | { type: "model"; model: AiModelInfo }
  /** Any choice settles which model was wanted. */
  | { type: "choice"; choice: AiModelChoice | null }
  | { type: "wantedModel"; wanted: AiWantedModel | null }
  /** Null takes the waiting switch back. */
  | { type: "next"; next: AiNextAgent | null }
  /** From the message that comes with it on. What the agent before it told of model and context is gone. */
  | { type: "agent"; providerId: string; choice: AiModelChoice | null }
  | { type: "usage"; usage: AiUsage }
  /** Null when its note is gone: the chat goes on without one. */
  | { type: "profile"; profile: AiChatProfile | null }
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
export const MAX_AI_PINNED = 20;
export const MAX_AI_MARKED_TEXT = 10_000;
export const MAX_AI_PICTURES = 10;
export const MAX_AI_PICTURE_BYTES = 5 * 1024 * 1024;
export const AI_PICTURE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
