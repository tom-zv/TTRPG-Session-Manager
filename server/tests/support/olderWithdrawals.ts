import { placeChange } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { DnD5eRequestExecutor } from "src/services/encounters/dnd5e/dnd5eRequestExecutor.js";

// Combat saved before returns to reserve became preparation only still holds them, and replay, Undo and Redo
// must keep working on it. This records one the way that server did, through the real request path.

/** Lets every live return to reserve through until the returned function is called. */
export function recordOlderWithdrawals(): () => void {
  const executor = DnD5eRequestExecutor.prototype;
  const current = executor["resolvePlacement"];
  executor["resolvePlacement"] = function (command) {
    if (command.type !== "park" || this["state"].phase !== "running") return current.call(this, command);
    return [{ type: "rosterChange", values: placeChange(rosterState(this["state"]), command, this["profiles"]) }];
  };
  return () => { executor["resolvePlacement"] = current; };
}

/** Sends one request as an older server would have taken it. Everything after it meets today's rules. */
export async function asOlderServer<T>(send: () => Promise<T>): Promise<T> {
  const restore = recordOlderWithdrawals();
  try {
    return await send();
  } finally {
    restore();
  }
}
