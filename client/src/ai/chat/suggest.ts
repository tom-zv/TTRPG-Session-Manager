import type { AiPromptInfo } from "shared/DTO/ai/library.js";
import type { AiCommand } from "shared/domain/ai/chat.js";
import { noteName } from "./noteLinks.js";

const MAX_SUGGESTIONS = 20;

export interface Suggestions {
  kind: "note" | "command";
  /** The words that the one taken replaces. */
  from: number;
  to: number;
  /** `key` is the note's path or the command's name. `tag` tells a prompt of the vault from a command of the agent. */
  items: { key: string; name: string; detail: string; tag?: string }[];
}

/** What the words at the caret ask for: a note after `@`, a command after a `/` at the very start. */
export function suggest(
  text: string, caret: number, notePaths: readonly string[], commands: readonly AiCommand[], prompts: readonly Pick<AiPromptInfo, "command" | "name" | "description">[] = [],
): Suggestions | null {
  const before = text.slice(0, caret);
  if (/^\/\S*$/.test(before)) {
    const query = before.slice(1).toLowerCase();
    const own = prompts.filter(({ command }) => command.includes(query))
      .map(({ command, name, description }) => ({ key: command, name: `/${command}`, detail: description || name, tag: "Prompt" }));
    const agent = commands.filter(({ name }) => name.toLowerCase().includes(query))
      .map(({ name, description }) => ({ key: name, name: `/${name}`, detail: description }));
    return { kind: "command", from: 0, to: caret, items: [...own, ...agent] };
  }
  const match = /@(?:\[\[([^\]\n]*)|([^\s@[\]]*))$/.exec(before);
  if (!match || (match.index > 0 && !/\s/.test(before[match.index - 1]!))) return null;
  const words = (match[1] ?? match[2] ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const scored = notePaths
    .filter(path => words.every(word => path.toLowerCase().includes(word)))
    .map(path => ({ path, inName: words.every(word => noteName(path).toLowerCase().includes(word)) }))
    .sort((a, b) => Number(b.inName) - Number(a.inName));
  return {
    kind: "note", from: match.index, to: caret,
    items: scored.slice(0, MAX_SUGGESTIONS).map(({ path }) => ({ key: path, name: noteName(path), detail: path })),
  };
}
