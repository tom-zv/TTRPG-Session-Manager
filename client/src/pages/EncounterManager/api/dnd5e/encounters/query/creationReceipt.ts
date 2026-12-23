import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";

/** What a creation has told so far. `creating` while its request is out, `encounterId` once known. */
export interface CreationReceipt {
  creating?: boolean;
  encounterId?: number;
}

/**
 * The rule of every creation that can lose an answer: one receipt per user and campaign, kept in session storage
 * so a reload still knows of it. Nothing here sends anything.
 */
export function useCreationReceipt<T extends CreationReceipt>(queryKey: readonly (string | number)[], isReceipt: (value: object) => boolean) {
  const client = useQueryClient();
  const key = queryKey.join(".");
  const { data: pending } = useQuery({
    queryKey, queryFn: skipToken, initialData: () => readReceipt<T>(key, isReceipt), gcTime: Infinity,
  });
  // Each transition owns the exact cached object, even across remounts. Choosing an ID or
  // starting over retires the callbacks of earlier attempts.
  function remember(next: T | null, expected = pending) {
    if (client.getQueryData(queryKey) !== expected) return false;
    client.setQueryData(queryKey, next);
    try {
      // After a reload an outstanding request is ambiguous. Never replay it.
      if (next) sessionStorage.setItem(key, JSON.stringify({ ...next, creating: undefined }));
      else sessionStorage.removeItem(key);
    } catch { /* The query cache still covers this visit. */ }
    return true;
  }
  // Escape can arrive before the observer paints the disabled controls.
  const isSubmitting = () => client.getQueryData<T | null>(queryKey)?.creating === true;
  return { pending, remember, isSubmitting };
}

function readReceipt<T>(key: string, isReceipt: (value: object) => boolean): T | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && isReceipt(value)
      && (!("encounterId" in value) || Number.isSafeInteger(value.encounterId))) return value as T;
  } catch { /* Session storage can be disabled. */ }
  return null;
}
