import { Worker } from "worker_threads";
import { randomUUID } from "crypto";
import {
  emitAudioDownloadProgress,
  emitAudioDownloadFailed,
  emitAudioDownloadItemFailed,
  emitAudioDownloadComplete,
  emitAudioDownloadMetadata,
  emitAudioDownloadJobState,
} from "../../socket/namespaces/download/audio.js";
import { FileData } from "./downloadFunctions.js";
import { fileURLToPath } from "url";
import { downloadWorkerMessage } from "./types.js";
import { FOLDERS } from "../../api/audio/folders/constants.js";
import type { DownloadJobDTO } from "shared/DTO/audio/files.js";

/** How many download workers run at once. Further jobs wait in the order they arrived. */
export const MAX_CONCURRENT_DOWNLOAD_JOBS = 2;

interface DownloadJob {
  jobId: string;
  fileData: FileData;
  state: DownloadJobDTO["state"];
  index: number;
  total: number;
  /** Set by the first terminal message, so a job ends with exactly one event. */
  finished: boolean;
}

/** Queued and running jobs, in arrival order. A job leaves at its terminal event. */
const jobs = new Map<string, DownloadJob>();
/** Workers that were started and have not exited. They hold the concurrency slots. */
let occupiedSlots = 0;

/** The queued and running jobs. A finished job is never listed. */
export function listDownloadJobs(): DownloadJobDTO[] {
  return [...jobs.values()].map(({ jobId, fileData, state, index, total }) => (
    { jobId, folderId: fileData.folder_id, state, index, total }
  ));
}

/**
 * Queue a download. The job id is answered at once; the worker starts when a slot is free. A worker
 * that cannot start while a slot is free throws here, so the caller can tie it to its input. A
 * worker that cannot start later ends the job with one failure event.
 */
export async function downloadAudioFile(fileData: FileData): Promise<string> {
  if (!fileData.url) throw new Error("Missing URL");
  fileData = { ...fileData, folder_id: fileData.folder_id || FOLDERS.UPLOAD };
  const job: DownloadJob = {
    jobId: randomUUID(), fileData, state: "queued", index: 0, total: 1, finished: false,
  };
  jobs.set(job.jobId, job);

  if (occupiedSlots < MAX_CONCURRENT_DOWNLOAD_JOBS && !hasWaitingJob(job)) {
    try {
      startJob(job);
    } catch (error) {
      jobs.delete(job.jobId);
      throw error;
    }
  } else {
    emitAudioDownloadJobState(job.jobId, fileData.folder_id, "queued");
  }
  return job.jobId;
}

function hasWaitingJob(except: DownloadJob): boolean {
  return [...jobs.values()].some((job) => job !== except && job.state === "queued");
}

/** Start waiting jobs, oldest first, while slots are free. */
function pump(): void {
  for (const job of jobs.values()) {
    if (occupiedSlots >= MAX_CONCURRENT_DOWNLOAD_JOBS) return;
    if (job.state !== "queued") continue;
    try {
      startJob(job);
    } catch (error) {
      finishJob(job, () => emitAudioDownloadFailed(job.jobId, job.fileData.folder_id,
        error instanceof Error ? error.message : String(error)));
    }
  }
}

/** Ends the job with one terminal event; the first call wins. */
function finishJob(job: DownloadJob, emit: () => void): void {
  if (job.finished) return;
  job.finished = true;
  // Leave the list before the event goes out: a jobs read that sees the job gone has never
  // missed its event on a connected socket.
  jobs.delete(job.jobId);
  emit();
}

/**
 * Download audio in a worker thread, using the TS resolver during development
 * and the emitted JavaScript worker in production.
 */
function startJob(job: DownloadJob): void {
  const { jobId, fileData } = job;

  // Built servers run the emitted JS directly; development uses the TS resolver.
  const development = import.meta.url.endsWith(".ts");
  const workerPath = new URL(development ? "./downloadWorker.resolver.js" : "./downloadWorker.js", import.meta.url);
  const scriptPath = fileURLToPath(new URL("./downloadWorker.ts", import.meta.url));
  const worker = new Worker(workerPath, {
    workerData: { scriptPath, jobId, fileData },
  });
  occupiedSlots++;
  job.state = "running";
  emitAudioDownloadJobState(jobId, fileData.folder_id, "running");

  const fail = (error: string) => finishJob(job, () => {
    console.error(`Job ${jobId} failed:`, error);
    emitAudioDownloadFailed(jobId, fileData.folder_id, error);
  });

  worker.on("message", (message: downloadWorkerMessage) => {
    if (job.finished) return;
    switch (message.type) {
      case "progress":
        job.index = message.index;
        job.total = message.total;
        emitAudioDownloadProgress(jobId, message.file, message.index, message.total);
        break;
      case "metadata":
        job.total = message.totalFiles;
        emitAudioDownloadMetadata(jobId, fileData.folder_id, message.totalFiles);
        break;
      case "item-error":
        job.index = message.index;
        job.total = message.total;
        emitAudioDownloadItemFailed(jobId, fileData.folder_id, message.index,
          message.total, message.error, message.title, message.url);
        break;
      case "complete":
        finishJob(job, () => emitAudioDownloadComplete(jobId, fileData.folder_id, message.file));
        break;
      case "error":
        fail(message.error.message || "Unknown error");
        break;
    }
  });

  worker.on("error", (error: unknown) => {
    fail(error instanceof Error ? error.message : String(error));
  });
  let exited = false;
  worker.on("exit", (code) => {
    if (exited) return;
    exited = true;
    if (!job.finished) fail(`Download worker exited without completing (code ${code})`);
    occupiedSlots--;
    pump();
  });
}
