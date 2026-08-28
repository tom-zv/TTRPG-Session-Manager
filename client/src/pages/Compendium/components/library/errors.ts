import { LibraryHttpError } from "../../api/libraryApi.js";

/** What a refused library write says; an "in use" refusal names how many records hold the code. */
export function libraryErrorText(error: unknown, action: string): string {
  if (error instanceof LibraryHttpError && error.status === 409 && error.count !== undefined) {
    return `${action}: used by ${error.count} record${error.count === 1 ? "" : "s"}. Change those first.`;
  }
  return error instanceof Error ? error.message : `${action} failed.`;
}
