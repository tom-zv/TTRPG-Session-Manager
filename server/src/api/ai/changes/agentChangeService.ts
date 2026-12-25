import type { AiChangesResultDTO, AiChangeTextsDTO } from "shared/DTO/ai/chats.js";
import { MAX_TRASH_SOURCES } from "shared/DTO/notes/types.js";
import { ConflictError, HttpError, NotFoundError } from "src/api/HttpErrors.js";
import notesService from "src/api/notes/notesService.js";
import { isSameText, readNoteNow } from "src/api/notes/vaultMemory.js";
import { writeInTurn } from "src/api/notes/vaultQueue.js";
import { VAULT_CHANGED, vaultIdentity, vaultRoot } from "src/api/notes/vaultStore.js";
import { corePool } from "src/db.js";
import { applyToChat, getLiveChat } from "../chats/liveChats.js";
import agentChangeModel from "./agentChangeModel.js";
import { textBefore } from "./changeStore.js";
import { closeChange } from "./changeTracker.js";
import type { AgentChangeDB } from "./types.js";

type Result = AiChangesResultDTO["changes"][number];
/** What came of one: its new state, or why it stays as it is. */
type Outcome = { state: "undone" | "edited" } | { problem: string };

const UNDONE: Outcome = { state: "undone" };
/** The note is not as the agent left it. Nothing was written. */
const EDITED: Outcome = { state: "edited" };

const POLL_MS = 150;
/** A removal takes a backup first, which reads the whole vault. */
const TRASH_WITHIN_MS = 5 * 60_000;

/** Decisions are carried out one after another, so the same Undo twice finds the first one done. */
let last: Promise<unknown> = Promise.resolve();
function inOrder<T>(decide: () => Promise<T>): Promise<T> {
  const mine = last.then(decide);
  last = mine.catch(() => {});
  return mine;
}

function problemOf(error: unknown): { problem: string } {
  // The vault says it in words for the GM.
  if (error instanceof HttpError) return { problem: error.message };
  console.error("An AI agent's change could not be undone:", error instanceof Error ? error.name : "unknown error");
  return { problem: "The server could not undo this. Its log has the details" };
}

const has = (error: unknown, ...statusCodes: number[]) => error instanceof HttpError && statusCodes.includes(error.statusCode);

const isTaken = (error: unknown) => error instanceof ConflictError && error.body.code === "exists";
const isOtherVault = (error: unknown) => error instanceof HttpError && error.message === VAULT_CHANGED;

/** Whether the note is as the agent left it, has its old text already, or neither. In the queue, so never in the middle of a move. */
async function compareNow(change: AgentChangeDB): Promise<"as left" | Outcome> {
  const { vaultId, text } = await writeInTurn(() => readNoteNow(change.path));
  if (vaultId !== change.vault_id) throw new HttpError(412, VAULT_CHANGED);
  // Also after an Undo whose end was not stored.
  if (isSameText(text, textBefore(change))) return UNDONE;
  if (change.kind === "deleted") return text === null ? "as left" : EDITED;
  return text !== null && text.hash === change.after_hash ? "as left" : EDITED;
}

/** Puts back the old text of a changed or deleted note. */
async function putBack(change: AgentChangeDB): Promise<Outcome> {
  try {
    const now = await compareNow(change);
    if (now !== "as left") return now;
    if (change.kind === "deleted") await notesService.rewriteNote(change.path, change.before_text!, change.vault_id);
    // The hash is looked at again when the file is replaced, so an edit that comes now is safe too.
    else await notesService.saveNote(change.path, change.before_text!.toString("utf8"), change.after_hash!, "restore");
    return UNDONE;
  } catch (error) {
    if (change.kind === "deleted" ? isTaken(error) : has(error, 404, 412) && !isOtherVault(error)) return EDITED;
    return problemOf(error);
  }
}

/** Moves notes the agent made to the trash in one operation of the vault. Answers why not, or null. */
async function moveToTrash(changes: readonly AgentChangeDB[]): Promise<string | null> {
  const vaultId = vaultIdentity(await vaultRoot());
  const { id, blockers } = await notesService.previewOperation(vaultId, { kind: "trash", sources: changes.map(({ path }) => path) });
  if (blockers[0]) return blockers[0].message;
  // The operation removes only the texts the preview saw, and those have to be the agent's.
  for (const change of changes) if (await compareNow(change) !== "as left") return "A note changed meanwhile. Nothing was removed. Try again";
  let operation = await notesService.commitOperation(vaultId, id);
  const deadline = Date.now() + TRASH_WITHIN_MS;
  while (operation.state === "running" && Date.now() < deadline) {
    await new Promise(resolve => { setTimeout(resolve, POLL_MS); });
    const { operation: now } = await notesService.getOperations();
    if (now?.id !== id) break;
    operation = now;
  }
  return operation.state === "verified" ? null : operation.message ?? "The note was not removed yet. Look at it in the vault";
}

/** Takes away notes the agent made. They can be restored from the trash. */
async function takeAway(changes: readonly AgentChangeDB[]): Promise<Outcome[]> {
  const outcomes = await Promise.all(changes.map(change => compareNow(change).catch(problemOf)));
  const open = changes.filter((_, index) => outcomes[index] === "as left");
  const refusal = open.length === 0 ? null : await moveToTrash(open).catch((error: unknown) => problemOf(error).problem);
  // One that cannot go does not keep the others.
  if (refusal !== null && open.length > 1) {
    const single = new Map<AgentChangeDB, Outcome>();
    for (const change of open) single.set(change, (await takeAway([change]))[0]!);
    return outcomes.map((outcome, index) => (outcome === "as left" ? single.get(changes[index]!)! : outcome));
  }
  return Promise.all(outcomes.map(async (outcome, index) => {
    if (outcome !== "as left") return outcome;
    if (refusal === null) return UNDONE;
    const now = await compareNow(changes[index]!).catch(problemOf);
    return now === "as left" ? { problem: refusal } : now;
  }));
}

const canUndo = ({ state }: AgentChangeDB) => state === "open" || state === "edited";

/** Stores new states and tells everyone who watches the chat. */
async function setStates(userId: number, chatId: string, results: readonly Result[]): Promise<void> {
  for (const { id, state } of results) await agentChangeModel.setState(corePool, id, state);
  const states = new Map(results.map(({ id, state }) => [id, state]));
  // Asked now: it can have been let go of and read again meanwhile.
  const live = await getLiveChat(chatId, userId);
  for (const message of live.chat.messages) {
    if (message.role !== "answer" || !message.changes?.some(({ id }) => states.has(id))) continue;
    applyToChat(live, {
      type: "changes", answerId: message.id, changes: message.changes.map(change => ({ ...change, state: states.get(change.id) ?? change.state })),
    });
  }
}

/** The changes with these ids that the chat shows, the newest first. A 404 when one is not there. */
async function findShown(userId: number, chatId: string, ids: readonly number[]): Promise<number[]> {
  const { chat } = await getLiveChat(chatId, userId);
  const shown = new Set(chat.messages.flatMap(message => (message.role === "answer" ? message.changes?.map(({ id }) => id) ?? [] : [])));
  if (ids.some(id => !shown.has(id))) throw new NotFoundError("This chat has no such change");
  return [...new Set(ids)].sort((a, b) => b - a);
}

/** A change as it is stored now, with nothing on its way to it. */
async function readForDecision(chatId: string, id: number): Promise<AgentChangeDB> {
  await closeChange(id);
  const change = await agentChangeModel.findChange(corePool, chatId, id);
  if (!change || change.state === "draft") throw new NotFoundError("This chat has no such change");
  return change;
}

/**
 * Takes changes back, the newest first: two answers can have changed one note. A note that is not as the agent
 * left it stays as it is and becomes `edited`. The AI is open here, which is what a change to a note that
 * instructs agents needs.
 */
async function undo(userId: number, chatId: string, ids: readonly number[]): Promise<Result[]> {
  return inOrder(async () => {
    const results: Result[] = [];
    let made: AgentChangeDB[] = [];
    const finish = async (changes: readonly AgentChangeDB[], outcomes: readonly Outcome[]) => {
      const ended = changes.map(({ id, state }, index): Result => {
        const outcome = outcomes[index]!;
        return "problem" in outcome ? { id, state: state as Result["state"], problem: outcome.problem } : { id, state: outcome.state };
      });
      results.push(...ended);
      await setStates(userId, chatId, ended.filter(({ problem }) => problem === undefined));
    };
    /** Each removal takes a backup, so new notes that follow one another go in one. */
    const flush = async () => {
      const changes = made;
      made = [];
      if (changes.length > 0) await finish(changes, await takeAway(changes));
    };
    for (const id of await findShown(userId, chatId, ids)) {
      const change = await readForDecision(chatId, id);
      if (!canUndo(change)) {
        results.push({ id, state: change.state as Result["state"] });
        continue;
      }
      if (change.kind !== "new" || made.length === MAX_TRASH_SOURCES || made.some(({ path }) => path === change.path)) await flush();
      if (change.kind === "new") made.push(change);
      else await finish([change], [await putBack(change)]);
    }
    await flush();
    return results;
  });
}

/** Takes changes off the list and leaves the notes as they are. One that was undone stays so. */
async function keep(userId: number, chatId: string, ids: readonly number[]): Promise<Result[]> {
  return inOrder(async () => {
    const results: Result[] = [];
    for (const id of await findShown(userId, chatId, ids)) {
      const { state } = await readForDecision(chatId, id);
      results.push({ id, state: state === "undone" ? "undone" : "kept" });
    }
    await setStates(userId, chatId, results);
    return results;
  });
}

async function readTexts(userId: number, chatId: string, id: number): Promise<AiChangeTextsDTO> {
  await findShown(userId, chatId, [id]);
  const change = await agentChangeModel.findChange(corePool, chatId, id);
  if (!change) throw new NotFoundError("This chat has no such change");
  return { before: change.before_text?.toString("utf8") ?? null, after: change.after_text?.toString("utf8") ?? null };
}

export default { undo, keep, readTexts };
