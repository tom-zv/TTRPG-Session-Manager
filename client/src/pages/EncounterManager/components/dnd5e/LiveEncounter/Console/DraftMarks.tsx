import { useNotesDraft } from "../../../../api/dnd5e/encounters/libraryApi.js";
import type { HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { useScheduleDraft } from "./useScheduleDraft.js";
import styles from "./Console.module.css";

const mark = <span role="img" className={styles.draft} aria-label="Unsaved draft" title="Unsaved draft" />;

/** Each tool keeps its own draft, and its button says so while it is closed. */
export function ScheduleMark({ userId, encounterId }: { userId: number; encounterId: number }) {
  return useScheduleDraft(userId, encounterId).draft && mark;
}

export function NotesMark({ userId, campaignId, encounterId }: HistoryScope) {
  return useNotesDraft(userId, campaignId, encounterId) && mark;
}
