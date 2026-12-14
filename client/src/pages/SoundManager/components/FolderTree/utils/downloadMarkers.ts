import type { Folder } from "../types.js";
import type { NestedProgressMap } from "../hooks/useDownloadProgress.js";

export type DownloadMarkerKind = "active" | "failed";

/** What a folder row shows: its own jobs, and the strongest state among the folders below it. */
export interface FolderDownloadMarker {
  own?: DownloadMarkerKind;
  below?: DownloadMarkerKind;
}

const strongest = (a: DownloadMarkerKind | undefined, b: DownloadMarkerKind): DownloadMarkerKind =>
  a === "failed" || b === "failed" ? "failed" : "active";

/**
 * Per folder: `own` when a job runs or failed in it, `below` when one does in a folder under it. A
 * job that finished without a problem has no marker. A failure outranks a running job.
 */
export function folderDownloadMarkers(
  progress: NestedProgressMap,
  foldersById: ReadonlyMap<number, Folder>
): Map<number, FolderDownloadMarker> {
  const markers = new Map<number, FolderDownloadMarker>();
  for (const [folderKey, jobs] of Object.entries(progress)) {
    let kind: DownloadMarkerKind | undefined;
    for (const entry of Object.values(jobs)) {
      const failed = entry.jobError || entry.endedWhileDisconnected || (entry.fileErrors?.length ?? 0) > 0;
      if (failed) kind = "failed";
      else if (!entry.complete) kind = strongest(kind, "active");
    }
    if (!kind) continue;

    const folderId = Number(folderKey);
    markers.set(folderId, { ...markers.get(folderId), own: strongest(markers.get(folderId)?.own, kind) });
    // A parent cycle in bad data ends the walk.
    const seen = new Set([folderId]);
    for (let parent = foldersById.get(folderId)?.parentId; parent != null && !seen.has(parent);
      parent = foldersById.get(parent)?.parentId) {
      seen.add(parent);
      markers.set(parent, { ...markers.get(parent), below: strongest(markers.get(parent)?.below, kind) });
    }
  }
  return markers;
}

/** What a row shows: its own state, plus the hidden folders' when collapsed, with failure first. */
export function visibleMarkerKind(
  marker: FolderDownloadMarker | undefined,
  isOpen: boolean
): DownloadMarkerKind | undefined {
  if (!marker) return undefined;
  if (isOpen) return marker.own;
  return marker.own === "failed" || marker.below === "failed" ? "failed" : marker.own ?? marker.below;
}

/**
 * True when a job that has not ended is writing into the folder or one below it. A finished job,
 * even a failed one, writes nothing more, so it does not count.
 */
export function hasActiveDownloadIn(
  progress: NestedProgressMap,
  foldersById: ReadonlyMap<number, Folder>,
  folderId: number
): boolean {
  return Object.entries(progress).some(([folderKey, jobs]) =>
    Object.values(jobs).some(entry => !entry.complete && !entry.jobError && !entry.endedWhileDisconnected)
    && isWithin(foldersById, Number(folderKey), folderId));
}

/** The folders with download progress (running or failed) that are `folderId` or below it. */
export function downloadFoldersIn(
  progress: NestedProgressMap,
  foldersById: ReadonlyMap<number, Folder>,
  folderId: number
): number[] {
  return Object.keys(progress).map(Number).filter(id => isWithin(foldersById, id, folderId));
}

function isWithin(foldersById: ReadonlyMap<number, Folder>, start: number, folderId: number): boolean {
  const seen = new Set<number>();
  for (let id: number | null | undefined = start; id != null && !seen.has(id); id = foldersById.get(id)?.parentId) {
    if (id === folderId) return true;
    seen.add(id);
  }
  return false;
}
