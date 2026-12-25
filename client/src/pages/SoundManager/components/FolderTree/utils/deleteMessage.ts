import type { FolderUsageDTO } from "shared/DTO/audio/folders.js";
import type { AudioFileUI, Folder } from "../types.js";

export type DeleteDialog =
  | { kind: "deleteFiles"; files: AudioFileUI[] }
  | { kind: "deleteFolder"; folder: Folder; usage: FolderUsageDTO };

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The question for deleting files, asked by the library tree and by the soundboard. */
export function deleteFilesMessage(files: readonly { name: string }[]): string {
  const what = files.length === 1 ? `“${files[0].name}”` : plural(files.length, "file");
  return `Delete ${what} from the library and from disk? It is also removed from every playlist, ambience and macro that uses it.`;
}

/** The question the GM answers: what disappears from the library, the disk and the collections. */
export function deleteMessage(dialog: DeleteDialog, folderDownloading = false): string {
  if (dialog.kind === "deleteFiles") return deleteFilesMessage(dialog.files);
  const { folder, usage } = dialog;
  const unscanned = usage.unscannedFiles > 0
    ? ` (plus ${plural(usage.unscannedFiles, "file")} not in the library)`
    : "";
  const entries = usage.memberships > 0
    ? ` ${plural(usage.memberships, "entry", "entries")} in playlists and other collections will be removed.`
    : "";
  const download = folderDownloading ? " A download into this folder is still running and will fail." : "";
  return `Delete “${folder.name}” and everything in it? ${plural(usage.files, "file")} in ${plural(usage.folders, "folder")}${unscanned} will be deleted from disk.${entries}${download}`;
}
