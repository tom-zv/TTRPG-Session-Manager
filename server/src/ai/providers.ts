import type { AiNotice } from "shared/domain/ai/chat.js";
import { findAgent } from "shared/domain/ai/library.js";
import type { AiProviderDTO } from "shared/DTO/ai/chats.js";
import { createAcpRuntime } from "./runtime/acp/acpRuntime.js";
import { AgentError, type AgentLearned, type AgentRuntime } from "./runtime/agentRuntime.js";
import { isServerEnding, SERVER_ENDING } from "src/serverEnding.js";
import { agentEnvironment, findProgram } from "./runtime/programs.js";

/** How long things may take. Tests shorten them. */
export const agentTimings = { startMs: 30_000, stopMs: 5000, idleMs: 10 * 60_000 };

interface Provider {
  id: string;
  name: string;
  /** What else a prompt or a profile can call it: the Obsidian plugin's ids. */
  aliases: readonly string[];
  /** What the server's setting names as its program: a path, or a name in PATH. Empty means none. */
  command: () => string;
  /** What the program is started with, wherever it lies. */
  args: readonly string[];
  /** What to run in a terminal to put it there, and to sign in. */
  installCommand: string;
  signInCommand: string;
  /** How far it may act without asking. */
  mode: string;
  /** The mode in which it asks before it changes anything, for a read-only message. */
  askMode: string;
  env: () => Record<string, string>;
}

const PROVIDERS: readonly Provider[] = [{
  id: "claude",
  name: "Claude",
  aliases: ["claude-code-acp"],
  command: () => process.env.AI_CLAUDE_COMMAND ?? "claude-agent-acp",
  args: [],
  installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
  signInCommand: "claude auth login",
  mode: "auto",
  askMode: "default",
  env: (): Record<string, string> => {
    // The owner's own Claude Code and not the one the adapter brings, so that both are of one version.
    const claude = process.env.CLAUDE_CODE_EXECUTABLE || findProgram("claude");
    return claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {};
  },
}, {
  id: "antigravity",
  name: "Antigravity",
  aliases: ["antigravity-cli"],
  command: () => process.env.AI_ANTIGRAVITY_COMMAND ?? "agy",
  args: ["acp"],
  installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  signInCommand: "agy",
  mode: "auto",
  askMode: "default",
  env: () => ({}),
}, {
  id: "codex",
  name: "Codex",
  aliases: ["codex-acp"],
  command: () => process.env.AI_CODEX_COMMAND ?? "codex-acp",
  args: [],
  installCommand: "npm install -g @agentclientprotocol/codex-acp",
  // It brings a Codex of its own, so `codex` itself need not be there.
  signInCommand: "codex-acp login",
  mode: "agent",
  askMode: "read-only",
  env: () => ({}),
}];

const runtimes = new Map<string, AgentRuntime>();

let learner: (providerId: string, learned: AgentLearned) => void = () => {};
/** Who keeps what a program tells of itself. */
export const setLearner = (next: typeof learner): void => { learner = next; };

/** For words about it: a chat can have one that is not there any more. */
export const providerName = (id: string): string => PROVIDERS.find(provider => provider.id === id)?.name ?? id;

export function getProvider(id: string): Provider {
  const provider = PROVIDERS.find(candidate => candidate.id === id);
  if (!provider) throw new Error(`Unknown AI provider ${id}`);
  return provider;
}

/** Who answers when nothing else says who. */
export const defaultProvider = (): Provider => PROVIDERS[0]!;

export const hasProgram = (provider: Provider): boolean => findProblem(provider) === null;

/** The provider of a new chat: the one used last, else the first that has a program. */
export function newChatProvider(last: string | null): Provider {
  const used = PROVIDERS.find(({ id }) => id === last);
  if (used && hasProgram(used)) return used;
  return PROVIDERS.find(hasProgram) ?? defaultProvider();
}

/** The provider a prompt or a profile names, by its id or name in any case. */
export const findProviderNamed = (spec: string): Provider | null => findAgent(PROVIDERS, spec);

/** The one runtime of a provider in this server. Starts nothing by itself. */
export function getRuntime(id: string): AgentRuntime {
  const known = runtimes.get(id);
  if (known) return known;
  const provider = getProvider(id);
  const runtime = createAcpRuntime(() => {
    // What was asked before the server's end can get here after its programs were closed.
    if (isServerEnding()) throw new AgentError("missing", SERVER_ENDING);
    const command = provider.command().trim();
    const path = command && findProgram(command);
    if (!path) throw new AgentError("missing", `${provider.name} is not set up`);
    return { path, args: provider.args, env: agentEnvironment(provider.env()), mode: provider.mode, askMode: provider.askMode };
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

export type ProviderState = Pick<AiProviderDTO, "id" | "name" | "aliases" | "isRunning" | "problem">;

/** What is known without starting anything. */
export const describeProviders = (): ProviderState[] => PROVIDERS.map(provider => ({
  id: provider.id, name: provider.name, aliases: [...provider.aliases], isRunning: runtimes.get(provider.id)?.isRunning() ?? false, problem: findProblem(provider),
}));

export const isProviderId = (id: string): boolean => PROVIDERS.some(provider => provider.id === id);

/** What to tell about a turn that failed, and what to do about it. */
export function describeFailure(providerId: string, error: unknown): AiNotice {
  const provider = PROVIDERS.find(({ id }) => id === providerId);
  const name = providerName(providerId);
  const failure = error instanceof AgentError ? error : null;
  const notice = { tone: "error" as const, canRetry: true, ...(failure?.detail && { detail: failure.detail }) };
  switch (failure?.failure) {
    case "missing": return { ...((provider && findProblem(provider)) ?? { ...notice, title: `${name} did not start`, message: failure.message }), canRetry: true };
    case "signedOut": return { ...notice, title: `${name} is not signed in`, message: "Run this in a terminal on the PC, then send your message again.", ...(provider && { command: provider.signInCommand }) };
    case "crashed": return { ...notice, title: `${name} stopped working`, message: "Its program ended. Sending a message starts it again." };
    case "silent": return { ...notice, title: `${name} does not answer`, message: "Its program was started and stayed silent. Try again." };
    case "refused": return { ...notice, title: `${name} could not go on`, message: failure.message };
    default: return { ...notice, title: "The answer failed", message: "Something went wrong at the server. Try again." };
  }
}

export const closeRuntimes = async (): Promise<void> => { await Promise.all([...runtimes.values()].map(runtime => runtime.close())); };
/** For a server that cannot wait: leaves no program behind. */
export const killRuntimes = (): void => { for (const runtime of runtimes.values()) runtime.kill(); };
