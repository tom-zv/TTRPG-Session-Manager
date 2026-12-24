/** Structural equality of JSON values, ignoring key order (MySQL JSON columns reorder keys) and undefined members. */
export function sameJson(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([key, entry]) => [key, canonical(entry)]))
      : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
