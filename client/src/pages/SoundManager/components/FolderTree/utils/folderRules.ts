import type { AudioFileUI, Folder } from "../types.js";

/** Root, music, sfx, ambience and upload: the server refuses to rename, move or delete them. */
const SEED_FOLDER_COUNT = 5;
export const isSeedFolder = (folderId: number) => folderId <= SEED_FOLDER_COUNT;

/** What is being dragged inside the tree: one folder, or files that may sit in several folders. */
export type DragSubject = { folderId: number } | { fileIds: readonly number[] };

/**
 * Whether dropping the subject on `target` can do anything. Refused: a seed folder, the folder
 * itself, a descendant of it, its current parent, or files that all sit there already. The server
 * still decides collisions and path lengths.
 */
export function canDropOnFolder(
  subject: DragSubject,
  target: Folder,
  foldersById: ReadonlyMap<number, Folder>,
  filesById: ReadonlyMap<number, AudioFileUI>,
): boolean {
  if (!("folderId" in subject)) {
    return subject.fileIds.some(id => {
      const file = filesById.get(id);
      return file !== undefined && file.folderId !== target.id;
    });
  }
  const subjectId = subject.folderId;
  if (isSeedFolder(subjectId) || foldersById.get(subjectId)?.parentId === target.id) return false;
  for (let folder: Folder | undefined = target; folder; folder = folder.parentId === null ? undefined : foldersById.get(folder.parentId)) {
    if (folder.id === subjectId) return false;
  }
  return true;
}
