import type { NoteAssetUploadDTO } from "shared/DTO/notes/types.js";
import { writeFailure } from "src/api/writeFailure.js";
import { NotesApiError } from "./notesApi.js";

export type NoteImageContentType = "image/png" | "image/jpeg";

export async function uploadNoteImage(
  notePath: string,
  image: Blob,
  contentType: NoteImageContentType,
): Promise<NoteAssetUploadDTO> {
  const token = localStorage.getItem("sessionToken");
  const response = await fetch("/api/notes/asset?note=" + encodeURIComponent(notePath), {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    credentials: "include",
    body: image,
  });
  if (!response.ok) {
    const error = await writeFailure(response, "Failed to upload the image");
    throw new NotesApiError(error.message, response.status);
  }
  return response.json() as Promise<NoteAssetUploadDTO>;
}
