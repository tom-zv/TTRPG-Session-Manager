/**
 * The invitation link: the login page with the code behind `#`, which a browser sends to no server.
 */
const AUTH_PATH = "/login";
const PARAMETER = "invitation";
const STORAGE_KEY = "ttrpg.invitation";

export const invitationLink = (address: string, code: string): string =>
  `${address}${AUTH_PATH}#${PARAMETER}=${code}`;

/** The code in the address's `#…` part, or null. */
export const invitationIn = (hash: string): string | null =>
  new URLSearchParams(hash.replace(/^#/, "")).get(PARAMETER) || null;

/** Whether a link with this address opens only on the computer it was made on. */
export const isOnlyThisComputer = (address: string): boolean =>
  /^(localhost|.+\.localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/.test(new URL(address).hostname);

// When the browser blocks tab storage too, the open form still has the invitation.
export function storedInvitation(): string | null {
  try { return sessionStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export function storeInvitation(code: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, code);
  } catch {
    // A failed replacement may leave the previous link available on reload.
    forgetInvitation();
  }
}

export function forgetInvitation(): void {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Storage is blocked. */ }
}
