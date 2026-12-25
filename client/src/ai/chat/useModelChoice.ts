import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AiProvidersDTO } from "shared/DTO/ai/chats.js";
import type { AiAreaId, AiChat, AiModelChoice, AiModelRef, AiOptionValue } from "shared/domain/ai/chat.js";
import { AiChatError, chooseAiModel, chooseAiModelForNewChats, refreshAiProvider, setAiFavorites } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import { useAiProviders } from "../useAiProviders.js";
import { findModel, type Selection } from "./ModelPicker.js";

interface ChoiceOptions {
  userId: number;
  area: AiAreaId;
  isOpen: boolean;
  /** Null for a chat that is not made yet. */
  chatId: string | null;
  chat: AiChat | null;
  onLocked: () => void;
  onFailed: (error: unknown) => void;
  /** The agent, and the id of its model, that the profile or prompt of a new chat will choose. */
  preset: { providerId: string | null; modelId: string | null } | null;
  /** The GM picked a model or an option. What it returns takes that back when the pick was not accepted. */
  onPick: () => () => void;
}

/** The model and the options of the shown chat, and what the agents offer. */
export function useModelChoice({ userId, area, isOpen, chatId, chat, onLocked, onFailed, preset, onPick }: ChoiceOptions) {
  const client = useQueryClient();
  const query = useAiProviders(userId, isOpen);
  const providers = query.data?.providers ?? [];
  const favorites = query.data?.favorites ?? [];
  const key = AI_KEYS.providers(userId);
  const failed = (error: unknown) => {
    if (error instanceof AiChatError && error.isLocked) onLocked();
    onFailed(error);
    void client.invalidateQueries({ queryKey: key });
  };
  const refresh = useMutation({
    mutationFn: (providerId: string) => refreshAiProvider(providerId, area),
    onSuccess: data => client.setQueryData<AiProvidersDTO>(key, data),
    onError: error => { if (error instanceof AiChatError && error.isLocked) onLocked(); },
  });

  const newChatProviderId = query.data?.newChatProviderId ?? providers[0]?.id ?? "";
  /** Who answers the next message, leaving profiles and prompts aside. */
  const baseProviderId = chat?.next?.providerId ?? chat?.providerId ?? newChatProviderId;
  // What the picker shows is what answers.
  const providerId = preset?.providerId ?? baseProviderId;
  const providerOf = (id: string) => providers.find(known => known.id === id);
  const provider = providerOf(providerId);
  /** What is stored for an agent: the chat's choice, the waiting one, or else the GM's last. */
  const choiceFor = (id: string): AiModelChoice | null => {
    if (chat && chatId !== null && id === chat.providerId) return chat.choice;
    if (chat?.next && id === chat.next.providerId) return chat.next.choice;
    return providerOf(id)?.choice ?? null;
  };
  const choice = choiceFor(providerId);
  const named = providerId === chat?.providerId ? chat.model?.name : undefined;
  const selection: Selection = {
    providerId,
    modelId: preset?.modelId ?? choice?.modelId ?? provider?.models.find(({ name }) => name === named)?.id,
    options: choice?.options ?? {},
    name: named,
  };

  /** The picks under way, and what holds when the last of them is not accepted. */
  const picks = useRef<{ count: number; last: number; accepted: AiProvidersDTO | undefined; undo: () => void }>({ count: 0, last: 0, accepted: undefined, undo: () => {} });
  const choose = async (to: string, next: AiModelChoice) => {
    const under = picks.current;
    const undo = onPick();
    if (under.count === 0) Object.assign(under, { accepted: client.getQueryData<AiProvidersDTO>(key), undo });
    under.count += 1;
    const mine = under.last += 1;
    const withPick = (data: AiProvidersDTO | undefined) => data && {
      ...data,
      providers: data.providers.map(entry => (entry.id === to ? { ...entry, choice: next } : entry)),
      ...(chatId === null && { newChatProviderId: to }),
    };
    // Shown at once; the server's word follows.
    client.setQueryData<AiProvidersDTO>(key, withPick);
    try {
      await (chatId === null ? chooseAiModelForNewChats({ providerId: to, ...next }) : chooseAiModel(chatId, { providerId: to, ...next }));
      Object.assign(under, { accepted: withPick(under.accepted), undo: () => {} });
      void client.invalidateQueries({ queryKey: key });
    } catch (error) {
      // Offline or locked the list cannot be read again, so it goes back by itself.
      if (mine === under.last) {
        client.setQueryData<AiProvidersDTO>(key, under.accepted);
        under.undo();
      }
      failed(error);
    } finally {
      under.count -= 1;
    }
  };

  return {
    providers, favorites, selection, baseProviderId, newChatProviderId,
    isRefreshing: refresh.isPending,
    refreshProblem: refresh.error?.message,
    refresh: (id: string) => refresh.mutate(id),
    reread: () => void client.invalidateQueries({ queryKey: key }),
    chooseModel: (ref: AiModelRef) => {
      const { modelId } = ref;
      const picked = findModel(providers, ref);
      if (!picked || (ref.providerId === providerId && modelId === selection.modelId)) return;
      const chosen = ref.providerId === providerId ? selection.options : choiceFor(ref.providerId)?.options ?? {};
      // What the model has keeps what was chosen; the rest it takes its default.
      const options = picked.options.length === 0 ? chosen : Object.fromEntries(picked.options.map(option => {
        const known = chosen[option.id];
        if (option.kind === "switch") return [option.id, known === true];
        return [option.id, option.choices.some(({ id }) => id === known) ? known! : option.defaultId];
      }));
      void choose(ref.providerId, { modelId, options });
    },
    chooseOption: (optionId: string, value: AiOptionValue) => {
      const modelId = selection.modelId ?? provider?.models[0]?.id;
      if (modelId) void choose(providerId, { modelId, options: { ...selection.options, [optionId]: value } });
    },
    toggleFavorite: async (ref: AiModelRef) => {
      const left = favorites.filter(known => known.providerId !== ref.providerId || known.modelId !== ref.modelId);
      const next = left.length < favorites.length ? left : [...favorites, ref];
      client.setQueryData<AiProvidersDTO>(key, data => data && { ...data, favorites: next });
      try {
        await setAiFavorites(next);
      } catch (error) {
        failed(error);
      }
    },
  };
}

export type ModelChoiceState = ReturnType<typeof useModelChoice>;
