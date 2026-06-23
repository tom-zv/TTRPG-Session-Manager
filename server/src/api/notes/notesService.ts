import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { listVault, readNote, resolveAsset, writeNote } from "./vaultStore.js";

// The vault store plays the model's role (filesystem instead of SQL); the service adds no rules yet.

async function getTree(): Promise<NoteTreeDTO> {
  return listVault();
}

async function getNote(notePath: string): Promise<NoteDTO> {
  return readNote(notePath);
}

async function getAsset(assetPath: string): Promise<{ absolutePath: string; contentType: string }> {
  return resolveAsset(assetPath);
}

async function saveNote(notePath: string, content: string, expectedHash: string): Promise<NoteDTO> {
  return writeNote(notePath, content, expectedHash);
}

export default { getTree, getNote, getAsset, saveNote };
