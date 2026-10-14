/** Drops a leading track number such as "1. ", "01. " or "02 - " from a file name. */
export function removeTrackNumberPrefix(name: string): string {
  return name.replace(/^\d+(?:\.\s*|\s+-\s+)/, "");
}
