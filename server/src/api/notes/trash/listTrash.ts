import type { NoteTrashDTO } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { resolveBackupContext } from "../vaultBackup/location.js";
import { openBackupContext } from "../vaultBackup/runner.js";
import { VAULT_UNAVAILABLE } from "../vaultStore.js";
import { summaryOf } from "./plan.js";
import { listEntries } from "./trashStore.js";

/** What can be restored. 503 without a backup folder, which is where the trash is. */
export async function listTrash(): Promise<NoteTrashDTO> {
  const { vaultId } = await resolveBackupContext();
  if (vaultId === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const { store } = await openBackupContext(vaultId);
  const { entries, unreadable } = await listEntries(store, vaultId);
  return {
    vaultId,
    unreadable,
    entries: entries.map(({ id, trashedAt, path, kind, files, folders, links }) => ({
      ...summaryOf({ path, kind, files: files.map(file => file.path), folders }),
      id, trashedAt,
      bytes: files.reduce((sum, file) => sum + file.size, 0),
      linkedFrom: new Set(links.map(link => link.path)).size,
    })),
  };
}
