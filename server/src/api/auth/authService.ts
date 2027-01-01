import authModel from "./authModel.js";
import userModel from "../users/userModel.js";
import * as argon2 from "argon2";
import crypto from 'crypto';
import { corePool, isDuplicateEntryError, withTransaction, type SqlExecutor } from "src/db.js";
import { announceAiLock, disconnectUserSockets } from "src/socket/index.js";
import { HttpError, NotFoundError, UnauthorizedError, ValidationError } from "../HttpErrors.js";
import { UserSessionDB } from "./types.js";
import { beginLogin, beginRegistration, rememberAddress } from "./loginGuard.js";
import { redeemInvitation, requireInvitation } from "./invitations.js";
import { sessionEnd } from "./sessions.js";
import aiLockModel from "../ai/lock/aiLockModel.js";
import usersModel from "../users/userModel.js";
import { UserDB } from "../users/types.js";


interface NewAccount {
  username: string;
  password: string;
  email: string;
}

/** An account made by a script or a test, a GM's too. It asks for no invitation, so no HTTP request may lead here. */
export async function registerUser({ isGM, ...account }: NewAccount & { isGM: boolean }): Promise<UserDB> {
  await refuseTakenName(account.username);
  return insertUser(corePool, account, await argon2.hash(account.password), isGM);
}

/** Makes a player with a GM's invitation, as a member of its campaign. `address` is counted by the login guard. */
export async function registerInvitedPlayer(account: NewAccount, code: unknown, address: string): Promise<UserDB> {
  // Before the name, about which a stranger learns nothing, and before the slow hash.
  const invitation = await requireInvitation(code);
  const takeBack = beginRegistration(address);
  try {
    await refuseTakenName(account.username);
    const passwordHash = await argon2.hash(account.password);
    return await withTransaction(corePool, db =>
      redeemInvitation(db, invitation, () => insertUser(db, account, passwordHash, false)));
  } catch (error) {
    takeBack();
    throw error;
  }
}

const nameTaken = (username: string) => new ValidationError(`User name ${username} already exists`);

async function refuseTakenName(username: string): Promise<void> {
  if (await usersModel.getUserByUsername(username)) throw nameTaken(username);
}

async function insertUser(db: SqlExecutor, { username, email }: NewAccount, passwordHash: string, isGM: boolean): Promise<UserDB> {
  let id: number;
  try {
    id = await usersModel.insertUserRecord(username, passwordHash, email, isGM, db);
  } catch (error) {
    // Somebody took the name since it was looked up.
    if (isDuplicateEntryError(error)) throw nameTaken(username);
    throw error;
  }
  const user = await usersModel.getUserById(id, db);
  if (!user) throw new Error("Failed to retrieve created user");
  return user;
}

/** Signs in from `address`, which the login guard counts. Without one (scripts, fixtures) nothing is counted. */
export async function login(username: string, password: string, address?: string): Promise<UserSessionDB> {
  const attempt = address === undefined ? undefined : beginLogin(address);
  try {
    const session = await openSession(username, password, attempt?.forAccount);
    attempt?.notWrong();
    if (address !== undefined) rememberAddress(session.userDb.id, address);
    return session;
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) attempt?.notWrong();
    throw error;
  }
}

let nobodysHash: Promise<string> | undefined;

/** One hash for every unknown name, as costly as a real account's. Made before the server listens, so no sign-in pays for it. */
export function prepareSignIn(): Promise<string> {
  nobodysHash ??= argon2.hash(crypto.randomBytes(32)).catch((error: unknown) => {
    nobodysHash = undefined;
    throw error;
  });
  return nobodysHash;
}

/** Takes as long as checking a real account's password, so the time of a refusal does not tell that the name is unknown. */
async function verifyNobody(password: string): Promise<void> {
  await argon2.verify(await prepareSignIn(), password);
}

/** `admit` may refuse the account before the slow password check. */
async function openSession(username: string, password: string, admit?: (userId: number) => void): Promise<UserSessionDB> {
  const userDb = await userModel.getUserByUsername(username);
  
  if (!userDb) {
    await verifyNobody(password);
    throw new UnauthorizedError("Incorrect username or password");
  }

  admit?.(userDb.id);
  const isPasswordValid = await argon2.verify(userDb.password_hash, password);

  if (!isPasswordValid) {
    throw new UnauthorizedError("Incorrect username or password");
  }

  // Generate a random token
  const token = crypto.randomBytes(32).toString('hex');

  return withTransaction(corePool, async db => {
    // Locked so a password change or reset that committed after verification is not bypassed.
    const lockedUser = await userModel.lockUserById(db, userDb.id);
    if (!lockedUser || lockedUser.password_hash !== userDb.password_hash) {
      throw new UnauthorizedError("Incorrect username or password");
    }

    const affectedRows = await authModel.createSession(token, lockedUser.id, sessionEnd(Boolean(lockedUser.is_gm)), db);
    if (affectedRows !== 1) {
      throw new Error("Failed to create session");
    }

    const sessionDb = await authModel.getSessionByToken(token, db);
    if (!sessionDb) {
      throw new Error("Failed to retrieve created session");
    }
    await userModel.updateLastLogin(lockedUser.id, db);

    return { sessionDb, userDb: lockedUser };
  });
}

export async function logout(token: string): Promise<void>{
  const session = await authModel.getSessionByToken(token);

  if (!session) {
    throw new NotFoundError("Session not found");
  }

  // Its AI unlock goes with the session.
  await authModel.deleteSession(token);
  await announceAiLock(session.user_id);
}

/** Changes the user's own password and signs out their other devices; `keptToken` stays signed in, with AI locked. */
export async function changePassword(
  userId: number, keptToken: string, currentPassword: string, newPassword: string,
): Promise<void> {
  const newHash = await argon2.hash(newPassword);
  await withTransaction(corePool, async db => {
    // Locked, so a reset by the GM and this change never both accept the same old password.
    const user = await usersModel.lockUserById(db, userId);
    if (!user) throw new NotFoundError("User not found");
    if (!(await argon2.verify(user.password_hash, currentPassword))) {
      throw new ValidationError("Current password is incorrect");
    }
    await usersModel.updatePasswordHash(db, userId, newHash);
    await authModel.deleteUserSessions(db, userId, keptToken);
    await aiLockModel.deleteUserUnlocks(db, userId);
  });
  disconnectUserSockets(userId, keptToken);
  await announceAiLock(userId);
}

// No 0/o, 1/l or i: a GM reads the password out or copies it by hand.
const TEMPORARY_PASSWORD_CHARACTERS = "abcdefghjkmnpqrstuvwxyz23456789";

function generateTemporaryPassword(): string {
  const group = () => Array.from({ length: 4 },
    () => TEMPORARY_PASSWORD_CHARACTERS[crypto.randomInt(TEMPORARY_PASSWORD_CHARACTERS.length)]).join("");
  return [group(), group(), group()].join("-");
}

/**
 * Replaces a player's password with a generated one and ends all their sessions. Only its hash is
 * stored, so the returned password cannot be read again. A GM account is refused.
 */
export async function resetPlayerPassword(userId: number): Promise<string> {
  const temporaryPassword = generateTemporaryPassword();
  const newHash = await argon2.hash(temporaryPassword);
  await withTransaction(corePool, async db => {
    const user = await usersModel.lockUserById(db, userId);
    if (!user) throw new NotFoundError("User not found");
    if (user.is_gm) throw new HttpError(403, "A GM's password cannot be reset");
    await usersModel.updatePasswordHash(db, userId, newHash);
    await authModel.deleteUserSessions(db, userId);
  });
  disconnectUserSockets(userId);
  return temporaryPassword;
}

export default {
  registerUser,
  registerInvitedPlayer,
  login,
  logout,
  changePassword,
  resetPlayerPassword
};