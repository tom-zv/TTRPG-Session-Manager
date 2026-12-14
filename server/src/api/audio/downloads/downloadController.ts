import { Request, Response, NextFunction } from "express";
import { listDownloadJobs } from "../../../services/fileDownload/fileDownload.js";
import type { DownloadJobsResponseDTO } from "shared/DTO/audio/files.js";

/**
 * List the URL download jobs that are queued or running. A finished job is not listed: a client
 * that holds an unfinished job missing here knows it ended while it was not listening.
 * @route GET /api/audio/downloads
 */
export const getDownloadJobs = (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ jobs: listDownloadJobs() } satisfies DownloadJobsResponseDTO);
  } catch (error) {
    next(error);
  }
};

export default { getDownloadJobs };
