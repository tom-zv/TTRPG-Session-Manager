import type { BackupStatusDTO } from "shared/DTO/dataBackup/types.js";
import { requestJson } from "src/api/request.js";

export function getBackupStatus(signal: AbortSignal) {
  return requestJson<BackupStatusDTO>("/api/backups/status", "Could not check database backups.", { signal });
}
