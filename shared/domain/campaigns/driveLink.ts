/**
 * A campaign's optional shared Google Drive folder. The app stores and shows the link only; Drive
 * decides who can open the folder. Accepted: an HTTPS link to a folder on drive.google.com, with or
 * without an account segment (`/drive/u/0/folders/…`). Query parameters such as `usp=sharing` or a
 * `resourcekey` are kept as entered.
 */

export const DRIVE_URL_MAX_LENGTH = 2048;

const FOLDER_PATH = /^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]+\/?$/;

/** Why the text is not an accepted Drive folder link, or null when it is. */
export function driveFolderUrlProblem(value: string): string | null {
  if (value.length > DRIVE_URL_MAX_LENGTH) return `The Drive link is limited to ${DRIVE_URL_MAX_LENGTH} characters`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a Google Drive folder link";
  }
  if (url.protocol !== "https:") return "The Drive link must start with https://";
  if (url.hostname !== "drive.google.com" || url.username || url.password || url.port) {
    return "The link must be on drive.google.com";
  }
  if (!FOLDER_PATH.test(url.pathname)) return "The link must open a Drive folder (…/drive/folders/…)";
  return null;
}
