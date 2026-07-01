import type { NoteEffectType } from "shared/domain/notes/types.js";
import type { Catalog, FolderEntry, Target } from "./actionCatalog.js";

export type SoundTreeRow =
  | {
      kind: "folder";
      id: string; // `folder-${folder.id}`
      folderId: number;
      parentFolderId: number | null;
      name: string;
      depth: number; // 0-based semantic depth (aria-level = depth + 1)
      visualDepth: number; // Math.min(depth, 5)
      posInSet: number; // 1-based position among direct siblings
      setSize: number; // total direct siblings (folders + files)
      fullPath: string;
      expanded: boolean;
      childCount: number;
    }
  | {
      kind: "file";
      id: string; // `sfx-${target.id}`
      fileId: number;
      parentFolderId: number | null;
      name: string;
      depth: number;
      visualDepth: number;
      posInSet: number;
      setSize: number;
      fullPath: string;
      duplicateInFolder: boolean;
      duration?: number;
      target: Target;
    };

export interface RankedMatch {
  type: NoteEffectType;
  target: Target;
  score: number;
  matchedPath: boolean;
}

const MAX_VISUAL_DEPTH = 5;
const WORD_BOUNDARY_SEPARATOR = /[\s\-_/]/;

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

export function flattenSoundTree(
  directory: FolderEntry[],
  targets: Target[],
  expandedIds: ReadonlySet<number>,
): SoundTreeRow[] {
  const foldersByParent = new Map<number | null, FolderEntry[]>();
  for (const folder of directory) {
    const list = foldersByParent.get(folder.parentId);
    if (list) list.push(folder);
    else foldersByParent.set(folder.parentId, [folder]);
  }
  for (const list of foldersByParent.values()) {
    list.sort(byName);
  }

  const filesByParent = new Map<number | null, Target[]>();
  for (const target of targets) {
    const ancestors = target.ancestors;
    const parentId = ancestors && ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
    const list = filesByParent.get(parentId);
    if (list) list.push(target);
    else filesByParent.set(parentId, [target]);
  }
  for (const list of filesByParent.values()) {
    list.sort(byName);
  }

  const rows: SoundTreeRow[] = [];
  const visited = new Set<number>();

  const visit = (parentId: number | null, depth: number) => {
    const visualDepth = Math.min(depth, MAX_VISUAL_DEPTH);
    const childFolders = foldersByParent.get(parentId) ?? [];
    const childFiles = filesByParent.get(parentId) ?? [];
    const setSize = childFolders.length + childFiles.length;
    let posInSet = 0;

    for (const folder of childFolders) {
      posInSet += 1;
      const expanded = expandedIds.has(folder.id);
      rows.push({
        kind: "folder",
        id: `folder-${folder.id}`,
        folderId: folder.id,
        parentFolderId: folder.parentId,
        name: folder.name,
        depth,
        visualDepth,
        posInSet,
        setSize,
        fullPath: folder.fullPath,
        expanded,
        childCount: folder.directChildCount,
      });
      if (expanded && !visited.has(folder.id)) {
        visited.add(folder.id);
        visit(folder.id, depth + 1);
      }
    }

    for (const target of childFiles) {
      posInSet += 1;
      rows.push({
        kind: "file",
        id: `sfx-${target.id}`,
        fileId: target.id,
        parentFolderId: parentId,
        name: target.name,
        depth,
        visualDepth,
        posInSet,
        setSize,
        fullPath: target.folderPath ? `${target.folderPath} / ${target.name}` : target.name,
        duplicateInFolder: Boolean(target.duplicateInFolder),
        duration: target.duration,
        target,
      });
    }
  };

  visit(null, 0);
  return rows;
}

export function ancestorIdsForFile(targets: Target[], fileId: number): number[] {
  return targets.find(target => target.id === fileId)?.ancestors ?? [];
}

function hasWordBoundaryMatch(text: string, term: string): boolean {
  let index = text.indexOf(term);
  while (index !== -1) {
    if (index === 0 || WORD_BOUNDARY_SEPARATOR.test(text[index - 1])) {
      return true;
    }
    index = text.indexOf(term, index + 1);
  }
  return false;
}

export function searchTargets(
  types: readonly NoteEffectType[],
  catalogs: Record<NoteEffectType, Catalog>,
  rawQuery: string,
): RankedMatch[] {
  const term = rawQuery.trim().toLowerCase();
  if (!term) return [];

  const tokens = term.split(/\s+/).filter(Boolean);
  const multiToken = tokens.length > 1;
  const matches: RankedMatch[] = [];

  for (const type of types) {
    const targets = catalogs[type]?.targets;
    if (!targets) continue;

    for (const target of targets) {
      const nameLower = target.name.toLowerCase();
      const pathLower = type === "sfx" ? (target.folderPath ?? "").toLowerCase() : "";

      let score: number | null = null;
      if (nameLower === term) {
        score = 0;
      } else if (nameLower.startsWith(term)) {
        score = 1;
      } else if (hasWordBoundaryMatch(nameLower, term)) {
        score = 2;
      } else if (nameLower.includes(term)) {
        score = 3;
      } else if (multiToken && tokens.every(token => nameLower.includes(token))) {
        score = 3;
      } else if (
        type === "sfx" &&
        (pathLower.includes(term) ||
          (multiToken && tokens.every(token => nameLower.includes(token) || pathLower.includes(token))))
      ) {
        score = 4;
      }

      if (score === null) continue;

      const matchedPath =
        type === "sfx" &&
        (pathLower.includes(term) || (multiToken && tokens.some(token => pathLower.includes(token))));

      matches.push({ type, target, score, matchedPath });
    }
  }

  matches.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const nameDiff = a.target.name.localeCompare(b.target.name);
    if (nameDiff !== 0) return nameDiff;
    const detailDiff = (a.target.folderPath ?? a.target.detail ?? "").localeCompare(
      b.target.folderPath ?? b.target.detail ?? "",
    );
    if (detailDiff !== 0) return detailDiff;
    return a.target.id - b.target.id;
  });

  return matches;
}

export function formatDuration(seconds?: number): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function truncatePathKeepNearest(path: string, maxSegments = 3): string {
  if (!path) return "";
  const segments = path.split(" / ");
  if (segments.length <= maxSegments) return path;
  if (maxSegments <= 1) return segments[segments.length - 1] ?? "";
  return ["…", ...segments.slice(-(maxSegments - 1))].join(" / ");
}
