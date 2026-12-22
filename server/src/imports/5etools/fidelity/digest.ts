import { createHash } from "node:crypto";

export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export const digest = (value: unknown, length = 8): string => sha256(typeof value === "string" ? value : JSON.stringify(value) ?? "").slice(0, length);
export const tsvCell = (value: unknown): string => String(value ?? "").replace(/[\t\n\r]+/g, " ");

export function groupBy<T>(values: Iterable<T>, key: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const group = groups.get(key(value));
    if (group) group.push(value);
    else groups.set(key(value), [value]);
  }
  return groups;
}
