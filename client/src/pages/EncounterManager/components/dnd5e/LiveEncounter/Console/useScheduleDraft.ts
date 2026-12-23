import { useState } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReserveLink, ScheduleCommand } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";

export interface ScheduleDraft {
  /** The reminder being edited, as it was opened. A new one has none. */
  id?: number;
  revision?: number;
  text: string;
  round: string;
  repeat: boolean;
  /** Falls at an initiative count. Otherwise at the round itself. */
  atCount: boolean;
  count: string;
  side: "start" | "end";
  link?: ReserveLink;
  /** Asking whether to stop it. */
  stopping?: boolean;
  /** Went out, and no answer has come. The board tells whether it was saved. */
  sent?: ScheduleCommand;
}

/** One reminder being written per encounter. It outlives its popup, a lost connection and Start. */
export function useScheduleDraft(userId: number, encounterId: number) {
  const client = useQueryClient();
  const queryKey = ["encounterScheduleDraft", userId, encounterId] as const;
  const { data: draft } = useQuery<ScheduleDraft | null>({ queryKey, queryFn: skipToken, initialData: null, gcTime: Infinity });
  // Controlled input must update synchronously, as for the notes.
  const [, redraw] = useState(0);
  const edit = (next: ScheduleDraft | null) => {
    client.setQueryData(queryKey, next);
    redraw(count => count + 1);
  };
  const latest = () => client.getQueryData<ScheduleDraft | null>(queryKey) ?? null;
  return { draft, edit, latest };
}
