import type { AiChatUpdate, AiCommand, AiModel, AiModelInfo, AiModelOption, AiOptionValue } from "shared/domain/ai/chat.js";

/** Why an agent did not do what it was asked. */
export type AgentFailure =
  /** Its program is not there or cannot be started. */
  | "missing"
  | "signedOut"
  /** The provider no longer has the session. */
  | "sessionGone"
  | "crashed"
  /** It did not answer in time. */
  | "silent"
  /** The agent refused with words of its own. */
  | "refused";

export class AgentError extends Error {
  constructor(readonly failure: AgentFailure, message: string, /** What its program wrote last. */ readonly detail?: string) {
    super(message);
    this.name = "AgentError";
  }
}

export interface AgentSessionRequest {
  /** Absolute. The agent works in this folder and paths in it are told relative to it. */
  folder: string;
  /** Standing instructions, on top of the agent's own. */
  instructions: readonly string[];
}

export interface AgentSession {
  id: string;
  model: AiModelInfo | null;
}

/** What a session offers and how it stands. */
export interface AgentSettings {
  info: AiModelInfo | null;
  /** The id with which the model is set; null when the agent offers none. */
  modelOptionId: string | null;
  modelId: string | null;
  models: Omit<AiModel, "options">[];
  /** Those of the current model, without the mode. */
  options: AiModelOption[];
  values: Record<string, AiOptionValue>;
}

/** What a program told of itself; each part replaces what was known of it. */
export interface AgentLearned {
  models?: Omit<AiModel, "options">[];
  options?: { modelId: string; options: AiModelOption[] };
  commands?: AiCommand[];
  takesPictures?: boolean;
}

/** A picture of a prompt, its bytes as base64. */
export interface AgentPicture {
  mimeType: string;
  data: string;
}

/** What an agent tells during a turn. */
export type AgentUpdate = Extract<AiChatUpdate, { type: "text" | "thinking" | "tool" | "plan" | "asks" | "model" | "usage" }>;

/** How a turn ended that did not fail. `limit` and `declined` are ends the agent did not choose; `quit` when it broke off by itself. */
export type AgentTurnEnd = "done" | "stopped" | "limit" | "declined" | "quit";

/** One provider's agent. Its program starts when it is needed and ends when nobody used it for a while. */
export interface AgentRuntime {
  open(request: AgentSessionRequest): Promise<AgentSession>;
  /** Goes on with a session of an earlier process. Fails with `sessionGone` when the provider has forgotten it. */
  resume(sessionId: string, request: AgentSessionRequest): Promise<AgentSession>;
  /** Whether the running program has this session open, so that it needs no `resume`. */
  hasOpen(sessionId: string): boolean;
  /**
   * Runs one turn. `onUpdate` is called until it settles and never after. In a read-only one, what the agent
   * asks for that would change files is refused without a question.
   */
  prompt(
    sessionId: string, texts: readonly string[], onUpdate: (update: AgentUpdate) => void, pictures?: readonly AgentPicture[], isReadOnly?: boolean,
  ): Promise<AgentTurnEnd>;
  /**
   * Puts the session in the mode it answers in: the usual one, or the one in which it asks before it changes
   * anything. Fails with `refused` when a read-only session cannot be had.
   */
  setMode(sessionId: string, isReadOnly: boolean): Promise<void>;
  /**
   * Ends the turn: open questions are withdrawn, and an agent that goes on regardless is ended. While its
   * program answers other sessions too it is left running for those, and can still act for this turn.
   */
  cancel(sessionId: string): void;
  /** Resolves once the agent does nothing more for the turns of this session so far. Never rejects. */
  whenQuiet(sessionId: string): Promise<void>;
  /** False when the question is not open any more. */
  answer(sessionId: string, approvalId: string, choiceId: string): boolean;
  setOption(sessionId: string, optionId: string, value: AiOptionValue): Promise<AiModelInfo | null>;
  /** Null for a session that is not open. */
  settings(sessionId: string): AgentSettings | null;
  /** Asks the program what it offers for each of its models, in a session of its own that is not kept. */
  discover(request: AgentSessionRequest): Promise<void>;
  isRunning(): boolean;
  /** Ends the program. The next `open` or `resume` starts it again. */
  close(): Promise<void>;
  /** Kills what still runs, without waiting for it. */
  kill(): void;
}
