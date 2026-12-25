/**
 * Forked by noteHistory.test.ts, which kills it with SIGKILL. It saves TEXT over the note NOTE and hangs
 * right before the rename that replaces the note, after telling its parent.
 */
import fs from "node:fs/promises";
import path from "node:path";
import notesService from "../../src/api/notes/notesService.js";

const { NOTE, TEXT, NOTES_VAULT_DIR } = process.env;

const realRename = fs.rename.bind(fs);
fs.rename = async (from, to) => {
  if (String(to) === path.join(NOTES_VAULT_DIR!, NOTE!)) {
    // The channel to the parent keeps the process alive.
    process.on("message", () => {});
    process.send!("paused");
    await new Promise<never>(() => {});
  }
  return realRename(from, to);
};

const { hash } = await notesService.getNote(NOTE!);
await notesService.saveNote(NOTE!, TEXT!, hash, "save");
