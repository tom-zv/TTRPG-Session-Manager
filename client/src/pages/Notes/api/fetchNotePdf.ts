import { readFailure, send } from "src/api/request.js";
import { bearerHeaders } from "src/api/requestHeaders.js";
import { NotesApiError } from "./notesApi.js";

/**
 * A PDF of the vault. Its type is always `application/pdf`, whatever was sent: shown under the app's own
 * origin, bytes that are something else must never be read as a web page.
 */
export async function fetchNotePdf(path: string, signal?: AbortSignal): Promise<Blob> {
  const response = await send("/api/notes/asset?path=" + encodeURIComponent(path), { headers: bearerHeaders(), signal });
  if (!response.ok) {
    throw new NotesApiError((await readFailure(response, "Failed to load the PDF")).message, response.status);
  }
  return new Blob([await response.arrayBuffer()], { type: "application/pdf" });
}
