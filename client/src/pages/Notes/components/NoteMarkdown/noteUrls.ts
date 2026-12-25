import { passageHash } from "shared/domain/notes/linkTarget.js";

export const NOTE_PREFIX = "/notes?note=";
export const ASSET_PREFIX = "/api/notes/asset?";
/** A link that could mean several notes. Its address is never followed; the reader asks. */
export const CHOOSE_PREFIX = "ttrpg-choose:?";
/** A link to a note that does not exist. Its address is never followed; the reader offers to create it. */
export const CREATE_PREFIX = "ttrpg-create:?";
/** An embed of one note. It is shown in place where it stands alone, else it is a note link. */
export const EMBED_PREFIX = "ttrpg-embed:?";
/** A link to a PDF. Its address is never followed; the page opens the document over the note. */
export const PDF_PREFIX = "ttrpg-pdf:?";

// `encodeURIComponent` leaves parentheses alone, and they would end a Markdown link destination.
function encodePath(path: string): string {
  return encodeURIComponent(path).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export const assetUrl = (path: string) => ASSET_PREFIX + "path=" + encodePath(path);
export const noteUrl = (path: string, fragment?: string) =>
  NOTE_PREFIX + encodePath(path) + (fragment ? passageHash(fragment) : "");
export const chooseUrl = (candidates: string[], fragment?: string) =>
  CHOOSE_PREFIX + candidates.map(path => "note=" + encodePath(path)).join("&") + (fragment ? passageHash(fragment) : "");
export const createUrl = (target: string, embed: boolean) =>
  CREATE_PREFIX + "name=" + encodePath(target) + (embed ? "&embed=1" : "");
export const embedUrl = (path: string, fragment?: string) =>
  EMBED_PREFIX + "note=" + encodePath(path) + (fragment ? passageHash(fragment) : "");
export const pdfUrl = (candidates: string[], page: number | null) =>
  PDF_PREFIX + [...(page === null ? [] : [`page=${page}`]), ...candidates.map(path => "path=" + encodePath(path))].join("&");
