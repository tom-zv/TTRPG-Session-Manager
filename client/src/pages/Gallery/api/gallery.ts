import type { QueryClient } from "@tanstack/react-query";
import type {
  AlbumFields, CopyImage, EditImage, GalleryIndex, GallerySummary, GmImage, GalleryImage, ImageReceipt,
  LiveImage, ReadImage, Revision, RevisionResult, SessionGroup, ShareImage, ShareReceipt,
} from "shared/DTO/gallery/types.js";
import { GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import { readFailure, requestJson, send } from "src/api/request.js";
import { bearerHeaders } from "src/api/requestHeaders.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { galleryKeys, type GalleryScope } from "../query/keys.js";

export class GalleryError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const failure = async (res: Response) => new GalleryError(res.status, (await readFailure(res, "Gallery unavailable")).message);

export function galleryApi(scope: GalleryScope) {
  const base = `/api/campaigns/${scope.campaignId}/gallery`;
  function check() {
    if (!scope.active) throw new Error("Campaign has changed");
  }
  function json<T>(path: string, method = "GET", body?: object, signal?: AbortSignal) {
    check();
    return requestJson<T>(base + path, "Gallery unavailable", { method, body: JSON.stringify(body), signal }, failure);
  }
  async function blob(path: string, signal: AbortSignal, body?: object) {
    check();
    const response = await send(base + path, { method: body ? "POST" : "GET", signal, body: JSON.stringify(body) });
    if (!response.ok) throw await failure(response);
    return response.blob();
  }
  return {
    index: (signal?: AbortSignal) => json<GalleryIndex>("/index", "GET", undefined, signal),
    summary: (signal?: AbortSignal) => json<GallerySummary>("/summary", "GET", undefined, signal),
    image: (id: number, signal?: AbortSignal) => json<GalleryImage | GmImage>(`/images/${id}`, "GET", undefined, signal),
    event: (id: number, signal: AbortSignal) => json<LiveImage>(`/shares/${id}`, "GET", undefined, signal),
    media: (id: number, size: "thumb" | "display", signal: AbortSignal) => blob(`/images/${id}/${size}`, signal),
    preview: (url: string, signal: AbortSignal) => blob("/url-preview", signal, { url }),
    async upload(file: Blob) {
      check();
      if (file.size > GALLERY_LIMITS.bytes) throw new GalleryError(413, "Image exceeds 20 MiB");
      return requestJson<ImageReceipt>(base + "/images", "Import failed", {
        method: "POST", body: file, headers: { ...bearerHeaders(), "Content-Type": "application/octet-stream" },
      }, failure);
    },
    share: (command: ShareImage) => json<ShareReceipt>("/shares", "POST", command),
    copy: (id: number, command: CopyImage) => json<ImageReceipt>(`/images/${id}/copies`, "POST", command),
    hide: (id: number, command: Revision) => json<RevisionResult>(`/images/${id}/hide`, "POST", command),
    edit: (id: number, command: EditImage) => json<RevisionResult>(`/images/${id}`, "PATCH", command),
    album: (command: AlbumFields) => json<{ id: number }>("/albums", "POST", command),
    editAlbum: (id: number, command: AlbumFields & Revision) => json(`/albums/${id}`, "PATCH", command),
    removeAlbum: (id: number, command: Revision) => json(`/albums/${id}`, "DELETE", command),
    group: (command: SessionGroup) => "name" in command ? json("/sessions", "POST", command) : json("/sessions/assign", "PUT", command),
    rename: (id: number, command: Revision & { name: string }) => json(`/sessions/${id}`, "PATCH", command),
    read: (reads: ReadImage[]) => json<GallerySummary>("/read", "PUT", { reads }),
  };
}

export function refresh(client: QueryClient, scope: GalleryScope) {
  if (scope.active) return readAgain(client, { queryKey: galleryKeys.all(scope) });
}

export async function acknowledge(client: QueryClient, scope: GalleryScope, images: GalleryImage[]) {
  if (scope.gm) return;
  const reads = images.filter(image => image.unread).map(image => ({ imageId: image.id, throughShareId: image.latestShareId }));
  if (!reads.length) return;
  try {
    const key = galleryKeys.summary(scope);
    while (reads.length && scope.active) {
      const before = client.getQueryState(key)?.dataUpdateCount;
      const summary = await galleryApi(scope).read(reads.splice(0, GALLERY_LIMITS.batch));
      // Keep the badge accurate without a socket, but do not overwrite a more recent sync.
      if (scope.active && client.getQueryState(key)?.dataUpdateCount === before) client.setQueryData(key, summary);
    }
  } finally {
    await refresh(client, scope);
  }
}
