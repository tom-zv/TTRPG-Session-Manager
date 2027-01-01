import { isPrivateRestore } from "shared/domain/encounters/dnd5e/combat/restore.js";
import type { ActionRecord } from "./actionRecord.js";

/** Whether an action is a trade on a sheet: for the GM and whoever runs the character. */
export const isTrade = ({ appliedEvents }: Pick<ActionRecord, "appliedEvents">) => appliedEvents.some(event => event.type === "sheetTrade");

/** Whether an action left everything as it was that the whole table sees: the GM's private schedule, a trade that took
 * nothing of the turn, and taking such an action back. A reversal that changes nothing on the board can be one of a public action. */
export const isPrivate = ({ appliedEvents }: Pick<ActionRecord, "appliedEvents">) => appliedEvents.some(event => event.type === "privateWork") || (appliedEvents.length > 0 &&
  appliedEvents.every(event => event.type === "schedule" || (event.type === "restoreCombat" && isPrivateRestore(event.values))));

/** Whether every version from `seen` up to the board's was private work. A player who is not told about it must not
 * be refused over it either. A version that `since` has no record of may have been anything. */
export const onlyPrivateSince = (seen: number, version: number, since: readonly Pick<ActionRecord, "appliedEvents">[]) =>
  version > seen && since.length === version - seen && since.every(isPrivate);
