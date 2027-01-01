import type { NextFunction, Request, Response } from 'express';
import type { BackupStatusDTO } from 'shared/DTO/dataBackup/types.js';
import backupService from './backupService.js';

async function status(_req: Request, res: Response<BackupStatusDTO>, next: NextFunction) {
  try {
    res.json(await backupService.status());
  } catch (error) { next(error); }
}

export default { status };
