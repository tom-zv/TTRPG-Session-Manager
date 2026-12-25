import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveAiEnabled } from "shared/domain/users/preferences.js";
import { preferenceSession, preferencesQuery, saveUserPreferences } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { AI_KEYS } from "./keys.js";

const NO_SESSION = { token: "", isGm: false, scope: 0, queryKey: ["preferences", "none"] };

/** The GM's own AI switch, kept with their preferences. Always off for a player, who is not even asked. */
export function useAiSwitch() {
  const { currentUser, sessionToken } = useAuth();
  const client = useQueryClient();
  const gm = currentUser?.isGm ? currentUser : null;
  const session = useMemo(() => (gm && sessionToken ? preferenceSession(gm, sessionToken) : NO_SESSION), [gm, sessionToken]);
  const saved = useQuery({ ...preferencesQuery(session), enabled: session !== NO_SESSION });
  const save = useMutation({
    mutationFn: (enabled: boolean) => saveUserPreferences(client, session, { ai: { enabled } }),
    // After a lost answer the switch may have been saved or not.
    onError: () => client.invalidateQueries({ queryKey: session.queryKey }),
    onSettled: () => gm && client.invalidateQueries({ queryKey: AI_KEYS.all(gm.id) }),
  });
  const enabled = session !== NO_SESSION && resolveAiEnabled(saved.data);
  return {
    enabled,
    /** Where the switch stands: the choice under way, else the saved one. */
    shown: save.isPending ? save.variables : enabled,
    loaded: saved.isSuccess,
    saving: save.isPending,
    error: save.error ?? saved.error,
    set: save.mutate,
  };
}
