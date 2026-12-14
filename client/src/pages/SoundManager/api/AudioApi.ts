
import { requestJson, send } from 'src/api/request.js';

const API_URL = '/api/audio';

export interface ScanResult {
  filesAdded: number;
  filesDeleted: number;
  /** Files found at a new path: they keep their id, name and collection memberships. */
  filesMoved: number;
  foldersAdded: number;
  foldersDeleted: number;
  /** Files left out because their path is too long to store. */
  skipped: string[];
}

/** Rejects with the server's message when the scan fails. */
function scanAudioLibrary(): Promise<ScanResult> {
  return requestJson<ScanResult>(`${API_URL}/files/scan`, "Scan failed", { method: 'POST' });
}

export async function getYTAudioURL(videoUrl: string): Promise<string> {
  try {
    const response = await send(`${API_URL}/youtube-audio?url=${encodeURIComponent(videoUrl)}`);
    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }
    const data = await response.json();
    return data.audioUrl;
  } catch (error) {
    console.error("Error fetching YouTube audio:", error);
    throw error;
  }
}

export default {
  scanAudioLibrary,
  getYTAudioURL
};