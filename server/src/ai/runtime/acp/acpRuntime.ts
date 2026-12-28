import { AgentError, type AgentLearned, type AgentRuntime } from "../agentRuntime.js";
import { AcpProcess, type AgentProgram, type AgentTimings } from "./acpProcess.js";

/**
 * An agent that speaks the Agent Client Protocol. One program serves all its chats. A program that
 * ended, or that ignored a stop, is left behind: the next session starts another.
 */
export function createAcpRuntime(
  findAgent: () => AgentProgram, timings: AgentTimings, learn: (learned: AgentLearned) => void = () => {},
): AgentRuntime {
  const processes = new Set<AcpProcess>();

  const current = (): AcpProcess => {
    const open = [...processes].find(({ isOpen }) => isOpen);
    if (open) return open;
    const started: AcpProcess = new AcpProcess(findAgent(), timings, () => { processes.delete(started); }, learn);
    processes.add(started);
    return started;
  };
  const holder = (sessionId: string): AcpProcess => {
    const found = [...processes].find(candidate => candidate.isOpen && candidate.hasOpen(sessionId));
    if (!found) throw new AgentError("sessionGone", "The session is not open");
    return found;
  };

  return {
    open: async request => current().open(request),
    resume: async (sessionId, request) => current().open(request, sessionId),
    hasOpen: sessionId => [...processes].some(candidate => candidate.isOpen && candidate.hasOpen(sessionId)),
    prompt: async (sessionId, texts, onUpdate, pictures, isReadOnly) => holder(sessionId).prompt(sessionId, texts, onUpdate, pictures, isReadOnly),
    setMode: async (sessionId, isReadOnly) => { await holder(sessionId).setMode(sessionId, isReadOnly); },
    cancel: sessionId => { for (const candidate of processes) candidate.cancel(sessionId); },
    whenQuiet: async sessionId => { await Promise.all([...processes].map(candidate => candidate.whenQuiet(sessionId))); },
    answer: (sessionId, approvalId, choiceId) => [...processes].some(candidate => candidate.answer(sessionId, approvalId, choiceId)),
    setOption: async (sessionId, optionId, value) => holder(sessionId).setOption(sessionId, optionId, value),
    settings: sessionId => [...processes].find(candidate => candidate.isOpen && candidate.hasOpen(sessionId))?.settings(sessionId) ?? null,
    discover: async request => current().discover(request),
    isRunning: () => [...processes].some(({ isOpen }) => isOpen),
    close: async () => { await Promise.all([...processes].map(candidate => candidate.kill())); },
    kill: () => { for (const candidate of processes) candidate.killNow(); },
  };
}
