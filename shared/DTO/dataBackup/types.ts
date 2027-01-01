export interface BackupStatusDTO {
  completeAgeMs: number | null;
  sizeWarning: string | null;
  lastFailure: { failedAt: string; message: string } | null;
}
