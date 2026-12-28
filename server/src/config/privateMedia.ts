import { realpath } from "node:fs/promises";
import path from "node:path";
import { serverConfig } from "./server-config.js";

// Resolve existing ancestors too. A not-yet-created child of a symlink can still be public.
async function resolved(name: string): Promise<string> {
  try {
    return await realpath(name);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return path.join(await resolved(path.dirname(name)), path.basename(name));
  }
}

export async function privateMediaDirectory(dir: string) {
  if (!path.isAbsolute(dir)) throw new Error("Private media storage requires an absolute path");
  const root = await resolved(dir);
  const protectedPaths = [serverConfig.publicDir, path.resolve(serverConfig.rootDir, "../client/dist"),
    path.join(serverConfig.rootDir, "db/backups"), process.env.NOTES_VAULT_DIR, process.env.NOTES_BACKUP_DIR];
  for (const target of protectedPaths) {
    if (!target) continue;
    const other = await resolved(path.resolve(target));
    if (root === other || root.startsWith(other + path.sep) || other.startsWith(root + path.sep) || root === path.parse(root).root) {
      throw new Error("Private media must be separate from other stores, public files, the vault and backups");
    }
  }
  return root;
}
