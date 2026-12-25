import { useEffect } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiPromptInfo, AiProfileInfo } from "shared/DTO/ai/library.js";
import type { AiChat } from "shared/domain/ai/chat.js";
import type { AiProviderDTO } from "shared/DTO/ai/chats.js";
import { findAgent, findProfile, listedPrompts, parseCommand, resolveModel } from "shared/domain/ai/library.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { getAiLibrary } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import { useAiProviders } from "../useAiProviders.js";
import type { Draft } from "./draftStore.js";

/** What a new chat starts with, as far as the profiles and prompts of the vault say. */
export interface NewChatSetup {
  /** Empty where the vault has none; then nothing is shown of them. */
  profiles: AiProfileInfo[];
  /** The one that will apply, or null for none. */
  profile: AiProfileInfo | null;
  /** The agent it or the prompt names that will answer, unless one was picked by hand. */
  agent: { id: string; name: string } | null;
  /** Why the agent it or the prompt names does not answer, in words for the GM. */
  agentProblem: string | null;
  /** The model it or the prompt names, unless one was picked by hand. */
  model: string | undefined;
  /** Its id, when the agent's known models have it. */
  modelId: string | null;
  isModelUnknown: boolean;
}

interface LibraryOptions {
  userId: number;
  isOpen: boolean;
  /** Null while there is no chat, or it is being read. */
  chat: AiChat | null;
  chatId: string | null;
  draft: Draft;
  /** The note being read. */
  notePath: string | undefined;
}

const NONE: never[] = [];

/** The prompts and profiles of the vault. The server reads them for each request, so they are asked for often. */
export function useLibrary({ userId, isOpen, chat, chatId, draft, notePath }: LibraryOptions) {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: AI_KEYS.library(userId, notePath ?? ""),
    queryFn: ({ signal }) => getAiLibrary(notePath, signal),
    enabled: isOpen,
    staleTime: 0,
    // Edited in Obsidian meanwhile.
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });
  const reread = useStableCallback(() => { void client.invalidateQueries({ queryKey: AI_KEYS.libraries(userId) }); });
  // The list that is about to open shows the notes as they are now.
  const isCommand = draft.text.startsWith("/");
  useEffect(() => { if (isCommand) reread(); }, [isCommand, reread]);

  const { data: agents } = useAiProviders(userId, isOpen);
  const providers = agents?.providers;
  /** Who answers where no prompt or profile says otherwise. */
  const baseId = chat?.next?.providerId ?? chat?.providerId ?? agents?.newChatProviderId;
  const provider = providers?.find(({ id }) => id === baseId) ?? providers?.[0];
  const profiles = data?.profiles ?? NONE;

  const isNewChat = chatId === null || (chat !== null && !chat.messages.some(({ role }) => role === "user"));
  // As the server judges it: a pick by hand, also one that waits with the chat, goes before profile and prompt.
  const isChoosing = isNewChat && !draft.modelByHand && !chat?.next;
  const chosen = typeof draft.profile === "string" ? profiles.find(({ path }) => path === draft.profile) : draft.profile;
  const matched = profiles.find(({ path }) => path === data?.matched) ?? null;
  const usable = (spec: string | undefined): AiProviderDTO | null => {
    const known = spec ? findAgent(providers ?? NONE, spec) : null;
    return known && !known.problem ? known : null;
  };
  /** Who answers when no prompt is used. Its commands go before the prompts of their names. */
  const judge = (isChoosing && usable((chosen === undefined ? matched : chosen)?.agent)) || provider;
  const prompts: AiPromptInfo[] = listedPrompts(data?.prompts ?? NONE, judge?.commands ?? NONE);

  /** The prompt the next message uses. */
  const typed = parseCommand(draft.text)?.command;
  const prompt = draft.prompt ? data?.prompts.find(({ path }) => path === draft.prompt!.path) : prompts.find(({ command }) => command === typed);

  const automatic = (prompt?.profile ? findProfile(profiles, prompt.profile) : null) ?? matched;
  const profile = chosen === undefined ? automatic : chosen;
  const spec = isChoosing ? prompt?.agent ?? profile?.agent : undefined;
  const agent = usable(spec);
  const answering = agent ?? provider;
  const agentProblem = spec && !agent && provider && providers
    ? `The agent “${spec}” ${findAgent(providers, spec) ? "is not set up" : "is not known"}: ${provider.name} answers.`
    : null;
  // A model is one of its note's agent: with another agent answering it is left out.
  const source = isChoosing
    ? [prompt, profile].find(note => note?.model && (!note.agent || findAgent(providers ?? NONE, note.agent)?.id === answering?.id))
    : undefined;
  const model = source?.model;
  const modelId = model ? resolveModel(model, answering?.models ?? NONE) : null;

  const newChat: NewChatSetup | null = isNewChat
    ? {
      profiles, profile, agent: agent && { id: agent.id, name: agent.name }, agentProblem, model, modelId,
      isModelUnknown: Boolean(model) && !modelId && (answering?.models.length ?? 0) > 0,
    }
    : null;
  return {
    prompts, reread, newChat,
    /** The commands to list beside the prompts, and whose they are. */
    commands: judge?.commands ?? NONE, commandsOf: judge?.id ?? "",
    /** The profile chosen by hand, while it is there: what is sent along with a first message. */
    chosen: draft.profile === null ? null : chosen?.path,
  };
}
