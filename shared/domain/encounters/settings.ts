/**
 * System-agnostic settings machinery. A game system declares its settings as a two-level schema
 * (group → setting); types, validation, defaults and merging are all derived from that schema.
 */

export type SettingDefinition = { label: string; help: string } & (
  | { type: "enum"; values: readonly string[]; defaultValue: string; valueLabels?: Readonly<Record<string, string>> }
  | { type: "boolean"; defaultValue: boolean }
  | { type: "count"; min: number; max: number; defaultValue: number }
);

export type SettingsSchema = Record<string, Record<string, SettingDefinition>>;

type SettingValue<D> =
  D extends { type: "enum"; values: readonly (infer V)[] } ? V :
  D extends { type: "boolean" } ? boolean :
  D extends { type: "count" } ? number :
  never;

/** Every setting present, with defaults filled in. */
export type ResolvedSettings<S extends SettingsSchema> = {
  [G in keyof S]: { [K in keyof S[G]]: SettingValue<S[G][K]> };
};

/** Any subset of settings, as sent in a write or stored sparsely. */
export type SettingsPatch<S extends SettingsSchema> = {
  [G in keyof S]?: { [K in keyof S[G]]?: SettingValue<S[G][K]> };
};

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidValue(definition: SettingDefinition, value: unknown): boolean {
  switch (definition.type) {
    case "boolean": return typeof value === "boolean";
    case "count": return Number.isInteger(value) && (value as number) >= definition.min && (value as number) <= definition.max;
    case "enum": return typeof value === "string" && definition.values.includes(value);
  }
}

const expected = (definition: SettingDefinition): string => definition.type === "boolean" ? "a boolean"
  : definition.type === "count" ? `a whole number from ${definition.min} to ${definition.max}` : `one of ${definition.values.join(", ")}`;

/** Throws on unknown groups or settings and on values the schema does not allow. */
export function validateSettingsPatch<S extends SettingsSchema>(schema: S, value: unknown): SettingsPatch<S> {
  if (!isPlainObject(value)) throw new Error("Settings must be an object");
  for (const [group, settings] of Object.entries(value)) {
    if (!Object.hasOwn(schema, group)) throw new Error(`Unsupported settings group "${group}"`);
    if (!isPlainObject(settings)) throw new Error(`Settings group "${group}" must be an object`);
    const groupSchema = schema[group];
    for (const [key, setting] of Object.entries(settings)) {
      const definition = groupSchema[key];
      if (!definition) throw new Error(`Unsupported setting "${group}.${key}"`);
      if (!isValidValue(definition, setting)) {
        throw new Error(`${group}.${key} must be ${expected(definition)}`);
      }
    }
  }
  return value as SettingsPatch<S>;
}

/** Reads stored settings leniently: missing or invalid values fall back to their defaults. */
export function resolveSettings<S extends SettingsSchema>(schema: S, value: unknown): ResolvedSettings<S> {
  const stored = isPlainObject(value) ? value : {};
  const resolved: Record<string, Record<string, unknown>> = {};
  for (const [group, groupSchema] of Object.entries(schema)) {
    const storedGroup = isPlainObject(stored[group]) ? stored[group] : {};
    resolved[group] = {};
    for (const [key, definition] of Object.entries(groupSchema)) {
      resolved[group][key] = isValidValue(definition, storedGroup[key]) ? storedGroup[key] : definition.defaultValue;
    }
  }
  return resolved as ResolvedSettings<S>;
}

/** The stored leaves the schema defines with valid values, still sparse: nothing else is kept. */
export function readKnownSettings<S extends SettingsSchema>(schema: S, value: unknown): SettingsPatch<S> {
  const stored = isPlainObject(value) ? value : {};
  const known: Record<string, Record<string, unknown>> = {};
  for (const [group, groupSchema] of Object.entries(schema)) {
    const storedGroup = stored[group];
    if (!isPlainObject(storedGroup)) continue;
    for (const [key, definition] of Object.entries(groupSchema)) {
      if (key in storedGroup && isValidValue(definition, storedGroup[key])) {
        known[group] = { ...known[group], [key]: storedGroup[key] };
      }
    }
  }
  return known as SettingsPatch<S>;
}

/** Merges per setting: provided values win, siblings and unknown stored keys are kept. */
export function mergeSettings<T extends object>(current: T, patch: { [G in keyof T]?: Partial<T[G]> }): T {
  const merged = { ...current } as Record<string, unknown>;
  for (const [group, settings] of Object.entries(patch)) {
    const existing = merged[group];
    merged[group] = { ...(isPlainObject(existing) ? existing : {}), ...(isPlainObject(settings) ? settings : {}) };
  }
  return merged as T;
}
