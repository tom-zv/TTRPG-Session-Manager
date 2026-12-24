import * as userModel from "./userModel.js";
import type { UserPreferences, UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { HttpError } from "../HttpErrors.js";
import type { UserDB } from "./types.js";

async function getUserById(id: number) {
  return userModel.getUserById(id);
}

type Viewer = Pick<UserDB, "id" | "is_gm">;

function ownPreferences(user: Viewer, stored: UserPreferences): UserPreferences {
  if (user.is_gm) return stored;
  const visible = { ...stored };
  delete visible.encounterDefaults;
  delete visible.playViews;
  return visible;
}

async function getPreferences(user: Viewer) {
  return ownPreferences(user, await userModel.getPreferences(user.id));
}

async function patchPreferences(user: Viewer, patch: UserPreferencesPatch) {
  if (!user.is_gm && Object.keys(patch).some(key => key !== "feedback")) {
    throw new HttpError(403, "Only GMs can change these preferences");
  }
  return ownPreferences(user, await userModel.patchPreferences(user.id, patch));
}

export default {
  getUserById,
  getPreferences,
  patchPreferences,
};
