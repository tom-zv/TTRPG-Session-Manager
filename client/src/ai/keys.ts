import type { AiAreaId } from "shared/domain/ai/chat.js";

/** Keyed by account: another GM in the same tab never reads the previous one's lock. */
export const AI_KEYS = {
  all: (userId: number) => ["ai", userId] as const,
  lock: (userId: number) => [...AI_KEYS.all(userId), "lock"] as const,
  providers: (userId: number) => [...AI_KEYS.all(userId), "providers"] as const,
  chats: (userId: number, area: AiAreaId) => [...AI_KEYS.all(userId), "chats", area] as const,
  picture: (userId: number, chatId: string, pictureId: string) => [...AI_KEYS.all(userId), "picture", chatId, pictureId] as const,
  libraries: (userId: number) => [...AI_KEYS.all(userId), "library"] as const,
  /** `note` is the open note: it says which profile applies. */
  library: (userId: number, note: string) => [...AI_KEYS.libraries(userId), note] as const,
  change: (userId: number, chatId: string, changeId: number) => [...AI_KEYS.all(userId), "change", chatId, changeId] as const,
  devices: (userId: number) => [...AI_KEYS.all(userId), "devices"] as const,
};
