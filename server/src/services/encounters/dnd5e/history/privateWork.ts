import { isPrivateRestore } from "shared/domain/encounters/dnd5e/combat/restore.js";
import type { ActionRecord } from "./actionRecord.js";

/** Whether an action touched the GM's private schedule alone, also by taking such an action back. */
export const isPrivate = ({ appliedEvents }: Pick<ActionRecord, "appliedEvents">) => appliedEvents.length > 0 &&
  appliedEvents.every(event => event.type === "schedule" || (event.type === "restoreCombat" && isPrivateRestore(event.values)));

/** Whether every version from `seen` up to the board's was private work. A player who is not told about it must not
 * be refused over it either. A version that `since` has no record of may have been anything. */
export const onlyPrivateSince = (seen: number, version: number, since: readonly Pick<ActionRecord, "appliedEvents">[]) =>
  version > seen && since.length === version - seen && since.every(isPrivate);
