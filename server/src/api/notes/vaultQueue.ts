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

const refuse = () => new ConflictError(BUSY, { code: "vault-busy" });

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
