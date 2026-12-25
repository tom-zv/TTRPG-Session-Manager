import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AiAnswer, AiChatUpdate, AiMessage, AiPicture, AiUserMessage } from "shared/domain/ai/chat.js";
import { runningAnswer } from "shared/domain/ai/chatUpdates.js";
import { resolveAiEnabled } from "shared/domain/users/preferences.js";
import { getArea, type AiArea } from "src/ai/areas/areas.js";
import { closeRuntimes, describeFailure, getProvider, getRuntime } from "src/ai/providers.js";
import { AgentError, type AgentRuntime, type AgentSession, type AgentTurnEnd, type AgentUpdate } from "src/ai/runtime/agentRuntime.js";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import userModel from "src/api/users/userModel.js";
import { corePool, isDuplicateEntryError, withTransaction } from "src/db.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import { readChanges } from "../changes/changeStore.js";
import type { ChangeWatch } from "../changes/changeTracker.js";
import { applyChoice } from "../catalog/choiceService.js";
import pictureModel from "../pictures/pictureModel.js";
import { loadPictures, namePictures, refusesPictures } from "../pictures/pictureService.js";
import { settled } from "../catalog/catalogStore.js";
import aiLockModel from "../lock/aiLockModel.js";
import aiChatModel from "./aiChatModel.js";
import { chatDetails, messageContent } from "./aiChatTransformer.js";
import { buildHandoff } from "./handoff.js";
import { applyToChat, findTurns, type LiveChat, type Turn } from "./liveChats.js";

const STORE_EVERY_MS = 1000;
const MAX_TITLE_LENGTH = 80;
type End = Extract<AiChatUpdate, { type: "end" }>;

/** Set while the server ends: its turns were not stopped by anyone. */
let isShuttingDown = false;

function titleFrom(text: string): string {
  const line = text.trim().split("\n", 1)[0]!.replace(/\s+/g, " ").trim();
  return line.length > MAX_TITLE_LENGTH ? `${line.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : line;
}

function createTurn(promptId: string, sessionToken: string, unlockedUntil: Date): Turn {
  let resolveStopped = () => {};
  const turn: Turn = {
    promptId, answerId: randomUUID(), sessionToken, unlockedUntil, isStopped: false, quiet: null,
    accepted: Promise.resolve(), done: Promise.resolve(),
    stopped: new Promise(resolve => { resolveStopped = resolve; }),
    stop: () => {
      turn.isStopped = true;
      resolveStopped();
    },
  };
  return turn;
}

/**
 * Takes a prompt and starts its answer, which goes on without the caller. Resolves once both are stored.
 * The same prompt again changes nothing; another one during an answer is a 409.
 */
export async function startTurn(live: LiveChat, sent: AiUserMessage, sessionToken: string, pictureIds: readonly string[] = []): Promise<void> {
  const isKnown = live.turn?.promptId === sent.id || live.chat.messages.some(({ id }) => id === sent.id);
  let message = sent;
  if (pictureIds.length > 0 && !isKnown) {
    const { providerId } = live.chat;
    const problem = await refusesPictures(providerId, getProvider(providerId).name);
    if (problem) throw new ValidationError(problem);
    message = { ...sent, pictures: await namePictures(live.chat.id, pictureIds) };
  }
  const unlock = await aiLockModel.findUnlock(corePool, sessionToken);
  // From here to the claim nothing waits: of two prompts only one gets through.
  if (live.turn?.promptId === message.id) return live.turn.accepted;
  if (live.chat.messages.some(({ id }) => id === message.id)) return;
  if (live.turn) throw new ConflictError("An answer is under way. Wait for it, or stop it first.");
  if (!unlock || isShuttingDown) throw new HttpError(403, "The AI was locked meanwhile");
  if (live.isDeleted) throw new NotFoundError("Chat not found");
  const area = getArea(live.area);
  const context = area.describeContext(message.activeNote, message.pinned ?? []);
  const release = area.hold();
  const turn = createTurn(message.id, sessionToken, unlock.unlocked_until);
  live.turn = turn;

  const position = live.lastPosition;
  const now = new Date();
  const title = live.chat.title ?? (titleFrom(message.text) || "Picture");
  const answer: AiAnswer = { id: turn.answerId, role: "answer", parts: [], state: "running" };
  turn.accepted = withTransaction(corePool, async db => {
    await aiChatModel.touchChat(db, live.chat.id, title, now);
    // One place is left free in front of the prompt, for a switch mark.
    await aiChatModel.insertMessage(db, live.chat.id, { position: position + 2, id: message.id, role: "user", content: messageContent(message) });
    await aiChatModel.insertMessage(db, live.chat.id, { position: position + 3, id: answer.id, role: "answer", content: messageContent(answer) });
    if (message.pictures) await pictureModel.markSent(db, live.chat.id, message.pictures.map(({ id }) => id));
  }).then(() => {
    live.lastPosition = position + 3;
    // Named while this was stored: that name stays.
    applyToChat(live, { type: "prompt", message, answerId: turn.answerId, title: live.chat.title ?? title, at: now.toISOString() });
    const sentAlong = { texts: [message.text, ...context].filter(Boolean), pictures: message.pictures ?? [] };
    turn.done = runTurn(live, turn, area, sentAlong, position + 1, release);
  }, (error: unknown) => {
    live.turn = null;
    release();
    if (isDuplicateEntryError(error)) throw new ConflictError("This message was sent in another chat already");
    throw error;
  });
  return turn.accepted;
}

interface Opened {
  session: AgentSession | { id: string; model: null };
  /** Nothing of the conversation is in it. */
  isNew: boolean;
  /** The provider had the conversation once. */
  wasForgotten: boolean;
}

async function openSession(live: LiveChat, runtime: AgentRuntime, area: AiArea): Promise<Opened> {
  const { sessionId } = live;
  if (sessionId && runtime.hasOpen(sessionId)) return { session: { id: sessionId, model: null }, isNew: false, wasForgotten: false };
  const request = { folder: await area.folder(), instructions: area.instructions };
  if (sessionId) {
    try {
      return { session: await runtime.resume(sessionId, request), isNew: false, wasForgotten: false };
    } catch (error) {
      // The chat has its own copy of the conversation, so an agent that will not go on with it gets that.
      if (!(error instanceof AgentError && (error.failure === "sessionGone" || error.failure === "refused"))) throw error;
    }
  }
  return { session: await runtime.open(request), isNew: true, wasForgotten: sessionId !== null };
}

const ENDS: Record<AgentTurnEnd, Omit<End, "type">> = {
  done: { outcome: "done" },
  stopped: { outcome: "stopped" },
  limit: { outcome: "done", notice: { tone: "info", title: "The answer ended early", message: "It reached a limit of the agent. Write “go on” to let it continue." } },
  declined: { outcome: "done", notice: { tone: "info", title: "The agent declined", message: "It did not want to answer this. Try to say it another way." } },
};

/** What the agent is given for a message. */
interface Asked {
  texts: string[];
  pictures: readonly AiPicture[];
}

async function runTurn(live: LiveChat, turn: Turn, area: AiArea, asked: Asked, markPosition: number, release: () => void): Promise<void> {
  const { providerId } = live.chat;
  const answers = storeAnswer(live, turn);
  const watch = area.watchChanges(turn.answerId);
  let end: Omit<End, "type">;
  try {
    end = await ask(live, turn, area, watch, asked, markPosition);
  } catch (error) {
    // Only the kind is logged. The rest can quote what was asked or found, and is told in the chat.
    if (error instanceof AgentError) console.error(`AI turn failed (${providerId}): ${error.failure}`);
    else console.error(`AI turn failed (${providerId}):`, error instanceof Error ? error.name : "unknown error");
    end = { outcome: "failed", notice: error instanceof HttpError ? { tone: "error", title: "The answer failed", message: error.message, canRetry: true } : describeFailure(providerId, error) };
  }
  if (turn.isStopped) end = { outcome: isShuttingDown ? "interrupted" : "stopped" };
  // While the area is held, and before the end is told: who hears of that sees the changed notes with it.
  await tellChanges(live, turn, watch, turn.quiet === null);
  // Freed first: who hears of the end may send the next prompt at once.
  live.turn = null;
  live.storing += 1;
  // An agent that ignores its stop while it works for another chat goes on writing, so the area stays held.
  // It is compared once more then, and until that is done the chat stays in memory.
  if (turn.quiet) {
    live.storing += 1;
    void turn.quiet.then(() => tellChanges(live, turn, watch, true)).finally(() => {
      live.storing -= 1;
      release();
    });
  } else release();
  applyToChat(live, { type: "end", ...end });
  await answers.finish();
  live.storing -= 1;
}

/** Compares the notes and tells what the answer changed, all of it each time. Never rejects. */
async function tellChanges(live: LiveChat, turn: Turn, watch: ChangeWatch, isLast: boolean): Promise<void> {
  let isMissingChanges = !await watch.settle(isLast);
  const known = live.chat.messages.find(({ id }) => id === turn.answerId);
  if (known?.role !== "answer") return;
  let changes = known.changes ?? [];
  try {
    changes = (await readChanges(live.chat.id)).get(turn.answerId) ?? [];
  } catch (error) {
    logStoreError(error);
    isMissingChanges = true;
  }
  if (!isMissingChanges && isDeepStrictEqual(changes, known.changes ?? [])) return;
  applyToChat(live, { type: "changes", answerId: turn.answerId, changes, ...(isMissingChanges && { isMissingChanges }) });
  if (live.turn === turn || !isMissingChanges) return;
  const ended = live.chat.messages.find(({ id }) => id === turn.answerId);
  if (ended) await aiChatModel.setMessageContent(corePool, ended.id, messageContent(ended)).catch(logStoreError);
}

async function ask(live: LiveChat, turn: Turn, area: AiArea, watch: ChangeWatch, { texts, pictures }: Asked, markPosition: number): Promise<Omit<End, "type">> {
  // The lock can have ended while the prompt was stored, before this turn could be found.
  if (!await aiLockModel.findUnlock(corePool, turn.sessionToken)) turn.stop();
  if (turn.isStopped) return ENDS.stopped;
  area.beforeTurn();
  const runtime = getRuntime(live.chat.providerId);
  // The agent gets nothing before every note is remembered.
  const opened = await Promise.race([Promise.all([openSession(live, runtime, area), watch.ready]).then(([session]) => session), turn.stopped]);
  if (!opened || turn.isStopped) return ENDS.stopped;

  const { session, isNew, wasForgotten } = opened;
  const before = live.chat.messages.slice(0, -2);
  const handoff = isNew ? buildHandoff(before) : "";
  if (wasForgotten) {
    const { name } = getProvider(live.chat.providerId);
    const mark: AiMessage = {
      id: randomUUID(), role: "switch", carried: handoff !== "",
      label: `${name} no longer had this conversation${handoff ? " and got it again as a text" : ""}`,
    };
    live.sessionId = null;
    await aiChatModel.insertMessage(corePool, live.chat.id, { position: markPosition, id: mark.id, role: "switch", content: messageContent(mark) });
    applyToChat(live, { type: "switch", mark });
  }
  // Before every prompt: a resumed or a new session has the agent's own.
  const applied = await Promise.race([applyChoice(runtime, session.id, live.chat.choice, () => turn.isStopped), turn.stopped]);
  if (!applied || turn.isStopped) return ENDS.stopped;
  if (!isDeepStrictEqual(applied.choice, live.chat.choice)) applyToChat(live, { type: "choice", choice: applied.choice });
  const model = applied.model ?? session.model ?? runtime.settings(session.id)?.info;
  if (model) applyToChat(live, { type: "model", model });
  applyToChat(live, { type: "working" });
  if (turn.isStopped) return ENDS.stopped;

  // A session opened just now has said whether its agent takes them.
  if (pictures.length > 0) {
    await settled(live.chat.providerId);
    const problem = await refusesPictures(live.chat.providerId, getProvider(live.chat.providerId).name);
    if (problem) throw new HttpError(400, problem);
  }
  const bytes = await loadPictures(live.chat.id, pictures);
  if (turn.isStopped) return ENDS.stopped;
  void turn.stopped.then(() => { runtime.cancel(session.id); });
  let isKnown = live.sessionId === session.id;
  // An agent runs a command only at the very start, so what goes along with one comes after it.
  const [text = ""] = texts;
  const prompt = !handoff ? texts : text.startsWith("/") ? [...texts, handoff] : [handoff, ...texts];
  const result = await runtime.prompt(session.id, prompt, (update: AgentUpdate) => {
    // From the first sign on the session has this conversation. One that failed before, as when nobody is signed in, is not gone back to.
    if (!isKnown) {
      isKnown = true;
      live.sessionId = session.id;
      aiChatModel.setSession(corePool, live.chat.id, session.id).catch(logStoreError);
    }
    applyToChat(live, update);
    if (update.type !== "tool") return;
    // Later updates of a call leave out what the first one said.
    const part = runningAnswer(live.chat.messages)?.parts.find(candidate => candidate.type === "tool" && candidate.call.id === update.call.id);
    if (part?.type === "tool") watch.heard(part.call);
  }, bytes);
  if (result === "stopped") turn.quiet = runtime.whenQuiet(session.id);
  if (applied.refused.length === 0 || ENDS[result].notice) return ENDS[result];
  return {
    ...ENDS[result],
    notice: {
      tone: "info", title: "Not set as chosen",
      message: `The agent did not take ${applied.refused.join(", ")}. It answered with ${model?.name ?? "its own choice"}.`,
    },
  };
}

const logStoreError = (error: unknown): void => {
  console.error("An AI chat could not be stored:", typeof error === "object" && error !== null && "code" in error ? error.code : "unknown error");
};

/** Stores the answer about once a second while it grows, one write after another. */
function storeAnswer(live: LiveChat, turn: Turn): { finish: () => Promise<void> } {
  let stored: AiMessage | undefined;
  let writing: Promise<void> | null = null;
  const find = () => live.chat.messages.find(({ id }) => id === turn.answerId);
  const write = async (): Promise<void> => {
    const answer = find();
    if (!answer || answer === stored) return;
    try {
      await aiChatModel.setMessageContent(corePool, answer.id, messageContent(answer));
      stored = answer;
    } catch (error) {
      logStoreError(error);
    }
  };
  const timer = setInterval(() => {
    writing ??= write().finally(() => { writing = null; });
  }, STORE_EVERY_MS);
  return {
    finish: async () => {
      clearInterval(timer);
      const details = chatDetails(live.chat);
      await writing;
      await write();
      await aiChatModel.setDetails(corePool, live.chat.id, details).catch(logStoreError);
    },
  };
}

/**
 * Ends the turns that the lock no longer covers: those of a session whose unlock a person ended (Lock now,
 * signing out, a new password, a removed device), and all of them when the switch is off. An unlock that
 * ran out by itself stops nothing: a long answer started in time may finish.
 */
export async function endTurnsOutsideLock(userId: number): Promise<void> {
  const user = await userModel.getUserById(userId);
  if (!user?.is_gm || !resolveAiEnabled(readJsonObjectColumn(user.preferences))) {
    const turns = findTurns(userId).map(({ turn }) => turn);
    for (const turn of turns) turn.stop();
    // An agent can take seconds to stop.
    closeUnusedAgents(turns).catch(() => { console.error("The AI agents could not be ended"); });
    return;
  }
  await Promise.all(findTurns(userId).map(async ({ turn }) => {
    const unlock = await aiLockModel.findUnlock(corePool, turn.sessionToken);
    if (unlock) turn.unlockedUntil = unlock.unlocked_until;
    else if (turn.unlockedUntil > new Date()) turn.stop();
  }));
}

/** Ends the agents' programs after these turns, unless another GM's turn needs them. */
async function closeUnusedAgents(turns: readonly Turn[]): Promise<void> {
  await Promise.all(turns.map(({ done }) => done));
  if (findTurns().length === 0) await closeRuntimes();
}

/** Before the server ends: stores what was said so far and leaves no agent behind. */
export async function endAllTurns(): Promise<void> {
  isShuttingDown = true;
  const turns = findTurns().map(({ turn }) => turn);
  for (const turn of turns) turn.stop();
  await closeRuntimes();
  await Promise.all(turns.map(({ done }) => done));
}
