/**
 * Removing files from the vault and writing them back, and what to do when that stopped half way. What
 * happened is always read from the disk. No step is run again to find out.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteOperationIssueDTO, NoteOperationRecovery } from "shared/DTO/notes/types.js";
import { folderOf } from "shared/domain/notes/noteReferences.js";
import { closeJournal, type RestoreJournal, type TrashJournal } from "../operations/journal.js";
import { putBytes, removeEmptyFolders } from "../operations/putBack.js";
import { hashAt, inVault, readObject } from "../operations/readVault.js";
import type { InventoryFile } from "../vaultBackup/format.js";
import { checkObject } from "../vaultBackup/objects.js";
import { errorCode } from "../vaultStore.js";
import { readRecord, removeRecord, writeRecord, type TrashRecord } from "./trashStore.js";

const say = (messages: readonly string[]): NoteOperationIssueDTO[] => messages.map(message => ({ message, links: [] }));

/** Whether a real folder is at exactly this name. */
async function isFolder(root: string, rel: string): Promise<boolean> {
  const abs = inVault(root, rel);
  try {
    return (await fs.readdir(path.dirname(abs))).includes(path.basename(abs)) && (await fs.lstat(abs)).isDirectory();
  } catch (err) {
    if (errorCode(err) === "ENOENT" || errorCode(err) === "ENOTDIR") return false;
    throw err;
  }
}

/** Makes the folder and those it lies in where they are missing. False when something else is in the way. */
async function makeFolders(root: string, folder: string): Promise<boolean> {
  const segments = folder === "" ? [] : folder.split("/");
  for (const index of segments.keys()) {
    const abs = inVault(root, segments.slice(0, index + 1).join("/"));
    try {
      await fs.mkdir(abs);
    } catch (err) {
      if (errorCode(err) !== "EEXIST") throw err;
      // Never through a link to another place.
      if (!(await fs.lstat(abs)).isDirectory()) return false;
    }
  }
  return true;
}

/**
 * Removes a file whose bytes are in the store. False, and nothing done, when it has other bytes or was
 * written while it was read. One that is gone already counts as done.
 */
async function removeFile(root: string, { path: rel, sha256 }: InventoryFile): Promise<boolean> {
  const abs = inVault(root, rel);
  const look = () => fs.lstat(abs, { bigint: true }).catch((err: unknown) => {
    if (errorCode(err) === "ENOENT" || errorCode(err) === "ENOTDIR") return null;
    throw err;
  });
  const before = await look();
  const hash = await hashAt(root, rel);
  if (hash === null && before === null) return true;
  if (hash !== sha256 || before === null) return false;
  const after = await look();
  if (after === null || after.ino !== before.ino || after.size !== before.size || after.mtimeNs !== before.mtimeNs) return false;
  await fs.unlink(abs);
  return true;
}

/** Takes away what `putBytes` left when it was killed: a hidden file beside the target with some of its bytes. */
async function removeLeftovers(store: string, root: string, files: readonly InventoryFile[]): Promise<void> {
  const byFolder = new Map<string, InventoryFile[]>();
  for (const file of files) {
    const folder = path.dirname(inVault(root, file.path));
    byFolder.set(folder, [...byFolder.get(folder) ?? [], file]);
  }
  for (const [folder, inside] of byFolder) {
    const names = (await fs.readdir(folder).catch(() => [])).filter(name => /^\..*\.[0-9a-f]{8}\.tmp$/s.test(name));
    for (const name of names) {
      const file = inside.find(({ path: rel }) => name.slice(1, -".12345678.tmp".length) === path.basename(rel).slice(0, 100));
      if (!file) continue;
      try {
        const left = await fs.readFile(path.join(folder, name));
        if ((await readObject(store, file.sha256)).subarray(0, left.length).equals(left)) await fs.unlink(path.join(folder, name));
      } catch (err) {
        console.error("Notes: a temporary file could not be removed.", err);
      }
    }
  }
}

/** The files whose stored bytes are missing or wrong. */
export async function findDamaged(store: string, files: readonly InventoryFile[]): Promise<string[]> {
  const damaged: string[] = [];
  for (const file of files) if (await checkObject(store, file) !== "good") damaged.push(file.path);
  return damaged;
}

/** Called after each file, for the progress the page shows. */
type OnFile = () => void;

/** The removal itself. Its record and the backup are on disk. Answers why it stopped, or null. */
export async function removeFromVault(
  store: string,
  root: string,
  journal: TrashJournal,
  records: readonly TrashRecord[],
  onFile: OnFile,
): Promise<string | null> {
  for (const record of records) await writeRecord(store, record);
  for (const file of journal.files) {
    if (!(await removeFile(root, file))) return `${file.path} was changed just now, so it was left alone`;
    // Kept in memory until the end: a process that dies leaves the disk to tell.
    journal.gone.push(file.path);
    onFile();
  }
  for (const folder of journal.removeFolders) {
    await removeEmptyFolders(root, [folder]);
    if (await isFolder(root, folder)) return `The folder ${folder} holds something new, so it was left alone`;
    journal.gone.push(folder);
  }
  return null;
}

/** Writes an entry's files. Answers why it stopped, or null. */
export async function writeToVault(store: string, root: string, journal: RestoreJournal, onFile: OnFile): Promise<string | null> {
  for (const folder of journal.createFolders) {
    if (!(await makeFolders(root, folder))) return `Something else has the name of the folder ${folder}`;
  }
  for (const file of journal.files) {
    if (!(await writeFile(store, root, file))) return `Something else came to ${file.path} just now`;
    onFile();
  }
  return null;
}

/** False when another file is there. The same bytes count as written. */
async function writeFile(store: string, root: string, { path: rel, sha256, mtimeNs }: InventoryFile): Promise<boolean> {
  if (await hashAt(root, rel) === sha256) return true;
  return await putBytes(inVault(root, rel), await readObject(store, sha256), null, mtimeNs) || await hashAt(root, rel) === sha256;
}

/** How an operation ends when the vault is as it was before. `restored`: the GM put it back. */
type Undone = "failed" | "restored";

interface TrashLook {
  /** Files and folders that are not in the vault, one whose place somebody took included. */
  gone: string[];
  /** What is still there. */
  there: string[];
  /** Of those, files that hold something else now. */
  changed: string[];
  /** Of the gone ones, those with another file in their place. */
  taken: string[];
}

/** `isKnown` is false after a crash, when nothing but the disk tells what went. */
async function lookAtRemoval(root: string, { files, removeFolders, gone }: TrashJournal, isKnown = true): Promise<TrashLook> {
  const known = new Set(gone);
  const look: TrashLook = { gone: [], there: [], changed: [], taken: [] };
  const hashes: (string | null)[] = [];
  for (const file of files) hashes.push(await hashAt(root, file.path));
  if (!isKnown) {
    // They go in order, so none went after the first that is as it was. One before it may have gone, and
    // then what is there now is a new file and not an edit.
    const first = files.findIndex((file, index) => hashes[index] === file.sha256);
    for (const file of first < 0 ? files : files.slice(0, first)) known.add(file.path);
  }
  for (const [index, { path: rel, sha256 }] of files.entries()) {
    const hash = hashes[index] ?? null;
    if (hash === null || hash !== sha256 && known.has(rel)) {
      look.gone.push(rel);
      if (hash !== null) look.taken.push(rel);
      continue;
    }
    look.there.push(rel);
    if (hash !== sha256) look.changed.push(rel);
  }
  for (const folder of removeFolders) {
    if (!(await isFolder(root, folder))) look.gone.push(folder);
    // One that was gone and is there again is somebody's new one, or was put back.
    else if (!known.has(folder)) look.there.push(folder);
  }
  return look;
}

const inBackup = "Its old text is in the backup made before the change";
const takenText = (rel: string) => `There is another file at ${rel}`;
const changedText = (rel: string) => `${rel} was changed since and was left as it is. ${inBackup}`;

/** Says what the disk shows of a removal, and ends the operation when it was done wholly or not at all. */
async function settleRemoval(store: string, root: string, journal: TrashJournal, undone: Undone, message: string | null, isKnown = true): Promise<void> {
  await removeLeftovers(store, root, journal.files);
  let look = await lookAtRemoval(root, journal, isKnown);
  const areFilesGone = journal.files.length > 0 && journal.files.every(file => look.gone.includes(file.path));
  if (areFilesGone) {
    // It may have stopped between the last file and the folders, which are taken away only when empty.
    await removeEmptyFolders(root, journal.removeFolders);
    look = await lookAtRemoval(root, journal, isKnown);
  }
  if (look.gone.length === 0) {
    const ending: Partial<TrashJournal> = {
      state: undone, problems: say(look.changed.map(changedText)), gone: [],
      message: undone === "failed" ? `${message ?? "It could not be done"}. Nothing was removed` : null,
    };
    await closeJournal(store, journal, ending);
    for (const { id } of journal.entries) await removeRecord(store, id);
    return;
  }
  const problems = [
    ...look.taken.map(takenText),
    ...look.there.map(rel => (look.changed.includes(rel) ? changedText(rel) : `${rel} is still in the vault`)),
  ];
  if (problems.length === 0) {
    for (const { id, path: rel } of journal.entries) {
      if (await readRecord(store, journal.vaultId, id) === null) problems.push(`The entry of ${rel} in the trash cannot be read`);
    }
    problems.push(...(await findDamaged(store, journal.files)).map(rel => `The stored copy of ${rel} is missing or damaged`));
    if (problems.length === 0) return closeJournal<TrashJournal>(store, journal, { state: "verified", problems: [], message: null, gone: look.gone });
  }
  await closeJournal<TrashJournal>(store, journal, { state: "needs-recovery", problems: say(problems), message, gone: look.gone });
}

/** Writes back what is missing. Nothing in the vault is replaced. */
async function undoRemoval(store: string, root: string, journal: TrashJournal): Promise<void> {
  const problems: string[] = [];
  const blocked: string[] = [];
  for (const folder of [...journal.removeFolders].reverse()) {
    if (!(await makeFolders(root, folder))) problems.push(`Something else has the name of the folder ${folder}`);
  }
  const known = new Set(journal.gone);
  for (const file of journal.files) {
    const current = await hashAt(root, file.path);
    if (current === file.sha256 || current !== null && !known.has(file.path)) continue;
    if (current !== null) {
      blocked.push(takenText(file.path));
    } else if (await checkObject(store, file) !== "good") {
      blocked.push(`The stored copy of ${file.path} is missing or damaged, so it could not be put back`);
    } else {
      const isWritten = await makeFolders(root, folderOf(file.path)) && await writeFile(store, root, file);
      if (!isWritten) blocked.push(`Something else is in the way of ${file.path}`);
    }
  }
  problems.push(...blocked);
  if (problems.length === 0) return settleRemoval(store, root, journal, "restored", "Everything else was put back");
  const { gone } = await lookAtRemoval(root, journal);
  await closeJournal<TrashJournal>(store, journal, { state: "needs-recovery", problems: say(problems), message: "Everything else was put back", gone });
}

interface RestoreLook {
  /** Files this operation writes, by whether they are there, are missing, or hold something else. */
  there: InventoryFile[];
  missing: string[];
  others: string[];
  /** What else the entry needs and is not there. */
  lost: string[];
  folders: string[];
}

async function lookAtReturn(root: string, { files, alreadyThere, createFolders }: RestoreJournal): Promise<RestoreLook> {
  const look: RestoreLook = { there: [], missing: [], others: [], lost: [], folders: [] };
  for (const file of files) {
    const hash = await hashAt(root, file.path);
    if (hash === file.sha256) look.there.push(file);
    else (hash === null ? look.missing : look.others).push(file.path);
  }
  for (const { path: rel, sha256 } of alreadyThere) if (await hashAt(root, rel) !== sha256) look.lost.push(rel);
  for (const folder of createFolders) (await isFolder(root, folder) ? look.folders : look.lost).push(folder);
  return look;
}

async function markRestored(store: string, { vaultId, entries }: RestoreJournal, restoredAt: string | null): Promise<void> {
  for (const { id } of entries) {
    const record = await readRecord(store, vaultId, id);
    if (record !== null && (record.restoredAt === null) !== (restoredAt === null)) await writeRecord(store, { ...record, restoredAt });
  }
}

const notBack = ({ missing, others, lost }: RestoreLook): string[] => [
  ...missing.map(rel => `${rel} is not there`),
  ...others.map(rel => `${rel} is another file`),
  ...lost.map(rel => `${rel} is not there as it was`),
];

/** Says what the disk shows of a restore, and ends the operation when it was done wholly or not at all. */
async function settleReturn(store: string, root: string, journal: RestoreJournal, undone: Undone, message: string | null): Promise<void> {
  await removeLeftovers(store, root, journal.files);
  const look = await lookAtReturn(root, journal);
  if (notBack(look).length === 0) {
    // The entry first: should the process die in between, this is judged again.
    await markRestored(store, journal, new Date().toISOString());
    return closeJournal<RestoreJournal>(store, journal, { state: "verified", problems: [], message: null });
  }
  await markRestored(store, journal, null);
  if (look.there.length > 0) {
    return closeJournal<RestoreJournal>(store, journal, { state: "needs-recovery", problems: say(notBack(look)), message });
  }
  await removeEmptyFolders(root, [...journal.createFolders].reverse());
  const { others, folders } = await lookAtReturn(root, journal);
  await closeJournal<RestoreJournal>(store, journal, {
    state: undone,
    message: undone === "failed" ? `${message ?? "It could not be done"}. Nothing was restored` : null,
    problems: say([
      ...others.map(rel => `${rel} is another file and was left as it is`),
      ...folders.map(rel => `The folder ${rel} holds something new and was left`),
    ]),
  });
}

/** Takes back out what a stopped restore wrote. The entry stays in the trash. */
async function undoReturn(store: string, root: string, journal: RestoreJournal): Promise<void> {
  // First, so that the entry is listed again before any of its files goes.
  await markRestored(store, journal, null);
  const { there } = await lookAtReturn(root, journal);
  const damaged = await findDamaged(store, there);
  // A file goes only while its bytes are safe in the store.
  for (const file of there) if (!damaged.includes(file.path)) await removeFile(root, file);
  await settleReturn(store, root, journal, "restored", damaged.length > 0
    ? `Not taken out again, because the stored copy is missing or damaged: ${damaged.join(", ")}`
    : "Everything else was taken out again");
}

/**
 * Reads from the disk how a removal or restore went. `message` says why it ended early, if it did.
 * `wasWatched` is false when the process that ran it is gone.
 */
export const settleEntries = (
  store: string, root: string, journal: TrashJournal | RestoreJournal, message: string | null, wasWatched: boolean,
): Promise<void> =>
  journal.kind === "trash" ? settleRemoval(store, root, journal, "failed", message, wasWatched) : settleReturn(store, root, journal, "failed", message);

/** Carries out one of the three answers to a removal or restore that stopped half way. */
export async function recoverEntries(
  store: string,
  root: string,
  journal: TrashJournal | RestoreJournal,
  action: NoteOperationRecovery,
): Promise<void> {
  if (action === "check") {
    return journal.kind === "trash"
      ? settleRemoval(store, root, journal, "restored", journal.message)
      : settleReturn(store, root, journal, "restored", journal.message);
  }
  if (action === "restore") return journal.kind === "trash" ? undoRemoval(store, root, journal) : undoReturn(store, root, journal);
  await removeLeftovers(store, root, journal.files);
  // The entry stays in the trash with everything in it, whatever is in the vault.
  const problems = journal.kind === "trash"
    ? (await lookAtRemoval(root, journal)).there.map(rel => `${rel} is still in the vault`)
    : notBack(await lookAtReturn(root, journal));
  if (journal.kind === "restore" && problems.length > 0) await markRestored(store, journal, null);
  await closeJournal<TrashJournal | RestoreJournal>(store, journal, { state: "accepted", problems: say(problems), message: null });
}
