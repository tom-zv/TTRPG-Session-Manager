import type {
  NoteAssetUploadDTO,
  NoteDTO,
  NoteReferencesResponseDTO,
  NoteSearchResponseDTO,
  NoteTreeDTO,
} from "shared/DTO/notes/types.js";
import { listReferences } from "./referenceIndex.js";
import {
  createNote as createVaultNote,
  createNoteAsset,
  listVault,
  readNote,
  resolveAsset,
  searchNotes,
  writeNote,
} from "./vaultStore.js";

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

async function createNote(notePath: string, vaultId: string): Promise<NoteDTO> {
  return createVaultNote(notePath, vaultId);
}

async function createAsset(
  notePath: string,
  mediaType: string,
  bytes: Buffer,
): Promise<NoteAssetUploadDTO> {
  return createNoteAsset(notePath, mediaType, bytes);
}

async function search(query: string): Promise<NoteSearchResponseDTO> {
  return searchNotes(query);
}

async function getReferences(): Promise<NoteReferencesResponseDTO> {
  return listReferences();
}

export default { getTree, getNote, getAsset, saveNote, createNote, createAsset, search, getReferences };
