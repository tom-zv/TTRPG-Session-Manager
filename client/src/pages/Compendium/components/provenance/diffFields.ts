/** One field that differs between a record as it is now and its official version. */
export type FieldChange = {
  /** Dotted path from the record's root, e.g. "details.damage.type". */
  path: string;
  /** The path as words, e.g. "Details › Damage › Type". */
  label: string;
  /** Lines of the value now; empty when the field is empty. */
  current: string[];
  /** Lines of the official value; empty when the field is empty. */
  official: string[];
};

export type DiffOptions = {
  /**
   * Top-level fields the official version may leave out although the record has them (an optional
   * write field). Restoring the official version clears them, so they count as changes.
   */
  optionalKeys?: readonly string[];
  /** A linked option's name, where it is known; otherwise a link reads "option 347". */
  optionName?: (id: number) => string | undefined;
};

/** How a linked option is named in a line. */
type Name = (id: unknown) => string;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Missing, null, an empty text and an empty list all mean "nothing here". */
const isEmpty = (value: unknown): boolean =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)
  || (isPlainObject(value) && Object.values(value).every(isEmpty));

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter(key => !isEmpty(value[key])).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

const sameValue = (left: unknown, right: unknown): boolean =>
  (isEmpty(left) && isEmpty(right)) || stable(left) === stable(right);

const humanize = (segment: string): string => {
  const words = segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const scalar = (value: unknown): string => (typeof value === "string" ? value : stable(value));

type TextEntry = Record<string, unknown> & { text: string };
/** An option's sections and prerequisites: lists of titled texts. */
const TEXT_ENTRY_KEYS = new Set(["title", "text", "requiresOptionIds", "requiresPendingKeys"]);
const isTextList = (value: unknown): value is TextEntry[] =>
  Array.isArray(value) && value.every(entry => isPlainObject(entry) && typeof entry.text === "string" && Object.keys(entry).every(key => TEXT_ENTRY_KEYS.has(key)));

/** "Title. text", with the conditions that hide the text from some readers. */
const textLine = ({ title, text, requiresOptionIds, requiresPendingKeys }: TextEntry, name: Name): string => {
  const guards = [...(Array.isArray(requiresOptionIds) ? requiresOptionIds : []).map(name), ...valueLines(requiresPendingKeys)];
  return `${title ? `${String(title)}. ` : ""}${text}${guards.length > 0 ? ` (shown only with ${guards.join(", ")})` : ""}`;
};

/** The entries only one side has, as lines. When just the order differs, every entry, so it can be seen. */
function changedLines<T>(entries: readonly T[], others: readonly T[], line: (entry: T) => string): string[] {
  const without = (left: readonly T[], right: readonly T[]) => {
    const rest = right.map(stable);
    return left.filter(entry => {
      const at = rest.indexOf(stable(entry));
      if (at === -1) return true;
      rest.splice(at, 1);
      return false;
    });
  };
  const own = without(entries, others);
  return (own.length === 0 && without(others, entries).length === 0 ? entries : own).map(line);
}

type ChoiceEntry = Record<string, unknown> & { kind: string; key: string };
type LinkEntry = { optionId: number; relation: string };
const isChoiceList = (value: unknown): value is ChoiceEntry[] =>
  Array.isArray(value) && value.every(entry => isPlainObject(entry) && typeof entry.kind === "string" && typeof entry.key === "string");
const isLinkList = (value: unknown): value is LinkEntry[] =>
  Array.isArray(value) && value.every(entry => isPlainObject(entry) && typeof entry.optionId === "number" && typeof entry.relation === "string");

const optionNames = (ids: unknown, name: Name): string => (Array.isArray(ids) ? ids : []).map(name).join(", ");
const labelOf = (entry: unknown): string => (isPlainObject(entry) && typeof entry.label === "string" ? entry.label : String(entry));

/** "Label: choose 2 of Arcana, Lore" for a choice; a link as "feature: option 347". */
function choiceLine(choice: ChoiceEntry, name: Name): string {
  const { label, kind, count, optionIds, values, text, filter } = choice;
  const offered = Array.isArray(optionIds) ? optionNames(optionIds, name)
    : Array.isArray(values) ? values.map(labelOf).join(", ")
      : typeof text === "string" ? text
        : isPlainObject(filter) ? valueLines(filter).join("; ") : "";
  const pick = typeof count === "number" ? `choose ${count}${offered ? " of " : ""}` : "";
  return `${typeof label === "string" ? label : kind}: ${pick}${offered}`;
}
const linkLine = ({ optionId, relation }: LinkEntry, name: Name): string => `${relation}: ${name(optionId)}`;

/** A value as display lines: a list is one line per entry, an object one line per field. */
export function valueLines(value: unknown): string[] {
  if (isEmpty(value)) return [];
  if (Array.isArray(value)) return value.map(scalar);
  if (isPlainObject(value)) {
    return Object.entries(value).filter(([, entry]) => !isEmpty(entry)).map(([key, entry]) => `${humanize(key)}: ${scalar(entry)}`);
  }
  return [String(value)];
}

function collect(current: unknown, official: unknown, path: string[], changes: FieldChange[], name: Name): void {
  if (sameValue(current, official)) return;
  if (isPlainObject(current) && isPlainObject(official)) {
    for (const key of new Set([...Object.keys(official), ...Object.keys(current)])) {
      collect(current[key], official[key], [...path, key], changes, name);
    }
    return;
  }
  const left = current ?? [];
  const right = official ?? [];
  // Long texts: only the changed ones are listed.
  const lines = (own: unknown, other: unknown): string[] => {
    if (isTextList(left) && isTextList(right)) return changedLines(own as TextEntry[], other as TextEntry[], entry => textLine(entry, name));
    if (isChoiceList(left) && isChoiceList(right)) return changedLines(own as ChoiceEntry[], other as ChoiceEntry[], entry => choiceLine(entry, name));
    if (isLinkList(left) && isLinkList(right)) return changedLines(own as LinkEntry[], other as LinkEntry[], entry => linkLine(entry, name));
    return valueLines(own === left ? current : official);
  };
  changes.push({
    path: path.join("."),
    label: path.map(humanize).join(" › "),
    current: lines(left, right),
    official: lines(right, left),
  });
}

/**
 * The fields Reset would change. `current` is the record in the family's write shape (or a read
 * with the same field names) and `official` the stored official write body. Only changed fields are
 * listed; nested objects are compared field by field, and a list is one field shown line by line
 * (a list of texts shows only the changed ones).
 * Fields only `current` has are ignored unless named in `optionalKeys`, since they are server-owned.
 */
export function diffFields(current: unknown, official: unknown, options: DiffOptions = {}): FieldChange[] {
  if (!isPlainObject(official)) return [];
  const source = isPlainObject(current) ? current : {};
  const changes: FieldChange[] = [];
  const keys = new Set([...Object.keys(official), ...(options.optionalKeys ?? [])]);
  const name: Name = id => (typeof id === "number" ? options.optionName?.(id) : undefined) ?? `option ${String(id)}`;
  for (const key of keys) collect(source[key], official[key], [key], changes, name);
  return changes;
}
