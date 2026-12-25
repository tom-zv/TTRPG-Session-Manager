/*
 * Follows src/acp/type-converter.ts and src/acp/permission-handler.ts of the owner's fork of
 * obsidian-agent-client (Copyright 2025-2026 RAIT-09, Apache-2.0, see licenses/obsidian-agent-client/).
 * Changed: written anew for this app's chat model, one way only, with sizes bounded and paths told
 * relative to the agent's folder.
 */
import os from "node:os";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import type { AiApproval, AiCommand, AiDiff, AiModelInfo, AiModelOption, AiPlanEntry, AiToolCall, AiToolKind } from "shared/domain/ai/chat.js";
import type { AgentSettings, AgentUpdate } from "../agentRuntime.js";

const MAX_OUTPUT = 20_000;
/** Of both texts together. A longer diff is named by its path alone. */
const MAX_DIFF = 200_000;

const KINDS: Record<string, AiToolKind> = {
  read: "read", edit: "edit", delete: "delete", move: "move", search: "search", execute: "run", think: "think", fetch: "fetch",
};
const CALL_STATES: Record<acp.ToolCallStatus, AiToolCall["state"]> = { pending: "waiting", in_progress: "running", completed: "done", failed: "failed" };
const PLAN_STATES: Record<acp.PlanEntryStatus, AiPlanEntry["state"]> = { pending: "waiting", in_progress: "running", completed: "done" };
const CHOICE_KINDS: Record<acp.PermissionOptionKind, AiApproval["choices"][number]["kind"]> = {
  allow_always: "always", allow_once: "once", reject_once: "no", reject_always: "never",
};

const relativeTo = (folder: string, file: string): string => {
  const inside = path.relative(folder, path.resolve(folder, file));
  return inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? inside : file;
};

/** The words of a call without the agent's folder. Some agents write a path as seen from the home folder. */
function shortenTitle(title: string, folder: string): string {
  const starts = [folder, path.relative(os.homedir(), folder)].filter(Boolean).map(start => start.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Only where a path begins: the same names can stand within a path to somewhere else.
  return title.replace(new RegExp(`(?<=^|[\\s"'\`(\\[{<=:,])(?:${starts.join("|")})/`, "g"), "");
}

const field = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);

function readOutput(content: readonly acp.ToolCallContent[], raw: unknown): string | undefined {
  const texts = content.flatMap(item => (item.type === "content" && item.content.type === "text" ? [item.content.text] : []));
  const text = texts.length > 0 ? texts.join("\n") : typeof raw === "string" ? raw : "";
  // Agents wrap what a command printed in a code fence, which is drawn as such anyway.
  const bare = /^\s*(`{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(text)?.[2] ?? text;
  if (!bare.trim()) return undefined;
  return bare.length > MAX_OUTPUT ? `${bare.slice(0, MAX_OUTPUT)}\n… cut off here` : bare;
}

/** Only what the agent named; what it left out is undefined, and stays as it was. */
function toToolCall(call: acp.ToolCallUpdate, folder: string): Partial<AiToolCall> & { id: string } {
  const content = call.content ?? [];
  const diffs: AiDiff[] = [];
  const places = (call.locations ?? []).map(({ path: file, line }) => ({ path: relativeTo(folder, file), ...(line != null && { line }) }));
  for (const item of content) {
    if (item.type !== "diff") continue;
    const file = relativeTo(folder, item.path);
    if ((item.oldText?.length ?? 0) + item.newText.length <= MAX_DIFF) diffs.push({ path: file, before: item.oldText ?? null, after: item.newText });
    else if (!places.some(place => place.path === file)) places.push({ path: file });
  }
  const command = field(call.rawInput, "command");
  return {
    id: call.toolCallId,
    kind: call.kind ? KINDS[call.kind] ?? "other" : undefined,
    title: (call.title && shortenTitle(call.title, folder).trim()) || undefined,
    state: call.status ? CALL_STATES[call.status] : undefined,
    command: typeof command === "string" ? command : undefined,
    places: places.length > 0 ? places : undefined,
    diffs: diffs.length > 0 ? diffs : undefined,
    output: readOutput(content, call.rawOutput),
  };
}

/** An update of a session as the chat takes it; null for one it has no place for. */
export function toAgentUpdate(update: acp.SessionUpdate, folder: string): AgentUpdate | null {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
    case "agent_thought_chunk":
      if (update.content.type !== "text" || !update.content.text) return null;
      return { type: update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", text: update.content.text };
    case "tool_call":
    case "tool_call_update":
      return { type: "tool", call: toToolCall(update, folder) };
    case "plan":
      return { type: "plan", entries: update.entries.map(({ content, status }) => ({ text: content, state: PLAN_STATES[status] })) };
    case "usage_update":
      return update.size > 0 ? { type: "usage", usage: { used: update.used, size: update.size } } : null;
    case "config_option_update": {
      const model = toModelInfo(update.configOptions);
      return model && { type: "model", model };
    }
    default:
      return null;
  }
}

/** A question of the agent, and the call it is about. */
export function toApproval(id: string, { toolCall, options }: acp.RequestPermissionRequest, folder: string): { approval: AiApproval; call: Extract<AgentUpdate, { type: "tool" }> } {
  const call = toToolCall(toolCall, folder);
  return {
    approval: {
      id, title: call.title ?? "Use a tool", kind: call.kind ?? "other", command: call.command, diffs: call.diffs,
      choices: options.map(({ optionId, name, kind }) => ({ id: optionId, label: name, kind: CHOICE_KINDS[kind] })),
    },
    call: { type: "tool", call: { ...call, state: "waiting" } },
  };
}

const isOption = (option: acp.SessionConfigOption, id: string) => option.category === id || option.id === id;

type Choice = acp.SessionConfigSelectOption & { group?: string };

const choicesOf = (option: acp.SessionConfigOption): Choice[] => (option.type === "select"
  ? option.options.flatMap<Choice>(choice => ("options" in choice ? choice.options.map(inner => ({ ...inner, group: choice.name })) : [choice]))
  : []);

function chosenName(options: readonly acp.SessionConfigOption[], id: string): string | undefined {
  const option = options.find(candidate => isOption(candidate, id));
  if (option?.type !== "select") return undefined;
  return choicesOf(option).find(({ value }) => value === option.currentValue)?.name ?? option.currentValue;
}

export function toModelInfo(options: readonly acp.SessionConfigOption[]): AiModelInfo | null {
  const name = chosenName(options, "model");
  return name ? { name, effort: chosenName(options, "thought_level") } : null;
}

function toOption(option: acp.SessionConfigOption): AiModelOption | null {
  const shown = { id: option.id, label: option.name };
  if (option.type === "boolean") return { ...shown, kind: "switch", ...(option.description && { description: option.description }) };
  const choices = choicesOf(option).map(({ value, name, description }) => ({ id: value, label: name, ...(description && { description }) }));
  if (choices.length === 0) return null;
  return { ...shown, kind: option.category === "thought_level" ? "effort" : "choice", choices, defaultId: option.currentValue };
}

/** What a session offers. The mode is the app's own and is never offered. */
export function toSettings(options: readonly acp.SessionConfigOption[]): AgentSettings {
  const model = options.find(candidate => isOption(candidate, "model") && candidate.type === "select");
  const rest = options.filter(option => option !== model && !isOption(option, "mode"));
  return {
    info: toModelInfo(options),
    modelOptionId: model?.id ?? null,
    modelId: model ? String(model.currentValue) : null,
    models: model ? choicesOf(model).map(({ value, name, description, group }) => ({
      id: value, name, ...(description && { description }), ...(group && { group }),
    })) : [],
    options: rest.flatMap(option => toOption(option) ?? []),
    values: Object.fromEntries(rest.map(option => [option.id, option.currentValue])),
  };
}

export const toCommands = (commands: readonly acp.AvailableCommand[]): AiCommand[] =>
  commands.map(({ name, description, input }) => ({ name, description, ...(input?.hint && { hint: input.hint }) }));

/** The option that holds the mode, when it offers this one. */
export function findModeOption(options: readonly acp.SessionConfigOption[], mode: string): string | null {
  const option = options.find(candidate => isOption(candidate, "mode"));
  if (option?.type !== "select") return null;
  return choicesOf(option).some(({ value }) => value === mode) ? option.id : null;
}
