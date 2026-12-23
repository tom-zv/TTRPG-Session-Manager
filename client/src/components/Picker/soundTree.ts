/*
 * The audio library as a picker shows it: a folder tree, ranked search matches and row details.
 * Pure functions over plain data, so any page can feed them its own query results.
 */

/** What a picker can offer. Each kind has an icon and a colour. */
export type PickerKind = "sfx" | "playlist" | "ambience" | "macro" | "encounter";

/** Something a picker can choose. The folder fields are set for members of the sound tree only. */
export interface PickerTarget {
  id: number;
  name: string;
  /** Tells targets with the same name apart. */
  detail?: string;
  folderPath?: string; // " / "-joined folder names, "" for library root
  ancestors?: number[];
  duplicateInFolder?: boolean;
  duration?: number; // seconds
}

export interface FolderEntry {
  id: number;
  name: string;
  parentId: number | null;
  fullPath: string; // " / "-joined folder names including self
  directChildCount: number; // direct subfolders + direct sounds
}

interface LibraryFolder {
  id: number;
  name: string;
  type: string;
  parentId: number | null;
}

interface LibraryFile {
  id: number;
  name: string;
  folderId: number;
  duration?: number;
}

export type SoundTreeRow<T extends PickerTarget = PickerTarget> = {
  id: string;
  parentFolderId: number | null;
  name: string;
  depth: number; // 0-based semantic depth (aria-level = depth + 1)
  visualDepth: number; // Math.min(depth, 5)
  posInSet: number; // 1-based position among direct siblings
  setSize: number; // total direct siblings (folders + files)
  fullPath: string;
} & (
  | { kind: "folder"; folderId: number; expanded: boolean; childCount: number }
  | { kind: "file"; target: T }
);

export interface RankedMatch<K extends string, T extends PickerTarget> {
  type: K;
  target: T;
}

const MAX_VISUAL_DEPTH = 5;
const WORD_BOUNDARY_SEPARATOR = /[\s\-_/]/;

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

export const folderRowId = (folderId: number) => `folder-${folderId}`;
export const fileRowId = (target: PickerTarget) => `file-${target.id}`;

/** Pickers omit the root and unused folders. The library editor also needs empty destinations. */
export function buildSoundLibrary<F extends LibraryFile>(folders: LibraryFolder[], files: F[], { includeAllFolders = false } = {}) {
  const entries = new Map(folders.filter(folder => includeAllFolders || folder.type !== "root").map(folder => [folder.id, folder]));
  const paths = new Map<number, number[]>();
  const pathOf = (id: number): number[] => {
    const saved = paths.get(id);
    if (saved) return saved;
    const path: number[] = [];
    const seen = new Set<number>();
    let folder = entries.get(id);
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id);
      path.push(folder.id);
      folder = folder.parentId === null ? undefined : entries.get(folder.parentId);
    }
    path.reverse();
    paths.set(id, path);
    return path;
  };
  const fullPathOf = (path: number[]) => path.map(id => entries.get(id)?.name ?? "").filter(Boolean).join(" / ");
  const parentOf = (folder: LibraryFolder) =>
    folder.parentId !== null && entries.has(folder.parentId) ? folder.parentId : null;

  const used = new Set(files.flatMap(file => pathOf(file.folderId)));
  const usedFolders = [...entries.values()].filter(folder => includeAllFolders || used.has(folder.id)).sort(byName);
  const childCounts = new Map<number, number>();
  for (const parentId of [...usedFolders.map(parentOf), ...files.map(file => file.folderId)]) {
    if (parentId !== null) childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
  }
  const directory: FolderEntry[] = usedFolders.map(folder => ({
    id: folder.id,
    name: folder.name,
    parentId: parentOf(folder),
    fullPath: fullPathOf(pathOf(folder.id)),
    directChildCount: childCounts.get(folder.id) ?? 0,
  }));

  const namesInFolder = new Map<string, number>();
  const fileKey = (file: LibraryFile) => `${file.folderId}/${file.name}`;
  for (const file of files) namesInFolder.set(fileKey(file), (namesInFolder.get(fileKey(file)) ?? 0) + 1);
  const targets = [...files].sort(byName).map(file => {
    const ancestors = pathOf(file.folderId);
    return {
      id: file.id,
      name: file.name,
      ancestors,
      duplicateInFolder: (namesInFolder.get(fileKey(file)) ?? 0) > 1,
      folderPath: fullPathOf(ancestors),
      duration: file.duration,
      file,
    };
  });
  return { directory, targets };
}

/** The visible rows: folders before sounds on each level, and only open branches. */
export function flattenSoundTree<T extends PickerTarget>(
  directory: FolderEntry[],
  targets: T[],
  expandedIds: ReadonlySet<number>,
  rowId: (target: T) => string = fileRowId,
): SoundTreeRow<T>[] {
  const foldersByParent = Map.groupBy([...directory].sort(byName), folder => folder.parentId);
  const filesByParent = Map.groupBy([...targets].sort(byName), target => target.ancestors?.at(-1) ?? null);

  const rows: SoundTreeRow<T>[] = [];
  const visited = new Set<number>();

  const visit = (parentId: number | null, depth: number) => {
    const childFolders = foldersByParent.get(parentId) ?? [];
    const childFiles = filesByParent.get(parentId) ?? [];
    const place = {
      parentFolderId: parentId,
      depth,
      visualDepth: Math.min(depth, MAX_VISUAL_DEPTH),
      setSize: childFolders.length + childFiles.length,
    };

    childFolders.forEach((folder, index) => {
      const expanded = expandedIds.has(folder.id);
      rows.push({
        ...place,
        kind: "folder",
        id: folderRowId(folder.id),
        folderId: folder.id,
        name: folder.name,
        posInSet: index + 1,
        fullPath: folder.fullPath,
        expanded,
        childCount: folder.directChildCount,
      });
      if (expanded && !visited.has(folder.id)) {
        visited.add(folder.id);
        visit(folder.id, depth + 1);
      }
    });

    childFiles.forEach((target, index) => {
      rows.push({
        ...place,
        kind: "file",
        id: rowId(target),
        name: target.name,
        posInSet: childFolders.length + index + 1,
        fullPath: target.folderPath ? `${target.folderPath} / ${target.name}` : target.name,
        target,
      });
    });
  };

  visit(null, 0);
  return rows;
}

function hasWordBoundaryMatch(text: string, term: string): boolean {
  let index = text.indexOf(term);
  while (index !== -1) {
    if (index === 0 || WORD_BOUNDARY_SEPARATOR.test(text[index - 1])) return true;
    index = text.indexOf(term, index + 1);
  }
  return false;
}

/** 0 is an exact name; higher is weaker; null is no match. Only sounds have a folder path to match. */
export function matchScore(target: PickerTarget, term: string, tokens: string[]): number | null {
  const name = target.name.toLowerCase();
  const path = (target.folderPath ?? "").toLowerCase();
  if (name === term) return 0;
  if (name.startsWith(term)) return 1;
  if (hasWordBoundaryMatch(name, term)) return 2;
  if (name.includes(term) || tokens.every(token => name.includes(token))) return 3;
  if (path.includes(term) || tokens.every(token => name.includes(token) || path.includes(token))) return 4;
  return null;
}

/** Every match in one list, best first: exact, prefix, word start, substring, then folder path. */
export function rankTargets<K extends string, T extends PickerTarget>(
  groups: readonly { type: K; targets: readonly T[] | undefined }[],
  query: string,
): RankedMatch<K, T>[] {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const tokens = term.split(/\s+/);
  const place = (target: PickerTarget) => target.folderPath ?? target.detail ?? "";

  return groups
    .flatMap(({ type, targets }) => (targets ?? []).flatMap(target => {
      const score = matchScore(target, term, tokens);
      return score === null ? [] : [{ type, target, score }];
    }))
    .sort((a, b) =>
      a.score - b.score
      || byName(a.target, b.target)
      || place(a.target).localeCompare(place(b.target))
      || a.target.id - b.target.id)
    .map(({ type, target }) => ({ type, target }));
}

export function formatDuration(seconds?: number): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const minutes = Math.floor(seconds / 60);
  const twoDigits = (value: number) => String(Math.floor(value)).padStart(2, "0");
  const rest = twoDigits(seconds % 60);
  return minutes < 60 ? `${minutes}:${rest}` : `${Math.floor(minutes / 60)}:${twoDigits(minutes % 60)}:${rest}`;
}

export function truncatePathKeepNearest(path: string, maxSegments = 3): string {
  const segments = path.split(" / ");
  if (segments.length <= maxSegments) return path;
  return ["…", ...segments.slice(-(maxSegments - 1))].join(" / ");
}
