import path from "node:path";
import type { AiContextDTO, AiContextRequestDTO } from "shared/DTO/ai/library.js";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import { MAX_AI_PROMPT_LENGTH, type AiChatProfile, type AiModelChoice, type AiNoteContext, type AiUserMessage, type AiWantedModel } from "shared/domain/ai/chat.js";
import {
  expandPrompt, findMissing, findProfile, listedPrompts, matchProfile, parseCommand, resolveModel, type AiProfile, type AiPrompt,
} from "shared/domain/ai/library.js";
import { findProviderNamed, hasProgram, isProviderId, providerName } from "src/ai/providers.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { readCatalog } from "../catalog/catalogStore.js";
import { readLastChoice } from "../catalog/choiceService.js";
import { findContextNotes, profileInstructions, readLibrary, readNoteProfile } from "../library/libraryService.js";
import { quoteSlashCommands } from "./handoff.js";
import type { LiveChat } from "./liveChats.js";

/** What the browser says about a message beside the message itself. */
export type Wishes = Pick<AiPromptDTO, "prompt" | "readOnly" | "profile" | "beside" | "modelByHand">;

/** What a message is sent with, read from the vault for this message. */
export interface MessageSetup {
  message: AiUserMessage;
  /** Who answers this message. Everything about it is judged by this agent. */
  providerId: string;
  /** The name of the model it answers with, as far as it is known. */
  modelName?: string;
  /** A profile or prompt named who answers, which says nothing of what the GM uses. */
  isAgentNamed: boolean;
  /** The words for the agent: as typed, or the prompt filled in. */
  words: string;
  isReadOnly: boolean;
  /** The chat's profile from this message on; null when its note is gone, undefined when the chat has none. */
  profile: AiChatProfile | null | undefined;
  /** Standing instructions of a session, on top of the area's. */
  instructions: string[];
  /** What of the profile could not be used. Said when a session starts with it. */
  problems: string[];
  /** The name of the profile whose note is gone. */
  gone?: string;
  /** What answers from this message on: chosen by the profile or prompt, or with another agent. */
  choice?: AiModelChoice;
  /** The model they name when it was not found in what is known yet. */
  wanted?: AiWantedModel;
}

const two = (value: number): string => String(value).padStart(2, "0");

/** The words of a prompt for this message, or why it cannot be used with it. */
export function fillPrompt(prompt: AiPrompt, input: string, activeNote: AiNoteContext | undefined, now = new Date()): string {
  const note = activeNote?.path ?? "";
  const folder = note ? path.posix.dirname(note) : ".";
  const variables = {
    selection: quoteSlashCommands(activeNote?.text ?? ""),
    activeNote: note,
    activeNoteName: note ? path.posix.basename(note, ".md") : "",
    folder: folder === "." ? "" : folder,
    input,
    date: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
  };
  const missing = findMissing(prompt.template, variables);
  if (missing) throw new ValidationError(missing);
  const words = expandPrompt(prompt.template, variables);
  if (words.length > MAX_AI_PROMPT_LENGTH) {
    throw new ValidationError(`Filled in, this prompt is longer than ${MAX_AI_PROMPT_LENGTH.toLocaleString("en")} characters. Mark fewer lines, or make its note shorter.`);
  }
  return words;
}

/** The prompt a typed message names, unless a command of the agent has its name. */
export async function findTypedPrompt(prompts: readonly AiPrompt[], providerId: string, text: string): Promise<{ prompt: AiPrompt; input: string } | null> {
  const typed = parseCommand(text);
  if (!typed) return null;
  const { commands } = await readCatalog(providerId);
  const prompt = listedPrompts(prompts, commands).find(({ command }) => command === typed.command);
  return prompt ? { prompt, input: typed.input } : null;
}

/** Nothing was asked in it yet: the next message is its first. */
export const isUnasked = ({ chat }: LiveChat): boolean => !chat.messages.some(({ role }) => role === "user");

/** Resolve the same library entries for a preview and a send. Only sending expands the template. */
async function selectContext(wishes: AiContextRequestDTO, text: string) {
  const { providerId } = wishes;
  const isFirst = !wishes.fixed;
  const isChoosing = isFirst && !wishes.modelByHand;
  const { prompts, profiles } = await readLibrary();

  let profile: AiProfile | null = null;
  if (!isFirst) profile = profiles.find(candidate => candidate.path === wishes.profile) ?? null;
  else if (typeof wishes.profile === "string") {
    profile = profiles.find(candidate => candidate.path === wishes.profile) ?? null;
    if (!profile) throw new ValidationError("The profile you chose is not in the vault any more. Choose another.");
  } else if (wishes.profile === undefined) {
    const notePath = wishes.beside;
    profile = matchProfile(profiles, { notePath, noteProfile: notePath ? await readNoteProfile(notePath) : undefined });
  }

  let prompt: AiPrompt | undefined;
  let input: string | undefined;
  if (wishes.prompt !== undefined) {
    prompt = prompts.find(candidate => candidate.path === wishes.prompt);
    if (!prompt) throw new ValidationError("The prompt of this message is not in the vault any more. Take it off to send the words as they are.");
  } else {
    // A command of the agent goes before a prompt of its name: the agent that answers when no prompt is used.
    const named = isChoosing && profile?.agent ? findProviderNamed(profile.agent) : null;
    const typed = await findTypedPrompt(prompts, named && hasProgram(named) ? named.id : providerId, text);
    if (typed) {
      prompt = typed.prompt;
      input = typed.input;
    }
  }

  const problems: string[] = [];
  // Unless one was chosen by hand, the prompt's goes before the note's.
  if (isFirst && wishes.profile === undefined && prompt?.profile) {
    const named = findProfile(profiles, prompt.profile);
    if (named) profile = named;
    else problems.push(`The profile “${prompt.profile}” that the prompt names is not there.`);
  }

  return { profile, prompt, input, problems, isChoosing };
}

export async function previewContext(request: AiContextRequestDTO): Promise<AiContextDTO> {
  const { profile, prompt } = await selectContext(request, request.command ? `/${request.command}` : "");
  const notes = await findContextNotes(profile?.contextNotes ?? []);
  return { profile: profile?.path ?? null, prompt: prompt?.path ?? null, ...notes };
}

/** A `ValidationError` of this means that nothing is sent and the words stay with the writer. */
export async function setUpMessage(live: LiveChat, sent: AiUserMessage, wishes: Wishes): Promise<MessageSetup> {
  const { profile: fixed, next } = live.chat;
  // Picked by hand, and waiting for this message.
  let providerId = next?.providerId ?? live.chat.providerId;
  const isFirst = isUnasked(live);
  const { profile, prompt, input, problems, isChoosing } = await selectContext({
    providerId, fixed: !isFirst, profile: isFirst ? wishes.profile : fixed?.path,
    beside: wishes.beside ?? sent.activeNote?.path, prompt: wishes.prompt, modelByHand: wishes.modelByHand || Boolean(next),
  }, sent.text);
  const words = prompt && input !== undefined ? fillPrompt(prompt, input, sent.activeNote) : sent.text;
  const message = prompt
    ? { ...sent, prompt: { name: prompt.name, path: prompt.path, ...(wishes.prompt !== undefined && { reviewed: true }) } }
    : sent;

  const promptFrom = prompt && { ...prompt, from: `the prompt “${prompt.name}”` };
  const profileFrom = profile && { ...profile, from: `the profile “${profile.name}”` };
  const naming = [promptFrom, profileFrom].find(source => source?.agent);
  let isAgentNamed = false;
  if (isChoosing && naming?.agent) {
    const named = findProviderNamed(naming.agent);
    if (named && hasProgram(named)) {
      providerId = named.id;
      isAgentNamed = true;
    } else {
      problems.push(`The agent “${naming.agent}” that ${naming.from} names ${named ? "is not set up" : "is not known"}, so ${providerName(providerId)} answered.`);
    }
  }

  if (!isProviderId(providerId)) throw new ValidationError("The agent of this chat is not there any more. Choose a model of another one to go on.");

  const instructions = profile ? await profileInstructions(profile) : { texts: [], problems: [] };
  const isReadOnly = Boolean(wishes.readOnly || prompt?.readOnly || profile?.readOnly);
  const setup: MessageSetup = {
    message: isReadOnly ? { ...message, readOnly: true } : message,
    providerId, isAgentNamed, words, isReadOnly,
    profile: profile ? { path: profile.path, name: profile.name, readOnly: profile.readOnly } : fixed ? null : undefined,
    instructions: instructions.texts,
    problems: [...problems, ...instructions.problems],
    ...(fixed && !profile && { gone: fixed.name }),
  };

  const isSwitch = providerId !== live.chat.providerId;
  const { models } = await readCatalog(providerId);
  // The other agent's own choice, never the one of the agent before it.
  if (isSwitch) setup.choice = next?.choice ?? await readLastChoice(live.userId, providerId) ?? undefined;
  // A model is one of its note's agent: with another agent answering it is left out.
  const source = [promptFrom, profileFrom].find(candidate => candidate?.model && (!candidate.agent || findProviderNamed(candidate.agent)?.id === providerId));
  if (isChoosing && source?.model) {
    const modelId = resolveModel(source.model, models);
    if (modelId) setup.choice = { modelId, options: (setup.choice ?? live.chat.choice)?.options ?? {} };
    else setup.wanted = { spec: source.model, from: source.from };
  }
  setup.modelName = models.find(({ id }) => id === setup.choice?.modelId)?.name;
  return setup;
}
