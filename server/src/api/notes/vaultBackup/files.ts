import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { errorCode } from "../vaultStore.js";
import { sha256Of } from "./format.js";

const CHUNK_BYTES = 256 * 1024;

/** Never through a symlink at the name, and never waiting on a pipe. */
export const READ_FLAGS =
  nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW ?? 0) | (nodeFs.constants.O_NONBLOCK ?? 0);

/** The rest of an open file. The next chunk reuses the memory of the one before. */
export async function* chunksOf(handle: FileHandle): AsyncGenerator<Buffer> {
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
    if (bytesRead === 0) return;
    yield buffer.subarray(0, bytesRead);
  }
}

export interface Digest {
  sha256: string;
  size: number;
}

/** Hashes `chunks`, handing each to `onChunk` first. */
export async function digest(chunks: AsyncIterable<Buffer>, onChunk?: (chunk: Buffer) => Promise<void>): Promise<Digest> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of chunks) {
    hash.update(chunk);
    size += chunk.length;
    await onChunk?.(chunk);
  }
  return { sha256: hash.digest("hex"), size };
}

export async function digestFile(abs: string): Promise<Digest> {
  const handle = await fs.open(abs, READ_FLAGS);
  try {
    return await digest(chunksOf(handle));
  } finally {
    await handle.close();
  }
}

/** Codes of a platform or drive that has no flush for a folder or a file open for reading. */
const CANNOT_FLUSH = new Set(["EPERM", "EACCES", "EISDIR", "EBADF", "EINVAL", "ENOTSUP", "ENOSYS"]);

export async function flushIfPossible(handle: FileHandle): Promise<void> {
  try {
    await handle.sync();
  } catch (err) {
    if (!CANNOT_FLUSH.has(errorCode(err) ?? "")) throw err;
  }
}

/** Makes names just added to a folder last through a power cut, where the platform can. */
export async function flushFolder(abs: string): Promise<void> {
  let handle: FileHandle;
  try {
    handle = await fs.open(abs, "r");
  } catch (err) {
    if (CANNOT_FLUSH.has(errorCode(err) ?? "")) return;
    throw err;
  }
  try {
    await flushIfPossible(handle);
  } finally {
    await handle.close();
  }
}

/** Creates one folder in an existing one. Never its parents: a missing location may be an unplugged drive. */
export async function ensureFolder(abs: string): Promise<void> {
  try {
    await fs.mkdir(abs);
  } catch (err) {
    if (errorCode(err) !== "EEXIST") throw err;
    return;
  }
  await flushFolder(path.dirname(abs));
}

/** Temporary files of a backup. One left by a crash means nothing and is removed a day later. */
export const TEMP_NAME = /^\.tmp-[0-9a-f]{16}$/;
const tempName = () => `.tmp-${randomBytes(8).toString("hex")}`;

/**
 * Puts a file at `target` in one step: written beside it, flushed, read back, then renamed. `write`
 * fills it and says what it must hold. A failure leaves whatever was at `target`.
 */
export async function publish(target: string, write: (handle: FileHandle) => Promise<Digest>): Promise<void> {
  const temp = path.join(path.dirname(target), tempName());
  const handle = await fs.open(temp, "wx");
  try {
    let expected: Digest;
    try {
      expected = await write(handle);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const stored = await digestFile(temp);
    if (stored.sha256 !== expected.sha256 || stored.size !== expected.size) {
      throw new Error(`The disk returned other bytes than were written to ${temp}`);
    }
    await fs.rename(temp, target);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function publishBytes(target: string, bytes: Buffer): Promise<void> {
  await publish(target, async handle => {
    await handle.writeFile(bytes);
    return { sha256: sha256Of(bytes), size: bytes.length };
  });
  await flushFolder(path.dirname(target));
}

/** Runs `run` over `items`, a few at a time. The first failure stops the rest and is thrown. */
export async function forEachFew<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  const FEW = 4;
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const item = items[next++]!;
      try {
        await run(item);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(FEW, items.length) }, worker));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
