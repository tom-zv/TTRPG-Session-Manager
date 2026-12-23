import { useCallback, useEffect, useRef, useState } from "react";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pendingReminders, scheduleOf, type DueReminder } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";

/** Reminders that came up with a turn that has begun. */
export interface ReminderNotice {
  key: string;
  /** The board it came up on, which can be shown later. */
  version: number;
  /** `own` is this GM's reviewed advance, `ended` someone else's. `away` came up while this board was not connected. */
  how: "started" | "own" | "ended" | "other" | "away";
  outgoing?: TurnSlot;
  due: DueReminder[];
}

/** Tells the GM, once and only after the turn has begun. Undone, settled or overtaken by the next turn, it goes. */
export function useReminderNotice(scope: string | undefined) {
  const [shown, setShown] = useState<{ scope: string; notice: ReminderNotice }>();
  const last = useRef<{ scope: string; state: DnD5eEncounterState }>(undefined);
  const own = useRef<string>(undefined);
  /** This page's own request came back. It is seen before the board that shows it. */
  const receiveOwn = useCallback((operation: EncounterOperation<DnD5eEncounterEvent>, requested: readonly DnD5eEncounterEvent[]) => {
    if (requested.some(event => event.type === "advanceTurn")) own.current = operation.operationId;
  }, []);
  const receive = useCallback((state: DnD5eEncounterState, operation?: EncounterOperation<DnD5eEncounterEvent>) => {
    if (!scope) return;
    const before = last.current?.scope === scope ? last.current.state : undefined;
    last.current = { scope, state };
    const started = operation?.appliedEvents.some(event => event.type === "startCombat");
    const turned = operation?.appliedEvents.some(event => event.type === "nextTurn");
    let due = operation?.appliedEvents.flatMap(event => event.type === "remindersDue" ? event.values.due : []) ?? [];
    if (!operation && before) {
      const known = new Set(scheduleOf(before).due.map(item => item.id));
      due = pendingReminders(scheduleOf(state)).filter(item => !known.has(item.id));
    }
    const show = due.length && state.phase === "running";
    if (!show && !started && !turned) return;
    const outgoing = turned && before ? currentSlot(rosterState(before)) : undefined;
    const how = !operation ? "away" : started ? "started" : own.current === operation.operationId ? "own" : turned ? "ended" : "other";
    setShown(show ? { scope, notice: { version: state.version, key: operation?.operationId ?? `v${state.version}`, how, outgoing, due } } : undefined);
  }, [scope]);
  const notice = shown?.scope === scope ? shown?.notice : undefined;
  const dismiss = useCallback(() => setShown(undefined), []);
  // What the GM already dealt with needs no attention, only a glance.
  const passing = notice?.due.every(item => item.settled) ? notice.key : undefined;
  useEffect(() => {
    if (!passing) return;
    const timer = setTimeout(dismiss, 8000);
    return () => clearTimeout(timer);
  }, [passing, dismiss]);
  return { notice, receive, receiveOwn, dismiss };
}
