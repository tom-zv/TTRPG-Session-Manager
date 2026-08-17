import { useState } from "react";

type Draft = { volume: number; saved: number; syncedAt: number };

/**
 * The volume a member's slider shows. Volume saves are debounced and not optimistic, so while one
 * is pending the slider shows the GM's draft. The draft ends once the saved volume changes or the
 * collection is fetched again (each save refetches it on success and on failure), so after a failed
 * save the slider falls back to the stored volume instead of keeping the unsaved one.
 */
export function useVolumeDraft(saved: number, syncedAt: number) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const isCurrent = draft !== null && draft.saved === saved && draft.syncedAt === syncedAt;
  const shown = isCurrent ? draft.volume : saved;
  const set = (volume: number) => setDraft({ volume, saved, syncedAt });
  return [shown, set] as const;
}
