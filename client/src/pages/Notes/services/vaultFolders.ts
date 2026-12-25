import type { NoteTreeEntryDTO } from "shared/DTO/notes/types.js";

export function ancestorFolders(path: string | null): string[] {
  if (!path || !path.includes("/")) return [];
  const parts = path.split("/");
  parts.pop();
  const ancestors: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    ancestors.push(parts.slice(0, index + 1).join("/"));
  }
  return ancestors;
}

/** Every folder the server lists or that holds a note, sorted; the vault root is not included. */
export function vaultFolders(notes: NoteTreeEntryDTO[], listed: readonly string[] = []): string[] {
  const folders = new Set(listed);
  for (const { path } of notes) for (const folder of ancestorFolders(path)) folders.add(folder);
  return [...folders].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
