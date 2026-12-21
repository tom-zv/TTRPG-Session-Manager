import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";

type Creation = {
  name: string;
  includeParty: boolean;
  creating?: boolean;
  encounterId?: number;
};

function readReceipt(key: string): Creation | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && "name" in value && typeof value.name === "string"
      && "includeParty" in value && typeof value.includeParty === "boolean"
      && (!("encounterId" in value) || (typeof value.encounterId === "number" && Number.isSafeInteger(value.encounterId)))) {
      return value as Creation;
    }
  } catch { /* Storage is optional. */ }
  return null;
}

/** A receipt survives a failed open. Only the original submitter may initiate party addition. */
export function usePendingCreation(userId: number, campaignId: number) {
  const client = useQueryClient();
  const queryKey = ["ordinaryCreation", userId, campaignId] as const;
  const key = queryKey.join(".");
  const { data: pending } = useQuery({
    queryKey, queryFn: skipToken, initialData: () => readReceipt(key), gcTime: Infinity,
  });

  function remember(next: Creation | null, expected = pending) {
    if (client.getQueryData(queryKey) !== expected) return false;
    client.setQueryData(queryKey, next);
    try {
      // After reload an outstanding POST is ambiguous. Never replay it.
      if (next) sessionStorage.setItem(key, JSON.stringify({ ...next, creating: undefined }));
      else sessionStorage.removeItem(key);
    } catch { /* The query cache still covers this visit. */ }
    return true;
  }
  // Escape can arrive before the observer paints the disabled controls.
  const isSubmitting = () => client.getQueryData<Creation | null>(queryKey)?.creating === true;
  return { pending, remember, isSubmitting };
}
