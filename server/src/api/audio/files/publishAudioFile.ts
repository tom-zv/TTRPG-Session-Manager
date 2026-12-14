import fs from "fs";
import path from "path";
import { serverConfig } from "../../../config/server-config.js";
import { toRelativePath } from "../../../utils/path-utils.js";
import { sanitizeName } from "../../../utils/file-utils.js";
import { HttpError } from "../../HttpErrors.js";
import folderModel from "../folders/folderModel.js";
import fileModel from "./fileModel.js";

/**
 * Give a staged file its final name in its folder without replacing another library file.
 * Runs under the library lock. The staged file sits in the directory its folder had when the
 * transfer began (a hard link cannot cross filesystems). A taken name gets ` (1)`, ` (2)` … The
 * caller removes the staged file afterwards.
 *
 * A name is taken when a file exists there or a row stores that path: a row whose file was moved
 * on disk still owns its path until a scan pairs it, and a second row for the path would let a
 * delete of either unlink the other's file.
 *
 * @throws HttpError 409 when the folder was renamed or moved after the file was staged: publishing
 *   into the old directory would give the row a path outside its folder.
 */
export async function publishStagedAudio(
  stagedPath: string,
  folderId: number,
  stem: string,
  extension: string
): Promise<{ filepath: string; storedName: string }> {
  const folderPath = path.dirname(stagedPath);
  const currentFolderPath = path.join(serverConfig.publicDir, await folderModel.getFolderPath(folderId));
  if (path.resolve(currentFolderPath) !== path.resolve(folderPath)) {
    throw new HttpError(409, "The folder was renamed or moved during the transfer; try again");
  }

  const name = sanitizeName(stem, 128);
  // Respect both the physical filename limit and files.rel_path VARCHAR(256).
  const relativeFolder = toRelativePath(folderPath);
  const maxNameBytes = Math.min(128, 255 - Buffer.byteLength(extension),
    256 - Array.from(relativeFolder).length - 1 - extension.length);
  if (maxNameBytes < 4) {
    throw new Error("Folder path is too long to store in the audio library");
  }

  for (let duplicate = 0; ; duplicate++) {
    const suffix = duplicate === 0 ? "" : ` (${duplicate})`;
    if (maxNameBytes - Buffer.byteLength(suffix) < 4) {
      throw new Error("Folder path is too long for a unique filename");
    }
    const storedName = sanitizeName(name, maxNameBytes - Buffer.byteLength(suffix)) + suffix;
    const filepath = path.join(folderPath, storedName + extension);
    if (await fileModel.isRelPathTaken(toRelativePath(filepath))) continue;
    try {
      // link fails with EEXIST atomically, including across worker threads.
      await fs.promises.link(stagedPath, filepath);
      return { filepath, storedName };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
