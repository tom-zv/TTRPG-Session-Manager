import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import { getAiDevices, getAiLock, lockAi, removeAiDevice, unlockAi } from "./aiApi.js";
import { AI_KEYS } from "./keys.js";

/** The lock as this browser sees it. It ends by itself and in other tabs, so it is read again on every opening. */
export function useAiLock(userId: number) {
  const client = useQueryClient();
  const queryKey = AI_KEYS.lock(userId);
  const reread = () => client.invalidateQueries({ queryKey: AI_KEYS.all(userId) });
  const store = async (lock: AiLockDTO) => {
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, lock);
  };
  return {
    // On coming back to the window too: another tab may have unlocked it.
    lock: useQuery({ queryKey, queryFn: ({ signal }) => getAiLock(signal), staleTime: 0, gcTime: 0, refetchOnWindowFocus: true }),
    // A refusal can mean that this browser is no longer known, or that trying is closed now.
    unlock: useMutation({ mutationFn: unlockAi, onSuccess: store, onError: reread }),
    /** What the server told by itself. */
    store,
    reread,
    lockNow: useMutation({ mutationFn: lockAi, onSuccess: store, onError: reread }),
  };
}

/** The trusted devices. The server names them only while the AI is open. */
export function useAiDevices(userId: number) {
  const client = useQueryClient();
  return {
    devices: useQuery({ queryKey: AI_KEYS.devices(userId), queryFn: ({ signal }) => getAiDevices(signal), staleTime: 0, gcTime: 0 }),
    remove: useMutation({
      mutationFn: removeAiDevice,
      // Removing this browser locks it, and then the devices are no longer told.
      onSettled: async () => {
        await client.invalidateQueries({ queryKey: AI_KEYS.lock(userId) });
        if (client.getQueryData<AiLockDTO>(AI_KEYS.lock(userId))?.step === null) {
          await client.invalidateQueries({ queryKey: AI_KEYS.devices(userId) });
        }
      },
    }),
  };
}
