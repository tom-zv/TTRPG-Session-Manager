import type {
  NoteAssetUploadDTO,
  NoteBackupDTO,
  NoteBackupsDTO,
  NoteDTO,
  NoteRecoveryDTO,
  NoteReferencesResponseDTO,
  NoteSearchResponseDTO,
  NoteTreeDTO,
} from "shared/DTO/notes/types.js";
import { listReferences } from "./referenceIndex.js";
import { createBackup, getBackups, recoverToNewFolder, startDailyBackup, verifyBackup } from "./vaultBackup/runner.js";
import {
  createNote as createVaultNote,
  createNoteAsset,
  listVault,
  readNote,
  resolveAsset,
  searchNotes,
  writeNote,
} from "./vaultStore.js";

// The vault store plays the model's role (filesystem instead of SQL). The service adds one rule: a
// write also starts the day's backup, which the request neither waits for nor fails with.
async function thenDailyBackup<T>(write: Promise<T>): Promise<T> {
  const result = await write;
  startDailyBackup();
  return result;
}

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
  return thenDailyBackup(writeNote(notePath, content, expectedHash));
}

async function createNote(notePath: string, vaultId: string): Promise<NoteDTO> {
  return thenDailyBackup(createVaultNote(notePath, vaultId));
}

async function createAsset(
  notePath: string,
  mediaType: string,
  bytes: Buffer,
): Promise<NoteAssetUploadDTO> {
  return thenDailyBackup(createNoteAsset(notePath, mediaType, bytes));
}

async function search(query: string): Promise<NoteSearchResponseDTO> {
  return searchNotes(query);
}

async function getReferences(): Promise<NoteReferencesResponseDTO> {
  return listReferences();
}

async function listBackups(): Promise<NoteBackupsDTO> {
  return getBackups();
}

async function takeBackup(vaultId: string): Promise<NoteBackupDTO> {
  return createBackup(vaultId);
}

async function verify(vaultId: string, backupId: string): Promise<NoteBackupDTO> {
  return verifyBackup(vaultId, backupId);
}

async function recover(vaultId: string, backupId: string): Promise<NoteRecoveryDTO> {
  return recoverToNewFolder(vaultId, backupId);
}

export default {
  getTree,
  getNote,
  getAsset,
  saveNote,
  createNote,
  createAsset,
  search,
  getReferences,
  listBackups,
  takeBackup,
  verify,
  recover,
};
