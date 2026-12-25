import type {
  NoteAssetUploadDTO,
  NoteBackupDTO,
  NoteBackupsDTO,
  NoteChangesDTO,
  NoteChangesRequestDTO,
  NoteDTO,
  NoteImagesDTO,
  NotePathDTO,
  NoteRecoveryDTO,
  NoteOperationDTO,
  NoteOperationRecovery,
  NoteReferencesResponseDTO,
  NoteSaveDTO,
  NoteSaveReason,
  NoteSearchResponseDTO,
  NoteTrashDTO,
  NoteTreeDTO,
  NoteVersionsDTO,
  NoteVersionTextDTO,
} from "shared/DTO/notes/types.js";
import { decodeDestination, nameOf } from "shared/domain/notes/noteReferences.js";
import { openHistory, readHistory, readVersionText, startHistoryCleanUp, type OpenHistory } from "./noteVersions/noteHistory.js";
import { checkConnection, commitOperation, getOperations, previewOperation, recoverOperation } from "./operations/runner.js";
import { listReferences } from "./referenceIndex.js";
import { listImages } from "./trash/images.js";
import { listTrash } from "./trash/listTrash.js";
import { checkVault } from "./vaultChanges/vaultChanges.js";
import { createBackup, getBackups, recoverToNewFolder, startDailyBackup, verifyBackup } from "./vaultBackup/runner.js";
import {
  createNote as createVaultNote,
  createFolder as createVaultFolder,
  createNoteAsset,
  duplicateNote as duplicateVaultNote,
  listVault,
  readNote,
  resolveAsset,
  rewriteNote as rewriteVaultNote,
  searchNotes,
  writeNote,
} from "./vaultStore.js";
import { tellReplaced, tellWritten } from "./vaultMemory.js";
import { writeInTurn } from "./vaultQueue.js";

// The vault store plays the model's role (filesystem instead of SQL). The service adds three rules: a
// write takes its turn in the vault's queue, the notes' history is up to date before it, and it starts
// the day's backup and clean-up, which the request neither waits for nor fails with. A new kind of write
// to a note also tells the memory of the vault, or an AI answer under way would count it as the agent's.
async function writeVault<T>(write: (history: OpenHistory) => Promise<T>): Promise<T> {
  const result = await writeInTurn(async () => write(await openHistory()));
  startDailyBackup();
  startHistoryCleanUp();
  return result;
}

async function getTree(): Promise<NoteTreeDTO> {
  return listVault();
}

async function getChanges(request: NoteChangesRequestDTO): Promise<NoteChangesDTO> {
  return checkVault(request);
}

async function getNote(notePath: string): Promise<NoteDTO> {
  return readNote(notePath);
}

async function getAsset(assetPath: string): Promise<{ absolutePath: string; contentType: string }> {
  return resolveAsset(assetPath);
}

async function saveNote(notePath: string, content: string, expectedHash: string, reason: NoteSaveReason = "save"): Promise<NoteSaveDTO> {
  return writeVault(async history => {
    let historyProblem: string | null = null;
    let isNew = false;
    const note = await writeNote(notePath, content, expectedHash, async replaced => {
      isNew = true;
      // Before the history: a text an agent replaced is older than the one it wrote.
      await tellReplaced(notePath, replaced, history);
      historyProblem = await history.keep(notePath, replaced, reason);
    });
    // An autosave of the same bytes does not make a text from outside the app's own. A save by hand does:
    // the GM saw the text and kept it.
    if (isNew || reason !== "autosave") history.wrote(notePath, note.hash, reason);
    if (isNew) await tellWritten(notePath, Buffer.from(content, "utf8"));
    return { ...note, historyProblem };
  });
}

async function getVersions(notePath: string): Promise<NoteVersionsDTO> {
  return writeInTurn(() => readHistory(notePath));
}

async function getVersion(notePath: string, id: string): Promise<NoteVersionTextDTO> {
  return writeInTurn(() => readVersionText(notePath, id));
}

/**
 * Which notes a change that was kept half done has moved is read from the disk, so it is looked at
 * right away and once more before the next change starts. Whether that works matters to nobody here.
 */
async function noteFinishedMoves(): Promise<void> {
  await writeInTurn(openHistory).catch(() => {});
}

async function commit(vaultId: string, operationId: string): Promise<NoteOperationDTO> {
  await noteFinishedMoves();
  return commitOperation(vaultId, operationId);
}

async function recoverAndNote(vaultId: string, operationId: string, action: NoteOperationRecovery): Promise<NoteOperationDTO> {
  const operation = await recoverOperation(vaultId, operationId, action);
  await noteFinishedMoves();
  return operation;
}

async function createNote(notePath: string, vaultId: string): Promise<NoteDTO> {
  return writeVault(async history => {
    const note = await createVaultNote(notePath, vaultId);
    history.wrote(notePath, note.hash);
    await tellReplaced(notePath, null, history);
    await tellWritten(notePath, Buffer.alloc(0));
    return note;
  });
}

/** Writes a deleted note anew with its old bytes. 409 when anything has its name, whatever the case. */
async function rewriteNote(notePath: string, bytes: Buffer, vaultId: string): Promise<void> {
  await writeVault(async history => {
    await rewriteVaultNote(notePath, bytes, vaultId);
    history.wrote(notePath, null);
    await tellReplaced(notePath, null, history);
    await tellWritten(notePath, bytes);
  });
}

async function createAsset(
  notePath: string,
  mediaType: string,
  bytes: Buffer,
): Promise<NoteAssetUploadDTO> {
  return writeVault(() => createNoteAsset(notePath, mediaType, bytes));
}

async function createFolder(folderPath: string, vaultId: string): Promise<NotePathDTO> {
  return { path: await writeVault(() => createVaultFolder(folderPath, vaultId)) };
}

/** Names that would give an existing link another meaning: any note's, and what a broken link looks for. */
async function namesLinksKnow(): Promise<Set<string>> {
  const [{ notes }, { references }] = await Promise.all([listVault(), listReferences()]);
  const wanted = references.filter(({ status, kind }) => status === "missing" && kind === "note")
    .map(({ target, syntax }) => (syntax.startsWith("markdown") ? decodeDestination(target) ?? target : target))
    .map(target => (/\.md$/i.test(target) ? target : `${target}.md`));
  return new Set([...notes.map(note => note.path), ...wanted].map(path => nameOf(path).toLowerCase()));
}

async function duplicateNote(notePath: string, vaultId: string): Promise<NotePathDTO> {
  return {
    path: await writeVault(async history => {
      const known = await namesLinksKnow();
      const { path: copy, bytes } = await duplicateVaultNote(notePath, vaultId, candidate => !known.has(nameOf(candidate).toLowerCase()));
      history.wrote(copy, null);
      await tellReplaced(copy, null, history);
      await tellWritten(copy, bytes);
      return copy;
    }),
  };
}

async function search(query: string): Promise<NoteSearchResponseDTO> {
  return searchNotes(query);
}

async function getReferences(): Promise<NoteReferencesResponseDTO> {
  return listReferences();
}

async function getTrash(): Promise<NoteTrashDTO> {
  return listTrash();
}

async function getImages(): Promise<NoteImagesDTO> {
  return listImages();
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
  getChanges,
  getNote,
  getAsset,
  saveNote,
  getVersions,
  getVersion,
  createNote,
  rewriteNote,
  createAsset,
  createFolder,
  duplicateNote,
  search,
  getReferences,
  getOperations,
  previewOperation,
  commitOperation: commit,
  recoverOperation: recoverAndNote,
  getTrash,
  getImages,
  checkConnection,
  listBackups,
  takeBackup,
  verify,
  recover,
};
