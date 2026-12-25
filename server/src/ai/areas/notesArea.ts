import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { quoteSlashCommands } from "src/api/ai/chats/handoff.js";
import { watchChanges } from "src/api/ai/changes/changeTracker.js";
import { startDailyBackup } from "src/api/notes/vaultBackup/runner.js";
import { holdStructure } from "src/api/notes/vaultQueue.js";
import { vaultRoot } from "src/api/notes/vaultStore.js";
import type { AiArea } from "./areas.js";

/** A path of a note in the vault, on one line: it goes into a prompt as it is. */
function checked(path: string): string {
  const problem = validateNotePath(path) ?? (/\p{Cc}/u.test(path) ? "A path has no control characters" : null);
  if (problem) throw new ValidationError(problem);
  return path;
}

const INSTRUCTIONS = `You are working in the notes of a tabletop campaign: an Obsidian vault, and the current folder is its root.
- When you name a note in an answer, link it as [[Note name]]. The reader opens it with a click.
- Link notes to each other the same way. Leave a blank line before a table.
- Do not move, rename or delete notes: ask the reader to do that in the app, which repairs the links to them.`;

export const notesArea: AiArea = {
  folder: vaultRoot,
  instructions: [INSTRUCTIONS],
  // The agent writes by itself. A folder that moves under it would leave its edits in the old place.
  hold: holdStructure,
  // Before the first edit of the day the vault is copied. The day's backup starts once, whoever asks.
  beforeTurn: startDailyBackup,
  watchChanges,
  describeContext: (activeNote, pinned) => {
    const texts: string[] = [];
    if (pinned.length > 0) {
      const list = pinned.map(path => `- ${checked(path)}`).join("\n");
      texts.push(`<pinned_notes>\nThe reader pinned these notes to the chat:\n${list}\nRead the files the message is about.\n</pinned_notes>`);
    }
    if (activeNote) {
      const { path, lines, text } = activeNote;
      const marked = lines ? `\nThey marked lines ${lines.from} to ${lines.to}${text ? `:\n<marked_text>\n${quoteSlashCommands(text)}\n</marked_text>` : "."}` : "";
      texts.push(`<open_note>\nThe reader has this note open: ${checked(path)}${marked}\nRead the file when the message is about it.\n</open_note>`);
    }
    return texts;
  },
};
