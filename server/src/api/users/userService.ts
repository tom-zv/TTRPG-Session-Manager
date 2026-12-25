import * as userModel from "./userModel.js";
import type { UserPreferences, UserPreferencesPatch } from "shared/domain/users/preferences.js";
import type { SqlExecutor } from "src/db.js";
import { HttpError } from "../HttpErrors.js";
import type { UserDB } from "./types.js";
import aiLockModel from "../ai/lock/aiLockModel.js";
import { announceAiLock } from "src/socket/index.js";

async function getUserById(id: number) {
  return userModel.getUserById(id);
}

type Viewer = Pick<UserDB, "id" | "is_gm">;

function ownPreferences(user: Viewer, stored: UserPreferences): UserPreferences {
  if (user.is_gm) return stored;
  const visible = { ...stored };
  delete visible.encounterDefaults;
  delete visible.playViews;
  delete visible.ai;
  return visible;
}

async function getPreferences(user: Viewer) {
  return ownPreferences(user, await userModel.getPreferences(user.id));
}

async function patchPreferences(user: Viewer, patch: UserPreferencesPatch) {
  if (!user.is_gm && Object.keys(patch).some(key => key !== "feedback")) {
    throw new HttpError(403, "Only GMs can change these preferences");
  }
  // Switching AI off ends every unlock: switching it on again must ask for the password.
  const endUnlocks = patch.ai?.enabled === false
    ? (db: SqlExecutor) => aiLockModel.deleteUserUnlocks(db, user.id)
    : undefined;
  const preferences = ownPreferences(user, await userModel.patchPreferences(user.id, patch, endUnlocks));
  if (patch.ai) await announceAiLock(user.id);
  return preferences;
}

export default {
  getUserById,
  getPreferences,
  patchPreferences,
};
