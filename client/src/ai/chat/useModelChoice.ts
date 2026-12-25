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
}

/** The model and the options of the shown chat, and what the agents offer. */
export function useModelChoice({ userId, area, isOpen, chatId, chat, onLocked, onFailed }: ChoiceOptions) {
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

  const providerId = chat?.providerId ?? providers[0]?.id ?? "";
  const provider = providers.find(({ id }) => id === providerId);
  const choice = chatId === null ? provider?.choice ?? null : chat?.choice ?? null;
  const named = chat?.model?.name;
  const selection: Selection = {
    providerId,
    modelId: choice?.modelId ?? provider?.models.find(({ name }) => name === named)?.id,
    options: choice?.options ?? {},
    name: named,
  };

  const choose = async (next: AiModelChoice) => {
    // Shown at once; the server's word follows.
    client.setQueryData<AiProvidersDTO>(key, data => data && {
      ...data, providers: data.providers.map(entry => (entry.id === providerId ? { ...entry, choice: next } : entry)),
    });
    try {
      await (chatId === null ? chooseAiModelForNewChats({ providerId, ...next }) : chooseAiModel(chatId, next));
      void client.invalidateQueries({ queryKey: key });
    } catch (error) {
      failed(error);
    }
  };

  return {
    providers, favorites, selection,
    isRefreshing: refresh.isPending,
    refreshProblem: refresh.error?.message,
    refresh: (id: string) => refresh.mutate(id),
    reread: () => void client.invalidateQueries({ queryKey: key }),
    chooseModel: ({ modelId }: AiModelRef) => {
      const picked = findModel(providers, { providerId, modelId });
      if (!picked || modelId === selection.modelId) return;
      // What the model has keeps what was chosen; the rest it takes its default.
      const options = picked.options.length === 0 ? selection.options : Object.fromEntries(picked.options.map(option => {
        const known = selection.options[option.id];
        if (option.kind === "switch") return [option.id, known === true];
        return [option.id, option.choices.some(({ id }) => id === known) ? known! : option.defaultId];
      }));
      void choose({ modelId, options });
    },
    chooseOption: (optionId: string, value: AiOptionValue) => {
      const modelId = selection.modelId ?? provider?.models[0]?.id;
      if (modelId) void choose({ modelId, options: { ...selection.options, [optionId]: value } });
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
