import type { ScanResult } from "shared/DTO/audio/files.js";
export type { ScanResult } from "shared/DTO/audio/files.js";
import { requestJson, send } from 'src/api/request.js';

const API_URL = '/api/audio';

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