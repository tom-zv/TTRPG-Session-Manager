import type { BackupStatusDTO } from 'shared/DTO/dataBackup/types.js';
import { serverConfig } from 'src/config/server-config.js';
import { lastBackupFailure } from 'src/services/dataBackup/automaticBackup.js';
import { backupHistory } from 'src/services/dataBackup/backupSets.js';
import { copyWarning } from 'src/services/dataBackup/copyWarning.js';

async function status(): Promise<BackupStatusDTO> {
  // Show the first skipped file on Home. db:status lists them all.
  let inspectionWarning: string | null = null;
  const { newest, warning } = await backupHistory(serverConfig.automaticBackupDir, message => {
    inspectionWarning ??= message;
  });
  return {
    completeAgeMs: newest ? Math.max(0, Date.now() - newest.takenAt.getTime()) : null,
    inspectionWarning,
    sizeWarning: warning,
    copyWarning: await copyWarning(serverConfig.backupCopyStatusFile),
    lastFailure: lastBackupFailure(),
  };
}

export default { status };
