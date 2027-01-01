import { AudioType } from "shared/audio/types.js";

// Base file definitions for downloadable content
export interface DownloadFileBase {
  id: number;
  name: string;
  url?: string;
  path?: string;
  addedAt: string;
  type: "audio" | "image" | "document";
}

export interface AudioFileDTO extends DownloadFileBase {
  type: "audio";
  folderId: number;
  audioType: AudioType;
  /** Soundboard icon key or NO_SOUND_ICON; absent when it follows the name. */
  icon?: string;
  duration: number;
  delay?: number;
  volume?: number;
  position?: number;
  active?: boolean;
}

export interface ImageFileDTO extends DownloadFileBase {
  type: "image";
  width: number;
  height: number;
  format?: string;
}

export interface DocumentFileDTO extends DownloadFileBase {
  type: "document";
  mimeType: string;
  pageCount?: number;
}

export type AnyDownloadFileDTO = AudioFileDTO | ImageFileDTO | DocumentFileDTO;

/** A URL download job that is waiting or running. Finished jobs are not listed. */
export interface DownloadJobDTO {
  jobId: string;
  folderId: number;
  state: "queued" | "running";
  /** Finished playlist items so far. */
  index: number;
  /** Playlist size once known, otherwise 1. */
  total: number;
}

/** A requested download that could not be started, tied to its position in the request. */
export interface DownloadStartFailureDTO {
  index: number;
  message: string;
}

export interface DownloadUrlsResponseDTO {
  jobIds: string[];
  failed: DownloadStartFailureDTO[];
}

export interface DownloadJobsResponseDTO {
  jobs: DownloadJobDTO[];
}

/** A second scan may remove only these files, and only if still missing. */
export interface ScanRequest {
  removeMissingFileIds: number[];
}

/** The answer of `POST /api/audio/files/scan`. */
export interface ScanResult {
  filesAdded: number;
  filesDeleted: number;
  /** All missing files awaiting confirmation. Counts are distinct, including boards using a macro. */
  missing?: {
    fileIds: number[];
    collections: number;
    macros: number;
    /** A short preview only. Confirmation still covers every id in fileIds. */
    examples: { name: string; path: string }[];
  };
  /** Only file rows removed by this scan, excluding moves. */
  deletedFileIds: number[];
  /** Rows whose file was found at a new path; they keep their id and memberships. */
  filesMoved: number;
  /** A few matches, with both library paths so identical filenames can be told apart. */
  movedExamples?: { name: string; from: string; to: string }[];
  foldersAdded: number;
  foldersDeleted: number;
  /** Files left out because their path is too long to store. */
  skipped: string[];
}

export interface DeleteAudioFilesRequestDTO {
  fileIds: number[];
}

export interface MoveAudioFilesRequestDTO {
  fileIds: number[];
  folderId: number;
}

export interface MoveAudioFilesResponseDTO {
  files: AudioFileDTO[];
}

export interface LibraryDeleteResponseDTO {
  success: boolean;
  /** Number of rows deleted in the requested resource (files or folders). */
  deletedCount: number;
  /** Cleanup failures after the rows committed. */
  errors?: string[];
}
