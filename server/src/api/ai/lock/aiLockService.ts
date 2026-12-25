import { randomBytes } from "node:crypto";
import * as argon2 from "argon2";
import type { AiDeviceDTO, AiLockDTO, AiRefusalDetails, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import { AI_PASSWORD_MIN_LENGTH, AI_STEP_MESSAGES, type AiStep } from "shared/domain/ai/lock.js";
import { resolveAiEnabled } from "shared/domain/users/preferences.js";
import { HttpError, NotFoundError, TooManyRequestsError, ValidationError } from "src/api/HttpErrors.js";
import type { UserDB } from "src/api/users/types.js";
import userModel from "src/api/users/userModel.js";
import { corePool, withTransaction, type SqlExecutor } from "src/db.js";
import { announceAiLock } from "src/socket/index.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import aiLockModel from "./aiLockModel.js";
import { deviceToDto } from "./aiLockTransformer.js";
import { deviceLabel, hashDeviceSecret, readDeviceSecret, withDeviceSecret } from "./deviceCookie.js";
import { matchCode } from "./totp.js";
import type { AiDeviceDB } from "./types.js";
import { isAllowedWayIn, type WayIn } from "./wayIn.js";

const MINUTE_MS = 60_000;
const UNLOCK_MS = 12 * 60 * MINUTE_MS;
const TRUST_MS = 30 * 24 * 60 * MINUTE_MS;
const TRIES = 5;
const FIRST_CLOSURE_MS = 15 * MINUTE_MS;
const LONGEST_CLOSURE_MS = 24 * 60 * MINUTE_MS;

/** A signed-in GM's request or socket. `user` and the session were read just now, not when a socket connected. */
export interface AiCaller extends WayIn {
  user: UserDB;
  sessionToken: string;
}

const isEnabled = (user: UserDB): boolean => resolveAiEnabled(readJsonObjectColumn(user.preferences));

const refusal = (step: AiStep): HttpError =>
  new HttpError(403, AI_STEP_MESSAGES[step], { aiStep: step } satisfies AiRefusalDetails);

async function findCallerDevice({ user, headers }: AiCaller, db: SqlExecutor = corePool) {
  const secret = readDeviceSecret(headers, user.id);
  return secret ? aiLockModel.findDevice(db, user.id, hashDeviceSecret(secret), new Date()) : null;
}

interface LockState {
  lock: AiLockDTO;
  device: AiDeviceDB | null;
}

/**
 * What the caller may do. The unlock counts only with the cookie of the device it was made on, so a
 * session token copied to another browser does not carry it along.
 */
async function readState(caller: AiCaller): Promise<LockState> {
  const shut = (step: AiStep): LockState =>
    ({ lock: { step, knownDevice: false, unlockedUntil: null, closedUntil: null }, device: null });
  if (!isAllowedWayIn(caller)) return shut("elsewhere");
  if (!isEnabled(caller.user)) return shut("off");
  const lock = await aiLockModel.findLock(corePool, caller.user.id);
  if (!lock) return shut("notSetUp");

  const device = await findCallerDevice(caller);
  const unlock = device && await aiLockModel.findUnlock(corePool, caller.sessionToken);
  const now = new Date();
  const unlockedUntil = unlock && unlock.device_id === device.id && unlock.unlocked_until > now ? unlock.unlocked_until : null;
  const closedUntil = (device ?? lock).closed_until;
  return {
    device,
    lock: {
      step: unlockedUntil ? null : "locked",
      knownDevice: device !== null,
      unlockedUntil: unlockedUntil?.toISOString() ?? null,
      closedUntil: closedUntil && closedUntil > now ? closedUntil.toISOString() : null,
    },
  };
}

const readLock = async (caller: AiCaller): Promise<AiLockDTO> => (await readState(caller)).lock;

/** Throws the 403 that says what is missing, unless the AI is open to the caller. */
async function assertOpen(caller: AiCaller): Promise<void> {
  if (!caller.user.is_gm) throw new HttpError(403, "Only GMs can do this");
  const { step } = await readLock(caller);
  if (step) throw refusal(step);
}

/**
 * Throws unless the caller may change what the GM's agents are told to do. Without a lock no agent runs.
 *
 * The switch does not matter: it needs no password, so a stolen sign-in could turn AI off, leave an
 * order for the next chat and turn it on again.
 */
async function assertMayInstruct(caller: AiCaller): Promise<void> {
  if (!await aiLockModel.findLock(corePool, caller.user.id)) return;
  const { step } = await readLock(caller);
  if (!step) return;
  const how = { elsewhere: AI_STEP_MESSAGES.elsewhere, off: "Switch AI on and unlock it first", notSetUp: "", locked: "Unlock AI first" }[step];
  throw new HttpError(403, `This would change what your AI agents are told to do. ${how}.`, { aiStep: step } satisfies AiRefusalDetails);
}

/** How long trying is closed after this many wrong tries in a row: 15 minutes after five, then twice as long after each five more. */
function closureAfter(failedTries: number): Date | null {
  if (failedTries % TRIES !== 0) return null;
  return new Date(Date.now() + Math.min(FIRST_CLOSURE_MS * 2 ** (failedTries / TRIES - 1), LONGEST_CLOSURE_MS));
}

export interface NewDevice {
  secret: string;
  trustedUntil: Date;
}

/**
 * Unlocks the AI for the caller's session: the password on a trusted device, the password and a code
 * on any other, which is then trusted and gets a secret of its own.
 *
 * The lock row is held throughout. Of many guesses at once each sees the count the one before left,
 * and only one can use a code.
 */
async function unlock(caller: AiCaller, { password, code }: AiUnlockRequestDTO): Promise<{ lock: AiLockDTO; newDevice: NewDevice | null }> {
  if (!isAllowedWayIn(caller)) throw refusal("elsewhere");
  const userId = caller.user.id;

  const result = await withTransaction(corePool, async db => {
    // The account first, like a password change and the switch: neither can slip between check and unlock.
    const user = await userModel.lockUserById(db, userId);
    if (!user?.is_gm) throw new HttpError(403, "Only GMs can do this");
    if (!isEnabled(user)) throw refusal("off");
    const lock = await aiLockModel.holdLock(db, userId);
    if (!lock) throw refusal("notSetUp");

    const device = await findCallerDevice(caller, db);
    const tries = device ?? lock;
    const wait = (tries.closed_until?.getTime() ?? 0) - Date.now();
    if (wait > 0) {
      const minutes = Math.ceil(wait / MINUTE_MS);
      throw new TooManyRequestsError(
        `Too many wrong tries. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, Math.ceil(wait / 1000));
    }
    // Says nothing about the password, so it is no try.
    if (!device && !code?.trim()) throw new ValidationError("This browser is new. Enter the code from your authenticator app too.");

    // Both are always checked, so neither the answer nor its time says which one was wrong.
    const passwordRight = await argon2.verify(lock.password_hash, password);
    const step = device ? null : matchCode(lock.code_secret, code ?? "", lock.last_code_step);
    if (!passwordRight || (!device && step === null)) {
      const failed = tries.failed_tries + 1;
      await aiLockModel.setTries(db, userId, device?.id ?? null, failed, closureAfter(failed));
      return "wrong" as const;
    }

    const now = new Date();
    await aiLockModel.setTries(db, userId, device?.id ?? null, 0, null);
    if (step !== null) await aiLockModel.setLastCodeStep(db, userId, step);
    await aiLockModel.deleteEndedDevices(db, userId, now);
    if (device) {
      await aiLockModel.touchDevice(db, device.id, now);
      await aiLockModel.putUnlock(db, caller.sessionToken, device.id, unlockEnd(device.trusted_until));
      return null;
    }
    const added: NewDevice = { secret: randomBytes(32).toString("base64url"), trustedUntil: new Date(now.getTime() + TRUST_MS) };
    const deviceId = await aiLockModel.insertDevice(db, {
      userId, secretHash: hashDeviceSecret(added.secret), label: deviceLabel(caller.headers["user-agent"]), now, trustedUntil: added.trustedUntil,
    });
    await aiLockModel.putUnlock(db, caller.sessionToken, deviceId, unlockEnd(added.trustedUntil));
    return added;
  });

  // Thrown out here: inside, it would roll the count back.
  if (result === "wrong") throw new ValidationError("That is not right. Check what you entered and try again.");
  await announceAiLock(userId);
  // The browser gets its cookie with this very answer.
  const headers = result ? withDeviceSecret(caller.headers, userId, result.secret) : caller.headers;
  return { lock: await readLock({ ...caller, headers }), newDevice: result };
}

const unlockEnd = (trustedUntil: Date): Date => new Date(Math.min(Date.now() + UNLOCK_MS, trustedUntil.getTime()));

async function lockNow({ user, sessionToken }: AiCaller): Promise<void> {
  await aiLockModel.deleteUnlock(corePool, sessionToken);
  await announceAiLock(user.id);
}

async function listDevices(caller: AiCaller): Promise<AiDeviceDTO[]> {
  const current = await findCallerDevice(caller);
  const devices = await aiLockModel.listDevices(corePool, caller.user.id, new Date());
  return devices.map(device => deviceToDto(device, current?.id ?? null));
}

/** Ends the trust in a device and every unlock made on it. Answers whether it was the caller's own. */
async function removeDevice(caller: AiCaller, deviceId: number): Promise<boolean> {
  const current = await findCallerDevice(caller);
  if (!await aiLockModel.deleteDevice(corePool, caller.user.id, deviceId)) throw new NotFoundError("Device not found");
  await announceAiLock(caller.user.id);
  return current?.id === deviceId;
}

/** Why this cannot be the AI password, or null. */
async function passwordProblem(user: UserDB, password: string): Promise<string | null> {
  if (password.length < AI_PASSWORD_MIN_LENGTH) return `Use at least ${AI_PASSWORD_MIN_LENGTH} characters.`;
  // Signing in drops spaces at the ends.
  if (await argon2.verify(user.password_hash, password.trim())) return "This is the password you sign in with. Use another one.";
  return null;
}

/** Sets up the lock once a code shows that the authenticator app has the secret; false when the code is wrong. */
async function setUp(user: UserDB, password: string, codeSecret: Buffer, code: string): Promise<boolean> {
  const problem = await passwordProblem(user, password);
  if (problem) throw new ValidationError(problem);
  const step = matchCode(codeSecret, code, 0);
  if (step === null) return false;
  const password_hash = await argon2.hash(password);
  await aiLockModel.insertLock(corePool, { user_id: user.id, password_hash, code_secret: codeSecret, last_code_step: step });
  return true;
}

/** Removes the lock with every device and unlock. AI is then shut until it is set up again. */
const reset = (userId: number): Promise<boolean> => aiLockModel.deleteLock(corePool, userId);

async function describe(userId: number): Promise<{ closedUntil: Date | null; devices: AiDeviceDB[] } | null> {
  const lock = await aiLockModel.findLock(corePool, userId);
  if (!lock) return null;
  const now = new Date();
  return {
    closedUntil: lock.closed_until && lock.closed_until > now ? lock.closed_until : null,
    devices: await aiLockModel.listDevices(corePool, userId, now),
  };
}

export default { readLock, assertOpen, assertMayInstruct, unlock, lockNow, listDevices, removeDevice, passwordProblem, setUp, reset, describe };
