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

// Kept for this tab, so a reload of the open form does not lose it.
export const storedInvitation = (): string | null => sessionStorage.getItem(STORAGE_KEY);
export const storeInvitation = (code: string): void => sessionStorage.setItem(STORAGE_KEY, code);
export const forgetInvitation = (): void => sessionStorage.removeItem(STORAGE_KEY);
