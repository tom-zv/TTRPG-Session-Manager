/** Undoing a change that went wrong: files go back to their old names and bytes, and nothing newer is lost. */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteOperationIssueDTO } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { digestFile, forEachFew } from "../vaultBackup/files.js";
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

const identityOf = (abs: string) => fs.lstat(abs, { bigint: true });
type Identity = Awaited<ReturnType<typeof identityOf>>;
/** A drive that numbers no files gives 0. */
const isSame = (one: Identity, other: Identity) => one.ino !== 0n && one.dev === other.dev && one.ino === other.ino;

async function isSameFile(a: string, b: string): Promise<boolean> {
  const [one, other] = await Promise.all([a, b].map(abs => identityOf(abs).catch(() => null)));
  return Boolean(one && other && isSame(one, other));
}

/** `taken`: something has the new name. `replaced`: somebody put another file at the old name meanwhile. */
export type RenameResult = "done" | "taken" | "replaced";

/**
 * Gives a file another name. Unless the answer is `done`, what is at the old name stays there. `sha256` is
 * the hash of bytes that are also kept elsewhere: after `replaced` the file loses its new name again only
 * while it has them, and with any other bytes it stays there.
 *
 * Node has no rename that refuses to replace, so this links the new name and then removes the old one.
 * What is left of the gap: a file put at the old name after the last look at it and before `unlink`, with
 * nothing in between but the two calls, is lost. The same goes for the new name when it is taken away. A drive that numbers no files is not looked at. On one
 * without hard links a file that comes to the new name right before `rename` is replaced.
 */
export async function renameWithoutReplacing(from: string, to: string, sha256: string): Promise<RenameResult> {
  const before = await identityOf(from);
  try {
    await fs.link(from, to);
  } catch (err) {
    const code = errorCode(err) ?? "";
    if (code !== "EEXIST" && !NO_HARD_LINK.has(code)) throw err;
    if (await isTaken(from, to)) return "taken";
    await fs.rename(from, to);
    return "done";
  }
  const now = await identityOf(from);
  // Replaced before the link was made, the new file has both names and moves as a whole.
  if (before.ino !== 0n && !isSame(before, now) && !(await isSameFile(from, to))) {
    const linked = await identityOf(to).catch(() => null);
    if (linked && isSame(before, linked) && (await digestFile(to)).sha256 === sha256) await fs.unlink(to);
    return "replaced";
  }
  await fs.unlink(from);
  return "done";
}

/**
 * Writes `bytes` at `abs` in one step. Over an existing file only while it still has `expected`;
 * null means there must be none. False when somebody was faster.
 */
export async function putBytes(abs: string, bytes: Buffer, expected: string | null, mtimeNs: string): Promise<boolean> {
  const temp = path.join(path.dirname(abs), `.${path.basename(abs).slice(0, 100)}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await fs.open(temp, "wx");
  let isOurs = true;
  try {
    try {
      await handle.writeFile(bytes);
      const seconds = Number(mtimeNs) / 1e9;
      await handle.utimes(seconds, seconds);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (expected === null) {
      const result = await renameWithoutReplacing(temp, abs, hashContent(bytes));
      isOurs = result !== "replaced";
      return result === "done";
    }
    await fs.chmod(temp, (await fs.stat(abs)).mode & 0o7777);
    if (hashContent(await fs.readFile(abs)) !== expected) return false;
    await fs.rename(temp, abs);
    return true;
  } finally {
    if (isOurs) await fs.rm(temp, { force: true });
  }
}

/** A file that may have been written, and every content it may have been given. */
export interface WrittenFile {
  abs: string;
  contents: () => Promise<Buffer[]>;
}

/** Takes away what `putBytes` left when it was killed: a hidden file beside the target with some of its bytes. */
export async function removeLeftovers(files: readonly WrittenFile[]): Promise<void> {
  const byFolder = new Map<string, WrittenFile[]>();
  for (const file of files) {
    const folder = path.dirname(file.abs);
    byFolder.set(folder, [...byFolder.get(folder) ?? [], file]);
  }
  for (const [folder, inside] of byFolder) {
    const names = (await fs.readdir(folder).catch(() => [])).filter(name => /^\..*\.[0-9a-f]{8}\.tmp$/s.test(name));
    for (const name of names) {
      const start = name.slice(1, -".12345678.tmp".length);
      const targets = inside.filter(({ abs }) => path.basename(abs).slice(0, 100) === start);
      if (targets.length === 0) continue;
      try {
        const left = await fs.readFile(path.join(folder, name));
        for (const file of targets) {
          if (!(await file.contents()).some(content => content.subarray(0, left.length).equals(left))) continue;
          await fs.unlink(path.join(folder, name));
          break;
        }
      } catch (err) {
        console.error("Notes: a temporary file could not be removed.", err);
      }
    }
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
    // A backup of the vault was made right before this, so what was seen there is kept.
    const result = atTo === sha256AtTo ? await renameWithoutReplacing(inVault(root, to), inVault(root, from), atTo) : "replaced";
    if (result === "done") return true;
    skip(result === "taken"
      ? `${to} was left where it is, because something else has the name ${from}`
      : `${to} was changed since and was left where it is. ${inBackup}`);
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
