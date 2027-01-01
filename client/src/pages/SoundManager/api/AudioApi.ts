import type { ScanRequest, ScanResult } from "shared/DTO/audio/files.js";
export type { ScanResult } from "shared/DTO/audio/files.js";
import { requestJson } from 'src/api/request.js';

const API_URL = '/api/audio';

/** Rejects with the server's message when the scan fails. */
function scanAudioLibrary(confirmation?: ScanRequest): Promise<ScanResult> {
  return requestJson<ScanResult>(`${API_URL}/files/scan`, "Scan failed", {
    method: "POST", body: JSON.stringify(confirmation),
  });
}

export default {
  scanAudioLibrary
};