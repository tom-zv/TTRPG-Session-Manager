import { AudioType } from "shared/audio/types.js";
import type {
  AudioFileDTO,
  DeleteAudioFilesRequestDTO,
  LibraryDeleteResponseDTO,
  MoveAudioFilesRequestDTO,
  MoveAudioFilesResponseDTO,
  DownloadJobDTO,
  DownloadJobsResponseDTO,
  DownloadStartFailureDTO,
  DownloadUrlsResponseDTO,
} from "shared/DTO/audio/files.js";
import { AudioFileUI } from "src/pages/SoundManager/components/FolderTree/types.js";

import { readFailure, requestJson, send } from "src/api/request.js";
import { bearerHeaders } from "src/api/requestHeaders.js";

const API_URL = "/api/audio";

export function getAllAudioFiles(): Promise<AudioFileUI[]> {
  return requestJson<AudioFileUI[]>(`${API_URL}/files`, "Failed to load audio files");
}

/** The error carries the status: `audioCommands` tells a missing sound (404) from an outage by it. */
export async function getAudioFile(id: number): Promise<AudioFileUI> {
  const response = await send(`${API_URL}/files/${id}`);
  if (!response.ok) {
    throw new Error(`HTTP error! Status: ${response.status}`);
  }
  return await response.json();
}

/**
 * Upload one or multiple audio files to the server
 * @param files - Single file or array of files to upload
 * @param metadata - Metadata for each file (single object or array matching files)
 * @returns Response with success status
 */
export async function uploadAudioFiles(
  files: File | File[],
  metadata: {
    name: string;
    folderId?: number;
    audioType?: AudioType;
  }
): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const formData = new FormData();
    const fileArray = Array.isArray(files) ? files : [files];

    // Validate input
    if (fileArray.length === 0) {
      return { success: false, error: "No files provided" };
    }

    // Add metadata that applies to all files
    if (metadata.name) {
      formData.append("name", metadata.name);
    }

    if (metadata.audioType) {
      formData.append("audioType", metadata.audioType);
    }

    if (metadata.folderId) {
      formData.append("folder_id", metadata.folderId.toString());
    }

    // Add files to form data
    fileArray.forEach((file) => {
      formData.append("files", file);
    });


    // Not JSON: the browser sets the multipart content type itself.
    const response = await send(`${API_URL}/files/upload`, {
      method: "POST",
      body: formData,
      headers: bearerHeaders(),
    });

    if (!response.ok) {
      throw new Error((await readFailure(response, "Upload failed")).message);
    }

    return { success: true };
  } catch (error) {
    console.error("Error uploading audio files:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Type for URL download data
 */
export interface AudioUrlDownloadData {
  name: string;
  url: string;
  folderId: number;
  audioType?: AudioType;
}

/**
 * Type for download response
 */
export interface DownloadResponse {
  success: boolean;
  jobIds?: string[];
  /** Requested downloads that could not start, by position in the request. */
  failed?: DownloadStartFailureDTO[];
  error?: string;
}

/**
 * Download one or multiple audio files from URLs
 * @param downloadData - Single download data object or array of download data objects
 * @returns Response with success status and job IDs for downloads
 */
export async function downloadAudioUrls(
  downloadData: AudioUrlDownloadData | AudioUrlDownloadData[]
): Promise<DownloadResponse> {
  try {
    const downloadDataArray = Array.isArray(downloadData)
      ? downloadData
      : [downloadData];

    // Validate input
    if (downloadDataArray.length === 0) {
      return { success: false, error: "No URL data provided" };
    }

    // Format data for backend
    const formattedData = downloadDataArray.map((item) => ({
      name: item.name,
      folder_id: item.folderId,
      url: item.url,
      audio_type: item.audioType,
    }));

    // Always use the same structure regardless of count
    const requestBody = { files: formattedData };

    const result = await requestJson<DownloadUrlsResponseDTO>(
      `${API_URL}/files/download-urls`,
      "Failed to start the download",
      { method: "POST", body: JSON.stringify(requestBody) }
    );

    // Return job IDs
    return {
      success: true,
      jobIds: result.jobIds,
      failed: result.failed,
    };

  } catch (error) {
    console.error("Error downloading audio URLs:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The URL download jobs that are queued or running on the server. */
export async function getDownloadJobs(): Promise<DownloadJobDTO[]> {
  const result = await requestJson<DownloadJobsResponseDTO>(
    `${API_URL}/downloads`,
    "Failed to read the download jobs"
  );
  if (!Array.isArray(result?.jobs)) throw new Error("Failed to read the download jobs");
  return result.jobs;
}

/**
 * Rename a file or change its source URL. An empty `url` clears it. The stored path follows the
 * file on disk and changes only through a rename, so it is not sent.
 */
export async function updateAudioFile(
  id: number,
  audioData: Pick<Partial<AudioFileUI>, "name" | "url">
): Promise<AudioFileUI> {
  const params: Record<string, string> = {};
  if (audioData.name) params.name = audioData.name;
  if (audioData.url !== undefined) params.url = audioData.url;

  const file = await requestJson<AudioFileDTO>(`${API_URL}/files/${id}`, "Failed to save file", {
    method: "PUT",
    body: JSON.stringify(params),
  });
  // PUT returns the whole file. An omitted URL must clear the previous value in a cache patch.
  return { ...file, url: file.url };
}

export function moveAudioFiles(request: MoveAudioFilesRequestDTO): Promise<MoveAudioFilesResponseDTO> {
  return requestJson(`${API_URL}/files/move`, "Failed to move files", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export function deleteAudioFiles(request: DeleteAudioFilesRequestDTO): Promise<LibraryDeleteResponseDTO> {
  return requestJson(`${API_URL}/files`, "Failed to delete files", {
    method: "DELETE",
    body: JSON.stringify(request),
  });
}

export default {
  moveAudioFiles,
  deleteAudioFiles,
  getAllAudioFiles,
  getAudioFile,
  uploadAudioFiles,
  downloadAudioUrls,
  updateAudioFile,
};
