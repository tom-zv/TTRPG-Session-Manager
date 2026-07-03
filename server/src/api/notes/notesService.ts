import type {
  NoteAssetUploadDTO,
  NoteDTO,
  NoteSearchResponseDTO,
  NoteTreeDTO,
} from "shared/DTO/notes/types.js";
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

async function createNote(notePath: string): Promise<NoteDTO> {
  return createVaultNote(notePath);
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

export default { getTree, getNote, getAsset, saveNote, createNote, createAsset, search };
