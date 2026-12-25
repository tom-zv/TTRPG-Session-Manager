import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "src/api/HttpErrors.js";
import { errorCode } from "../vaultStore.js";

export interface WalkedFile {
  path: string;
  abs: string;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}

export interface VaultTree {
  /** In path order, as are the others. */
  files: WalkedFile[];
  folders: string[];
  hidden: number;
  special: number;
  symlinks: string[];
}

/** An entry was not there any more, or was something else: the vault changed and is read again. */
export class VaultMoved extends Error {}

/** An entry of the vault that is there and cannot be read. */
export class VaultUnreadable extends HttpError {
  constructor(readonly entry: string, reason: string) {
    super(422, reason);
  }
}

const GONE = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"]);

/** A read error in the vault: either the entry is gone, or the backup fails and names it. */
export function vaultReadFailure(err: unknown, rel: string): Error {
  if (err instanceof HttpError || err instanceof VaultMoved) return err;
  if (GONE.has(errorCode(err) ?? "")) return new VaultMoved(rel);
  console.error("Notes backup: the vault could not be read.", err);
  const entry = rel || "The vault's folder";
  return new VaultUnreadable(entry, `"${entry}" could not be read, so no backup was made`);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Everything visible under `root`. Names that start with a dot, symlinks and special files are
 * counted and never opened. Folders are read side by side, as the note list does.
 */
export async function walkTree(root: string): Promise<VaultTree> {
  const tree: VaultTree = { files: [], folders: [], hidden: 0, special: 0, symlinks: [] };

  const walk = async (folder: string, prefix: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(folder, { withFileTypes: true });
    } catch (err) {
      throw vaultReadFailure(err, prefix.slice(0, -1));
    }
    await Promise.all(entries.map(({ name }) => visit(path.join(folder, name), prefix + name, name)));
  };

  const visit = async (abs: string, rel: string, name: string): Promise<void> => {
    if (name.startsWith(".")) {
      tree.hidden++;
      return;
    }
    let stats;
    try {
      stats = await fs.lstat(abs, { bigint: true });
    } catch (err) {
      // Such a name was decoded with a replacement character, so it never finds its file.
      if (name.includes("\uFFFD")) throw new VaultUnreadable(rel, `The name of "${rel}" is not valid text, so no backup was made. Rename it`);
      throw vaultReadFailure(err, rel);
    }
    if (stats.isSymbolicLink()) {
      tree.symlinks.push(rel);
    } else if (stats.isDirectory()) {
      tree.folders.push(rel);
      await walk(abs, rel + "/");
    } else if (stats.isFile()) {
      const { dev, ino, size, mtimeNs } = stats;
      tree.files.push({ path: rel, abs, dev, ino, size, mtimeNs });
    } else {
      tree.special++;
    }
  };

  await walk(root, "");
  tree.files.sort((a, b) => byText(a.path, b.path));
  tree.folders.sort(byText);
  tree.symlinks.sort(byText);
  return tree;
}

export type FileIdentity = Pick<WalkedFile, "dev" | "ino" | "size" | "mtimeNs">;

export const sameFile = (a: FileIdentity, b: FileIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

export function sameTree(a: VaultTree, b: VaultTree): boolean {
  return a.files.length === b.files.length && a.folders.length === b.folders.length
    && a.files.every((file, i) => file.path === b.files[i]!.path && sameFile(file, b.files[i]!))
    && a.folders.every((folder, i) => folder === b.folders[i]);
}
