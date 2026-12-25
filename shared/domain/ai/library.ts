/*
 * Ported from src/services/prompt-library.ts and src/services/agent-profiles.ts of the owner's fork of
 * obsidian-agent-client (Copyright 2025-2026 RAIT-09, Apache-2.0, see licenses/obsidian-agent-client/).
 * Changed: takes properties that are read already, a profile is a note of its own and not a setting, and
 * what a note says wrong is told.
 */

/** Where the vault keeps them. The Obsidian plugin can share the prompts, and name a profile as its instructions note. */
export const AI_PROMPT_FOLDER = "Agent Client/Prompts";
export const AI_PROFILE_FOLDER = "Agent Client/Profiles";
/** Of a profile's text; more is cut. */
export const MAX_AI_PROFILE_INSTRUCTIONS = 40_000;
/** The property of a note that names its profile. */
export const AI_PROFILE_PROPERTY = "agent-profile";

/** Of one message: the next one in the same chat may change files again. */
export const AI_READ_ONLY_INSTRUCTION =
  "For this message, do not create, edit, move or delete files. If a change would help, describe it instead.";

export type NoteProperties = Readonly<Record<string, unknown>>;

/** A note of the prompt folder: `/command` in the chat. */
export interface AiPrompt {
  /** The note's name. */
  name: string;
  command: string;
  path: string;
  description: string;
  /** The text with its `{{placeholders}}`. */
  template: string;
  /** The agent that a chat starts with when this is its first message. */
  agent?: string;
  model?: string;
  profile?: string;
  readOnly?: boolean;
  /** False: the text is put into the input, to be looked over and sent. */
  autoSend?: boolean;
}

export interface AiProfile {
  /** The note's name. */
  name: string;
  path: string;
  /** A chat beside a note below one of these gets the profile. */
  folders: string[];
  model?: string;
  /** The agent that a chat of this profile starts with. */
  agent?: string;
  readOnly: boolean;
  /** Notes to read before the first answer, as written. */
  contextNotes: string[];
  instructions: string;
  /** What of the note could not be used, in words for the GM. */
  problems: string[];
}

export interface PromptVariables {
  /** The marked lines. */
  selection: string;
  /** Path of the note that goes along, or empty. */
  activeNote: string;
  activeNoteName: string;
  folder: string;
  /** What was typed after the command. */
  input: string;
  date: string;
  time: string;
}

/** "Canon check" becomes "canon-check". */
export function slugifyCommand(name: string): string {
  return name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

/** The properties at the start of a note, as their text, and what follows them. */
export function splitFrontmatter(content: string): { yaml: string | null; body: string } {
  const text = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const match = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(text);
  return match ? { yaml: match[1] ?? "", body: text.slice(match[0].length) } : { yaml: null, body: text };
}

const optionalString = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const optionalBoolean = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value.flatMap(item => (typeof item === "string" && item.trim() ? [item.trim()] : [])) : []);

/** Only the keys that have a value. */
const named = <T extends object>(values: T): { [Key in keyof T]?: Exclude<T[Key], undefined> } =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as { [Key in keyof T]?: Exclude<T[Key], undefined> };

/** Null for a note that opts out with `prompt: false` or has no text. */
export function promptFromNote(path: string, name: string, properties: NoteProperties, body: string): AiPrompt | null {
  if (properties.prompt === false) return null;
  const template = body.trim();
  const command = slugifyCommand(name);
  if (!template || !command) return null;
  return {
    name, command, path, template,
    description: optionalString(properties.description) ?? "",
    ...named({
      agent: optionalString(properties.agent), model: optionalString(properties.model), profile: optionalString(properties.profile),
      readOnly: optionalBoolean(properties.readOnly), autoSend: optionalBoolean(properties.autoSend),
    }),
  };
}

/** `properties` is null when they could not be read: they may have said read-only, so the profile is, and says so. */
export function profileFromNote(path: string, name: string, properties: NoteProperties | null, body: string): AiProfile {
  const text = body.trim();
  const isCut = text.length > MAX_AI_PROFILE_INSTRUCTIONS;
  const set = properties ?? {};
  return {
    name, path,
    folders: strings(set.folders),
    readOnly: properties === null || set.readOnly === true,
    contextNotes: strings(set.contextNotes),
    instructions: isCut ? text.slice(0, MAX_AI_PROFILE_INSTRUCTIONS) : text,
    ...named({ model: optionalString(set.model), agent: optionalString(set.agent) }),
    problems: [
      ...(properties ? [] : ["Its properties could not be read. None of them count, and to be safe it is read-only."]),
      ...(isCut ? [`Its text is longer than ${MAX_AI_PROFILE_INSTRUCTIONS.toLocaleString("en")} characters and was cut.`] : []),
    ],
  };
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

export const templateUses = (template: string, variable: keyof PromptVariables): boolean =>
  [...template.matchAll(PLACEHOLDER)].some(match => match[1] === variable);

/** Why the prompt cannot be filled in, or null. */
export function findMissing(template: string, { activeNote, input }: Pick<PromptVariables, "activeNote" | "input">): string | null {
  const needsNote = (["activeNote", "activeNoteName", "folder"] as const).some(variable => templateUses(template, variable));
  if (needsNote && !activeNote) return "This prompt is about a note. Open one, and send it along.";
  if (templateUses(template, "input") && !input.trim()) return "This prompt needs words after its command.";
  return null;
}

/** Unknown placeholders stay as written. Input without a place is added at the end, so that no words are lost. */
export function expandPrompt(template: string, variables: PromptVariables): string {
  const values: Readonly<Record<string, string>> = { ...variables };
  const expanded = template.replace(PLACEHOLDER, (whole, key: string) => (Object.hasOwn(values, key) ? values[key]! : whole));
  const input = variables.input.trim();
  return input && !templateUses(template, "input") ? `${expanded.trimEnd()}\n\n${input}` : expanded.trim();
}

/** "/canon-check the duke" as its command and the words after it. */
export function parseCommand(text: string): { command: string; input: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  return match ? { command: match[1]!.toLowerCase(), input: (match[2] ?? "").trim() } : null;
}

/** The prompts that have their command to themselves: the agent's own command wins over a prompt of its name. */
export function listedPrompts<T extends { command: string }>(prompts: readonly T[], agentCommands: readonly { name: string }[]): T[] {
  const taken = new Set(agentCommands.map(({ name }) => name.toLowerCase()));
  return prompts.filter(({ command }) => !taken.has(command));
}

/** By path, else by name in any case. */
export function findProfile<T extends { name: string; path: string }>(profiles: readonly T[], wanted: string): T | null {
  const words = wanted.trim().toLowerCase();
  return profiles.find(({ path }) => path === wanted) ?? (words ? profiles.find(({ name }) => name.toLowerCase() === words) : undefined) ?? null;
}

/** The agent that `agent:` of a prompt or profile names: by id, name or another of its ids, in any case. */
export function findAgent<T extends { id: string; name: string; aliases: readonly string[] }>(agents: readonly T[], spec: string): T | null {
  const wanted = spec.trim().toLowerCase();
  return agents.find(({ id, name, aliases }) => [id, name, ...aliases].some(known => known.toLowerCase() === wanted)) ?? null;
}

/** How much of the path one of the folders covers, or -1. `World` covers `World/…` and not `Worldbook/…`; `/` covers all. */
function coveredBy(folder: string, notePath: string): number {
  const bare = folder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (bare === "") return 0;
  return notePath.startsWith(`${bare}/`) ? bare.length : -1;
}

/** The profile of a note: the one it names, else the one with the longest folder around it. */
export function matchProfile<T extends { name: string; path: string; folders: readonly string[] }>(
  profiles: readonly T[], { notePath, noteProfile }: { notePath: string | undefined; noteProfile: string | undefined },
): T | null {
  const byName = noteProfile ? findProfile(profiles, noteProfile) : null;
  if (byName) return byName;
  if (!notePath) return null;
  let best: T | null = null;
  let length = -1;
  for (const profile of profiles) {
    for (const folder of profile.folders) {
      const covered = coveredBy(folder, notePath);
      if (covered > length) [best, length] = [profile, covered];
    }
  }
  return best;
}

/** "[[Style/Guide]]", "Style/Guide" and "Style/Guide.md" name the same note. */
export function contextNotePath(written: string): string {
  const link = /^\[\[([\s\S]*)\]\]$/.exec(written.trim());
  const path = (link ? link[1]!.split("|")[0]!.split("#")[0]! : written).trim();
  return /\.md$/i.test(path) ? path : `${path}.md`;
}

/** The id of the model that `spec` means: by id, then by name, then by a part of either ("sonnet"). */
export function resolveModel(spec: string, models: readonly { id: string; name: string }[]): string | null {
  const wanted = spec.trim().toLowerCase();
  if (!wanted) return null;
  const found = models.find(({ id }) => id.toLowerCase() === wanted)
    ?? models.find(({ name }) => name.toLowerCase() === wanted)
    ?? models.find(({ id, name }) => id.toLowerCase().includes(wanted) || name.toLowerCase().includes(wanted));
  return found?.id ?? null;
}
