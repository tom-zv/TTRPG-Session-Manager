import { expect, test } from "vitest";
import { canDropOnFolder, isSeedFolder } from "./folderRules.js";
import { downloadFoldersIn, hasActiveDownloadIn } from "./downloadMarkers.js";
import { deleteMessage } from "./deleteMessage.js";
import type { AudioFileUI, Folder } from "../types.js";

const folder = (id: number, parentId: number | null): Folder => ({ id, name: `f${id}`, type: "music", parentId });
const folders = new Map([1, 2, 10, 11, 12].map((id) => [id, folder(id, id === 1 ? null : id === 12 ? 10 : id === 11 ? 10 : 1)]));
const file = (id: number, folderId: number): AudioFileUI => ({ id, name: `s${id}`, audioType: "music", folderId });
const files = new Map([file(1, 10), file(2, 11)].map((entry) => [entry.id, entry]));
const at = (id: number) => folders.get(id)!;

test("a folder cannot be dropped on itself, a descendant, its parent or when it is a seed folder", () => {
  expect(canDropOnFolder({ folderId: 10 }, at(10), folders, files)).toBe(false);
  expect(canDropOnFolder({ folderId: 10 }, at(12), folders, files)).toBe(false);
  expect(canDropOnFolder({ folderId: 10 }, at(1), folders, files)).toBe(false);
  expect(canDropOnFolder({ folderId: 2 }, at(10), folders, files)).toBe(false);
  expect(canDropOnFolder({ folderId: 12 }, at(1), folders, files)).toBe(true);
});

test("files can be dropped unless every one already sits in the folder", () => {
  expect(canDropOnFolder({ fileIds: [1] }, at(10), folders, files)).toBe(false);
  expect(canDropOnFolder({ fileIds: [1, 2] }, at(10), folders, files)).toBe(true);
  expect(canDropOnFolder({ fileIds: [1] }, at(1), folders, files)).toBe(true);
});

test("the five seed folders are fixed", () => {
  expect([1, 5, 6].map(isSeedFolder)).toEqual([true, true, false]);
});

test("the folder question reports files, folders, unscanned files and collection entries", () => {
  const dialog = {
    kind: "deleteFolder" as const,
    folder: at(10),
    usage: { folders: 3, files: 12, unscannedFiles: 1, memberships: 5 },
  };
  expect(deleteMessage(dialog)).toBe(
    "Delete “f10” and everything in it? 12 files in 3 folders (plus 1 file not in the library) will be deleted from disk. 5 entries in playlists and other collections will be removed.",
  );
  expect(deleteMessage({ ...dialog, usage: { folders: 1, files: 0, unscannedFiles: 0, memberships: 0 } }, true))
    .toBe("Delete “f10” and everything in it? 0 files in 1 folder will be deleted from disk. A download into this folder is still running and will fail.");
});

test("the running-download warning counts only jobs that have not ended, in the folder or below it", () => {
  const job = (extra: object) => ({ jobId: "j", index: 0, total: 1, complete: false, ...extra }) as never;
  const failed = { a: job({ complete: true, jobError: { message: "No route" } }) };
  const running = { b: job({ state: "running" }) };
  expect(hasActiveDownloadIn({ 12: failed }, folders, 10)).toBe(false);
  expect(hasActiveDownloadIn({ 12: { ...failed, ...running } }, folders, 10)).toBe(true);
  expect(hasActiveDownloadIn({ 12: running }, folders, 10)).toBe(true);
  expect(hasActiveDownloadIn({ 12: running }, folders, 11)).toBe(false);
});

test("deleting a folder drops the download progress of that folder and the folders below it", () => {
  const job = { jobId: "j", index: 0, total: 1, complete: true, jobError: { message: "No route" } } as never;
  const progress = { 10: { j: job }, 12: { j: job }, 2: { j: job } };
  expect(downloadFoldersIn(progress, folders, 10).sort((a, b) => a - b)).toEqual([10, 12]);
  expect(downloadFoldersIn(progress, folders, 11)).toEqual([]);
});
