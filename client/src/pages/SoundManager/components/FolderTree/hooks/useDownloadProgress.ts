import { useState, useEffect, useCallback, useRef } from "react";
import { AudioFileUI } from "../types.js";
import { AnyDownloadPayload, downloadEventBus } from "src/services/EventBus/DownloadEventBus.js";
import { AudioUrlDownloadData, downloadAudioUrls, getDownloadJobs } from "../../../api/files/fileApi.js";
import type { AudioFileDTO, DownloadJobDTO } from "shared/DTO/audio/files.js";

import {
  DownloadCompleteDTO,
  DownloadEventType,
  DownloadItemErrorDTO,
  DownloadJobErrorDTO,
  DownloadJobStateDTO,
  DownloadMetadataDTO,
  DownloadProgressDTO,
} from "shared/DTO/downloadEvents.js";

import { SocketEvent } from "shared/sockets/types.js";

/** A finished job that has nothing to report disappears after this long. */
export const DOWNLOAD_CLEAR_MS = 6000;
/** A failed jobs read is tried again after this long. */
const JOBS_READ_RETRY_MS = 3000;

// Types (exported for reuse)
export type FileErrorEntry = {
  message: string;
  title?: string;
  url?: string;
};

type JobErrorEntry = {
  message: string;
  timestamp?: number;
  recoverable?: boolean;
};

export type DownloadProgress = {
  jobId: string;
  index: number;
  total: number;
  fileErrors?: FileErrorEntry[];
  jobError?: JobErrorEntry;
  complete: boolean;
  /** Waiting for a free worker, or running. Absent once the job has ended. */
  state?: DownloadJobDTO["state"];
  /** What was asked for, kept so a failure can be retried. Absent for a job found on the server. */
  request?: AudioUrlDownloadData;
  /** The server no longer knows this job and no end event arrived: it ended while disconnected. */
  endedWhileDisconnected?: boolean;
};

type FolderJobProgressMap = Record<string, DownloadProgress>;
export type NestedProgressMap = Record<number, FolderJobProgressMap>;

interface UseDownloadProgressProps {
  onFileCreated: (file: AudioFileUI) => void;
  /** Called once when jobs ended while the client was not listening: the library may have changed. */
  onLibraryStale: () => void;
}

/** True when the entry has ended without anything the GM needs to read. */
const endedQuietly = (entry: DownloadProgress) =>
  entry.complete && !entry.jobError && !entry.endedWhileDisconnected && !(entry.fileErrors?.length);

export function useDownloadProgress({ onFileCreated, onLibraryStale }: UseDownloadProgressProps) {
  const [folderDownloadProgress, setFolderDownloadProgressState] = useState<NestedProgressMap>({});
  // The same map, readable outside render. Every change goes through `update`.
  const progressRef = useRef<NestedProgressMap>({});
  // Jobs whose end event was seen, so a late jobs read cannot bring one back.
  const endedJobs = useRef(new Set<string>());
  // Where each entry came from, in a counter that every local start and socket-created entry
  // advances. An entry found by a jobs read takes that read's start, so a snapshot cannot make
  // an old job look newer than a read that began after it.
  const entryOrder = useRef(new Map<string, number>());
  const orderCounter = useRef(0);
  // Per job: the item numbers whose events arrived, and how far items are known to be accounted for.
  const receivedItems = useRef(new Map<string, Set<number>>());
  const syncedThrough = useRef(new Map<string, number>());
  const clearTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const update = useCallback((change: (current: NestedProgressMap) => NestedProgressMap) => {
    const next = change(progressRef.current);
    if (next === progressRef.current) return;
    progressRef.current = next;
    setFolderDownloadProgressState(next);
  }, []);

  /**
   * Note that a job is known to have reached item `reached` (1-based), from an event or a jobs
   * read. When an item below it never arrived as an event, the library missed a file: returns true
   * once for that gap. Works the same whichever of the two sources reports first.
   */
  const observeProgress = useCallback((jobId: string, reached: number): boolean => {
    const synced = syncedThrough.current.get(jobId) ?? 0;
    if (reached <= synced) return false;
    syncedThrough.current.set(jobId, reached);
    const received = receivedItems.current.get(jobId);
    for (let item = synced + 1; item <= reached; item++) {
      if (!received?.has(item)) return true;
    }
    return false;
  }, []);

  /** Record an item event, then check it against what the job is known to have reached. */
  const noteItemEvent = useCallback((jobId: string, item: number) => {
    const received = receivedItems.current.get(jobId) ?? new Set<number>();
    received.add(item);
    receivedItems.current.set(jobId, received);
    if (observeProgress(jobId, item)) onLibraryStale();
  }, [observeProgress, onLibraryStale]);

  /** Change one entry, creating it first when an event comes before the HTTP answer. */
  const patchEntry = useCallback((
    folderId: number,
    jobId: string,
    patch: (current: DownloadProgress | undefined) => DownloadProgress
  ) => {
    if (!entryOrder.current.has(jobId)) entryOrder.current.set(jobId, ++orderCounter.current);
    update((current) => ({
      ...current,
      [folderId]: { ...current[folderId], [jobId]: patch(current[folderId]?.[jobId]) },
    }));
  }, [update]);

  const removeEntry = useCallback((jobId: string, folderId: number) => {
    update((current) => {
      if (!current[folderId]?.[jobId]) return current;
      const next = { ...current, [folderId]: { ...current[folderId] } };
      delete next[folderId][jobId];
      if (Object.keys(next[folderId]).length === 0) delete next[folderId];
      return next;
    });
  }, [update]);

  // Socket listener for download events
  const downloadListener = useCallback(
    (event: SocketEvent<DownloadEventType, AnyDownloadPayload>) => {
      switch (event.type) {
        case "DownloadProgress": {
          const payload = event.payload as unknown as DownloadProgressDTO<AudioFileDTO>;
          // Convert DTO to UI model and notify parent
          onFileCreated(payload.file);
          noteItemEvent(payload.jobId, payload.fileIndex);
          patchEntry(payload.file.folderId, payload.jobId, (current) => ({
            ...current,
            jobId: payload.jobId,
            index: payload.fileIndex,
            total: payload.totalFiles,
            complete: false,
            state: "running",
          }));
          break;
        }

        case "DownloadMetadata": {
          const payload = event.payload as DownloadMetadataDTO<AudioFileDTO>;
          if (payload.totalFiles === undefined) break;
          const totalFiles = payload.totalFiles;
          patchEntry(payload.folderId, payload.jobId, (current) => ({
            ...current,
            jobId: payload.jobId,
            index: current?.index ?? 0,
            complete: current?.complete ?? false,
            state: current?.complete ? undefined : "running",
            total: totalFiles,
          }));
          break;
        }

        case "DownloadJobState": {
          const payload = event.payload as DownloadJobStateDTO<AudioFileDTO>;
          if (endedJobs.current.has(payload.jobId)) break;
          patchEntry(payload.folderId, payload.jobId, (current) => ({
            index: 0,
            total: 1,
            complete: false,
            ...current,
            jobId: payload.jobId,
            state: payload.state,
          }));
          break;
        }

        case "DownloadComplete": {
          const payload = event.payload as DownloadCompleteDTO<AudioFileDTO>;
          endedJobs.current.add(payload.jobId);
          if (payload.file) onFileCreated(payload.file);
          patchEntry(payload.folderId, payload.jobId, (current) => ({
            ...current,
            jobId: payload.jobId,
            index: current?.index ?? 1,
            total: current?.total ?? 1,
            complete: true,
            state: undefined,
          }));
          break;
        }

        case "DownloadItemError": {
          const payload = event.payload as unknown as DownloadItemErrorDTO<AudioFileDTO>;
          const errorEntry: FileErrorEntry = {
            message: payload.errorMessage || "Download failed",
            title: payload.title,
            url: payload.url,
          };
          noteItemEvent(payload.jobId, payload.fileIndex);
          patchEntry(payload.folderId, payload.jobId, (current) => ({
            complete: false,
            ...current,
            jobId: payload.jobId,
            index: payload.fileIndex,
            total: current?.total ?? payload.totalFiles,
            state: current?.complete ? undefined : "running",
            fileErrors: [...(current?.fileErrors ?? []), errorEntry],
          }));
          break;
        }

        case "DownloadJobError": {
          const payload = event.payload as DownloadJobErrorDTO<AudioFileDTO>;
          endedJobs.current.add(payload.jobId);
          // A worker can fail before metadata or request completion initializes the job.
          if (!payload.folderId) break;
          patchEntry(payload.folderId, payload.jobId, (current) => ({
            ...current,
            jobId: payload.jobId,
            index: current?.index ?? 0,
            total: current?.total ?? 1,
            complete: current?.complete ?? false,
            state: undefined,
            jobError: { message: payload.errorMessage || "Download job failed" },
          }));
          break;
        }
      }
    },
    [onFileCreated, patchEntry, noteItemEvent]
  );

  // Set up event listeners for download events
  useEffect(() => {
    const unsubscribe = downloadEventBus.subscribe(downloadListener, {
      downloadType: "audio",
    });
    return () => unsubscribe();
  }, [downloadListener]);

  /**
   * Compare the entries with the server's queued and running jobs. An unfinished entry the server
   * no longer lists ended while this client was not listening. A listed job this client does not
   * hold (for example after a reload) gets an entry.
   */
  const reconcileJobs = useCallback((jobs: DownloadJobDTO[], readStartedAfter: number) => {
    const listed = new Map(jobs.map((job) => [job.jobId, job]));
    let endedWhileAway = false;
    let missedProgress = false;
    update((current) => {
      const next: NestedProgressMap = {};
      for (const [folderKey, folderJobs] of Object.entries(current)) {
        next[Number(folderKey)] = { ...folderJobs };
        for (const [jobId, entry] of Object.entries(folderJobs)) {
          if (entry.complete || entry.jobError) continue;
          const job = listed.get(jobId);
          if (job) {
            if (observeProgress(jobId, job.index)) missedProgress = true;
            next[Number(folderKey)][jobId] = {
              ...entry,
              // A snapshot taken earlier can arrive after newer events: never step back.
              state: entry.state === "running" ? "running" : job.state,
              index: Math.max(entry.index, job.index),
              total: Math.max(entry.total, job.total),
            };
          } else if ((entryOrder.current.get(jobId) ?? 0) <= readStartedAfter) {
            endedWhileAway = true;
            next[Number(folderKey)][jobId] = {
              ...entry, complete: true, state: undefined, endedWhileDisconnected: true,
            };
          }
        }
      }
      for (const job of jobs) {
        if (endedJobs.current.has(job.jobId) || next[job.folderId]?.[job.jobId]) continue;
        // Found by a read, not started during one: it is as old as the read that found it.
        entryOrder.current.set(job.jobId, readStartedAfter);
        if (observeProgress(job.jobId, job.index)) missedProgress = true;
        next[job.folderId] = {
          ...next[job.folderId],
          [job.jobId]: { jobId: job.jobId, index: job.index, total: job.total, complete: false, state: job.state },
        };
      }
      return next;
    });
    // Files saved while away never arrive as events, and a playlist's end carries no file.
    if (endedWhileAway || missedProgress) onLibraryStale();
  }, [update, onLibraryStale, observeProgress]);

  // Read the jobs on mount and on every connection, the first included: events sent while the socket was down are gone.
  useEffect(() => {
    let current = true;
    let readCounter = 0;
    let appliedRead = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const readJobs = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const sequence = ++readCounter;
      const startedAfter = orderCounter.current;
      getDownloadJobs().then(
        (jobs) => {
          // An answer older than one already applied could bring back a job that has since ended.
          if (!current || sequence < appliedRead) return;
          appliedRead = sequence;
          reconcileJobs(jobs, startedAfter);
        },
        (error: unknown) => {
          console.error("Could not read the download jobs:", error);
          // The socket may stay healthy, so nothing else would ask again.
          if (!current || sequence < readCounter || retryTimer) return;
          retryTimer = setTimeout(readJobs, JOBS_READ_RETRY_MS);
        }
      );
    };
    readJobs();
    const unsubscribe = downloadEventBus.onReconnect(readJobs);
    return () => {
      current = false;
      if (retryTimer) clearTimeout(retryTimer);
      unsubscribe();
    };
  }, [reconcileJobs]);

  // Initialize progress tracking for a new download job. Never overwrites an entry that an event
  // created before the HTTP answer arrived.
  const initializeDownloadProgress = useCallback(
    (jobId: string, folderId: number, request?: AudioUrlDownloadData) => {
      // The job already ended and its entry is gone: no event will come to close a new one.
      if (endedJobs.current.has(jobId) && !progressRef.current[folderId]?.[jobId]) return;
      patchEntry(folderId, jobId, (current) => ({
        jobId,
        index: 0,
        total: 1,
        complete: false,
        state: "queued",
        ...current,
        request: request ?? current?.request,
      }));
    },
    [patchEntry]
  );

  /**
   * Post the requests and track the jobs that started. Returns the reason when a request could not
   * be started, otherwise null.
   */
  const startDownloads = useCallback(async (requests: AudioUrlDownloadData[]): Promise<string | null> => {
    const response = await downloadAudioUrls(requests);
    if (!response.success) return response.error ?? "Failed to start the download";
    const failed = response.failed ?? [];
    const failedIndexes = new Set(failed.map((failure) => failure.index));
    const started = requests.filter((_, index) => !failedIndexes.has(index));
    response.jobIds?.forEach((jobId, index) => {
      const request = started[index];
      if (request) initializeDownloadProgress(jobId, request.folderId, request);
    });
    return failed[0]?.message ?? null;
  }, [initializeDownloadProgress]);

  // Handle client-side download errors
  const handleFileDownloadError = useCallback(
    (jobId: string, folderId: number, error: string) => {
      patchEntry(folderId, jobId, () => ({
        jobId,
        index: 0,
        total: 0,
        complete: false,
        fileErrors: [{ message: error, title: "Download Error", url: "" }],
      }));
    },
    [patchEntry]
  );

  // Dismiss download progress/errors
  const dismissDownloadProgress = useCallback(
    (jobId: string, folderId: number) => removeEntry(jobId, folderId),
    [removeEntry]
  );

  /** Run a failed job again from its stored request. Returns the reason it could not start, or null. */
  const retryDownload = useCallback(async (jobId: string, folderId: number): Promise<string | null> => {
    const request = progressRef.current[folderId]?.[jobId]?.request;
    if (!request) return "This download cannot be retried because its request is not known.";
    const error = await startDownloads([request]);
    if (!error) removeEntry(jobId, folderId);
    return error;
  }, [startDownloads, removeEntry]);

  /** Run one failed playlist item again, as a single download of its URL. */
  const retryDownloadItem = useCallback(async (
    jobId: string,
    folderId: number,
    errorIndex: number
  ): Promise<string | null> => {
    const entry = progressRef.current[folderId]?.[jobId];
    const failedItem = entry?.fileErrors?.[errorIndex];
    if (!entry || !failedItem?.url) return "This item cannot be retried because its URL is not known.";
    const error = await startDownloads([{
      name: "", url: failedItem.url, folderId, audioType: entry.request?.audioType,
    }]);
    if (error) return error;
    // The entry may have changed while the request was out: edit the latest one, and only drop the
    // item that was retried.
    const latest = progressRef.current[folderId]?.[jobId];
    if (!latest) return null;
    const remaining = (latest.fileErrors ?? []).filter((item) => item !== failedItem);
    if (remaining.length === 0 && latest.complete && !latest.jobError) removeEntry(jobId, folderId);
    else patchEntry(folderId, jobId, (current) => ({ ...(current ?? latest), fileErrors: remaining }));
    return null;
  }, [startDownloads, removeEntry, patchEntry]);

  // When a folder is deleted, clean up its download progress
  const cleanupFolderDownloads = useCallback((folderIds: number[]) => {
    update((current) => {
      const next = { ...current };
      folderIds.forEach((id) => { delete next[id]; });
      return next;
    });
  }, [update]);

  // A job that ended with nothing to report clears itself. Failures stay until dismissed.
  useEffect(() => {
    const due = new Set<string>();
    for (const [folderKey, folderJobs] of Object.entries(folderDownloadProgress)) {
      for (const [jobId, entry] of Object.entries(folderJobs)) {
        if (!endedQuietly(entry)) continue;
        due.add(jobId);
        if (clearTimers.current.has(jobId)) continue;
        clearTimers.current.set(jobId, setTimeout(() => {
          clearTimers.current.delete(jobId);
          removeEntry(jobId, Number(folderKey));
        }, DOWNLOAD_CLEAR_MS));
      }
    }
    for (const [jobId, timer] of clearTimers.current) {
      if (due.has(jobId)) continue;
      clearTimeout(timer);
      clearTimers.current.delete(jobId);
    }
  }, [folderDownloadProgress, removeEntry]);
  useEffect(() => () => {
    clearTimers.current.forEach(clearTimeout);
    clearTimers.current.clear();
  }, []);

  return {
    folderDownloadProgress,
    initializeDownloadProgress,
    startDownloads,
    handleFileDownloadError,
    dismissDownloadProgress,
    retryDownload,
    retryDownloadItem,
    cleanupFolderDownloads
  };
}
