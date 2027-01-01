import type { BackupStatusDTO } from 'shared/DTO/dataBackup/types.js';
import { serverConfig } from 'src/config/server-config.js';
import { lastBackupFailure } from 'src/services/dataBackup/automaticBackup.js';
import { backupHistory } from 'src/services/dataBackup/backupSets.js';

async function status(): Promise<BackupStatusDTO> {
  const { newest, warning } = await backupHistory(serverConfig.automaticBackupDir);
  return {
    completeAgeMs: newest ? Math.max(0, Date.now() - newest.takenAt.getTime()) : null,
    sizeWarning: warning,
    lastFailure: lastBackupFailure(),
  };
}

export default { status };
