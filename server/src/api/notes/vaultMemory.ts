/**
 * The text of every note as the server knows it, so that what somebody else wrote can be told: an AI agent
 * writes the files by itself, and a shell command does not say which. The vault is compared with this memory;
 * every save of the app tells it, so what still differs was not written here.
 *
 * Each difference is told once, and taken as known in the same moment. Files are read, and the memory
 * changes, only in the vault's queue, so that no save of the app falls between a look and what it finds.
 */
import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { HttpError } from "src/api/HttpErrors.js";
import { openHistory, type OpenHistory } from "./noteVersions/noteHistory.js";
import { recentEntries, sameEntry, statFile, walkVault, type Entry } from "./vaultChanges/vaultChanges.js";
import { writeInTurn } from "./vaultQueue.js";
import { errorCode, hashContent, mapNotes, VAULT_UNAVAILABLE, vaultIdentity, vaultRoot } from "./vaultStore.js";

export interface NoteText {
  hash: string;
  /** Null when it is too large or no text, and so is not kept. */
  bytes: Buffer | null;
}

export interface NoteDifference {
  vaultId: string;
  path: string;
  /** Null when there was no such note. */
  before: NoteText | null;
  /** Null when it is gone. */
  after: NoteText | null;
}

export interface MemoryListener {
  /** Whether what is told matters now. If not, a vault that was replaced as a whole is simply learned anew. */
  isListening: () => boolean;
  /** Answers whether the old text is one of the GM's, and goes into the note's history. */
  differs: (difference: NoteDifference) => boolean;
  /** The app wrote this note itself. */
  wrote: (notePath: string, text: NoteText) => void;
}

interface Known extends NoteText {
  /** The file as it was when it was read. Null when that is not sure: then it is read again. */
  entry: Entry | null;
}

interface Memory {
  root: string;
  /** The root folder itself. An empty folder where a drive was mounted is another one. */
  rootId: string;
  notes: Map<string, Known>;
  walked: ReadonlyMap<string, Entry>;
}

let memory: Memory | null = null;
let listener: MemoryListener = { isListening: () => false, differs: () => false, wrote: () => {} };
export const setMemoryListener = (next: MemoryListener): void => { listener = next; };

/** A file written so shortly before it was read may have been written again in the same tick of the clock. */
const TICK_NS = 50_000_000n;

const isMissing = (err: unknown) => ["ENOENT", "ENOTDIR"].includes(errorCode(err) ?? "");

const textOf = (bytes: Buffer): NoteText => ({ hash: hashContent(bytes), bytes: isUtf8(bytes) && bytes.length <= MAX_NOTE_BYTES ? bytes : null });

export const isSameText = (a: NoteText | null, b: NoteText | null): boolean => (a?.hash ?? null) === (b?.hash ?? null);

/** Whether the folder lists the file under exactly this name, also on a drive that finds it by another. */
async function isListed(abs: string): Promise<boolean> {
  try {
    return (await fs.readdir(path.dirname(abs))).includes(path.basename(abs));
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

/**
 * The note now; "gone" when there is none, "unreadable" when it cannot be told. The name of one that was
 * not just listed is checked, which costs a look at its folder.
 */
async function readKnown(root: string, notePath: string, wasListed = false): Promise<Known | "gone" | "unreadable"> {
  const abs = path.join(root, ...notePath.split("/"));
  const entry = await statFile(root, abs, false);
  if (typeof entry === "string") return entry;
  if (entry.kind !== "file") return "gone";
  try {
    if (!wasListed && !(await isListed(abs))) return "gone";
    if (entry.size > BigInt(MAX_NOTE_BYTES)) return { hash: `large ${entry.size} ${entry.mtimeNs}`, bytes: null, entry };
    const text = textOf(await fs.readFile(abs));
    const isSettled = sameEntry(entry, asEntry(await statFile(root, abs, false)))
      && BigInt(Date.now()) * 1_000_000n - entry.mtimeNs > TICK_NS;
    return { ...text, entry: isSettled ? entry : null };
  } catch (err) {
    return isMissing(err) ? "gone" : "unreadable";
  }
}

const asEntry = (entry: Entry | "gone" | "unreadable"): Entry | undefined => (typeof entry === "string" ? undefined : entry);

/** The note's text on disk now, or null when there is no note of exactly this name. In the queue. */
export async function readNoteNow(notePath: string): Promise<{ vaultId: string; text: NoteText | null }> {
  const root = await vaultRoot();
  const now = await readKnown(root, notePath);
  if (now === "unreadable") throw new HttpError(503, `${notePath} cannot be read now`);
  return { vaultId: vaultIdentity(root), text: now === "gone" ? null : { hash: now.hash, bytes: now.bytes } };
}

async function identify(root: string): Promise<string> {
  try {
    const { dev, ino } = await fs.stat(root);
    return `${dev}:${ino}`;
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }
}

/** Tells a difference, and keeps the text it replaced in the note's history. */
async function tell(difference: NoteDifference, history: () => Promise<OpenHistory>): Promise<void> {
  const isOld = listener.differs(difference);
  // Why it could not be kept is logged there. The difference is told all the same.
  if (isOld && difference.before?.bytes) await (await history()).keep(difference.path, difference.before.bytes, "agent");
}

async function look(isShared: boolean): Promise<string[]> {
  const root = await vaultRoot();
  const rootId = await identify(root);
  // Another folder at the same place: its drive was mounted again, or went away and left an empty one.
  const isReplaced = memory?.root === root && memory.rootId !== rootId;
  if (isReplaced && listener.isListening()) throw new HttpError(503, VAULT_UNAVAILABLE);
  const earlier = memory?.root === root && !isReplaced ? memory : null;
  const recent = isShared ? await recentEntries(root) : null;
  const { found, unread } = recent ? { found: recent, unread: [] as string[] } : await walkVault(root, earlier?.walked ?? new Map());

  await writeInTurn(async () => {
    const mine: Memory = earlier ?? { root, rootId, notes: new Map(), walked: found };
    /** Linked notes are left out: their text is another file's, which counts by itself. */
    const isNote = (entry: Entry | undefined): boolean => entry?.kind === "file" && !entry.isLink;
    const gone = [...mine.notes.keys()].filter(known => !isNote(found.get(known)));
    const others = [...found].flatMap(([file, entry]) => {
      if (!file.endsWith(".md") || !isNote(entry)) return [];
      const known = mine.notes.get(file);
      return known?.entry && sameEntry(known.entry, entry) ? [] : [file];
    });
    // What went comes first: a note that was moved is undone in the other order.
    const paths = [...gone.sort(), ...others.sort()];
    const texts = await mapNotes(paths, file => readKnown(root, file, found.has(file)));
    // The vault can have gone away while it was read.
    if (await identify(root) !== rootId) throw new HttpError(503, VAULT_UNAVAILABLE);

    let history: Promise<OpenHistory> | undefined;
    for (const [index, file] of paths.entries()) {
      const now = texts[index]!;
      if (now === "unreadable") {
        if (!unread.some(folder => file.startsWith(`${folder}/`))) unread.push(file);
        // Without its entry, so that it is read again although nothing about the file changes.
        if (!earlier) mine.notes.set(file, { hash: "unreadable", bytes: null, entry: null });
        continue;
      }
      const before = mine.notes.get(file) ?? null;
      if (now === "gone") mine.notes.delete(file);
      else mine.notes.set(file, now);
      const after = now === "gone" ? null : now;
      if (earlier && !isSameText(before, after)) {
        await tell({ vaultId: vaultIdentity(root), path: file, before, after }, () => history ??= openHistory());
      }
    }
    mine.walked = found;
    memory = mine;
  });
  return unread;
}

let looking: Promise<unknown> = Promise.resolve();

/**
 * Compares the vault with the memory, tells what differs and takes it as known. The first time it only
 * learns the vault. Answers the folders and files that could not be read, whose changes are not known.
 * With `isShared` a look the Notes page made a moment ago is good enough. Fails when there is no vault.
 */
export function lookAtNotes(isShared = false): Promise<string[]> {
  const mine = looking.then(() => look(isShared));
  looking = mine.catch(() => {});
  return mine;
}

/** The text the memory has of a note; undefined when it knows no such note. */
export function rememberedText(notePath: string): (NoteText & { vaultId: string }) | undefined {
  const known = memory?.notes.get(notePath);
  return known && { hash: known.hash, bytes: known.bytes, vaultId: vaultIdentity(memory!.root) };
}

/** The place of a note in the memory: a linked note is the file it leads to. Null when the memory is of another vault. */
async function placeOf(notePath: string): Promise<string | null> {
  if (!memory || memory.root !== await vaultRoot()) return null;
  try {
    return path.relative(memory.root, await fs.realpath(path.join(memory.root, ...notePath.split("/")))).split(path.sep).join("/");
  } catch (err) {
    if (isMissing(err)) return notePath;
    throw err;
  }
}

/**
 * The app is about to replace this text, or null for a note that was not there. One the memory does not
 * have was written by somebody else, and is told before the memory goes on. In the queue. Never throws.
 */
export async function tellReplaced(notePath: string, replaced: Buffer | null, history: OpenHistory): Promise<void> {
  try {
    const place = await placeOf(notePath);
    if (place === null || !memory) return;
    const before = memory.notes.get(place) ?? null;
    const after = replaced && textOf(replaced);
    if (isSameText(before, after)) return;
    if (after) memory.notes.set(place, { ...after, entry: null });
    else memory.notes.delete(place);
    await tell({ vaultId: vaultIdentity(memory.root), path: place, before, after }, () => Promise.resolve(history));
  } catch (err) {
    console.error("Notes: the memory of the vault could not be told of a save.", errorCode(err));
  }
}

/** The app wrote this text. In the queue, right after the file. Never throws. */
export async function tellWritten(notePath: string, written: Buffer): Promise<void> {
  try {
    const place = await placeOf(notePath);
    if (place === null || !memory) return;
    const text = textOf(written);
    // Read again at the next look: an agent can have written since.
    memory.notes.set(place, { ...text, entry: null });
    listener.wrote(place, text);
  } catch (err) {
    console.error("Notes: the memory of the vault could not be told of a save.", errorCode(err));
  }
}
