import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { watchChanges } from "src/api/ai/changes/changeTracker.js";
import { startDailyBackup } from "src/api/notes/vaultBackup/runner.js";
import { holdStructure } from "src/api/notes/vaultQueue.js";
import { vaultRoot } from "src/api/notes/vaultStore.js";
import type { AiArea } from "./areas.js";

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
  describeNote: ({ path }) => {
    const problem = validateNotePath(path);
    if (problem) throw new ValidationError(problem);
    return `<open_note>\nThe reader has this note open: ${path}\nRead the file when the message is about it.\n</open_note>`;
  },
};
