import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteDTO, NoteTreeDTO, NoteTreeEntryDTO } from "shared/DTO/notes/types.js";
import {
  MAX_NOTE_BYTES,
  MAX_TREE_NOTES,
  assetContentType,
  validateAssetPath,
  validateNotePath,
} from "shared/domain/notes/vaultPath.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";

const VAULT_UNAVAILABLE = "The notes vault directory is not available";
const VAULT_NOT_CONFIGURED = "No notes vault is configured";
const NOTE_CHANGED = "The note changed on disk since you opened it";
const NOT_UTF8 =
  "This note is not saved as UTF-8, so saving it here would damage its characters. Edit it in Obsidian.";

/** The configured vault root, or null when NOTES_VAULT_DIR is unset or blank. Read on every call. */
export function getVaultDir(): string | null {
  const dir = process.env.NOTES_VAULT_DIR?.trim() || null;
  return dir === null ? null : path.resolve(dir);
}

export function hashContent(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function errorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
    return err.code;
  }
  return undefined;
}

function isVisibleVaultTarget(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep).every((segment) => !segment.startsWith("."))
  );
}

function compareCaseInsensitive(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The real path of the configured vault; 503 when it is unset or cannot be resolved. */
async function vaultRoot(): Promise<string> {
  const dir = getVaultDir();
  if (dir === null) throw new HttpError(503, VAULT_NOT_CONFIGURED);
  try {
    return await fs.realpath(dir);
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }
}

/**
 * Resolves a validated vault-relative path to a visible target inside the vault.
 * Missing, hidden and outside targets give the same NotFoundError.
 */
async function resolveInside(rel: string, notFoundMessage: string): Promise<string> {
  const root = await vaultRoot();
  let abs: string;
  try {
    abs = await fs.realpath(path.join(root, ...rel.split("/")));
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") throw new NotFoundError(notFoundMessage);
    throw err;
  }
  if (!isVisibleVaultTarget(root, abs)) throw new NotFoundError(notFoundMessage);
  return abs;
}

export async function listVault(limit = MAX_TREE_NOTES): Promise<NoteTreeDTO> {
  const dir = getVaultDir();
  if (dir === null) return { configured: false, notes: [], assets: [], truncated: false };

  let root: string;
  try {
    root = await fs.realpath(dir);
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }

  const notes: string[] = [];
  const assets: string[] = [];
  let truncated = false;

  const walk = async (folder: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(folder, { withFileTypes: true });
    } catch (err) {
      if (folder === root) throw new HttpError(503, VAULT_UNAVAILABLE);
      throw err;
    }
    entries.sort((a, b) => compareCaseInsensitive(a.name, b.name));

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const abs = path.join(folder, entry.name);

      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }

      const rel = path.relative(root, abs).split(path.sep).join("/");
      const isNote = entry.name.endsWith(".md");
      const pathProblem = isNote ? validateNotePath(rel) : validateAssetPath(rel);
      if (pathProblem) continue;

      if (entry.isSymbolicLink()) {
        try {
          const target = await fs.realpath(abs);
          if (!isVisibleVaultTarget(root, target)) continue;
          if (!(await fs.stat(target)).isFile()) continue;
        } catch {
          continue;
        }
      } else if (!entry.isFile()) {
        continue;
      }

      if (!isNote) {
        assets.push(rel);
      } else if (notes.length < limit) {
        notes.push(rel);
      } else {
        truncated = true;
      }
    }
  };

  await walk(root);

  notes.sort(compareCaseInsensitive);
  assets.sort(compareCaseInsensitive);
  const noteEntries: NoteTreeEntryDTO[] = notes.map((notePath) => ({ path: notePath }));
  return { configured: true, notes: noteEntries, assets, truncated };
}

export async function readNote(notePath: string): Promise<NoteDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);

  const abs = await resolveInside(notePath, "Note not found");
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError("Note not found");
  if (stats.size > MAX_NOTE_BYTES) throw new HttpError(413, "Note is larger than 1 MB");

  const bytes = await fs.readFile(abs);
  return { path: notePath, content: bytes.toString("utf8"), hash: hashContent(bytes) };
}

async function assertUnchanged(abs: string, expectedHash: string): Promise<void> {
  const current = await fs.readFile(abs);
  if (hashContent(current) !== expectedHash) throw new HttpError(412, NOTE_CHANGED);
  // A read decodes invalid bytes to U+FFFD, so saving that text back would replace them (10-R2).
  if (!isUtf8(current)) throw new HttpError(422, NOT_UTF8);
}

/** Replaces an existing note that still has the content the caller read. Never creates a note. */
export async function writeNote(
  notePath: string,
  content: string,
  expectedHash: string,
): Promise<NoteDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);

  const abs = await resolveInside(notePath, "Note not found");
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError("Note not found");

  const bytes = Buffer.from(content, "utf8");
  if (bytes.length > MAX_NOTE_BYTES) throw new HttpError(413, "Note is larger than 1 MB");
  await assertUnchanged(abs, expectedHash);

  // Written beside the target, so the rename replaces the note in one step.
  const temp = path.join(
    path.dirname(abs),
    `.${path.basename(abs)}.${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    await fs.writeFile(temp, bytes, { flag: "wx" });
    await fs.chmod(temp, stats.mode & 0o7777);
    // Obsidian may have saved while the temp file was being written.
    await assertUnchanged(abs, expectedHash);
    await fs.rename(temp, abs);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
  return { path: notePath, content, hash: hashContent(bytes) };
}

export async function resolveAsset(
  assetPath: string,
): Promise<{ absolutePath: string; contentType: string }> {
  const problem = validateAssetPath(assetPath);
  if (problem) throw new ValidationError(problem);

  const abs = await resolveInside(assetPath, "Asset not found");
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError("Asset not found");
  return { absolutePath: abs, contentType: assetContentType(assetPath) };
}
