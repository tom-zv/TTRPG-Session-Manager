import type { WriteIssue } from "./writeValidation.js";

/** Small checks for JSON that a person or a client wrote. Each reports every problem by its path. */
export type Check = (value: unknown, path: string) => WriteIssue[];
type Fields = Record<string, unknown>;

/** The biggest number a field takes unless it says another. */
export const MAX_WHOLE = 9999;
export const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
export const at = (path: string, key: string | number) => path ? `${path}.${key}` : String(key);
export const when = (ok: boolean, path: string, message: string): WriteIssue[] => ok ? [] : [{ path, message }];

export const optional = (check: Check): Check => (value, path) => value === undefined ? [] : check(value, path);
export const nullable = (check: Check): Check => (value, path) => value === null ? [] : check(value, path);
export const oneOf = (...values: readonly unknown[]): Check => (value, path) =>
  when(values.includes(value), path, `Expected one of: ${values.join(", ")}.`);
export const whole = (min: number, max = MAX_WHOLE): Check => (value, path) =>
  when(typeof value === "number" && Number.isInteger(value) && value >= min && value <= max, path,
    `Expected a whole number from ${min} to ${max}.`);
export const list = (check: Check, min: number, max: number = 20): Check => (value, path) =>
  !Array.isArray(value) || value.length < min || value.length > max
    ? [{ path, message: Array.isArray(value) && value.length < min ? "Choose at least one." : `Expected ${min} to ${max} entries.` }]
    : Array.from(value as unknown[], (entry, index) => check(entry, at(path, index))).flat();
/** Every field is named, and a field that is not named is refused. */
export const object = (fields: Record<string, Check>, rule?: (value: Fields, path: string) => WriteIssue[]): Check => (value, path) => {
  if (!isRecord(value)) return [{ path, message: "Expected an object." }];
  const issues = [
    ...Object.keys(value).filter(key => !Object.hasOwn(fields, key)).map(key => ({ path: at(path, key), message: "Unknown field." })),
    ...Object.entries(fields).flatMap(([key, check]) => check(value[key], at(path, key))),
  ];
  return issues.length > 0 ? issues : rule?.(value, path) ?? [];
};
/** The fields that go with each value of `key`. */
export const variants = (key: string, shapes: Record<string, Check>): Check => (value, path) => {
  if (!isRecord(value)) return [{ path, message: "Expected an object." }];
  const name = value[key];
  return typeof name === "string" && Object.hasOwn(shapes, name)
    ? shapes[name](value, path)
    : [{ path: at(path, key), message: `Expected one of: ${Object.keys(shapes).join(", ")}.` }];
};
