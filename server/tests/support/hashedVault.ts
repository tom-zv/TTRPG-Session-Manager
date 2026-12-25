import { folderOf } from "shared/domain/notes/noteReferences.js";
import { isCanvas, isNote, type VaultText } from "src/api/notes/operations/vaultState.js";
import type { HashedVault } from "src/api/notes/operations/verify.js";

/** A vault from its files' texts, for the checks that need no disk. `troubles` marks notes that must not be rewritten. */
export function hashedVault(
  files: Record<string, string>,
  { folders = [], symlinks = [], troubles = {} }: {
    folders?: string[];
    symlinks?: string[];
    troubles?: Record<string, VaultText["trouble"]>;
  } = {},
): HashedVault {
  const paths = Object.keys(files).sort();
  const parents = (path: string): string[] => (folderOf(path) === "" ? [] : [...parents(folderOf(path)), folderOf(path)]);
  const texts = (isKind: (path: string) => boolean) =>
    new Map(paths.filter(isKind).map(path => [path, { text: files[path]!, trouble: troubles[path] ?? null }]));
  return {
    files: new Set(paths),
    folders: new Set([...paths.flatMap(parents), ...folders]),
    symlinks,
    notes: texts(isNote),
    canvases: texts(isCanvas),
    hashes: new Map(Object.entries(files)),
  };
}
