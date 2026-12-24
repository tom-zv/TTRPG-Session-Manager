import fs from "node:fs/promises";
import path from "node:path";
import { errorCode } from "../vaultStore.js";
import { chunksOf, digest, flushIfPossible, READ_FLAGS } from "./files.js";
import { INVENTORIES, OBJECTS, type InventoryFile } from "./format.js";

export type StoredBytes = Pick<InventoryFile, "sha256" | "size">;

export const objectPath = (store: string, sha256: string): string =>
  path.join(store, OBJECTS, sha256.slice(0, 2), sha256);

export const inventoryPath = (store: string, id: string): string => path.join(store, INVENTORIES, `${id}.json`);

/** Codes that say these bytes are lost, not that the server may not or cannot look right now. */
const BAD_OBJECT = new Set(["EIO", "ELOOP", "ENXIO", "EISDIR", "EINVAL"]);

/** Reads a stored file from start to end. `flush` also makes sure it has reached the disk. */
export async function checkObject(
  store: string,
  { sha256, size }: StoredBytes,
  flush = false,
): Promise<"good" | "missing" | "damaged"> {
  try {
    const handle = await fs.open(objectPath(store, sha256), READ_FLAGS);
    try {
      if (flush) await flushIfPossible(handle);
      const stored = await digest(chunksOf(handle));
      return stored.sha256 === sha256 && stored.size === size ? "good" : "damaged";
    } finally {
      await handle.close();
    }
  } catch (err) {
    const code = errorCode(err) ?? "";
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    if (BAD_OBJECT.has(code)) return "damaged";
    throw err;
  }
}
