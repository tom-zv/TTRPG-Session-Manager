import fs from "fs";
import path from "path";
import { toRelativePath } from "../../../utils/path-utils.js";
import { sanitizeName } from "../../../utils/file-utils.js";

/**
 * Give a staged file its final name inside `folderPath` without replacing another library file.
 * The staged file must already sit in `folderPath`: a hard link cannot cross filesystems.
 * A taken name gets ` (1)`, ` (2)` … The caller removes the staged file afterwards.
 */
export async function publishStagedAudio(
  stagedPath: string,
  folderPath: string,
  stem: string,
  extension: string
): Promise<{ filepath: string; storedName: string }> {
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
    try {
      // link fails with EEXIST atomically, including across worker threads.
      await fs.promises.link(stagedPath, filepath);
      return { filepath, storedName };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
