import { fileRowId, flattenSoundTree, rankTargets, type buildSoundLibrary, type SoundTreeRow } from "src/components/Picker/soundTree.js";
import type { AudioFileUI } from "../types.js";

type Library = ReturnType<typeof buildSoundLibrary<AudioFileUI>>;
export type LibraryRow = SoundTreeRow<Library["targets"][number]>;

export function libraryRows(library: Library, expansion: ReadonlyMap<number, boolean>, search: string): LibraryRow[] {
  const { directory, targets } = library;
  if (!search.trim()) {
    const expanded = new Set(directory
      .filter(folder => expansion.get(folder.id) ?? folder.parentId === null)
      .map(folder => folder.id));
    return flattenSoundTree(directory, targets, expanded);
  }

  return rankTargets([{ type: "file", targets }], search).map(({ target }, index, matches) => ({
    kind: "file",
    id: fileRowId(target),
    target,
    name: target.name,
    fullPath: [target.folderPath, target.name].filter(Boolean).join(" / "),
    parentFolderId: null,
    depth: 0,
    visualDepth: 0,
    posInSet: index + 1,
    setSize: matches.length,
  }));
}
