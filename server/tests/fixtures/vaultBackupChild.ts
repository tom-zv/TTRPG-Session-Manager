/**
 * Forked by vaultBackup.test.ts, which kills it with SIGKILL. It does one job and hangs at the step
 * named by PAUSE_AT, after telling its parent, so the parent always kills it at the same point.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { resolveBackupContext } from "../../src/api/notes/vaultBackup/location.js";
import { recoverBackup } from "../../src/api/notes/vaultBackup/recoverBackup.js";
import { takeBackup } from "../../src/api/notes/vaultBackup/takeBackup.js";

const { PAUSE_AT, BACKUP_ID } = process.env;

async function pause(): Promise<never> {
  // The channel to the parent keeps the process alive.
  process.on("message", () => {});
  process.send!("paused");
  return new Promise<never>(() => {});
}

const realRename = fs.rename.bind(fs);
const realOpen = fs.open.bind(fs);
let objects = 0;
let recoveredFiles = 0;
fs.rename = async (from, to) => {
  const target = String(to);
  if (PAUSE_AT === "objects" && target.includes(`${path.sep}objects${path.sep}`) && ++objects === 3) await pause();
  if (PAUSE_AT === "inventory" && /Z-[0-9a-f]{64}\.json$/.test(target)) await pause();
  if (PAUSE_AT === "recovery-name" && target.includes(`${path.sep}recovered${path.sep}`)) await pause();
  return realRename(from, to);
};
fs.open = async (file, flags, mode) => {
  if (PAUSE_AT === "recovery-files" && flags === "wx" && String(file).includes("UNFINISHED") && ++recoveredFiles === 3) await pause();
  return realOpen(file, flags, mode);
};

const { root, configured, location, vaultId, store } = await resolveBackupContext();
if (location.state !== "ready" || vaultId === null || store === null) throw new Error("No backup location");
if (BACKUP_ID) {
  process.send!(await recoverBackup(location.base, store, vaultId, BACKUP_ID, () => {}));
} else {
  process.send!(await takeBackup({ root: root!, base: location.base, vaultId, configured }, "manual", () => {}));
}
process.disconnect!();
