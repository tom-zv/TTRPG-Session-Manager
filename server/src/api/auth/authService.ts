import authModel from "./authModel.js";
import userModel from "../users/userModel.js";
import * as argon2 from "argon2";
import crypto from 'crypto';
import { corePool, withTransaction } from "src/db.js";
import { disconnectUserSockets } from "src/socket/index.js";
import { HttpError, NotFoundError, UnauthorizedError, ValidationError } from "../HttpErrors.js";
import { UserSessionDB } from "./types.js";
import usersModel from "../users/userModel.js";
import { UserDB } from "../users/types.js";


export async function registerUser(UserData: {
    username: string,
    password: string,
    email: string,
    isGM: boolean,
}) : Promise<UserDB>{
    
    const user = await usersModel.getUserByUsername(UserData.username);

    if (user) throw new ValidationError(`User name ${UserData.username} already exists`);

    const password_hash = await argon2.hash(UserData.password);

    const insertId = await usersModel.insertUserRecord(UserData.username, password_hash, UserData.email, UserData.isGM);

    if (!insertId) {
        throw new Error("Failed to register user");
    }

    const createdUser = await usersModel.getUserById(insertId);
    if (!createdUser) {
        throw new Error("Failed to retrieve created user");
    }
    
    return createdUser;
}

export async function login(username: string, password: string): Promise<UserSessionDB> {
  const userDb = await userModel.getUserByUsername(username);
  
  if (!userDb) {
    throw new UnauthorizedError("Incorrect username or password");
  }

  const isPasswordValid = await argon2.verify(userDb.password_hash, password);

  if (!isPasswordValid) {
    throw new UnauthorizedError("Incorrect username or password");
  }

  // Generate a random token
  const token = crypto.randomBytes(32).toString('hex');
  
  // Set expiration date to 10 years from now (effectively indefinite)
  const expiresAt = new Date();
  expiresAt.setFullYear(expiresAt.getFullYear() + 10);
  
  const affectedRows = await authModel.createSession(token, userDb.id, expiresAt);

  if (affectedRows !== 1) {
    throw new Error("Failed to create session");
  }
  
  const sessionDb = await authModel.getSessionByToken(token);
  await userModel.updateLastLogin(userDb.id);

  return {sessionDb, userDb}
}

export async function logout(token: string): Promise<void>{
  const session = await authModel.getSessionByToken(token);

  if (!session) {
    throw new NotFoundError("Session not found");
  }

  await authModel.deleteSession(token);
  
}

/** Changes the user's own password and signs out their other devices; `keptToken` stays signed in. */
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
  });
  disconnectUserSockets(userId, keptToken);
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
  login,
  logout,
  changePassword,
  resetPlayerPassword
};