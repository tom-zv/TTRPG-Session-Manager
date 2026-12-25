import type { AiNotice } from "shared/domain/ai/chat.js";
import type { AiProviderDTO } from "shared/DTO/ai/chats.js";
import { createAcpRuntime } from "./runtime/acp/acpRuntime.js";
import { AgentError, type AgentLearned, type AgentRuntime } from "./runtime/agentRuntime.js";
import { agentEnvironment, findProgram } from "./runtime/programs.js";

/** How long things may take. Tests shorten them. */
export const agentTimings = { startMs: 30_000, stopMs: 5000, idleMs: 10 * 60_000 };

interface Provider {
  id: string;
  name: string;
  /** What the server's setting names as its program: a path, or a name in PATH. Empty means none. */
  command: () => string;
  /** What to run in a terminal to put it there, and to sign in. */
  installCommand: string;
  signInCommand: string;
  /** How far it may act without asking. */
  mode: string;
  env: () => Record<string, string>;
}

const PROVIDERS: readonly Provider[] = [{
  id: "claude",
  name: "Claude",
  command: () => process.env.AI_CLAUDE_COMMAND ?? "claude-agent-acp",
  installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
  signInCommand: "claude auth login",
  mode: "auto",
  env: (): Record<string, string> => {
    // The owner's own Claude Code and not the one the adapter brings, so that both are of one version.
    const claude = process.env.CLAUDE_CODE_EXECUTABLE || findProgram("claude");
    return claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {};
  },
}];

const runtimes = new Map<string, AgentRuntime>();

let learner: (providerId: string, learned: AgentLearned) => void = () => {};
/** Who keeps what a program tells of itself. */
export const setLearner = (next: typeof learner): void => { learner = next; };

export function getProvider(id: string): Provider {
  const provider = PROVIDERS.find(candidate => candidate.id === id);
  if (!provider) throw new Error(`Unknown AI provider ${id}`);
  return provider;
}

/** The provider of a new chat. */
export const defaultProvider = (): Provider => PROVIDERS[0]!;

/** The one runtime of a provider in this server. Starts nothing by itself. */
export function getRuntime(id: string): AgentRuntime {
  const known = runtimes.get(id);
  if (known) return known;
  const provider = getProvider(id);
  const runtime = createAcpRuntime(() => {
    const command = provider.command().trim();
    const path = command && findProgram(command);
    if (!path) throw new AgentError("missing", `${provider.name} is not set up`);
    return { path, args: [], env: agentEnvironment(provider.env()), mode: provider.mode };
  }, agentTimings, learned => learner(id, learned));
  runtimes.set(id, runtime);
  return runtime;
}

/** Why the provider's program cannot be started; null when it is there. Starts nothing. */
function findProblem({ name, command, installCommand }: Provider): AiNotice | null {
  const wanted = command().trim();
  if (!wanted) return { tone: "info", title: `${name} is not set up`, message: "The server's settings name no program for it." };
  if (findProgram(wanted)) return null;
  return { tone: "error", title: `${name} was not found`, message: `The server cannot find ${wanted}. Install it on the PC, then send your message again.`, command: installCommand };
}

export type ProviderState = Pick<AiProviderDTO, "id" | "name" | "isRunning" | "problem">;

/** What is known without starting anything. */
export const describeProviders = (): ProviderState[] => PROVIDERS.map(provider => ({
  id: provider.id, name: provider.name, isRunning: runtimes.get(provider.id)?.isRunning() ?? false, problem: findProblem(provider),
}));

export const isProviderId = (id: string): boolean => PROVIDERS.some(provider => provider.id === id);

/** What to tell about a turn that failed, and what to do about it. */
export function describeFailure(providerId: string, error: unknown): AiNotice {
  const provider = getProvider(providerId);
  const { name, signInCommand } = provider;
  const failure = error instanceof AgentError ? error : null;
  const notice = { tone: "error" as const, canRetry: true, ...(failure?.detail && { detail: failure.detail }) };
  switch (failure?.failure) {
    case "missing": return { ...(findProblem(provider) ?? { ...notice, title: `${name} did not start`, message: failure.message }), canRetry: true };
    case "signedOut": return { ...notice, title: `${name} is not signed in`, message: "Run this in a terminal on the PC, then send your message again.", command: signInCommand };
    case "crashed": return { ...notice, title: `${name} stopped working`, message: "Its program ended. Sending a message starts it again." };
    case "silent": return { ...notice, title: `${name} does not answer`, message: "Its program was started and stayed silent. Try again." };
    case "refused": return { ...notice, title: `${name} could not go on`, message: failure.message };
    default: return { ...notice, title: "The answer failed", message: "Something went wrong at the server. Try again." };
  }
}

export const closeRuntimes = async (): Promise<void> => { await Promise.all([...runtimes.values()].map(runtime => runtime.close())); };
