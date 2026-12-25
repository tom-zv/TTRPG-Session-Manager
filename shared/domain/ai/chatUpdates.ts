/*
 * Ported from src/services/message-state.ts of the owner's fork of obsidian-agent-client
 * (Copyright 2025-2026 RAIT-09, Apache-2.0, see licenses/obsidian-agent-client/).
 * Changed: works on this app's chat model, keeps text, thoughts and tool calls in the order they came,
 * and applies whole turns, approvals and outcomes too.
 */
import type { AiAnswer, AiChat, AiChatState, AiChatUpdate, AiMessage, AiPlanEntry, AiToolCall } from "./chat.js";

/** Merges a change into a tool call. What it does not name stays. */
export function mergeToolCall(call: AiToolCall, change: Partial<AiToolCall>): AiToolCall {
  const named = Object.entries(change).filter(([, value]) => value !== undefined);
  return { ...call, ...Object.fromEntries(named), id: call.id };
}

/** The answer under way, or null. Only the last message can be one. */
export function runningAnswer(messages: readonly AiMessage[]): AiAnswer | null {
  const last = messages.at(-1);
  return last?.role === "answer" && last.state === "running" ? last : null;
}

/** How a chat stands that nobody works on. */
export function restingState(messages: readonly AiMessage[]): AiChatState {
  const last = messages.at(-1);
  return last?.role === "answer" && last.state === "failed" ? "failed" : "idle";
}

function withText(answer: AiAnswer, type: "text" | "thinking", text: string): AiAnswer {
  const last = answer.parts.at(-1);
  if (last?.type === type) return { ...answer, parts: [...answer.parts.slice(0, -1), { type, text: last.text + text }] };
  return { ...answer, parts: [...answer.parts, { type, text }] };
}

function withTool(answer: AiAnswer, change: Partial<AiToolCall> & { id: string }): AiAnswer {
  let isKnown = false;
  const parts = answer.parts.map(part => {
    if (part.type !== "tool" || part.call.id !== change.id) return part;
    isKnown = true;
    return { ...part, call: mergeToolCall(part.call, change) };
  });
  if (isKnown) return { ...answer, parts };
  const call = mergeToolCall({ id: change.id, kind: "other", title: "Tool", state: "waiting" }, change);
  return { ...answer, parts: [...parts, { type: "tool", call }] };
}

/** Ends an answer. A call still open when it was cut off did not finish. */
export function endAnswer(answer: AiAnswer, end: Pick<Extract<AiChatUpdate, { type: "end" }>, "outcome" | "notice">): AiAnswer {
  return {
    ...answer,
    state: end.outcome,
    ...(end.notice && { notice: end.notice }),
    parts: answer.parts.map(part => part.type === "tool" && (part.call.state === "waiting" || part.call.state === "running")
      ? { ...part, call: { ...part.call, state: end.outcome === "done" ? "done" : "failed" } }
      : part),
  };
}

function without(chat: AiChat, key: "profile" | "wantedModel" | "next"): AiChat {
  const rest = { ...chat };
  delete rest[key];
  return rest;
}

/**
 * The chat after an update. Without an answer under way an update of one changes nothing, so a word
 * that arrives after the end cannot open it again. What became of its notes can change at any time.
 */
export function applyAiUpdate(chat: AiChat, update: AiChatUpdate): AiChat {
  switch (update.type) {
    case "prompt":
      if (runningAnswer(chat.messages) || chat.messages.some(({ id }) => id === update.message.id)) return chat;
      return {
        ...chat, title: update.title, updatedAt: update.at, state: "connecting", approvals: [],
        messages: [...chat.messages, update.message, { id: update.answerId, role: "answer", parts: [], state: "running" }],
      };
    case "switch": {
      const at = Math.max(0, chat.messages.map(({ role }) => role).lastIndexOf("user"));
      return { ...chat, messages: [...chat.messages.slice(0, at), update.mark, ...chat.messages.slice(at)] };
    }
    case "title":
      return { ...chat, title: update.title };
    case "model":
      return { ...chat, model: update.model };
    case "choice":
      return { ...without(chat, "wantedModel"), choice: update.choice };
    case "wantedModel":
      return update.wanted ? { ...chat, wantedModel: update.wanted } : without(chat, "wantedModel");
    case "next":
      return update.next ? { ...chat, next: update.next } : without(chat, "next");
    case "agent":
      return { ...without(without(chat, "wantedModel"), "next"), providerId: update.providerId, choice: update.choice, model: null, usage: null };
    case "usage":
      return { ...chat, usage: update.usage };
    case "profile":
      return update.profile ? { ...chat, profile: update.profile } : without(chat, "profile");
    case "changes":
      return {
        ...chat,
        messages: chat.messages.map(message => (message.id === update.answerId && message.role === "answer"
          ? { ...message, changes: update.changes, ...(update.isMissingChanges && { isMissingChanges: true }) }
          : message)),
      };
  }

  const answer = runningAnswer(chat.messages);
  if (!answer) return chat;
  const withAnswer = (next: AiAnswer, rest: Partial<AiChat> = {}): AiChat =>
    ({ ...chat, ...rest, messages: [...chat.messages.slice(0, -1), next] });
  switch (update.type) {
    case "working":
      return { ...chat, state: chat.approvals.length > 0 ? "asking" : "working" };
    case "text":
    case "thinking":
      return withAnswer(withText(answer, update.type, update.text));
    case "tool":
      return withAnswer(withTool(answer, update.call));
    case "plan":
      return withAnswer({ ...answer, plan: update.entries });
    case "asks":
      return { ...chat, state: "asking", approvals: [...chat.approvals, update.approval] };
    case "answered": {
      const approvals = chat.approvals.filter(({ id }) => id !== update.approvalId);
      return { ...chat, approvals, state: approvals.length > 0 ? "asking" : "working" };
    }
    case "end": {
      const ended = withAnswer(endAnswer(answer, update), { approvals: [] });
      return { ...ended, state: restingState(ended.messages) };
    }
  }
}

/** The plan told last, from the newest message that has one. */
export function findLatestPlan(messages: readonly AiMessage[]): AiPlanEntry[] | null {
  for (const message of [...messages].reverse()) if (message.role === "answer" && message.plan) return message.plan;
  return null;
}

/** The plan in one line. What it names is under way, else next: agents often write the whole list before they start. */
export function summarizePlan(entries: readonly AiPlanEntry[]): { done: number; total: number; current: AiPlanEntry | null } {
  return {
    done: entries.filter(({ state }) => state === "done").length,
    total: entries.length,
    current: entries.find(({ state }) => state === "running") ?? entries.find(({ state }) => state === "waiting") ?? null,
  };
}
