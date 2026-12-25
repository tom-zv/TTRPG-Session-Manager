import type { AiChatUpdate, AiModelInfo } from "shared/domain/ai/chat.js";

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

/** What an agent tells during a turn. */
export type AgentUpdate = Extract<AiChatUpdate, { type: "text" | "thinking" | "tool" | "plan" | "asks" | "model" | "usage" }>;

/** How a turn ended that did not fail. `limit` and `declined` are ends the agent did not choose. */
export type AgentTurnEnd = "done" | "stopped" | "limit" | "declined";

/** One provider's agent. Its program starts when it is needed and ends when nobody used it for a while. */
export interface AgentRuntime {
  open(request: AgentSessionRequest): Promise<AgentSession>;
  /** Goes on with a session of an earlier process. Fails with `sessionGone` when the provider has forgotten it. */
  resume(sessionId: string, request: AgentSessionRequest): Promise<AgentSession>;
  /** Whether the running program has this session open, so that it needs no `resume`. */
  hasOpen(sessionId: string): boolean;
  /** Runs one turn. `onUpdate` is called until it settles and never after. */
  prompt(sessionId: string, texts: readonly string[], onUpdate: (update: AgentUpdate) => void): Promise<AgentTurnEnd>;
  /**
   * Ends the turn: open questions are withdrawn, and an agent that goes on regardless is ended. While its
   * program answers other sessions too it is left running for those, and can still act for this turn.
   */
  cancel(sessionId: string): void;
  /** Resolves once the agent does nothing more for the turns of this session so far. Never rejects. */
  whenQuiet(sessionId: string): Promise<void>;
  /** False when the question is not open any more. */
  answer(sessionId: string, approvalId: string, choiceId: string): boolean;
  setOption(sessionId: string, optionId: string, value: string): Promise<AiModelInfo | null>;
  isRunning(): boolean;
  /** Ends the program. The next `open` or `resume` starts it again. */
  close(): Promise<void>;
}
