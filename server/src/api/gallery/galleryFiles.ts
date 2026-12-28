import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { coverAsset, digest, privateDirectory, type StoredAsset } from "./imageStore.js";

async function verified(file: string, hash: string) {
  const bytes = await readFile(file);
  if (digest(bytes) !== hash) throw new Error("Gallery original failed its checksum");
  return bytes;
}

/** Immutable keys may be shared by any number of retained SQL backups. Never prune them by age. */
export async function backUpOriginals(assets: StoredAsset[], destination: string, signal?: AbortSignal) {
  const root = await privateDirectory();
  const originals = new Map(assets.map(asset => [asset.key, asset]));
  // A collection may have been edited or deleted since the SQL snapshot. Include all
  // imported covers so even the previous URL in the dump can still be restored.
  for (const name of await directoryFiles(root)) {
    if (/^cover-[a-f0-9]{64}$/.test(name)) originals.set(name, coverAsset(name.slice(6)));
  }
  const failures: Error[] = [];
  for (const asset of originals.values()) {
    signal?.throwIfAborted();
    try {
      await backUpOriginal(asset, root, destination);
    } catch (cause) {
      failures.push(new Error(asset.key, { cause }));
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, `Could not verify gallery originals: ${failures.map(error => error.message).join(", ")}`);
  }
}

async function backUpOriginal(asset: StoredAsset, root: string, destination: string) {
  const target = path.join(destination, asset.key);
  const file = path.join(target, "original");
  try {
    // Repair a damaged backup only from an independently verified live original.
    if (digest(await readFile(file)) === asset.digest) return;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const bytes = await verified(path.join(root, asset.key, "original"), asset.digest);
  await mkdir(target, { recursive: true, mode: 0o700 });
  const temporary = file + "." + randomUUID();
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await verified(temporary, asset.digest);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function directoryFiles(directory: string) {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

/** Read-only. A failed check must never turn into an automatic delete. */
export async function reconcile(assets: StoredAsset[]) {
  const root = await privateDirectory();
  const expected = new Set(assets.map(asset => asset.key));
  const unreferenced = (await directoryFiles(root)).filter(name => !expected.has(name));
  const incomplete: { key: string; missing: string[] }[] = [];
  for (const asset of assets) {
    const dir = path.join(root, asset.key);
    const missing: string[] = [];
    try { await verified(path.join(dir, "original"), asset.digest); } catch { missing.push("original or checksum"); }
    for (const variant of ["thumb", "display"]) {
      if (!(await stat(path.join(dir, variant)).catch(() => null))?.size) missing.push(variant);
    }
    if (missing.length) incomplete.push({ key: asset.key, missing });
  }
  return { assets: assets.length, incomplete, unreferenced };
}
