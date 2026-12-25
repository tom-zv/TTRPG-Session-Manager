/**
 * Forked by operations.test.ts, which kills it with SIGKILL. It moves SOURCE to DESTINATION, or puts
 * the operation RESTORE back, and hangs at the step named by PAUSE_AT after telling its parent.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { commitMove, previewMove, recoverMove } from "../../src/api/notes/operations/runner.js";
import { resolveBackupContext } from "../../src/api/notes/vaultBackup/location.js";

const { PAUSE_AT, SOURCE, DESTINATION, RESTORE } = process.env;

async function pause(): Promise<never> {
  // The channel to the parent keeps the process alive.
  process.on("message", () => {});
  process.send!("paused");
  return new Promise<never>(() => {});
}

const realRename = fs.rename.bind(fs);
const realUnlink = fs.unlink.bind(fs);
fs.rename = async (from, to) => {
  await realRename(from, to);
  if (RESTORE || path.basename(path.dirname(String(to))) !== "operations") return;
  const { moves } = JSON.parse(await fs.readFile(to, "utf8")) as { moves: { step: string }[] };
  const confirmed = moves.filter(move => move.step === "confirmed").length;
  if (moves.some(move => move.step === "sent")) return;
  const reached = { "first move": 0, "second move": 1, verification: moves.length }[PAUSE_AT!];
  if (confirmed === reached) await pause();
};
fs.unlink = async target => {
  // The file has both names now.
  if (RESTORE && String(target).startsWith(process.env.NOTES_VAULT_DIR! + path.sep)) await pause();
  return realUnlink(target);
};

const { vaultId } = await resolveBackupContext();
if (RESTORE) {
  await recoverMove(vaultId!, RESTORE, "restore");
} else {
  const { id, blockers } = await previewMove(vaultId!, SOURCE!, DESTINATION!);
  if (blockers.length > 0) throw new Error(JSON.stringify(blockers));
  await commitMove(vaultId!, id);
}
