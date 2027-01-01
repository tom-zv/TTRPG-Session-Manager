export interface BackupStatusDTO {
  completeAgeMs: number | null;
  inspectionWarning: string | null;
  sizeWarning: string | null;
  lastFailure: { failedAt: string; message: string } | null;
}
