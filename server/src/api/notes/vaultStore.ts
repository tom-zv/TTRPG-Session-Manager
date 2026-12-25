import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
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
  isPdfPath,
  validateAssetPath,
  validateFolderPath,
  validateNotePath,
  validateServedPath,
} from "shared/domain/notes/vaultPath.js";
import { diskNameProblem, newNameProblem } from "shared/domain/notes/vaultName.js";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";

export const VAULT_UNAVAILABLE = "The notes vault directory is not available";
export const VAULT_NOT_CONFIGURED = "No notes vault is configured";
const NOTE_CHANGED = "The note changed on disk since you opened it";
export const VAULT_CHANGED = "The notes vault changed since this list was loaded";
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

export function errorCode(err: unknown): string | undefined {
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
export async function vaultRoot(): Promise<string> {
  const dir = getVaultDir();
  if (dir === null) throw new HttpError(503, VAULT_NOT_CONFIGURED);
  try {
    return await fs.realpath(dir);
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }
}

/** Opaque, stable identity of a vault: the same canonical root always gives the same id. */
export function vaultIdentity(root: string): string {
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

interface VaultFile {
  /** Vault-relative. */
  path: string;
  kind: "note" | "image" | "pdf";
}

interface VaultScan {
  notes: string[];
  assets: string[];
  pdfs: string[];
  folders: string[];
  /** The note limit cut the list. */
  truncated: boolean;
  /** Notes the limit left out. */
  omittedNotes: number;
  /** Folders below the root that could not be listed, so some notes may be missing. */
  unlistedFolders: number;
}

/** Errors that mean a folder below the root cannot be listed right now (unreadable or gone). */
const UNLISTABLE_FOLDER = new Set(["EACCES", "EPERM", "ENOENT", "ENOTDIR"]);

/**
 * Walks the visible notes, images and PDFs under the canonical `root`. Directory symlinks are never
 * followed. A root that cannot be listed is a 503; a child folder that cannot be listed fails the
 * walk unless `skipUnlistableFolders` is set, in which case it is left out and reported.
 */
async function scanVault(root: string, limit: number, skipUnlistableFolders: boolean): Promise<VaultScan> {
  let unlistedFolders = 0;
  const folders: string[] = [];

  // Entries are read side by side: on a Windows drive under WSL each folder costs milliseconds. The
  // results keep the walk's order, so the note limit always cuts the same notes.
  const walk = async (folder: string): Promise<VaultFile[]> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(folder, { withFileTypes: true });
    } catch (err) {
      if (folder === root) throw new HttpError(503, VAULT_UNAVAILABLE);
      const code = errorCode(err);
      if (skipUnlistableFolders && code !== undefined && UNLISTABLE_FOLDER.has(code)) {
        unlistedFolders++;
        return [];
      }
      throw err;
    }
    entries.sort((a, b) => compareCaseInsensitive(a.name, b.name));
    return (await Promise.all(entries.map((entry) => visit(folder, entry)))).flat();
  };

  const visit = async (folder: string, entry: Dirent): Promise<VaultFile[]> => {
    if (entry.name.startsWith(".")) return [];
    const abs = path.join(folder, entry.name);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (entry.isDirectory()) {
      folders.push(rel);
      return walk(abs);
    }

    const isNote = entry.name.endsWith(".md");
    if (isNote ? validateNotePath(rel) : validateServedPath(rel)) return [];

    if (entry.isSymbolicLink()) {
      try {
        const target = await fs.realpath(abs);
        if (!isVisibleVaultTarget(root, target)) return [];
        if (!(await fs.stat(target)).isFile()) return [];
      } catch {
        return [];
      }
    } else if (!entry.isFile()) {
      return [];
    }
    return [{ path: rel, kind: isNote ? "note" : isPdfPath(rel) ? "pdf" : "image" }];
  };

  const files = await walk(root);
  const ofKind = (kind: VaultFile["kind"]) => files.filter((file) => file.kind === kind).map((file) => file.path);
  const allNotes = ofKind("note");
  const notes = allNotes.slice(0, limit).sort(compareCaseInsensitive);
  const assets = ofKind("image").sort(compareCaseInsensitive);
  const pdfs = ofKind("pdf").sort(compareCaseInsensitive);
  folders.sort(compareCaseInsensitive);
  return { notes, assets, pdfs, folders, truncated: allNotes.length > limit, omittedNotes: allNotes.length - notes.length, unlistedFolders };
}

export async function listVault(limit = MAX_TREE_NOTES): Promise<NoteTreeDTO> {
  const dir = getVaultDir();
  if (dir === null) {
    return { configured: false, vaultId: null, notes: [], folders: [], assets: [], pdfs: [], truncated: false };
  }

  let root: string;
  try {
    root = await fs.realpath(dir);
  } catch {
    throw new HttpError(503, VAULT_UNAVAILABLE);
  }

  const { notes, assets, pdfs, folders, truncated } = await scanVault(root, limit, false);
  const noteEntries: NoteTreeEntryDTO[] = notes.map((notePath) => ({ path: notePath }));
  return { configured: true, vaultId: vaultIdentity(root), notes: noteEntries, folders, assets, pdfs, truncated };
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

/** The note's bytes, which are still the ones the caller read. */
async function assertUnchanged(abs: string, expectedHash: string): Promise<Buffer> {
  const current = await fs.readFile(abs);
  if (hashContent(current) !== expectedHash) throw new HttpError(412, NOTE_CHANGED);
  // A read decodes invalid bytes to U+FFFD, so saving that text back would replace them (10-R2).
  if (!isUtf8(current)) throw new HttpError(422, NOT_UTF8);
  return current;
}

/**
 * Replaces an existing note that still has the content the caller read. Never creates a note.
 * `keep` gets the bytes that are about to be replaced by others, and must not throw. The note is
 * replaced once it is done.
 */
export async function writeNote(
  notePath: string,
  content: string,
  expectedHash: string,
  keep?: (replaced: Buffer) => Promise<void>,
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
    const replaced = await assertUnchanged(abs, expectedHash);
    if (keep && !replaced.equals(bytes)) {
      await keep(replaced);
      // Keeping waits for a disk, and what Obsidian saved meanwhile must not be lost.
      await assertUnchanged(abs, expectedHash);
    }
    await fs.rename(temp, abs);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
  return { path: notePath, content, hash: hashContent(bytes) };
}

const PDF_SIGNATURE = Buffer.from("%PDF-", "latin1");

/** Whether the file starts as a PDF does, whatever its name says. */
async function startsAsPdf(abs: string): Promise<boolean> {
  const handle = await fs.open(abs, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(PDF_SIGNATURE.length), 0, PDF_SIGNATURE.length, 0);
    return bytesRead === PDF_SIGNATURE.length && buffer.equals(PDF_SIGNATURE);
  } finally {
    await handle.close();
  }
}

/** An image or PDF of the vault, to be served. */
export async function resolveAsset(
  assetPath: string,
): Promise<{ absolutePath: string; contentType: string }> {
  const problem = validateServedPath(assetPath);
  if (problem) throw new ValidationError(problem);

  const abs = await resolveInside(assetPath, "Asset not found");
  const stats = await fs.stat(abs);
  if (!stats.isFile()) throw new NotFoundError("Asset not found");
  if (isPdfPath(assetPath) && !(await startsAsPdf(abs))) throw new HttpError(415, "This file is not a PDF");
  return { absolutePath: abs, contentType: assetContentType(assetPath) };
}

/** A directory's identity, taken with lstat so that a symlink never counts as a directory. */
interface FolderIdentity {
  abs: string;
  dev: number;
  ino: number;
}

/**
 * The folder a new file goes into, checked one segment at a time from the canonical root: every
 * directory on the way is a real directory, never a symlink, exactly like the folders the tree
 * walks. `chain` holds each directory's identity so later steps can prove nothing was swapped.
 */
interface VerifiedFolder {
  parentAbs: string;
  parentRel: string;
  leaf: string;
  chain: FolderIdentity[];
}

/** The identity of the real directory at `abs`, or null when it is missing, a file or a symlink. */
async function directoryIdentity(abs: string): Promise<FolderIdentity | null> {
  try {
    const stats = await fs.lstat(abs);
    return stats.isDirectory() ? { abs, dev: stats.dev, ino: stats.ino } : null;
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
}

/**
 * Resolves the existing, visible folder a new file at `rel` goes into. Path validation has already
 * refused dot segments; this refuses a folder that is missing, not a directory, or reached through
 * a directory symlink anywhere below the root (the configured root itself may be a symlink, since
 * `root` is its real path). The whole chain is checked again before the result is used, so a
 * folder swapped while it was being walked is refused too.
 */
async function resolveParentFolder(root: string, rel: string): Promise<VerifiedFolder> {
  const segments = rel.split("/");
  const leaf = segments.pop() ?? "";
  const chain: FolderIdentity[] = [];
  let abs = root;
  for (const segment of [null, ...segments]) {
    if (segment !== null) abs = path.join(abs, segment);
    const identity = await directoryIdentity(abs);
    if (identity === null) throw new NotFoundError(FOLDER_NOT_FOUND);
    chain.push(identity);
  }
  const folder = { parentAbs: abs, parentRel: segments.join("/"), leaf, chain };
  await assertFolderUnchanged(folder);
  return folder;
}

/** Refuses (404) when any directory of a verified folder was removed, replaced or made a symlink. */
async function assertFolderUnchanged(folder: VerifiedFolder): Promise<void> {
  for (const expected of folder.chain) {
    const current = await directoryIdentity(expected.abs);
    if (current === null || current.dev !== expected.dev || current.ino !== expected.ino) {
      throw new NotFoundError(FOLDER_NOT_FOUND);
    }
  }
}

/** Create-only flags: never open an existing entry, and never follow a symlink at the name. */
const CREATE_EXCLUSIVE =
  fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW;

/**
 * Creates an empty note in an existing visible folder. The file is created exclusively, so an
 * existing file, folder or symlink (even a dangling one) at that name is a 409 and keeps its bytes.
 * `vaultId` names the vault the caller chose the path in: the root written under must be that one,
 * or the answer is 412 and nothing is written.
 */
export async function createNote(notePath: string, vaultId: string): Promise<NoteDTO> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);

  const root = await vaultRoot();
  if (vaultIdentity(root) !== vaultId) throw new HttpError(412, VAULT_CHANGED);
  const folder = await resolveParentFolder(root, notePath);
  let handle: FileHandle;
  try {
    handle = await fs.open(path.join(folder.parentAbs, folder.leaf), CREATE_EXCLUSIVE, 0o666);
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw new ConflictError("Note already exists", { code: "exists" });
    throw err;
  }
  await handle.close();
  return { path: notePath, content: "", hash: hashContent(Buffer.alloc(0)) };
}

async function openVault(vaultId: string): Promise<string> {
  const root = await vaultRoot();
  if (vaultIdentity(root) !== vaultId) throw new HttpError(412, VAULT_CHANGED);
  return root;
}

const taken = (rel: string) => new ConflictError(`${rel} already exists`, { code: "exists" });

/** The names in a folder as a Windows drive tells them apart: ignoring case, hidden ones included. */
async function namesIn(abs: string): Promise<Set<string>> {
  return new Set((await fs.readdir(abs)).map(name => name.toLowerCase()));
}

/** Makes one folder in an existing visible one. 409 when anything has that name, whatever its case. */
export async function createFolder(folderPath: string, vaultId: string): Promise<string> {
  const problem = validateFolderPath(folderPath) ?? newNameProblem(folderPath.slice(folderPath.lastIndexOf("/") + 1));
  if (problem) throw new ValidationError(problem);
  const folder = await resolveParentFolder(await openVault(vaultId), folderPath);
  if ((await namesIn(folder.parentAbs)).has(folder.leaf.toLowerCase())) throw taken(folderPath);
  try {
    await fs.mkdir(path.join(folder.parentAbs, folder.leaf));
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw taken(folderPath);
    throw err;
  }
  return folderPath;
}

/**
 * Copies a note beside itself as `<name> copy.md`, `<name> copy 2.md` and so on, byte for byte. A name
 * `isFree` refuses is passed over, and so is one the folder already has.
 */
export async function duplicateNote(
  notePath: string,
  vaultId: string,
  isFree: (candidate: string) => boolean,
): Promise<{ path: string; bytes: Buffer }> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);
  const root = await openVault(vaultId);
  const abs = await resolveVisible(root, notePath, NOTE_NOT_FOUND);
  if (!(await fs.stat(abs)).isFile()) throw new NotFoundError(NOTE_NOT_FOUND);
  const bytes = await fs.readFile(abs);

  const folder = await resolveParentFolder(root, notePath);
  const names = await namesIn(folder.parentAbs);
  const stem = folder.leaf.slice(0, -".md".length);
  for (let copy = 1; ; copy++) {
    const name = `${stem} copy${copy === 1 ? "" : ` ${copy}`}.md`;
    const candidate = folder.parentRel === "" ? name : `${folder.parentRel}/${name}`;
    const tooLong = diskNameProblem(name) ?? validateNotePath(candidate);
    if (tooLong) throw new ValidationError(tooLong);
    if (names.has(name.toLowerCase()) || !isFree(candidate)) continue;
    try {
      await publishNew(folder, name, bytes, (await fs.stat(abs)).mode & 0o666);
      return { path: candidate, bytes };
    } catch (err) {
      if (errorCode(err) !== "EEXIST") throw err;
    }
  }
}

/** Writes a new file: hidden until it is whole, then given its name without replacing anything (`EEXIST`). */
async function publishNew(folder: VerifiedFolder, name: string, bytes: Buffer, mode: number): Promise<void> {
  const temp = await acquireTemp(folder);
  try {
    await temp.handle.writeFile(bytes).finally(() => temp.handle.close());
    await fs.chmod(temp.path, mode);
    await assertFolderUnchanged(folder);
    await fs.link(temp.path, path.join(folder.parentAbs, name));
  } finally {
    await removeOwnedTemp(folder, temp);
  }
}

/**
 * Writes a note that was deleted anew, byte for byte, and the folders it was in if they went too. Never
 * replaces anything: 409 when the folder has the name already, whatever its case.
 */
export async function rewriteNote(notePath: string, bytes: Buffer, vaultId: string): Promise<void> {
  const problem = validateNotePath(notePath);
  if (problem) throw new ValidationError(problem);
  const root = await openVault(vaultId);
  let parent = "";
  for (const segment of notePath.split("/").slice(0, -1)) {
    const { parentAbs } = await resolveParentFolder(root, `${parent}${segment}`);
    parent += `${segment}/`;
    const abs = path.join(parentAbs, segment);
    if (await directoryIdentity(abs)) continue;
    // A file, a link or another spelling has the name.
    if ((await namesIn(parentAbs)).has(segment.toLowerCase())) throw taken(parent.slice(0, -1));
    await fs.mkdir(abs);
  }
  const folder = await resolveParentFolder(root, notePath);
  if ((await namesIn(folder.parentAbs)).has(folder.leaf.toLowerCase())) throw taken(notePath);
  try {
    await publishNew(folder, folder.leaf, bytes, 0o666 & ~process.umask());
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw taken(notePath);
    throw err;
  }
}

export const MAX_PASTED_IMAGE_BYTES = 8 * 1024 * 1024;

const PASTED_IMAGE_EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg" } as const;

export type PastedImageType = keyof typeof PASTED_IMAGE_EXTENSIONS;

export function isPastedImageType(mediaType: string): mediaType is PastedImageType {
  return Object.hasOwn(PASTED_IMAGE_EXTENSIONS, mediaType);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_MAX_CHUNK_LENGTH = 0x7fffffff;

/** An ASCII-letter chunk type, as the PNG format requires. */
function isPngChunkType(type: Buffer): boolean {
  return type.every((byte) => (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a));
}

/**
 * A complete PNG: the signature, then whole chunks (length, type, data, matching CRC), starting
 * with a 13-byte IHDR of non-zero size, with at least one IDAT, and ending with an empty IEND at
 * the last byte.
 */
function isCompletePng(bytes: Buffer): boolean {
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  let offset = PNG_SIGNATURE.length;
  let sawData = false;
  for (let index = 0; offset + 12 <= bytes.length; index++) {
    const length = bytes.readUInt32BE(offset);
    if (length > PNG_MAX_CHUNK_LENGTH || offset + 12 + length > bytes.length) return false;
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    if (!isPngChunkType(typeBytes)) return false;
    const type = typeBytes.toString("latin1");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== bytes.readUInt32BE(offset + 8 + length)) {
      return false;
    }
    if ((index === 0) !== (type === "IHDR")) return false;
    if (type === "IHDR" && (length !== 13 || data.readUInt32BE(0) === 0 || data.readUInt32BE(4) === 0)) {
      return false;
    }
    if (type === "IDAT") sawData = true;
    offset += 12 + length;
    if (type === "IEND") return length === 0 && sawData && offset === bytes.length;
  }
  return false;
}

/** Start-of-frame markers that carry a frame header (SOF0–3, 5–7, 9–11, 13–15). */
function isJpegFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * A complete JPEG: SOI, then whole marker segments, a frame header of non-zero size before the
 * first scan, and entropy-coded data (with FF00 stuffing and RST markers) that reaches EOI. Bytes
 * after EOI are allowed, as cameras and editors append trailers there.
 */
function isCompleteJpeg(bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  let sawFrame = false;
  for (;;) {
    if (bytes[offset] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++; // fill bytes before a marker
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++];
    // Only segments with a length may come between scans; SOI, EOI here, RSTn and TEM may not.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return false;
    if (offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (isJpegFrameMarker(marker)) {
      if (length < 8 || bytes.readUInt16BE(offset + 3) === 0 || bytes.readUInt16BE(offset + 5) === 0) return false;
      sawFrame = true;
    }
    offset += length;
    if (marker !== 0xda) continue;

    // Start of scan: entropy-coded data runs until the next marker that is not stuffing or RSTn.
    if (!sawFrame) return false;
    for (;;) {
      if (offset + 1 >= bytes.length) return false;
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const next = bytes[offset + 1];
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) offset += 2;
      else if (next === 0xff) offset++;
      else if (next === 0xd9) return true;
      else break; // another segment, such as the tables before a progressive scan
    }
  }
}

/** True when the bytes are a whole file of the declared type, not just its opening bytes. */
function isCompleteImage(mediaType: PastedImageType, bytes: Buffer): boolean {
  return mediaType === "image/png" ? isCompletePng(bytes) : isCompleteJpeg(bytes);
}

function pastedImageName(mediaType: PastedImageType): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `pasted-image-${stamp}-${randomBytes(4).toString("hex")}.${PASTED_IMAGE_EXTENSIONS[mediaType]}`;
}

const MAX_NAME_ATTEMPTS = 5;

/** A hidden temp file this request created, identified so cleanup never removes anything else. */
interface OwnedTemp {
  handle: FileHandle;
  path: string;
  dev: number;
  ino: number;
}

/**
 * Creates a new hidden temp file in the verified folder. A name that is already taken (by another
 * upload, say) is left alone and a fresh name is tried.
 */
async function acquireTemp(folder: VerifiedFolder): Promise<OwnedTemp> {
  for (let attempt = 1; ; attempt++) {
    const tempPath = path.join(folder.parentAbs, `.pasted-image.${randomBytes(8).toString("hex")}.tmp`);
    await assertFolderUnchanged(folder);
    let handle: FileHandle;
    try {
      handle = await fs.open(tempPath, CREATE_EXCLUSIVE, 0o600);
    } catch (err) {
      if (errorCode(err) === "EEXIST" && attempt < MAX_NAME_ATTEMPTS) continue;
      throw err;
    }
    try {
      const { dev, ino } = await handle.stat();
      return { handle, path: tempPath, dev, ino };
    } catch (err) {
      await handle.close().catch(() => {});
      throw err;
    }
  }
}

/** True when `temp.path` still names the file this request created. */
async function isStillOwned(temp: OwnedTemp): Promise<boolean> {
  try {
    const stats = await fs.lstat(temp.path);
    return stats.dev === temp.dev && stats.ino === temp.ino;
  } catch {
    return false;
  }
}

/**
 * Removes the temp file only while its folder is still the verified one and the name still holds
 * this request's file. Otherwise it is left in place rather than risk removing someone else's entry.
 */
async function removeOwnedTemp(folder: VerifiedFolder, temp: OwnedTemp): Promise<void> {
  try {
    await assertFolderUnchanged(folder);
    if (await isStillOwned(temp)) await fs.unlink(temp.path);
  } catch {
    // Not provably ours any more.
  }
}

/**
 * Stores a pasted PNG or JPEG beside an existing, readable note under a new unique name and
 * returns its vault-relative path. The bytes go to a hidden temp file first and are published with
 * a hard link, which fails instead of replacing anything at the chosen name. The folder is checked
 * again before each step that touches it; a refused or failed upload leaves no visible file behind.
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
  if (!isCompleteImage(mediaType, bytes)) {
    throw new ValidationError("The image is incomplete or does not match its type");
  }

  const root = await vaultRoot();
  const noteAbs = await resolveVisible(root, notePath, NOTE_NOT_FOUND);
  const noteStats = await fs.stat(noteAbs);
  if (!noteStats.isFile()) throw new NotFoundError(NOTE_NOT_FOUND);
  try {
    await fs.access(noteAbs, fs.constants.R_OK);
  } catch {
    throw new NotFoundError(NOTE_NOT_FOUND);
  }

  const folder = await resolveParentFolder(root, notePath);
  const temp = await acquireTemp(folder);
  try {
    try {
      await temp.handle.writeFile(bytes);
      // Readable by whoever can read the note it was pasted into.
      await temp.handle.chmod(noteStats.mode & 0o666);
    } catch (err) {
      await temp.handle.close().catch(() => {});
      throw err;
    }
    await temp.handle.close();

    for (let attempt = 1; ; attempt++) {
      const name = pastedImageName(mediaType);
      const assetPath = folder.parentRel === "" ? name : `${folder.parentRel}/${name}`;
      const assetProblem = validateAssetPath(assetPath);
      if (assetProblem) throw new ValidationError(assetProblem);
      await assertFolderUnchanged(folder);
      if (!(await isStillOwned(temp))) throw new Error("The temporary image file was replaced");
      try {
        await fs.link(temp.path, path.join(folder.parentAbs, name));
        return { path: assetPath };
      } catch (err) {
        if (errorCode(err) !== "EEXIST" || attempt >= MAX_NAME_ATTEMPTS) throw err;
      }
    }
  } finally {
    await removeOwnedTemp(folder, temp);
  }
}

const SEARCH_QUERY_MIN = 2;
const SEARCH_QUERY_MAX = 200;
const MAX_SEARCH_HITS = 50;
const READ_CONCURRENCY = 8;
const EXCERPT_LENGTH = 140;

/** Runs `run` over the notes, a few at a time, keeping their order. */
export async function mapNotes<T>(paths: readonly string[], run: (notePath: string) => Promise<T>): Promise<T[]> {
  const results: T[] = new Array<T>(paths.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < paths.length) {
      const i = next++;
      results[i] = await run(paths[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, paths.length) }, worker));
  return results;
}

/** A listed note's text, or null when it vanished, cannot be read or is over the size limit. */
export async function readNoteText(root: string, notePath: string): Promise<string | null> {
  try {
    const abs = await resolveVisible(root, notePath, NOTE_NOT_FOUND);
    const stats = await fs.stat(abs);
    if (!stats.isFile() || stats.size > MAX_NOTE_BYTES) return null;
    const bytes = await fs.readFile(abs);
    return bytes.length > MAX_NOTE_BYTES ? null : bytes.toString("utf8");
  } catch {
    return null;
  }
}

/** The vault as a whole-text read starts on it. A folder that cannot be listed is left out and counted. */
export async function openVaultForReading(limit = MAX_TREE_NOTES) {
  const root = await vaultRoot();
  return { root, vaultId: vaultIdentity(root), ...await scanVault(root, limit, true) };
}

/** Plain text around `index` in `line`, about EXCERPT_LENGTH characters, whitespace collapsed. */
export function excerptAround(line: string, index: number, matchLength: number): string {
  const width = Math.max(EXCERPT_LENGTH, matchLength);
  let start = Math.max(0, index - Math.floor((width - matchLength) / 2));
  const end = Math.min(line.length, start + width);
  start = Math.max(0, end - width);
  const text = line.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${text}${end < line.length ? "…" : ""}`;
}

/**
 * The original-text range of a match found at `lowerStart` in `line.toLowerCase()`. Lowercasing
 * can lengthen a character ("İ" becomes "i̇"), so offsets in the lowered text are mapped back one
 * code point at a time.
 */
function originalRange(line: string, lowerStart: number, lowerLength: number): { start: number; end: number } {
  const lowerEnd = lowerStart + lowerLength;
  let start = line.length;
  let end = line.length;
  let lowerPos = 0;
  for (let i = 0; i < line.length; ) {
    const char = String.fromCodePoint(line.codePointAt(i) ?? 0);
    const nextLowerPos = lowerPos + char.toLowerCase().length;
    if (start === line.length && nextLowerPos > lowerStart) start = i;
    i += char.length;
    if (nextLowerPos >= lowerEnd) {
      end = i;
      break;
    }
    lowerPos = nextLowerPos;
  }
  return { start: Math.min(start, end), end };
}

type SearchOutcome = { hit: NoteSearchHitDTO; title: boolean } | "miss" | "skipped";

async function searchOne(root: string, notePath: string, needle: string): Promise<SearchOutcome> {
  const content = await readNoteText(root, notePath);
  if (content === null) return "skipped";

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
      const { start, end } = originalRange(line, index, needle.length);
      return {
        hit: { path: notePath, line: i + 1, excerpt: excerptAround(line, start, end - start) },
        title: false,
      };
    }
  }
  return "miss";
}

/**
 * Case-insensitive literal search over the titles and text of the visible notes in the tree, at
 * most one hit per note. Notes that vanish, cannot be read or are over the size limit are counted
 * as skipped instead of failing the search. A folder below the root that cannot be listed is left
 * out and marks the result truncated; its unseen notes are not counted.
 */
export async function searchNotes(query: string): Promise<NoteSearchResponseDTO> {
  const trimmed = query.trim();
  if (trimmed.length < SEARCH_QUERY_MIN || trimmed.length > SEARCH_QUERY_MAX) {
    throw new ValidationError(
      `Search text must be ${SEARCH_QUERY_MIN} to ${SEARCH_QUERY_MAX} characters`,
    );
  }
  const needle = trimmed.toLowerCase();

  // A folder that cannot be listed leaves its notes out; the result then says it is incomplete.
  const tree = await openVaultForReading();
  const outcomes = await mapNotes(tree.notes, notePath => searchOne(tree.root, notePath, needle));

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
    truncated: tree.truncated || tree.unlistedFolders > 0 || ordered.length > MAX_SEARCH_HITS,
    skipped,
  };
}
