import type { UserPreferences } from "shared/domain/users/preferences.js";

/** GET and PATCH /api/users/me/preferences. Only a GM receives encounterDefaults. */
export interface UserPreferencesResponse {
  preferences: UserPreferences;
}

/** Longer ones do not fit the account's columns. */
export const ACCOUNT_LIMITS = { username: 32, email: 128 } as const;

/** POST /api/auth/register. The account becomes a player of the campaign the invitation is for. */
export type UserRegistrationDTO = {
    /** The code of the GM's invitation link. */
    invitation: string,
    username: string,
    password: string,
    email: string,
}

/** What a GM sees when picking a user, for example to assign a character to a player. */
export interface UserSummaryDTO {
  id: number;
  username: string;
  isGm: boolean;
}

export interface UserDTO {
  id: number;
  username: string;
  email?: string;
  isGm: boolean;
  createdAt: string;
  lastLogin: string; 
}
