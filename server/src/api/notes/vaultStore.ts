import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  NoteAssetUploadDTO,
  NoteDTO,
  NoteSearchHitDTO,
  NoteSearchResponseDTO,
  NoteTreeDTO,
  NoteTreeEntryDTO,
} from "shared/DTO/notes/types.js";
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
const NOTE_NOT_FOUND = "Note not found";
const FOLDER_NOT_FOUND = "Folder not found";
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

/** Opaque, stable identity of a vault: the same canonical root always gives the same id. */
function vaultIdentity(root: string): string {
  return createHash("sha256").update(`notes-vault-v1:${root}`, "utf8").digest("hex");
}

/**
 * Resolves a validated vault-relative path to a visible target inside the vault.
 * Missing, hidden and outside targets give the same NotFoundError.
 */
async function resolveInside(rel: string, notFoundMessage: string): Promise<string> {
  return resolveVisible(await vaultRoot(), rel, notFoundMessage);
}

async function resolveVisible(root: string, rel: string, notFoundMessage: string): Promise<string> {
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
  if (dir === null) {
    return { configured: false, vaultId: null, notes: [], assets: [], truncated: false };
  }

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
  return { configured: true, vaultId: vaultIdentity(root), notes: noteEntries, assets, truncated };
}

export async function readNote(notePath: string): Promise<NoteDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);

  const abs = await resolveInside(notePath, NOTE_NOT_FOUND);
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError(NOTE_NOT_FOUND);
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

  const abs = await resolveInside(notePath, NOTE_NOT_FOUND);
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError(NOTE_NOT_FOUND);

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

/**
 * The existing, visible folder a new file at `rel` goes into, resolved to its real path.
 * Path validation has already refused dot segments; this refuses a folder that is missing, not a
 * directory, or that resolves (through a symlink) to a hidden place or outside the vault.
 */
async function resolveParentFolder(
  root: string,
  rel: string,
): Promise<{ parentAbs: string; parentRel: string; leaf: string }> {
  const segments = rel.split("/");
  const leaf = segments.pop() ?? "";
  const parentRel = segments.join("/");
  if (parentRel === "") return { parentAbs: root, parentRel, leaf };

  let parentAbs: string;
  try {
    parentAbs = await fs.realpath(path.join(root, ...segments));
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") throw new NotFoundError(FOLDER_NOT_FOUND);
    throw err;
  }
  if (parentAbs !== root && !isVisibleVaultTarget(root, parentAbs)) {
    throw new NotFoundError(FOLDER_NOT_FOUND);
  }
  if (!(await fs.stat(parentAbs)).isDirectory()) throw new NotFoundError(FOLDER_NOT_FOUND);
  return { parentAbs, parentRel, leaf };
}

/**
 * Creates an empty note in an existing visible folder. The file is created exclusively, so an
 * existing file, folder or symlink (even a dangling one) at that name is a 409 and keeps its bytes.
 */
export async function createNote(notePath: string): Promise<NoteDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);

  const root = await vaultRoot();
  const { parentAbs, leaf } = await resolveParentFolder(root, notePath);
  const empty = Buffer.alloc(0);
  try {
    await fs.writeFile(path.join(parentAbs, leaf), empty, { flag: "wx" });
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw new HttpError(409, "Note already exists");
    throw err;
  }
  return { path: notePath, content: "", hash: hashContent(empty) };
}

export const MAX_PASTED_IMAGE_BYTES = 8 * 1024 * 1024;

const PASTED_IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg" } as const;

export type PastedImageType = keyof typeof PASTED_IMAGE_EXTENSIONS;

export function isPastedImageType(mediaType: string): mediaType is PastedImageType {
  return Object.hasOwn(PASTED_IMAGE_EXTENSIONS, mediaType);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR = Buffer.from("IHDR", "latin1");

/** True when the bytes start like a file of the declared type. */
function hasImageSignature(mediaType: PastedImageType, bytes: Buffer): boolean {
  if (mediaType === "image/png") {
    return (
      bytes.length >= 24 &&
      bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
      bytes.subarray(12, 16).equals(PNG_IHDR)
    );
  }
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function pastedImageName(mediaType: PastedImageType): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `pasted-image-${stamp}-${randomBytes(4).toString("hex")}.${PASTED_IMAGE_EXTENSIONS[mediaType]}`;
}

const MAX_NAME_ATTEMPTS = 5;

/**
 * Stores a pasted PNG or JPEG beside an existing, readable note under a new unique name and
 * returns its vault-relative path. The bytes go to a hidden temp file first and are published with
 * a hard link, which fails instead of replacing anything at the chosen name; a refused or failed
 * upload leaves no visible file behind.
 */
export async function createNoteAsset(
  notePath: string,
  mediaType: string,
  bytes: Buffer,
): Promise<NoteAssetUploadDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);
  if (!isPastedImageType(mediaType)) throw new HttpError(415, "Paste a PNG or JPEG image");
  if (bytes.length === 0) throw new ValidationError("The image is empty");
  if (bytes.length > MAX_PASTED_IMAGE_BYTES) throw new HttpError(413, "Image is larger than 8 MiB");
  if (!hasImageSignature(mediaType, bytes)) {
    throw new ValidationError("The image bytes do not match its type");
  }

  const root = await vaultRoot();
  const noteAbs = await resolveVisible(root, notePath, NOTE_NOT_FOUND);
  if (!(await fs.stat(noteAbs)).isFile()) throw new NotFoundError(NOTE_NOT_FOUND);
  try {
    await fs.access(noteAbs, fs.constants.R_OK);
  } catch {
    throw new NotFoundError(NOTE_NOT_FOUND);
  }

  const { parentAbs, parentRel } = await resolveParentFolder(root, notePath);
  const temp = path.join(parentAbs, `.pasted-image.${randomBytes(4).toString("hex")}.tmp`);
  try {
    await fs.writeFile(temp, bytes, { flag: "wx" });
    for (let attempt = 1; ; attempt++) {
      const name = pastedImageName(mediaType);
      const assetPath = parentRel === "" ? name : `${parentRel}/${name}`;
      const assetProblem = validateAssetPath(assetPath);
      if (assetProblem) throw new ValidationError(assetProblem);
      try {
        await fs.link(temp, path.join(parentAbs, name));
        return { path: assetPath };
      } catch (err) {
        if (errorCode(err) !== "EEXIST" || attempt >= MAX_NAME_ATTEMPTS) throw err;
      }
    }
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export const SEARCH_QUERY_MIN = 2;
export const SEARCH_QUERY_MAX = 200;
export const MAX_SEARCH_HITS = 50;
const SEARCH_CONCURRENCY = 8;
const EXCERPT_LENGTH = 140;

/** Plain text around `index` in `line`, about EXCERPT_LENGTH characters, whitespace collapsed. */
function excerptAround(line: string, index: number, matchLength: number): string {
  const width = Math.max(EXCERPT_LENGTH, matchLength);
  let start = Math.max(0, index - Math.floor((width - matchLength) / 2));
  const end = Math.min(line.length, start + width);
  start = Math.max(0, end - width);
  const text = line.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${text}${end < line.length ? "…" : ""}`;
}

type SearchOutcome = { hit: NoteSearchHitDTO; title: boolean } | "miss" | "skipped";

async function searchOne(root: string, notePath: string, needle: string): Promise<SearchOutcome> {
  let content: string;
  try {
    const abs = await resolveVisible(root, notePath, NOTE_NOT_FOUND);
    const stats = await fs.stat(abs);
    if (!stats.isFile() || stats.size > MAX_NOTE_BYTES) return "skipped";
    const bytes = await fs.readFile(abs);
    if (bytes.length > MAX_NOTE_BYTES) return "skipped";
    content = bytes.toString("utf8");
  } catch {
    return "skipped";
  }

  const lines = content.split(/\r\n|\r|\n/);
  if (lines[0]?.startsWith("﻿")) lines[0] = lines[0].slice(1);

  const title = path.posix.basename(notePath, ".md");
  if (title.toLowerCase().includes(needle)) {
    const first = lines[0] ?? "";
    const excerpt = first.trim() === "" ? title : excerptAround(first, 0, 0);
    return { hit: { path: notePath, line: 1, excerpt }, title: true };
  }
  for (const [i, line] of lines.entries()) {
    const index = line.toLowerCase().indexOf(needle);
    if (index >= 0) {
      return {
        hit: { path: notePath, line: i + 1, excerpt: excerptAround(line, index, needle.length) },
        title: false,
      };
    }
  }
  return "miss";
}

/**
 * Case-insensitive literal search over the titles and text of the visible notes in the tree, at
 * most one hit per note. Notes that vanish, cannot be read or are over the size limit are counted
 * as skipped instead of failing the search.
 */
export async function searchNotes(query: string): Promise<NoteSearchResponseDTO> {
  const trimmed = query.trim();
  if (trimmed.length < SEARCH_QUERY_MIN || trimmed.length > SEARCH_QUERY_MAX) {
    throw new ValidationError(
      `Search text must be ${SEARCH_QUERY_MIN} to ${SEARCH_QUERY_MAX} characters`,
    );
  }
  const needle = trimmed.toLowerCase();

  const root = await vaultRoot();
  const tree = await listVault();
  const paths = tree.notes.map((note) => note.path);
  const outcomes: SearchOutcome[] = new Array<SearchOutcome>(paths.length);

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      const i = next++;
      outcomes[i] = await searchOne(root, paths[i], needle);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, paths.length) }, worker));

  const titleHits: NoteSearchHitDTO[] = [];
  const bodyHits: NoteSearchHitDTO[] = [];
  let skipped = 0;
  for (const outcome of outcomes) {
    if (outcome === "skipped") skipped++;
    else if (outcome !== "miss") (outcome.title ? titleHits : bodyHits).push(outcome.hit);
  }
  const byPath = (a: NoteSearchHitDTO, b: NoteSearchHitDTO) => compareCaseInsensitive(a.path, b.path);
  const ordered = [...titleHits.sort(byPath), ...bodyHits.sort(byPath)];

  return {
    hits: ordered.slice(0, MAX_SEARCH_HITS),
    truncated: tree.truncated || ordered.length > MAX_SEARCH_HITS,
    skipped,
  };
}
