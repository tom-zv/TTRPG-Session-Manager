import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { useAuth } from "./contexts/AuthContext.js";

/**
 * A creature's cached copy has one key for every account, and a player's is answered without what only
 * the GM reads. Drop the copies when the account or its role changes, so a GM never edits from a player's.
 */
export function AccountCacheTeardown(): null {
  const { currentUser, isLoading } = useAuth();
  const account = isLoading ? undefined : currentUser ? `${currentUser.id}:${currentUser.isGm}` : null;
  const queryClient = useQueryClient();
  const previous = useRef(account);

  useEffect(() => {
    if (account === undefined) return;
    if (previous.current !== undefined && previous.current !== account) {
      // The encounter maps first: dropping one stops its read before the reads it waits for are dropped.
      queryClient.removeQueries({ queryKey: [...ENCOUNTER_KEYS.all, "entityTemplates"] });
      queryClient.removeQueries({ queryKey: ENTITY_KEYS.templates() });
    }
    previous.current = account;
  }, [account, queryClient]);

  return null;
}
