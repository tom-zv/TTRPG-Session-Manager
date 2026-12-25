/**
 * Forked by operations.test.ts and trash.test.ts, which kill it with SIGKILL. It moves SOURCE to
 * DESTINATION, trashes TRASH, restores the trash entry ENTRY, or puts the operation RESTORE back, and
 * hangs at the step named by PAUSE_AT after telling its parent. When the app moves files itself, PAUSE_AT can
 * also be "app <step> <n>": before the nth `rename` (a name is taken away), `rewrite` (a finished text is put
 * over the old one), `half` (one is half written), or `folder` (one is removed).
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteChangeDTO } from "shared/DTO/notes/types.js";
import { commitOperation, previewOperation, recoverOperation } from "../../src/api/notes/operations/runner.js";
import { resolveBackupContext } from "../../src/api/notes/vaultBackup/location.js";

const { PAUSE_AT, SOURCE, DESTINATION, TRASH, ENTRY, RESTORE } = process.env;
const change: NoteChangeDTO = TRASH ? { kind: "trash", sources: [TRASH] }
  : ENTRY ? { kind: "restore", entryId: ENTRY }
    : { kind: "move", source: SOURCE!, destination: DESTINATION! };

async function pause(): Promise<never> {
  // The channel to the parent keeps the process alive.
  process.on("message", () => {});
  process.send!("paused");
  return new Promise<never>(() => {});
}

const isInVault = (target: unknown) => String(target).startsWith(process.env.NOTES_VAULT_DIR! + path.sep);

const realRename = fs.rename.bind(fs);
const realUnlink = fs.unlink.bind(fs);
const realRmdir = fs.rmdir.bind(fs);
const realLink = fs.link.bind(fs);
fs.rename = async (from, to) => {
  if (PAUSE_AT === "trash record" && path.basename(path.dirname(String(to))) === "trash") await pause();
  if (isInVault(to)) await pauseBefore("rewrite");
  await realRename(from, to);
  if (RESTORE || change.kind !== "move" || path.basename(path.dirname(String(to))) !== "operations") return;
  const { moves } = JSON.parse(await fs.readFile(to, "utf8")) as { moves: { step: string }[] };
  const confirmed = moves.filter(move => move.step === "confirmed").length;
  if (moves.some(move => move.step === "sent")) return;
  const reached = { "first move": 0, "second move": 1, verification: moves.length }[PAUSE_AT!];
  if (confirmed === reached) await pause();
};
const [, appStep, appCount] = /^app (\w+) (\d+)$/.exec(PAUSE_AT ?? "") ?? [];
let appSteps = 0;
const pauseBefore = async (step: string) => {
  if (step === appStep && ++appSteps === Number(appCount)) await pause();
};
const realOpen = fs.open.bind(fs);
fs.open = async (target, ...rest) => {
  const handle = await realOpen(target, ...rest);
  if (rest[0] === "wx" && isInVault(target)) {
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (data, options) => {
      if (appStep === "half" && ++appSteps === Number(appCount)) {
        await writeFile((data as Buffer).subarray(0, (data as Buffer).length / 2), options);
        await pause();
      }
      return writeFile(data, options);
    };
  }
  return handle;
};
let unlinked = 0;
fs.unlink = async target => {
  if (isInVault(target)) {
    await pauseBefore("rename");
    unlinked++;
    // While something is written back the file has both names now.
    if (RESTORE ? !appStep && unlinked === (PAUSE_AT === "second file" ? 2 : 1) : PAUSE_AT === ["", "first file", "second file"][unlinked]) await pause();
  }
  return realUnlink(target);
};
fs.link = async (from, to) => {
  if (PAUSE_AT === "first write" && isInVault(to)) await pause();
  return realLink(from, to);
};
fs.rmdir = async target => {
  if (isInVault(target)) await pauseBefore("folder");
  if (PAUSE_AT === "folders" && isInVault(target)) await pause();
  await realRmdir(target);
  if (PAUSE_AT === "check" && target === path.join(process.env.NOTES_VAULT_DIR!, TRASH!)) await pause();
};

const { vaultId } = await resolveBackupContext();
if (RESTORE) {
  await recoverOperation(vaultId!, RESTORE, "restore");
} else {
  const { id, blockers } = await previewOperation(vaultId!, change);
  if (blockers.length > 0) throw new Error(JSON.stringify(blockers));
  await commitOperation(vaultId!, id);
}
