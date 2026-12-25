/** Undoing a change that went wrong: files go back to their old names and bytes, and nothing newer is lost. */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteOperationIssueDTO } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { forEachFew } from "../vaultBackup/files.js";
import type { Inventory } from "../vaultBackup/format.js";
import { checkObject } from "../vaultBackup/objects.js";
import { errorCode, hashContent } from "../vaultStore.js";
import type { MoveJournal, SeenFile } from "./journal.js";
import { BACKUP_DAMAGED, hashAt, inVault, readObject } from "./readVault.js";

/** Codes of a drive without hard links. */
const NO_HARD_LINK = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EXDEV"]);

/** Whether another file has the name `to`. A drive that ignores case finds `from` itself under it. */
async function isTaken(from: string, to: string): Promise<boolean> {
  if (from !== to && from.toLowerCase() === to.toLowerCase()) return (await fs.readdir(path.dirname(to))).includes(path.basename(to));
  return fs.lstat(to).then(() => true, () => false);
}

async function isSameFile(a: string, b: string): Promise<boolean> {
  const [one, other] = await Promise.all([fs.lstat(a, { bigint: true }), fs.lstat(b, { bigint: true })].map(stats => stats.catch(() => null)));
  return Boolean(one && other && one.ino !== 0n && one.dev === other.dev && one.ino === other.ino);
}

/** Gives a file another name. False, and nothing done, when something has that name. */
async function renameWithoutReplacing(from: string, to: string): Promise<boolean> {
  try {
    await fs.link(from, to);
  } catch (err) {
    const code = errorCode(err) ?? "";
    if (code !== "EEXIST" && !NO_HARD_LINK.has(code)) throw err;
    if (await isTaken(from, to)) return false;
    await fs.rename(from, to);
    return true;
  }
  await fs.unlink(from);
  return true;
}

/**
 * Writes `bytes` at `abs` in one step. Over an existing file only while it still has `expected`;
 * null means there must be none. False when somebody was faster.
 */
export async function putBytes(abs: string, bytes: Buffer, expected: string | null, mtimeNs: string): Promise<boolean> {
  const temp = path.join(path.dirname(abs), `.${path.basename(abs).slice(0, 100)}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await fs.open(temp, "wx");
  try {
    try {
      await handle.writeFile(bytes);
      const seconds = Number(mtimeNs) / 1e9;
      await handle.utimes(seconds, seconds);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (expected === null) return await renameWithoutReplacing(temp, abs);
    await fs.chmod(temp, (await fs.stat(abs)).mode & 0o7777);
    if (hashContent(await fs.readFile(abs)) !== expected) return false;
    await fs.rename(temp, abs);
    return true;
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function makeFolder(abs: string): Promise<void> {
  await fs.mkdir(abs).catch((err: unknown) => {
    if (errorCode(err) !== "EEXIST") throw err;
  });
}

/** Removes folders that are empty; one that holds something stays. */
export async function removeEmptyFolders(root: string, folders: readonly string[]): Promise<void> {
  for (const folder of folders) {
    await fs.rmdir(inVault(root, folder)).catch((err: unknown) => {
      if (!["ENOTEMPTY", "EEXIST", "ENOENT", "ENOTDIR"].includes(errorCode(err) ?? "")) throw err;
    });
  }
}

const inBackup = "Its old text is in the backup made before the change";

/**
 * Puts every file in `journal.seen` back and returns the ones it had to leave alone. A file is only
 * touched while it has the bytes seen when the trouble was recorded, and one that is back already
 * counts as done, so this can run again after a crash or once the GM has cleared the way.
 */
export async function putBack(root: string, store: string, journal: MoveJournal, { files }: Inventory): Promise<NoteOperationIssueDTO[]> {
  const originals = new Map(files.map(file => [file.path, file]));
  const skipped: NoteOperationIssueDTO[] = [];
  const skip = (message: string) => skipped.push({ message, links: [] });

  // All the bytes are looked at first, so that a damaged backup stops this before anything changed.
  await forEachFew(journal.seen, async ({ from, to }) => {
    const original = originals.get(from);
    if (!original || (await hashAt(root, from) ?? await hashAt(root, to)) === original.sha256) return;
    if (await checkObject(store, original) !== "good") throw new HttpError(422, `${BACKUP_DAMAGED}, so nothing was put back`);
  });

  // A folder comes before what it holds.
  for (const folder of new Set([...journal.removeFolders, ...journal.missingFolders ?? []].sort())) await makeFolder(inVault(root, folder));

  /** Whether the file has its old name now. */
  const putNameBack = async ({ from, to, sha256AtTo }: SeenFile): Promise<boolean> => {
    if (from === to) return true;
    const atTo = await hashAt(root, to);
    if (atTo === null) return true;
    if (await hashAt(root, from) !== null) {
      // Stopped between giving the old name and taking the new one away.
      if (await isSameFile(inVault(root, from), inVault(root, to))) {
        await fs.unlink(inVault(root, to));
        return true;
      }
      skip(`${to} was left where it is, because there is another file at ${from}`);
      return false;
    }
    if (atTo !== sha256AtTo) {
      skip(`${to} was changed since and was left where it is. ${inBackup}`);
      return false;
    }
    if (await renameWithoutReplacing(inVault(root, to), inVault(root, from))) return true;
    skip(`${to} was left where it is, because something else has the name ${from}`);
    return false;
  };

  for (const file of journal.seen) {
    const original = originals.get(file.from);
    if (!original || !(await putNameBack(file))) continue;
    const current = await hashAt(root, file.from);
    if (current === original.sha256) continue;
    const seen = file.sha256AtTo ?? file.sha256AtFrom;
    // There was nothing to put back, so whoever changed it did so later.
    if (seen === original.sha256) continue;
    if (current !== seen) {
      skip(current === null ? `${file.from} was removed since. ${inBackup}` : `${file.from} was changed since, so its text was left as it is. ${inBackup}`);
    } else if (current !== null && !file.replaceable) {
      skip(`${file.from} holds changes that may be yours, so its text was left as it is. ${inBackup}`);
    } else if (!(await putBytes(inVault(root, file.from), await readObject(store, original.sha256), current, original.mtimeNs))) {
      skip(`${file.from} was changed just now, so its text was left as it is. ${inBackup}`);
    }
  }
  await removeEmptyFolders(root, [...journal.createFolders].reverse());
  return skipped;
}
