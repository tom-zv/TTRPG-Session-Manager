/** The text of a JSON value, whatever the order of its keys (MySQL JSON columns reorder them). Undefined members are left out. */
export function canonicalJson(json: unknown): string {
  const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([key, entry]) => [key, canonical(entry)]))
      : value;
  return JSON.stringify(canonical(json));
}

/** Structural equality of JSON values. */
export const sameJson = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
