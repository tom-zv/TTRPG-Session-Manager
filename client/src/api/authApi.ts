import { ChangePasswordDTO, LoginDTO } from "shared/DTO/auth/types.js";
import type { User, UserSession }  from "./types.js";
import { UserRegistrationDTO } from "shared/DTO/users/types.js";
import { readFailure, requestJson, send } from "./request.js";

const AUTH_API_URL = `/api/auth`;

const JSON_TYPE = { 'Content-Type': 'application/json' };

export async function login(credentials: LoginDTO, cookies: 'include' | 'omit' = 'include'): Promise<UserSession>{
  return requestJson<UserSession>(`${AUTH_API_URL}/login`, 'Login failed', {
    method: 'POST',
    credentials: cookies,
    headers: JSON_TYPE,
    body: JSON.stringify(credentials),
  });
}

export async function logout(token: string, cookies: 'include' | 'omit' = 'include') {
  const response = await send(`${AUTH_API_URL}/logout`, {
    method: 'POST',
    credentials: cookies,
    headers: { ...JSON_TYPE, 'Authorization': `Bearer ${token}` },
  });

  if (!response.ok) throw new Error((await readFailure(response, 'Logout failed')).message);

  return true;
}

/** The invitation cannot be used any more, whatever else was entered. */
export class InvitationRefusedError extends Error {}

/** Makes a player account with the code of a GM's invitation. */
export async function registerUser(userData: UserRegistrationDTO): Promise<User>{
  return requestJson<User>(`${AUTH_API_URL}/register`, 'Registration failed', {
    method: 'POST',
    headers: JSON_TYPE,
    credentials: 'same-origin',
    body: JSON.stringify(userData),
  }, async (response, fallback) => {
    const { message } = await readFailure(response, fallback);
    return response.status === 403 ? new InvitationRefusedError(message) : new Error(message);
  });
}

/** Changes the signed-in user's password. Their other devices are signed out; this one stays. */
export async function changePassword(input: ChangePasswordDTO): Promise<void> {
  await requestJson<void>(`${AUTH_API_URL}/password`, 'Failed to change the password', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

/** A server that takes the request and never answers counts as unreachable. */
const SESSION_CHECK_TIMEOUT_MS = 10_000;

export async function getCurrentUser(token: string) {
  const response = await send(`${AUTH_API_URL}/user-session`, {
    signal: AbortSignal.timeout(SESSION_CHECK_TIMEOUT_MS),
    headers: { 'Authorization': `Bearer ${token}` },
  });

  if (!response.ok) {
    if (response.status === 401) {
      return null; // Not authenticated
    }
    throw new Error((await readFailure(response, 'Failed to get current user')).message);
  }

  return response.json();
}
