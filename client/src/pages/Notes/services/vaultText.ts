/** Amounts, times and sizes as the vault's dialogs write them. */
import type { NoteOperationLinkDTO } from "shared/DTO/notes/types.js";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export const formatTime = (iso: string) => dateTime.format(new Date(iso));

export const count = (amount: number, one: string, many = one + "s") => `${amount.toLocaleString()} ${amount === 1 ? one : many}`;

export function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: unit > 0 && value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** "Used in 2 notes", with a canvas counted apart: it cannot be opened here. */
export function usesText(uses: readonly NoteOperationLinkDTO[]): string {
  const paths = [...new Set(uses.map(use => use.path))];
  const notes = paths.filter(path => path.endsWith(".md")).length;
  const canvases = paths.length - notes;
  return `Used in ${[notes > 0 && count(notes, "note"), canvases > 0 && count(canvases, "canvas", "canvases")].filter(Boolean).join(" and ")}`;
}
