import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AiAnswer, AiChatUpdate, AiMessage, AiPicture, AiSwitchMark, AiUserMessage } from "shared/domain/ai/chat.js";
import { applyAiUpdate, runningAnswer } from "shared/domain/ai/chatUpdates.js";
import { AI_READ_ONLY_INSTRUCTION, resolveModel } from "shared/domain/ai/library.js";
import { resolveAiEnabled } from "shared/domain/users/preferences.js";
import { getArea, type AiArea } from "src/ai/areas/areas.js";
import { closeRuntimes, describeFailure, getRuntime, providerName } from "src/ai/providers.js";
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
import { buildHandoff, formatSwitchLabel } from "./handoff.js";
import { applyToChat, findComparisons, findTurns, storeDetails, writeInOrder, type LastComparison, type LiveChat, type Turn } from "./liveChats.js";
import { isUnasked, setUpMessage, type MessageSetup, type Wishes } from "./messageSetup.js";

const STORE_EVERY_MS = 1000;
const MAX_TITLE_LENGTH = 80;
type End = Extract<AiChatUpdate, { type: "end" }>;

/** Set while the server ends: its turns were not stopped by anyone. */
let isShuttingDown = false;
/** Turns until all of them is stored, which is after their chat takes the next message. */
const unstored = new Set<Promise<void>>();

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
 * Takes a prompt and starts its answer, which goes on without the caller. Resolves once both are stored, with
 * the provider that the GM now used last, or null when this says nothing of it. The same prompt again changes
 * nothing; another one during an answer is a 409.
 */
export async function startTurn(
  live: LiveChat, sent: AiUserMessage, sessionToken: string, pictureIds: readonly string[] = [], wishes: Wishes = {},
): Promise<string | null> {
  const isKnown = live.turn?.promptId === sent.id || live.chat.messages.some(({ id }) => id === sent.id);
  const area = getArea(live.area);
  // Sent again, a prompt is not filled in again and nothing of it is judged anew.
  const context = isKnown ? [] : area.describeContext(sent.activeNote, sent.pinned ?? []);
  const wasUnasked = isUnasked(live);
  const { providerId: former, next } = live.chat;
  const setup = isKnown ? null : await setUpMessage(live, sent, wishes);
  let message = setup?.message ?? sent;
  if (setup && pictureIds.length > 0) {
    const problem = await refusesPictures(setup.providerId, providerName(setup.providerId));
    if (problem) throw new ValidationError(problem);
    message = { ...message, pictures: await namePictures(live.chat.id, pictureIds) };
  }
  const unlock = await aiLockModel.findUnlock(corePool, sessionToken);
  // From here to the claim nothing waits: of two prompts only one gets through.
  if (live.turn?.promptId === message.id) return live.turn.accepted.then(() => null);
  if (live.chat.messages.some(({ id }) => id === message.id)) return null;
  if (live.turn) throw new ConflictError("An answer is under way. Wait for it, or stop it first.");
  if (!unlock || isShuttingDown) throw new HttpError(403, "The AI was locked meanwhile");
  if (live.isDeleted) throw new NotFoundError("Chat not found");
  // It was known and is not now: storing it failed meanwhile.
  if (!setup) throw new ConflictError("Send the message again");
  // Another first message came between and fixed the profile and the model.
  if (wasUnasked !== isUnasked(live)) throw new ConflictError("Another message was sent in this chat meanwhile. Send yours again.");
  if (live.chat.providerId !== former || live.chat.next !== next) throw new ConflictError("The agent was changed meanwhile. Send your message again.");

  const turn = createTurn(message.id, sessionToken, unlock.unlocked_until);
  const position = live.lastPosition;
  const now = new Date();
  const title = live.chat.title ?? (titleFrom(message.text) || "Picture");
  const answer: AiAnswer = { id: turn.answerId, role: "answer", parts: [], state: "running" };
  const { providerId } = setup;
  const isSwitch = providerId !== former;
  const changed: AiChatUpdate[] = [
    ...(isSwitch ? [{ type: "agent" as const, providerId, choice: setup.choice ?? null }] : []),
    ...(setup.profile !== undefined ? [{ type: "profile" as const, profile: setup.profile }] : []),
    ...(!isSwitch && setup.choice ? [{ type: "choice" as const, choice: setup.choice }] : []),
    // Kept until a session tells its models: this message can fail before.
    ...(setup.wanted ? [{ type: "wantedModel" as const, wanted: setup.wanted }] : []),
  ];
  const gone: AiSwitchMark | null = setup.gone === undefined ? null : {
    id: randomUUID(), role: "switch", carried: false,
    label: `The profile “${setup.gone}” is not in the vault any more. The chat goes on without it.`,
  };
  // A chat that nothing was asked in changes its agent without a word.
  const mark: AiSwitchMark | null = isSwitch && !wasUnasked ? {
    id: randomUUID(), role: "switch", carried: buildHandoff(live.chat.messages) !== "",
    label: formatSwitchLabel({ name: providerName(former), model: live.chat.model?.name }, { name: providerName(providerId), model: setup.modelName }),
  } : null;
  const isAgentNamed = setup.isAgentNamed || live.isAgentNamed;
  // Claimed last: what fails before this leaves the chat and the area free.
  const release = area.hold();
  live.turn = turn;
  // In order with the other writes of the details: a late one of the answer before would take this one's back.
  turn.accepted = writeInOrder(live, () => withTransaction(corePool, async db => {
    await aiChatModel.touchChat(db, live.chat.id, title, now);
    // Two places are left free in front of the prompt, for switch marks.
    if (gone) await aiChatModel.insertMessage(db, live.chat.id, { position: position + 1, id: gone.id, role: "switch", content: messageContent(gone) });
    if (mark) await aiChatModel.insertMessage(db, live.chat.id, { position: position + 2, id: mark.id, role: "switch", content: messageContent(mark) });
    if (isSwitch) await aiChatModel.setProvider(db, live.chat.id, providerId);
    await aiChatModel.insertMessage(db, live.chat.id, { position: position + 3, id: message.id, role: "user", content: messageContent(message) });
    await aiChatModel.insertMessage(db, live.chat.id, { position: position + 4, id: answer.id, role: "answer", content: messageContent(answer) });
    // Fixed with the message it came with.
    if (changed.length > 0 || isAgentNamed) await aiChatModel.setDetails(db, live.chat.id, chatDetails(changed.reduce(applyAiUpdate, live.chat), isAgentNamed));
    if (message.pictures) await pictureModel.markSent(db, live.chat.id, message.pictures.map(({ id }) => id));
  }).then(() => {
    live.lastPosition = position + 4;
    // Named while this was stored: that name stays.
    applyToChat(live, { type: "prompt", message, answerId: turn.answerId, title: live.chat.title ?? title, at: now.toISOString() });
    if (gone) applyToChat(live, { type: "switch", mark: gone });
    if (mark) applyToChat(live, { type: "switch", mark });
    // The session was the former agent's.
    if (isSwitch) live.sessionId = null;
    live.isAgentNamed = isAgentNamed;
    for (const update of changed) applyToChat(live, update);
    const sentAlong: Asked = {
      texts: [setup.words, ...context, setup.isReadOnly ? AI_READ_ONLY_INSTRUCTION : ""].filter(Boolean),
      pictures: message.pictures ?? [], setup,
    };
    const done = runTurn(live, turn, area, sentAlong, position + 2, release).finally(() => { unstored.delete(done); });
    turn.done = done;
    unstored.add(done);
  }, (error: unknown) => {
    live.turn = null;
    release();
    if (isDuplicateEntryError(error)) throw new ConflictError("This message was sent in another chat already");
    throw error;
  }));
  return turn.accepted.then(() => (isAgentNamed ? null : providerId));
}

interface Opened {
  session: AgentSession | { id: string; model: null };
  /** Nothing of the conversation is in it. */
  isNew: boolean;
  /** The provider had the conversation once. */
  wasForgotten: boolean;
  /** It was opened or resumed just now, so it has the instructions of this message. */
  isOpenedNow: boolean;
}

async function openSession(live: LiveChat, runtime: AgentRuntime, area: AiArea, instructions: readonly string[]): Promise<Opened> {
  const { sessionId } = live;
  if (sessionId && runtime.hasOpen(sessionId)) return { session: { id: sessionId, model: null }, isNew: false, wasForgotten: false, isOpenedNow: false };
  const request = { folder: await area.folder(), instructions: [...area.instructions, ...instructions] };
  if (sessionId) {
    try {
      return { session: await runtime.resume(sessionId, request), isNew: false, wasForgotten: false, isOpenedNow: true };
    } catch (error) {
      // The chat has its own copy of the conversation, so an agent that will not go on with it gets that.
      if (!(error instanceof AgentError && (error.failure === "sessionGone" || error.failure === "refused"))) throw error;
    }
  }
  return { session: await runtime.open(request), isNew: true, wasForgotten: sessionId !== null, isOpenedNow: true };
}

const ENDS: Record<AgentTurnEnd, Omit<End, "type">> = {
  done: { outcome: "done" },
  stopped: { outcome: "stopped" },
  limit: { outcome: "done", notice: { tone: "info", title: "The answer ended early", message: "It reached a limit of the agent. Write “go on” to let it continue." } },
  declined: { outcome: "done", notice: { tone: "info", title: "The agent declined", message: "It did not want to answer this. Try to say it another way." } },
  quit: { outcome: "done", notice: { tone: "info", title: "The agent broke off", message: "It ended its answer before it was finished, as some agents do when something is refused. Write on to let it continue." } },
};

/** What the agent is given for a message. */
interface Asked {
  texts: string[];
  pictures: readonly AiPicture[];
  setup: MessageSetup;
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
  let isQuiet = false;
  const quiet = turn.quiet?.then(() => { isQuiet = true; }, () => { isQuiet = true; });
  // While the area is held, and before the end is told: who hears of that sees the changed notes with it.
  await tellChanges(live, turn, watch, turn.quiet === null);
  // Freed first: who hears of the end may send the next prompt at once.
  live.turn = null;
  live.storing += 1;
  // An agent that ignores its stop while it works for another chat goes on writing, so the area stays held.
  // It is compared once more then, and until that is done the chat stays in memory and cannot be deleted.
  if (quiet) {
    live.storing += 1;
    let isSettled = false;
    const comparison: LastComparison = {
      get isQuiet() { return isQuiet; },
      done: quiet
        .then(() => tellChanges(live, turn, watch, true))
        .catch(() => {})
        .finally(() => {
          if (isSettled) return;
          isSettled = true;
          live.comparisons.delete(comparison);
          live.storing -= 1;
          release();
        }),
    };
    live.comparisons.add(comparison);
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

async function ask(live: LiveChat, turn: Turn, area: AiArea, watch: ChangeWatch, { texts, pictures, setup }: Asked, markPosition: number): Promise<Omit<End, "type">> {
  // The lock can have ended while the prompt was stored, before this turn could be found.
  if (!await aiLockModel.findUnlock(corePool, turn.sessionToken)) turn.stop();
  if (turn.isStopped) return ENDS.stopped;
  area.beforeTurn();
  const runtime = getRuntime(live.chat.providerId);
  // The agent gets nothing before every note is remembered.
  const opened = await Promise.race([Promise.all([openSession(live, runtime, area, setup.instructions), watch.ready]).then(([session]) => session), turn.stopped]);
  if (!opened || turn.isStopped) return ENDS.stopped;

  const { session, isNew, wasForgotten, isOpenedNow } = opened;
  const remarks = isOpenedNow ? [...setup.problems] : [];
  const before = live.chat.messages.slice(0, -2);
  const handoff = isNew ? buildHandoff(before) : "";
  if (wasForgotten) {
    const name = providerName(live.chat.providerId);
    const mark: AiMessage = {
      id: randomUUID(), role: "switch", carried: handoff !== "",
      label: `${name} no longer had this conversation${handoff ? " and got it again as a text" : ""}`,
    };
    // A replacement can fail before its first update. Reopening must not resume the lost session and mark it again.
    await writeInOrder(live, async () => {
      await withTransaction(corePool, async db => {
        await aiChatModel.setSession(db, live.chat.id, null);
        await aiChatModel.insertMessage(db, live.chat.id, { position: markPosition, id: mark.id, role: "switch", content: messageContent(mark) });
      });
      live.sessionId = null;
      applyToChat(live, { type: "switch", mark });
    });
  }
  // A program that never ran had told no models: now it has.
  let unknownModel = "";
  const wanted = live.chat.wantedModel;
  if (wanted) {
    const modelId = resolveModel(wanted.spec, runtime.settings(session.id)?.models ?? []);
    if (modelId) applyToChat(live, { type: "choice", choice: { modelId, options: live.chat.choice?.options ?? {} } });
    else {
      unknownModel = `The model “${wanted.spec}” that ${wanted.from} names is not known, so the usual one answered.`;
      applyToChat(live, { type: "wantedModel", wanted: null });
    }
  }
  // Before every prompt: a resumed or a new session has the agent's own.
  const applied = await Promise.race([applyChoice(runtime, session.id, live.chat.choice, () => turn.isStopped, setup.isReadOnly), turn.stopped]);
  if (!applied || turn.isStopped) return ENDS.stopped;
  if (!isDeepStrictEqual(applied.choice, live.chat.choice)) applyToChat(live, { type: "choice", choice: applied.choice });
  const model = applied.model ?? session.model ?? runtime.settings(session.id)?.info;
  if (model) applyToChat(live, { type: "model", model });
  applyToChat(live, { type: "working" });
  if (turn.isStopped) return ENDS.stopped;

  // A session opened just now has said whether its agent takes them.
  if (pictures.length > 0) {
    await settled(live.chat.providerId);
    const problem = await refusesPictures(live.chat.providerId, providerName(live.chat.providerId));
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
      writeInOrder(live, () => aiChatModel.setSession(corePool, live.chat.id, session.id)).catch(logStoreError);
    }
    applyToChat(live, update);
    if (update.type !== "tool") return;
    // Later updates of a call leave out what the first one said.
    const part = runningAnswer(live.chat.messages)?.parts.find(candidate => candidate.type === "tool" && candidate.call.id === update.call.id);
    if (part?.type === "tool") watch.heard(part.call);
  }, bytes, setup.isReadOnly);
  if (result === "stopped") turn.quiet = runtime.whenQuiet(session.id);
  const notSet = [
    ...(unknownModel ? [unknownModel] : []),
    ...(applied.refused.length > 0 ? [`The agent did not take ${applied.refused.join(", ")}. It answered with ${model?.name ?? "its own choice"}.`] : []),
  ];
  const said = [...notSet, ...remarks];
  if (said.length === 0 || ENDS[result].notice) return ENDS[result];
  return {
    ...ENDS[result],
    notice: { tone: "info", title: notSet.length > 0 ? "Not set as chosen" : "About the profile", message: said.join(" ") },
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
      await writing;
      await write();
      // As they are now: a model can have been chosen since the end was told.
      await storeDetails(live).catch(logStoreError);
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
  // One whose messages are only being stored has no end to wait for before that.
  await Promise.all(turns.map(({ accepted }) => accepted.catch(() => {})));
  await Promise.all(unstored);
  await Promise.all(findComparisons().map(({ done }) => done));
}
