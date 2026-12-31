import type {
  NoteBackupDTO,
  NoteBackupReason,
  NoteBackupRunningDTO,
  NoteBackupsDTO,
  NoteRecoveryDTO,
} from "shared/DTO/notes/types.js";
import { ConflictError, HttpError, ValidationError } from "src/api/HttpErrors.js";
import { VAULT_CHANGED, VAULT_UNAVAILABLE, errorCode } from "../vaultStore.js";
import { forEachFew } from "./files.js";
import { BACKUP_ID, timeOfId } from "./format.js";
import { describeBackup, listBackupIds, readUsage } from "./listBackups.js";
import {
  configurationKey,
  isBackupConfigured,
  LOCATION_UNSET,
  resolveBackupContext,
  type BackupContext,
} from "./location.js";
import { checkBackup, recoverBackup } from "./recoverBackup.js";
import { takeBackup, type ReportProgress } from "./takeBackup.js";

const DAILY_RETRY_MS = 15 * 60 * 1000;

/** The one backup, check or recovery this process is doing. */
let running: NoteBackupRunningDTO | null = null;
/** Settles, and never fails, when what runs now has ended. */
let ended: Promise<void> = Promise.resolve();
/** Set while notes or folders are moved, which takes its own backup and needs the store as it is. */
let heldFor: string | null = null;
/** A write asked for the day's backup while something else ran. */
let dailyWaiting = false;
/** The day and configuration known to have a backup, so that later saves of that day look no further. */
let dailyDone: string | null = null;
/** Backups share objects, so damage even in an older backup casts doubt on today's checks. */
let needsRecheck = false;
let dailyFailure: { failedAt: number; message: string } | null = null;

const localDay = (time: Date): string => time.toDateString();
const dayKey = (time: Date): string => `${localDay(time)} ${configurationKey()}`;

function foundDamage(): void {
  needsRecheck = true;
  dailyDone = null;
}

function markDayCovered(key: string): void {
  dailyDone = key;
  needsRecheck = false;
  dailyFailure = null;
}

const countsForDay = ({ contents, check }: NoteBackupDTO) => contents !== null && check?.result !== "damaged";

const RUNNING_TEXT: Record<NoteBackupRunningDTO["kind"], string> = {
  backup: "A backup is being made",
  daily: "The daily backup is being made",
  verify: "A backup is being verified",
  recovery: "A backup is being recovered",
};

/** Settles once no backup, check or recovery runs, also the daily one that waited for another. Never fails. */
export async function backupsSettled(): Promise<void> {
  while (running) await ended;
}

/**
 * Runs `job` alone; 409 with what is running otherwise, or while the vault is reorganised, unless it
 * is `forChange`. Both are looked at in the tick that claims the turn.
 */
async function runAlone<T>(
  kind: NoteBackupRunningDTO["kind"],
  backupId: string | null,
  job: (onProgress: ReportProgress) => Promise<T>,
  forChange = false,
): Promise<T> {
  if (!forChange) assertNotHeld();
  if (running) throw new ConflictError(`${RUNNING_TEXT[running.kind]}. Wait until it is done`, { code: "backup-running", running });
  const mine: NoteBackupRunningDTO = { kind, backupId, filesDone: 0, filesTotal: 0 };
  running = mine;
  let end = () => {};
  ended = new Promise(resolve => { end = resolve; });
  try {
    return await job((filesDone, filesTotal) => Object.assign(mine, { filesDone, filesTotal }));
  } catch (err) {
    throw await plainFailure(err);
  } finally {
    running = null;
    end();
    if (dailyWaiting) {
      dailyWaiting = false;
      startDailyBackup();
    }
  }
}

/** Refuses backups, checks and recoveries asked for by the GM until the returned function is called. */
export function holdBackups(message: string): () => void {
  heldFor = message;
  return () => {
    heldFor = null;
    if (!dailyWaiting) return;
    dailyWaiting = false;
    startDailyBackup();
  };
}

function assertNotHeld(): void {
  if (heldFor !== null) throw new ConflictError(heldFor, { code: "vault-busy" });
}

const NO_SPACE = new Set(["ENOSPC", "EDQUOT"]);
const NO_WRITE = new Set(["EACCES", "EPERM", "EROFS"]);

/** The error as the GM reads it: no server path in it, the full one in the log. */
async function plainFailure(err: unknown): Promise<HttpError> {
  if (!(err instanceof HttpError)) console.error("Notes backup failed.", err);
  // An unplugged drive fails in many ways. Say what is really wrong.
  const location = await resolveBackupContext().then(context => context.location, () => null);
  if (location?.state === "unusable") return new HttpError(503, location.reason);
  if (err instanceof HttpError) return err;
  const code = errorCode(err) ?? "";
  if (NO_SPACE.has(code)) return new HttpError(507, "The backup disk is full");
  if (NO_WRITE.has(code)) return new HttpError(500, "The server is not allowed to read or write in the backup folder");
  return new HttpError(500, "The backup folder could not be read or written. The server log has the details");
}

export interface ReadyContext extends BackupContext {
  base: string;
  vaultId: string;
  store: string;
}

/** The context an action needs: 503 without a usable location, 412 when `vaultId` is not the open vault. */
export async function openBackupContext(vaultId: string): Promise<ReadyContext> {
  const context = await resolveBackupContext();
  const { location } = context;
  if (location.state !== "ready") {
    throw new HttpError(503, location.state === "unset" ? LOCATION_UNSET : location.reason);
  }
  if (context.vaultId === null || context.store === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  if (context.vaultId !== vaultId) throw new HttpError(412, VAULT_CHANGED);
  return { ...context, base: location.base, vaultId: context.vaultId, store: context.store };
}

const assertBackupId = (id: string): void => {
  if (!BACKUP_ID.test(id)) throw new ValidationError("backupId is not a backup's ID");
};

async function backUp({ root, base, vaultId, store, configured }: ReadyContext, reason: NoteBackupReason, onProgress: ReportProgress) {
  if (root === null) throw new HttpError(503, VAULT_UNAVAILABLE);
  const id = await takeBackup({ root, base, vaultId, configured }, reason, onProgress);
  markDayCovered(dayKey(new Date(timeOfId(id))));
  return describeBackup(store, vaultId, id);
}

/** What the view shows. Reads the vault's address but none of its files. */
export async function getBackups(): Promise<NoteBackupsDTO> {
  // Before the list is read: an answer that says nothing runs then lists the backup that just ended.
  const current = running && { ...running };
  const { root, location, vaultId, store } = await resolveBackupContext();
  const ids = store === null ? [] : await listBackupIds(store);
  const backups: NoteBackupDTO[] = new Array<NoteBackupDTO>(ids.length);
  // A few at a time: a backup without a summary has its whole inventory read.
  await forEachFew([...ids.entries()], async ([index, id]) => {
    backups[index] = await describeBackup(store!, vaultId!, id);
  });
  const today = localDay(new Date());
  const covered = dailyFailure && !needsRecheck
    && backups.some(backup => localDay(new Date(backup.takenAt)) === today && countsForDay(backup));
  return {
    vaultId,
    vaultAvailable: root !== null,
    location: location.state,
    locationProblem: location.state === "unusable" ? location.reason : null,
    dailyFailure: dailyFailure && !covered
      ? { failedAt: new Date(dailyFailure.failedAt).toISOString(), message: dailyFailure.message }
      : null,
    storedBytes: store === null || ids.length === 0 ? 0 : await readUsage(store),
    backups,
    running: current,
  };
}

/**
 * Backs up the vault `vaultId` now and returns the new backup, already verified. Whatever makes that
 * impossible throws, and then there is no new backup.
 */
export async function createBackup(vaultId: string): Promise<NoteBackupDTO> {
  assertNotHeld();
  const context = await openBackupContext(vaultId);
  return runAlone("backup", null, onProgress => backUp(context, "manual", onProgress));
}

/** The verified backup a change to the vault's structure starts from. Waits for one that is being made. */
export async function createBackupBeforeChange(vaultId: string): Promise<NoteBackupDTO> {
  const context = await openBackupContext(vaultId);
  while (running) await ended;
  return runAlone("backup", null, onProgress => backUp(context, "before-change", onProgress), true);
}

export async function verifyBackup(vaultId: string, backupId: string): Promise<NoteBackupDTO> {
  assertNotHeld();
  assertBackupId(backupId);
  const { store } = await openBackupContext(vaultId);
  return runAlone("verify", backupId, async onProgress => {
    const { check } = await checkBackup(store, vaultId, backupId, onProgress);
    if (check.result === "damaged") foundDamage();
    return { ...await describeBackup(store, vaultId, backupId), check };
  });
}

export async function recoverToNewFolder(vaultId: string, backupId: string): Promise<NoteRecoveryDTO> {
  assertNotHeld();
  assertBackupId(backupId);
  const { base, store } = await openBackupContext(vaultId);
  return runAlone("recovery", backupId, onProgress => recoverBackup(base, store, vaultId, backupId, onProgress, foundDamage));
}

async function hasBackupFrom(day: string, store: string, vaultId: string, onProgress: ReportProgress): Promise<boolean> {
  for (const id of await listBackupIds(store)) {
    if (localDay(new Date(timeOfId(id))) !== day) continue;
    if (needsRecheck) {
      const { check } = await checkBackup(store, vaultId, id, onProgress);
      if (check.result === "verified") return true;
    } else if (countsForDay(await describeBackup(store, vaultId, id))) return true;
  }
  return false;
}

/**
 * Called after the app wrote to the vault. Starts the day's backup when there is none yet, and marks
 * it as running before it returns. It never throws and its caller never waits for it.
 */
export function startDailyBackup(): void {
  if (!isBackupConfigured()) return;
  if (heldFor !== null) {
    dailyWaiting = true;
    return;
  }
  if (running) {
    dailyWaiting = running.kind !== "daily";
    return;
  }
  const now = new Date();
  const today = dayKey(now);
  if (dailyDone === today) return;
  if (dailyFailure && Date.now() - dailyFailure.failedAt < DAILY_RETRY_MS) return;
  runAlone("daily", null, async onProgress => {
    const context = await resolveBackupContext();
    if (context.vaultId === null) throw new HttpError(503, VAULT_UNAVAILABLE);
    const ready = await openBackupContext(context.vaultId);
    if (await hasBackupFrom(localDay(now), ready.store, ready.vaultId, onProgress)) markDayCovered(today);
    else await backUp(ready, "daily", onProgress);
  }).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "The daily backup failed";
    console.error(`Notes backup: the daily backup failed. ${message}`);
    dailyFailure = { failedAt: Date.now(), message };
  });
}
