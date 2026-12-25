import type { NoteImagesDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { isImageTarget } from "shared/domain/notes/noteReferences.js";
import { readVault } from "../operations/readVault.js";
import { isCanvas, isNote } from "../operations/vaultState.js";
import { vaultIdentity, vaultRoot } from "../vaultStore.js";
import { canvasPlaces, eachLink, unscannedTexts } from "./plan.js";

const NAMED = 5;

/** Every image of the vault with the places that use it. Reads the notes once and writes nothing. */
export async function listImages(): Promise<NoteImagesDTO> {
  const root = await vaultRoot();
  const unread: string[] = [];
  const state = await readVault(root, false, undefined, unread);
  const images = state.tree.files.filter(file => isImageTarget(file.path));
  const uses = new Map(images.map(({ path }) => [path, [] as NoteOperationLinkDTO[]]));
  // A link that can mean several images counts for each: none of them is surely unused.
  eachLink(state, state.files, new Set(), ({ place, before }) => {
    for (const path of before) uses.get(path)?.push(place());
  });
  for (const { path, place } of canvasPlaces(state, new Set(), state.files)) uses.get(path)?.push(place);

  // A linked canvas is never read, a linked note not always.
  const unreadLinks = state.symlinks.filter(path => isCanvas(path) || isNote(path) && !state.notes.has(path));
  const missed = [...unread.filter(path => !isImageTarget(path)), ...unscannedTexts(state), ...state.linkedFolders, ...unreadLinks].sort();
  const more = missed.length - NAMED;
  return {
    vaultId: vaultIdentity(root),
    images: images.map(({ path, size, mtimeNs }) => ({
      path, size: Number(size), modifiedAt: new Date(Number(mtimeNs / 1_000_000n)).toISOString(), uses: uses.get(path)!,
    })),
    complete: missed.length === 0,
    incompleteReason: missed.length === 0 ? null
      : `${missed.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""} could not be read completely`,
  };
}
