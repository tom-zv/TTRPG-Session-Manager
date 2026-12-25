import { useQuery } from "@tanstack/react-query";
import { getAiProviders } from "./aiApi.js";
import { AI_KEYS } from "./keys.js";

/** The agents and what is known of their programs. Asked anew each time it is shown: they come and go at the server. */
export const useAiProviders = (userId: number, isOpen: boolean) =>
  useQuery({ queryKey: AI_KEYS.providers(userId), queryFn: ({ signal }) => getAiProviders(signal), enabled: isOpen, staleTime: 0 });
