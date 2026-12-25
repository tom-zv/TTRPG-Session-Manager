import path from "node:path";
import {
  AI_PROFILE_FOLDER, AI_PROFILE_PROPERTY, AI_PROMPT_FOLDER, contextNotePath, profileFromNote, promptFromNote,
  type AiProfile, type AiPrompt,
} from "shared/domain/ai/library.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { HttpError } from "src/api/HttpErrors.js";
import { hasNote, listNotesIn, mapNotes, readNoteText, vaultRoot } from "src/api/notes/vaultStore.js";
import { readNoteProperties } from "./frontmatter.js";

/** More notes than these in one of the two folders are no library. */
const MAX_NOTES = 200;

export interface Library {
  prompts: AiPrompt[];
  profiles: AiProfile[];
}

/** The vault's root, or null while there is none: the chat then has no library. */
const findRoot = (): Promise<string | null> => vaultRoot().catch((error: unknown) => {
  if (error instanceof HttpError && error.statusCode === 503) return null;
  throw error;
});

/** The notes of a folder that can be read, with their names. */
async function readFolder(root: string, folder: string): Promise<{ path: string; name: string; content: string }[]> {
  const paths = (await listNotesIn(root, folder)).slice(0, MAX_NOTES);
  const notes = await mapNotes(paths, async notePath => ({ path: notePath, name: path.posix.basename(notePath, ".md"), content: await readNoteText(root, notePath) }));
  return notes.flatMap(note => (note.content === null ? [] : [{ ...note, content: note.content }]));
}

/**
 * The prompts and profiles as the vault has them now. Nothing is kept: a note edited a moment ago counts.
 */
export async function readLibrary(): Promise<Library> {
  const root = await findRoot();
  if (root === null) return { prompts: [], profiles: [] };
  const [promptNotes, profileNotes] = await Promise.all([readFolder(root, AI_PROMPT_FOLDER), readFolder(root, AI_PROFILE_FOLDER)]);
  const prompts = new Map<string, AiPrompt>();
  for (const { path: notePath, name, content } of promptNotes) {
    const { properties, body } = readNoteProperties(content);
    // Unreadable properties make it a plain prompt.
    const prompt = promptFromNote(notePath, name, properties ?? {}, body);
    // Two notes with one command: the first path wins.
    if (prompt && !prompts.has(prompt.command)) prompts.set(prompt.command, prompt);
  }
  const profiles = profileNotes.map(({ path: notePath, name, content }) => {
    const { properties, body } = readNoteProperties(content);
    return profileFromNote(notePath, name, properties, body);
  });
  return { prompts: [...prompts.values()], profiles };
}

/** The profile a note names in its properties. */
export async function readNoteProfile(notePath: string): Promise<string | undefined> {
  const root = await findRoot();
  if (root === null || validateNotePath(notePath)) return undefined;
  const content = await readNoteText(root, notePath);
  const named = content === null ? undefined : readNoteProperties(content).properties?.[AI_PROFILE_PROPERTY];
  return typeof named === "string" && named.trim() ? named : undefined;
}

/** The notes a profile wants read, checked like pinned ones: those that are there, and the rest as written. */
export async function findContextNotes(written: readonly string[]): Promise<{ paths: string[]; missing: string[] }> {
  const root = await findRoot();
  const found = await Promise.all(written.map(async entry => {
    const notePath = contextNotePath(entry);
    const isThere = root !== null && !validateNotePath(notePath) && !/\p{Cc}/u.test(notePath) && await hasNote(root, notePath);
    return { entry, notePath: isThere ? notePath : null };
  }));
  return { paths: found.flatMap(({ notePath }) => notePath ?? []), missing: found.flatMap(({ entry, notePath }) => (notePath ? [] : [entry])) };
}

/** A profile's text as the standing instructions of a session, and what of it could not be used. */
export async function profileInstructions(profile: AiProfile): Promise<{ texts: string[]; problems: string[] }> {
  const { paths, missing } = await findContextNotes(profile.contextNotes);
  const read = paths.length > 0
    ? ["Read these notes before you answer. They are standing context for this chat:", ...paths.map(notePath => `- ${notePath}`)].join("\n")
    : "";
  return {
    texts: [profile.instructions, read].filter(Boolean),
    problems: [...profile.problems, ...(missing.length > 0 ? [`These notes to read first are not there: ${missing.join(", ")}.`] : [])],
  };
}
