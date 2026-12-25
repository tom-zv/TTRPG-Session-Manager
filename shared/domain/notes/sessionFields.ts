/**
 * The template fields that need more than the clock and the note's name: the party, the campaign and
 * the note of the session before. What has no value keeps its field as written, with the reason.
 */
import { linkTextFor, wikiLink } from "./linkText.js";
import { folderOf, type VaultPaths } from "./noteReferences.js";
import { noteTitleFromPath, templateFields } from "./noteTemplate.js";

export const SESSION_FIELDS = ["party", "campaign", "last session"] as const;
export type SessionField = (typeof SESSION_FIELDS)[number];

/** The session fields a template uses. */
export const sessionFieldsIn = (source: string): SessionField[] => {
  const used = templateFields(source);
  return SESSION_FIELDS.filter(field => used.has(field));
};

/** A field that stays as written. `canRetry` when it was a request that failed. */
export interface FieldGap {
  field: SessionField;
  reason: string;
  canRetry: boolean;
}

export interface FilledFields {
  values: Partial<Record<SessionField, string>>;
  gaps: FieldGap[];
}

/** A value that had to be asked for, or why the answer is missing. */
export type Asked<T> = { value: T } | { failure: string };

export interface SessionFacts {
  /** Null when none is selected. */
  campaign: Asked<{ name: string } | null>;
  /** The names in the order of the party list. Asked for only when a template uses them. */
  party: Asked<readonly string[]> | null;
  /** The note the template goes into. */
  path: string;
  vault: VaultPaths;
  /** The list of notes was cut off, so an earlier note can be missing from it. */
  isCut?: boolean;
}

const DATE = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g;

/**
 * The note before the one at `path` in its row: in the same folder, with the same name but for a date
 * `YYYY-MM-DD` (the latest before) or one number (the highest below). Of several numbers the last that
 * has such a note counts.
 */
export function previousNotePath(path: string, notePaths: readonly string[]): string | null {
  const title = noteTitleFromPath(path);
  const neighbours = notePaths.filter(other => folderOf(other) === folderOf(path)).map(other => ({ path: other, title: noteTitleFromPath(other) }));
  /** The nearest name below, when only `run` of the title is replaced by something `isSame` as it. */
  const before = <T extends string | bigint>(at: number, run: string, read: (text: string) => T | null): string | null => {
    const [head, tail] = [title.slice(0, at), title.slice(at + run.length)];
    const own = read(run);
    let best: { value: T; path: string } | null = null;
    for (const other of neighbours) {
      if (other.title.length < head.length + tail.length || !other.title.startsWith(head) || !other.title.endsWith(tail)) continue;
      const value = read(other.title.slice(head.length, other.title.length - tail.length));
      if (value === null || own === null || value >= own || (best && value <= best.value)) continue;
      best = { value, path: other.path };
    }
    return best?.path ?? null;
  };

  const dates = [...title.matchAll(DATE)];
  for (const match of dates.reverse()) {
    const found = before(match.index, match[0], text => (/^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null));
    if (found) return found;
  }
  const isInDate = (at: number) => dates.some(date => date.index <= at && at < date.index + date[0].length);
  const numbers = [...title.matchAll(/\d+/g)].filter(({ index }) => !isInDate(index));
  for (const match of numbers.reverse()) {
    const found = before(match.index, match[0], text => (/^\d+$/.test(text) ? BigInt(text) : null));
    if (found) return found;
  }
  return null;
}

/** The values of the `used` fields, and the reason for each that has none. */
export function fillSessionFields(used: readonly SessionField[], facts: SessionFacts): FilledFields {
  const { campaign, party, path, vault, isCut = false } = facts;
  const filled: FilledFields = { values: {}, gaps: [] };
  const leave = (field: SessionField, reason: string, canRetry = false) => { filled.gaps.push({ field, reason, canRetry }); };
  const fill = (field: SessionField, value: string) => {
    if (/[\r\n\u2028\u2029]/.test(value) || value.includes("%%")) leave(field, "its value holds a line break or %%");
    else filled.values[field] = value;
  };

  for (const field of used) {
    if (field === "last session") {
      const previous = previousNotePath(path, vault.notePaths);
      if (isCut) leave(field, "the vault has more notes than are listed");
      else if (!previous) leave(field, "no earlier note of this row is in the folder");
      else {
        // The note itself may not exist yet, but will be one more a link can mean.
        const notePaths = vault.notePaths.includes(path) ? vault.notePaths : [...vault.notePaths, path];
        const target = linkTextFor(previous, path, { ...vault, notePaths });
        const link = target === null ? null : wikiLink({ target });
        if (link?.ok) fill(field, link.value);
        else leave(field, `no link can lead to ${previous}`);
      }
    } else if ("failure" in campaign) leave(field, `your campaigns could not be loaded: ${campaign.failure}`, true);
    else if (!campaign.value) leave(field, "no campaign is selected");
    else if (field === "campaign") {
      if (campaign.value.name.trim()) fill(field, campaign.value.name);
      else leave(field, "the campaign has no name");
    } else if (!party || "failure" in party) leave(field, `the party could not be loaded: ${party ? party.failure : "it was not asked for"}`, true);
    else if (party.value.length === 0) leave(field, `the party of ${campaign.value.name} is empty`);
    else fill(field, party.value.join(", "));
  }
  return filled;
}
