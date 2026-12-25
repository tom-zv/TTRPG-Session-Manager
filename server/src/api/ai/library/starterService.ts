import type { AiStartersDTO } from "shared/DTO/ai/library.js";
import { AI_PROFILE_FOLDER, AI_PROMPT_FOLDER } from "shared/domain/ai/library.js";
import { ConflictError } from "src/api/HttpErrors.js";
import notesService from "src/api/notes/notesService.js";
import { isStructureHeld, STRUCTURE_HELD } from "src/api/notes/vaultQueue.js";
import { vaultIdentity, vaultRoot } from "src/api/notes/vaultStore.js";
import { STARTER_NOTES } from "./starterNotes.js";

/** Makes what is not there yet; false when it is, under this name or one that differs only by case. */
async function makeNew(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    if (error instanceof ConflictError) return false;
    throw error;
  }
}

/** Writes the starting prompts and profile into the vault. A note that is there is left as it is. */
export async function addStarterNotes(): Promise<AiStartersDTO> {
  // An answer under way would find these notes among its own changes.
  if (isStructureHeld()) throw new ConflictError(STRUCTURE_HELD);
  const vaultId = vaultIdentity(await vaultRoot());
  const folders = [...new Set([AI_PROMPT_FOLDER, AI_PROFILE_FOLDER].flatMap(folder => [folder.split("/")[0]!, folder]))];
  for (const folder of folders) await makeNew(() => notesService.createFolder(folder, vaultId));
  const result: AiStartersDTO = { added: [], kept: [] };
  for (const { path, content } of STARTER_NOTES) {
    const isNew = await makeNew(() => notesService.rewriteNote(path, Buffer.from(content, "utf8"), vaultId));
    (isNew ? result.added : result.kept).push(path);
  }
  return result;
}
