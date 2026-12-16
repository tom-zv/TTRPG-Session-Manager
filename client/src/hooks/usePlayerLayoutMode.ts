import { useMediaQuery } from "./useMediaQuery.js";

export const MOBILE_PLAYER_QUERY = "(max-width: 820px)";

export function usePlayerLayoutMode(): "desktop" | "mobile" {
  return useMediaQuery(MOBILE_PLAYER_QUERY) ? "mobile" : "desktop";
}
