/**
 * Everything the app writes to the vault goes through here, one after another. A change to the vault's
 * structure takes the queue for itself: what arrives while it runs is refused at once, so that no save
 * waits for minutes or lands in a file that is about to move.
 */
import { ConflictError } from "src/api/HttpErrors.js";
import { holdBackups } from "./vaultBackup/runner.js";

const BUSY = "The vault is being reorganised. Nothing was written. Try again when it is done";
const BUSY_BACKUPS = "The vault is being reorganised. Backups wait until it is done";

let tail: Promise<unknown> = Promise.resolve();
let structural = false;
/** How many agents work in the vault now. */
let holds = 0;

export const STRUCTURE_HELD = "An AI answer is working in the notes. Stop the answer first";
const refuse = () => new ConflictError(BUSY, { code: "vault-busy" });

/**
 * Keeps the vault's structure as it is until the answered function is called: an agent writes by itself,
 * and a folder that moved under it would leave its edits in the old place. Ordinary saves go on. 409 while the
 * structure changes.
 */
export function holdStructure(): () => void {
  if (structural) throw new ConflictError("The vault is being reorganised. Send the message again when it is done", { code: "vault-busy" });
  holds += 1;
  let isReleased = false;
  return () => {
    if (isReleased) return;
    isReleased = true;
    holds -= 1;
  };
}

export const isStructureHeld = (): boolean => holds > 0;

/** Runs `write` after the writes before it. 409 with the code `vault-busy` while the structure changes. */
export function writeInTurn<T>(write: () => Promise<T>): Promise<T> {
  if (structural) return Promise.reject(refuse());
  const turn = tail.then(write);
  tail = turn.catch(() => {});
  return turn;
}

/** Runs `change` alone, once the writes already accepted are done. Claimed before the first await. */
export async function changeStructure<T>(change: () => Promise<T>): Promise<T> {
  if (structural) throw refuse();
  if (holds > 0) throw new ConflictError(STRUCTURE_HELD, { code: "vault-busy" });
  structural = true;
  const releaseBackups = holdBackups(BUSY_BACKUPS);
  try {
    await tail;
    return await change();
  } finally {
    structural = false;
    releaseBackups();
  }
}

export const isStructureChanging = (): boolean => structural;
